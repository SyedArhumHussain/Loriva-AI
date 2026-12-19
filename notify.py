"""
Appointment text confirmations through a Zapier webhook.

The agent never talks to an SMS provider directly. After the clinic backend confirms a booking and the
caller agreed to a text, it POSTs one JSON event to a Zapier "Catch Hook" URL; the Zap sends the SMS
(e.g. Twilio "Send SMS") using the `to` and `message` fields.

Design rules:
- Off the voice path: callers schedule `send_confirmation()` as a task; it never raises.
- Retries transient failures (network, timeout, 429, 5xx) with backoff; never retries other 4xx.
- At most one text per appointment per call (`event_id` is stable, so a Zap can also dedupe on it).
- PHI-minimal: date/time, doctor, clinic address/phone and confirmation code. No service, DOB or IDs.
- Logs never contain the phone number, the message or the webhook URL.

Environment:
    ZAPIER_SMS_WEBHOOK_URL     Catch Hook URL. Unset = text confirmations are off.
    ZAPIER_SMS_SHARED_SECRET   Sent as `auth` in the payload; add a Zapier Filter step that only continues
                               when `auth` matches, so a leaked URL can't be used to text arbitrary numbers.
    SMS_ALLOW_MOCK_BACKEND     "true" to send texts while LORIVA_API_URL is unset (mock bookings). Default off,
                               so real patients never get a text for an appointment that doesn't exist.
    SMS_DEFAULT_COUNTRY_CODE   Country code for numbers given without one. Default "1" (US/Canada).
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
import time
from datetime import datetime

import aiohttp

logger = logging.getLogger("loriva.sms")

ATTEMPTS = 3
ATTEMPT_TIMEOUT_S = 5.0
BACKOFF_S = (0.5, 1.5)
MAX_RETRY_AFTER_S = 5.0


def webhook_url() -> str:
    return os.getenv("ZAPIER_SMS_WEBHOOK_URL", "").strip()


def enabled(mock_backend: bool) -> bool:
    """True when a confirmation text can actually be sent for a booking made on this backend."""
    if not webhook_url():
        return False
    allow_mock = os.getenv("SMS_ALLOW_MOCK_BACKEND", "").lower() in ("1", "true", "yes")
    return allow_mock or not mock_backend


def to_e164(raw: str | None, default_cc: str | None = None) -> str | None:
    """Normalize a caller-ID or spoken number to E.164 ('+15551234567'), or None if it can't be texted."""
    if not raw:
        return None
    s = raw.strip()
    s = re.sub(r"^(tel:|sip:)", "", s, flags=re.IGNORECASE).split("@")[0]
    digits = re.sub(r"\D", "", s)
    cc = (default_cc or os.getenv("SMS_DEFAULT_COUNTRY_CODE", "1")).lstrip("+")
    if s.startswith(("+", "00")):
        digits = digits[2:] if s.startswith("00") else digits
        e164 = "+" + digits
    elif cc == "1" and len(digits) == 11 and digits.startswith("1"):
        e164 = "+" + digits
    elif cc == "1" and len(digits) == 10:
        e164 = "+1" + digits
    elif cc != "1" and digits:
        e164 = "+" + cc + digits.lstrip("0")
    else:
        return None
    if not re.fullmatch(r"\+[1-9]\d{7,14}", e164):
        return None
    if e164.startswith("+1") and not re.fullmatch(r"\+1[2-9]\d{2}[2-9]\d{6}", e164):
        return None  # NANP: area code and exchange can't start with 0 or 1
    return e164


def mask(e164: str) -> str:
    return "***" + e164[-4:]


def build_message(
    *, clinic_name: str, clinic_phone: str, clinic_address: str, when: str, doctor: str | None,
    confirmation_code: str | None, first_name: str | None = None,
) -> str:
    hi = f"Hi {first_name}, your" if first_name else "Your"
    with_doc = f" with {doctor}" if doctor else ""
    code = f" Confirmation code: {confirmation_code}." if confirmation_code else ""
    return (
        f"{clinic_name}: {hi} appointment{with_doc} is confirmed for {when}. "
        f"{clinic_address}.{code} To change it, call {clinic_phone}. Reply STOP to opt out."
    )


def build_payload(
    *, appointment_id: str, to: str, message: str, clinic_name: str, doctor: str | None,
    start: datetime, when: str, confirmation_code: str | None, call_id: str,
) -> dict:
    event_id = hashlib.sha256(f"appointment.confirmed:{appointment_id}".encode()).hexdigest()[:24]
    payload = {
        "event": "appointment.confirmed",
        "event_id": event_id,
        "to": to,
        "message": message,
        "clinic_name": clinic_name,
        "doctor": doctor,
        "appointment_start": start.isoformat(),
        "appointment_display": when,
        "confirmation_code": confirmation_code,
        "call_id": call_id,
        "sent_at": datetime.now().astimezone().isoformat(),
    }
    secret = os.getenv("ZAPIER_SMS_SHARED_SECRET", "")
    if secret:
        payload["auth"] = secret
    return payload


async def post_webhook(payload: dict, url: str | None = None) -> bool:
    """POST to the Zapier hook with retries. Returns True on 2xx. Never raises."""
    url = url or webhook_url()
    if not url:
        return False
    log_id = f"event_id={payload.get('event_id')} call_id={payload.get('call_id')} to={mask(payload['to'])}"
    t0 = time.perf_counter()
    timeout = aiohttp.ClientTimeout(total=ATTEMPT_TIMEOUT_S)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as session:
            for attempt in range(1, ATTEMPTS + 1):
                delay = BACKOFF_S[min(attempt - 1, len(BACKOFF_S) - 1)]
                try:
                    async with session.post(url, json=payload, headers={"X-Event-Id": payload["event_id"]}) as r:
                        if 200 <= r.status < 300:
                            logger.info("sms_webhook ok %s attempt=%d ms=%.0f", log_id, attempt,
                                        (time.perf_counter() - t0) * 1000)
                            return True
                        if r.status != 429 and r.status < 500:
                            logger.error("sms_webhook rejected status=%d %s (not retried)", r.status, log_id)
                            return False
                        retry_after = r.headers.get("Retry-After", "")
                        if retry_after.isdigit():
                            delay = min(float(retry_after), MAX_RETRY_AFTER_S)
                        logger.warning("sms_webhook status=%d %s attempt=%d", r.status, log_id, attempt)
                except (aiohttp.ClientError, TimeoutError) as e:
                    logger.warning("sms_webhook %s %s attempt=%d", type(e).__name__, log_id, attempt)
                if attempt < ATTEMPTS:
                    await asyncio.sleep(delay)
    except asyncio.CancelledError:
        logger.error("sms_webhook cancelled before delivery %s", log_id)
        raise
    except Exception:
        logger.exception("sms_webhook unexpected error %s", log_id)
        return False
    logger.error("sms_webhook gave up after %d attempts %s", ATTEMPTS, log_id)
    return False


async def drain(tasks: set[asyncio.Task], timeout: float = 8.0) -> None:
    """Called on job shutdown so a text queued just before hang-up still goes out."""
    pending = {t for t in tasks if not t.done()}
    if not pending:
        return
    _, still = await asyncio.wait(pending, timeout=timeout)
    if still:
        logger.error("sms_webhook %d confirmation(s) still pending at shutdown", len(still))
