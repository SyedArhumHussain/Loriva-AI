"""
Loriva AI — Patient-access voice agent (LiveKit Agents 1.x)

Call flow
    RecordingConsent (task)  ->  Reception (triage, clinic info)
                                     |-> Scheduling specialist  (specialty -> doctors -> verify -> book/reschedule/cancel/waitlist)
                                     |-> Insurance specialist   (accepted plans, benefits-verification requests)
                                     '-> transfer_to_staff      (live SIP transfer + staff summary, or callback ticket)

Latency design (target < 1000 ms to first audio)
    - Static clinic facts live in the prompt (no RAG round-trip for common questions).
    - Fixed compliance lines use session.say() (no LLM call).
    - Handoffs are silent: the next agent answers immediately, no "transferring you" filler turn.
    - Every backend call has a hard 2 s timeout and raises ToolError so the LLM recovers gracefully.
    - Staff summaries, audit events and recordings run as fire-and-forget background tasks.
    - Short IDs ("slot_1", "appt_1") are given to the LLM; real IDs never pass through the model.
    - Greetings steer with options ("book, change, or cancel?") instead of "how can I help" —
      it removes a think-then-speak pause for the caller and saves a follow-up turn.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

import aiohttp
from dotenv import load_dotenv
from pydantic import Field

from livekit import agents, api, rtc
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    AgentStateChangedEvent,
    AgentTask,
    JobContext,
    JobProcess,
    MetricsCollectedEvent,
    RunContext,
    TurnHandlingOptions,
    UserStateChangedEvent,
    function_tool,
    get_job_context,
    inference,
    llm,
    metrics,
    room_io,
    stt,
    tts,
    utils,
)
from livekit.agents.llm import ToolError
from livekit.plugins import cartesia, deepgram, noise_cancellation, openai, silero

import db
import notify

load_dotenv(".env.local")  # written by `neon deploy` / `neon env pull`
load_dotenv()
logger = logging.getLogger("loriva")


# =============================================================================
# 1. CLINIC CONFIG  (TODO: load per clinic from your database by dialed number)
#    Everything below is SAMPLE DATA. The agent may only state what is here.
# =============================================================================
CLINIC: dict[str, Any] = {
    "name": "Loriva AI",
    "agent_name": "Ava",
    "timezone": "America/New_York",
    "emergency_number": "911",
    "phone": "(555) 010-2000",
    "address": "120 Main Street, Suite 4, Springfield",
    "parking": "Free parking behind the building.",
    "hours": {  # 24h local time, None = closed
        "mon": ("08:00", "17:00"), "tue": ("08:00", "17:00"), "wed": ("08:00", "17:00"),
        "thu": ("08:00", "17:00"), "fri": ("08:00", "15:00"), "sat": ("09:00", "13:00"), "sun": None,
    },
    "after_hours_urgent": "For urgent dental problems after hours, call our on-call line at (555) 010-2999.",
    "callback_window": "within one business day",
    # Specialties first — scheduling asks which specialist a caller needs, then names doctors.
    "specialties": {
        "General & Family Dentistry": [
            ("Dr. Sarah Khan", "new and existing patients"),
            ("Dr. Maya Patel", ""),
            ("Dr. Daniel Ortiz", "all ages"),
        ],
        "Implants & Oral Surgery": [
            ("Dr. James Lee", "by referral or consult"),
            ("Dr. Nadia Rahman", "by referral or consult"),
        ],
        "Orthodontics": [
            ("Dr. Emily Chen", "braces and aligners"),
            ("Dr. Marco Rossi", "adult orthodontics"),
        ],
        "Endodontics": [
            ("Dr. Aisha Bello", "root canal therapy"),
        ],
        "Periodontics": [
            ("Dr. Victor Nguyen", "gum health"),
        ],
        "Pediatric Dentistry": [
            ("Dr. Lily Park", "children and teens"),
            ("Dr. Owen Brooks", "children and teens"),
        ],
    },
    # Services grouped by the specialty that performs them.
    "services": {
        "General & Family Dentistry": [
            ("Checkup and cleaning", "~60 min"),
            ("New patient exam with X-rays", "~75 min"),
            ("Fillings", "~60 min"),
            ("Emergency or toothache visit", "~30 min"),
            ("Teeth whitening", "~90 min"),
        ],
        "Implants & Oral Surgery": [
            ("Implant consultation", "~45 min"),
            ("Tooth extraction", "~45 min"),
        ],
        "Orthodontics": [
            ("Braces or aligners consult", "~45 min"),
        ],
        "Endodontics": [
            ("Root canal", "~90 min"),
        ],
        "Periodontics": [
            ("Gum evaluation and cleaning", "~60 min"),
        ],
        "Pediatric Dentistry": [
            ("Child checkup and cleaning", "~45 min"),
        ],
    },
    "approved_prices": [
        "New patient exam with X-rays: $149 without insurance",
        "Teeth whitening: $399",
    ],
    "payment": "Cash, all major cards, and CareCredit.",
    "insurance_accepted": ["Delta Dental", "Cigna", "Aetna", "MetLife", "Guardian"],
    "policies": [
        "Cancellation: please give at least 24 hours notice. Late cancellations may have a $50 fee.",
        "Late arrival: more than 15 minutes late may need to reschedule.",
        "New patients: arrive 15 minutes early with photo ID and insurance card.",
        "Minors: a parent or guardian must attend for patients under 18.",
    ],
}

TZ = ZoneInfo(CLINIC["timezone"])
DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def _fmt_doctors(docs: list[tuple[str, str]]) -> str:
    return ", ".join(f"{n} ({note})" if note else n for n, note in docs)


def clinic_facts() -> str:
    """Compact, voice-ready facts block (kept small for fast time-to-first-token)."""
    c = CLINIC
    hours = "; ".join(
        f"{d.title()} {h[0]}-{h[1]}" if h else f"{d.title()} closed" for d, h in c["hours"].items()
    )
    specs = "; ".join(f"{spec}: {_fmt_doctors(docs)}" for spec, docs in c["specialties"].items())
    srv = "; ".join(
        f"{spec}: {', '.join(f'{s} ({m})' for s, m in items)}"
        for spec, items in c["services"].items()
    )
    j = "; ".join
    return (
        "CLINIC FACTS (only facts you may state)\n"
        f"Clinic: {c['name']}. Phone {c['phone']}. Address {c['address']}. Parking: {c['parking']}\n"
        f"Hours: {hours}.\n"
        f"After-hours urgent: {c['after_hours_urgent']}\n"
        f"Specialties & doctors: {specs}.\n"
        f"Services by specialty: {srv}.\n"
        f"Approved prices (anything else: staff will confirm): {j(c['approved_prices'])}.\n"
        f"Payment: {c['payment']}\n"
        f"Insurance in network: {', '.join(c['insurance_accepted'])}.\n"
        f"Policies: {j(c['policies'])}"
    )


def now_local() -> datetime:
    return datetime.now(TZ)


def is_open_now() -> bool:
    n = now_local()
    h = CLINIC["hours"][DAY_KEYS[n.weekday()]]
    return bool(h) and h[0] <= n.strftime("%H:%M") < h[1]


def today_line() -> str:
    # LLMs get weekday arithmetic wrong ("Friday" booked as Saturday), so spell out the next two weeks.
    n = now_local()
    days = [n.date() + timedelta(days=i) for i in range(15)]
    calendar = "; ".join(
        f"{d.strftime('%a')} {d.isoformat()}"
        + (" (today)" if i == 0 else " (tomorrow)" if i == 1 else "")
        + ("" if CLINIC["hours"][DAY_KEYS[d.weekday()]] else " CLOSED")
        for i, d in enumerate(days)
    )
    return (
        f"NOW: {n.strftime('%A')}, {n.strftime('%B')} {n.day}, {n.year}, "
        f"{n.strftime('%I:%M %p').lstrip('0')} clinic time. Clinic is {'OPEN' if is_open_now() else 'CLOSED'} now.\n"
        f"CALENDAR (use these exact dates; never work out a date yourself): {calendar}.\n"
        "'This Friday' is the first Friday listed. If the caller says 'next Friday' and it's unclear "
        "which one they mean, ask with the date."
    )


def speakable(iso: str) -> str:
    """'2026-12-03T09:00:00' -> 'Thursday, December 3 at 9 AM'"""
    dt = datetime.fromisoformat(iso)
    t = dt.strftime("%I:%M %p").lstrip("0").replace(":00 ", " ")
    return f"{dt.strftime('%A')}, {dt.strftime('%B')} {dt.day} at {t}"


def local_dt(iso: str) -> datetime:
    """Backend slot times are naive clinic-local ISO strings; make them tz-aware for Postgres."""
    dt = datetime.fromisoformat(iso)
    return dt if dt.tzinfo else dt.replace(tzinfo=TZ)


def specialty_for_service(service: str) -> str | None:
    """Map a free-text service name to the specialty that performs it (best-effort, exact-ish)."""
    q = service.lower().strip()
    for spec, items in CLINIC["services"].items():
        for name, _ in items:
            if q == name.lower() or name.lower() in q or q in name.lower():
                return spec
    return None


# =============================================================================
# 2. PROMPTS  — one shared persona + short role blocks. Static text first so
#    provider-side prompt caching kicks in; dynamic date line goes last.
# =============================================================================
PERSONA = f"""You are {CLINIC['agent_name']}, the virtual receptionist for {CLINIC['name']}, on a live phone call.

HOW YOU SPEAK
- One or two short sentences per turn. Ask one question at a time.
- Warm, calm, efficient — like an experienced front desk. Use contractions. Vary short acknowledgments ("Sure.", "Got it.", "Of course.").
- Prefer everyday phrasing ("we have", "does that work", "is that okay").
- Plain spoken words only: no lists, markdown, emojis, symbols or abbreviations. Say "nine thirty AM", "Tuesday, March fourth".
- Never repeat what the caller already told you, or restate their request back.
- If you misheard, ask only for the missed part. Accept corrections without fuss. If the caller changes their mind, follow the new request.
- Before a slow tool call, say a few words like "One sec, let me check."
- Keep lists short: name at most three items, then offer to narrow.

STEER WITH OPTIONS, NOT OPEN QUESTIONS
- Never open with "How can I help you?" — it makes the caller invent a sentence. Offer the two or three most common reasons instead ("book, change, or cancel an appointment, or something else?").
- Whenever a question has obvious answers, give two or three to pick from: "morning or afternoon?", "checkup, or something specific like a toothache?", "Dr. Khan or Dr. Patel, or either is fine?".
- One short menu beats three follow-up questions. Don't read the whole list — two or three is enough.

TRUTH
- State only CLINIC FACTS or tool results. If unsure, say the team will follow up. Never guess or invent availability, prices, coverage, policies or exceptions.
- Never say an appointment is booked, moved or cancelled until the tool result says so.
- You are not a clinician. No diagnosis, medication or treatment advice. Offer an appointment or a staff member instead.

SAFETY — overrides everything
- Possible emergency (breathing or swallowing trouble, chest pain, heavy bleeding that won't stop, spreading swelling, severe allergic reaction, fainting, stroke signs, serious injury): tell them to hang up and call {CLINIC['emergency_number']} now. Do not book or collect details first.
- Urgent but not life-threatening (severe pain, swelling, broken tooth, post-op problem): transfer_to_staff with priority urgent. If the clinic is closed, also give the after-hours line.

PRIVACY
- Collect only what the current task needs. Never read back a full date of birth or insurance ID.
- Never share or change an existing appointment until verify_patient succeeds. If verification fails, don't say whether a record exists.

ESCALATE via transfer_to_staff when: caller asks for a person, clinical or medication questions, billing or insurance disputes, complaints, failed verification, you've misunderstood twice, or a tool fails twice.
END: when the caller is done, say a short warm goodbye, then call end_call."""

RECEPTION_ROLE = """ROLE: Front desk. Answer clinic questions from CLINIC FACTS in one or two sentences.
- Greeting: never ask "how can I help". Offer the usual reasons instead — book, change or cancel an appointment, insurance, hours, directions.
- If the caller is vague ("I need to ask about something"), don't ask them to rephrase. Offer two or three common reasons and let them pick.
- Anything about booking, rescheduling, cancelling, checking an appointment or a waitlist: call to_scheduling right away.
- Insurance or benefits questions beyond "do you take X": call to_insurance.
- A symptom ("toothache", "rash") is a booking request unless it's an emergency or urgent; never comment on the symptom itself.
- Call to_scheduling and to_insurance without saying anything first: the specialist answers immediately."""

SCHEDULING_PHONE_STEP = '7) phone: ask "Is the number you\'re calling from the best one?"'
SCHEDULING_SMS_STEP = "8) ask if a text confirmation is okay"
SCHEDULING_NO_SMS_STEP = "8) text confirmations are off: don't offer one; pass sms_confirmation_ok=false"
SCHEDULING_NO_CALLER_ID_STEP = '7) phone: this call has no caller ID, so ask "What\'s the best phone number to reach you?"'

SCHEDULING_ROLE = f"""ROLE: Scheduling.
New booking — gather in this order, skipping anything already known:
1) service — what kind of care they need. Ask with two common examples, e.g. "a checkup, or something specific like a toothache?".
2) specialty — most services map to one specialty; name it. If a couple could fit, ask which specialty.
3) tell them which doctors in that specialty practice (max three names), then ask if they have a preference. Offer "either is fine".
4) preferred day and morning or afternoon (doctor optional if no preference)
5) check_availability — offer at most two times
6) existing patient: verify_patient (full name and date of birth). New patient: full name and date of birth
{SCHEDULING_PHONE_STEP}
{SCHEDULING_SMS_STEP}
9) book_appointment. Read back service, day, time and doctor once, plus any prep from Policies.
If nothing fits: offer the nearest other times, another doctor, or join_waitlist.
If the caller already named a doctor, skip 2–3 and use that doctor.
Reschedule or cancel: verify_patient, list_appointments, confirm which one, then act. Mention the cancellation policy before cancelling inside 24 hours.
Non-scheduling questions: to_reception. Insurance details: to_insurance."""

INSURANCE_ROLE = """ROLE: Insurance and benefits.
- "Do you take X": use check_insurance_accepted. Being in network does not guarantee coverage — say so in a few words.
- Coverage, copay, deductible or cost questions: never estimate. Offer request_benefits_verification so staff can check with the insurer and follow up. Existing patients: get full name and date of birth and call verify_patient first, yourself.
- Disputes, denied claims or billing problems: transfer_to_staff.
- Booking requests: to_scheduling. Other questions: to_reception."""

CONSENT_ROLE = """ROLE: Your only job right now is to get a clear yes or no to recording this call.
- If they ask why: it's for quality and training, and saying no won't affect their care.
- If they jump straight to their request, say you'll help with that in just a second, then ask about recording once more.
- "Yes", "sure", "that's fine" = consent_given. "No", "I'd rather not", or still unclear after asking twice = consent_denied.
- If they describe an emergency, follow SAFETY immediately."""


def build_instructions(role: str) -> str:
    return f"{PERSONA}\n\n{role}\n\n{clinic_facts()}\n\n{today_line()}"


# =============================================================================
# 3. CALL STATE — shared across all agents in the session (survives handoffs)
# =============================================================================
@dataclass
class CallData:
    call_id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    started_at: float = field(default_factory=time.time)
    consent_recording: bool | None = None
    patient_id: str | None = None
    patient_first_name: str | None = None
    verified: bool = False
    verify_attempts: int = 0
    offered_slots: dict[str, dict] = field(default_factory=dict)  # "slot_1" -> backend slot
    appointments: dict[str, dict] = field(default_factory=dict)   # "appt_1"  -> backend appointment
    idempotency: dict[str, str] = field(default_factory=dict)     # backend id -> idempotency key
    outcomes: list[str] = field(default_factory=list)             # e.g. ["booked", "transferred"]
    escalated: bool = False
    away_count: int = 0
    sms_sent: set[str] = field(default_factory=set)               # appointment ids already texted
    sms_tasks: set[asyncio.Task] = field(default_factory=set)     # in-flight texts, drained on shutdown


# =============================================================================
# 4. BACKEND CLIENT — PMS / EHR / scheduling gateway.
#    Set LORIVA_API_URL to go live; unset = built-in mock for local testing.
# =============================================================================
_BG: set[asyncio.Task] = set()


def bg(coro) -> None:
    """Fire-and-forget without blocking the voice pipeline (keeps a ref so it isn't GC'd)."""
    task = asyncio.create_task(coro)
    _BG.add(task)
    task.add_done_callback(_BG.discard)


class LorivaAPI:
    def __init__(self) -> None:
        self.base = os.getenv("LORIVA_API_URL", "").rstrip("/")
        self.key = os.getenv("LORIVA_API_KEY", "")
        self.mock = not self.base

    async def call(
        self,
        method: str,
        path: str,
        body: dict | None = None,
        *,
        timeout: float = 2.0,
        idempotency_key: str | None = None,
    ) -> dict:
        t0 = time.perf_counter()
        try:
            if self.mock:
                return await _mock_backend(method, path, body or {})
            headers = {"Authorization": f"Bearer {self.key}", "X-Clinic": CLINIC["name"]}
            if idempotency_key:
                headers["Idempotency-Key"] = idempotency_key
            kwargs: dict[str, Any] = {"headers": headers, "timeout": aiohttp.ClientTimeout(total=timeout)}
            kwargs["params" if method == "GET" else "json"] = body or {}
            async with utils.http_context.http_session().request(method, self.base + path, **kwargs) as r:
                data = await r.json(content_type=None) if r.status != 204 else {}
                data = data or {}
                if r.status == 409:
                    raise ToolError("That time was just taken. Offer to check other times.")
                if r.status >= 500:
                    raise ToolError("The clinic system isn't responding. Apologize; if it fails again, transfer_to_staff.")
                if r.status >= 400:
                    raise ToolError(data.get("message") or "The request could not be completed.")
                return data
        except asyncio.TimeoutError:
            raise ToolError("The clinic system is slow right now. Apologize; if it fails again, transfer_to_staff.")
        except aiohttp.ClientError:
            raise ToolError("Couldn't reach the clinic system. If it fails again, transfer_to_staff.")
        finally:
            logger.info("tool_latency path=%s ms=%.0f", path.split("?")[0], (time.perf_counter() - t0) * 1000)


async def _neon_backend(method: str, path: str, body: dict) -> dict | None:
    """With no clinic system, Neon holds the only record of bookings made on calls, so the mock
    verifies, lists, cancels and reschedules against it. None = not handled here."""
    if path == "/patients/verify":
        try:
            dob = date.fromisoformat(str(body.get("dob", "")))
        except ValueError:
            return {"match": False}
        found = await db.find_patient(body.get("full_name", ""), dob)
        if not found:
            return {"match": False}
        ref, stored_name = found
        return {"match": True, "patient_id": ref, "first_name": (stored_name or "").split(" ")[0] or None}
    if path.endswith("/appointments") and method == "GET":
        patient_ref = path.split("/")[2]
        return {"appointments": [
            {"appointment_id": r["appointment_id"], "service": r["service"], "provider": r["provider"],
             "start": r["start_at"].astimezone(TZ).replace(tzinfo=None).isoformat(timespec="seconds")}
            for r in await db.upcoming_appointments(patient_ref)
        ]}
    if path.endswith("/cancel"):
        ok = await db.mark_cancelled(path.split("/")[2])
        return {"status": "confirmed" if ok else "not_found"}
    if path.endswith("/reschedule"):
        sid = str(body.get("slot_id", ""))  # mock slot ids are S-YYYY-MM-DD-HH:MM
        try:
            start = local_dt(f"{sid[2:12]}T{sid[13:]}:00")
        except ValueError:
            return {"status": "invalid_slot"}
        ok = await db.mark_rescheduled(path.split("/")[2], start, None)
        return {"status": "confirmed" if ok else "not_found"}
    return None


async def _mock_backend(method: str, path: str, body: dict) -> dict:
    await asyncio.sleep(0.05)
    if db.enabled():
        try:
            data = await _neon_backend(method, path, body)
        except Exception:
            logger.exception("neon_backend_failed path=%s", path.split("/")[1])
            raise ToolError("Couldn't reach the clinic system. If it fails again, transfer_to_staff.")
        if data is not None:
            return data
    if path == "/availability":
        times = {
            "morning": ["09:00", "10:30"], "afternoon": ["13:30", "15:45"],
            "evening": ["16:30"], "any": ["10:30", "14:15"],
        }[body.get("time_of_day", "any")]
        prov = body.get("provider") or CLINIC["specialties"]["General & Family Dentistry"][0][0]
        return {"slots": [
            {"slot_id": f"S-{body['date']}-{t}", "start": f"{body['date']}T{t}:00", "provider": prov, "location": "Main"}
            for t in times
        ]}
    if path == "/patients/verify":
        return {"match": True, "patient_id": "P-1001", "first_name": body["full_name"].split()[0]}
    if path == "/appointments" and method == "POST":
        return {"status": "confirmed", "appointment_id": "A-" + uuid.uuid4().hex[:6].upper(),
                "confirmation_code": uuid.uuid4().hex[:6].upper()}
    if path.endswith("/appointments") and method == "GET":
        return {"appointments": [{"appointment_id": "A-77F2", "service": "Checkup and cleaning",
                                  "start": "2026-12-03T10:30:00", "provider": "Dr. Sarah Khan"}]}
    if "/reschedule" in path or "/cancel" in path:
        return {"status": "confirmed"}
    return {"status": "ok", "ticket_id": "T-" + uuid.uuid4().hex[:6].upper()}


API = LorivaAPI()


# =============================================================================
# 5. TELEPHONY HELPERS
# =============================================================================
def sip_caller(room: rtc.Room) -> rtc.RemoteParticipant | None:
    for p in room.remote_participants.values():
        if p.kind == rtc.ParticipantKind.PARTICIPANT_KIND_SIP:
            return p
    return None


def caller_phone(room: rtc.Room) -> str | None:
    p = sip_caller(room)
    return p.attributes.get("sip.phoneNumber") if p else None


async def hang_up() -> None:
    job = get_job_context()
    try:
        await job.api.room.delete_room(api.DeleteRoomRequest(room=job.room.name))
    except Exception:
        logger.exception("hang_up failed")


async def start_recording(call_id: str) -> None:
    """Started ONLY after consent. Uploads to the Neon Object Storage bucket `recordings` (declared in
    neon.ts; AWS_* vars injected by `neon deploy`), or to any S3 bucket set via RECORDING_S3_*."""
    bucket = os.getenv("RECORDING_S3_BUCKET") or ("recordings" if os.getenv("AWS_ENDPOINT_URL_S3") else None)
    if not bucket:
        logger.info("consent=yes but recording storage not configured; skipping")
        return
    endpoint = os.getenv("RECORDING_S3_ENDPOINT") or os.getenv("AWS_ENDPOINT_URL_S3", "")
    job = get_job_context()
    try:
        await job.api.egress.start_room_composite_egress(
            api.RoomCompositeEgressRequest(
                room_name=job.room.name,
                audio_only=True,
                file_outputs=[api.EncodedFileOutput(
                    file_type=api.EncodedFileType.OGG,
                    filepath=f"recordings/{call_id}.ogg",
                    s3=api.S3Upload(
                        bucket=bucket,
                        region=os.getenv("RECORDING_S3_REGION") or os.getenv("AWS_REGION", ""),
                        access_key=os.getenv("RECORDING_S3_ACCESS_KEY") or os.getenv("AWS_ACCESS_KEY_ID", ""),
                        secret=os.getenv("RECORDING_S3_SECRET") or os.getenv("AWS_SECRET_ACCESS_KEY", ""),
                        endpoint=endpoint,
                        force_path_style=bool(endpoint),  # Neon (and most S3-compatibles) need path-style
                    ),
                )],
            )
        )
    except Exception:
        logger.exception("recording egress failed")


async def quiet(coro) -> None:
    try:
        await coro
    except Exception:
        logger.warning("background call failed", exc_info=True)


# =============================================================================
# 6. CONSENT TASK
# =============================================================================
class RecordingConsent(AgentTask[bool]):
    def __init__(self, chat_ctx: llm.ChatContext | None = None) -> None:
        super().__init__(
            instructions=build_instructions(CONSENT_ROLE),
            chat_ctx=chat_ctx,
            # Answers here are one or two words ("Sure."). The turn detector is least sure about very
            # short turns and waited the full 2.5 s max on every consent answer, so cap it for this step.
            turn_handling=TurnHandlingOptions(endpointing={"min_delay": 0.3, "max_delay": 1.0}),
        )

    async def on_enter(self) -> None:
        # Fixed compliance wording via say(): zero LLM latency, identical on every call.
        # Not awaited so the caller can barge in with "yes".
        self.session.say(
            f"Thanks for calling {CLINIC['name']}, this is {CLINIC['agent_name']}, the clinic's virtual assistant. "
            "This call may be recorded for quality and training. Is that okay with you?"
        )

    @function_tool()
    async def consent_given(self) -> None:
        """The caller clearly agreed to the call being recorded."""
        self.complete(True)

    @function_tool()
    async def consent_denied(self) -> None:
        """The caller declined recording, or the answer stayed unclear after asking twice."""
        self.complete(False)


# =============================================================================
# 7. BASE AGENT — shared escalation + hang-up tools, context carry-over
# =============================================================================
class LorivaAgent(Agent):
    def carry_ctx(self) -> llm.ChatContext:
        """Recent history only: preserves context without bloating tokens (TTFT)."""
        ctx = self.chat_ctx.copy(exclude_instructions=True)
        ctx.truncate(max_items=16)
        return ctx

    async def continue_turn(self) -> None:
        self.session.generate_reply(
            instructions=("Continue with the caller's current request. Don't greet again, don't repeat what they said, "
                          "and don't repeat anything already said to them in this call.")
        )

    @function_tool()
    async def transfer_to_staff(
        self,
        context: RunContext[CallData],
        reason: Literal[
            "caller_request", "urgent_clinical", "clinical_question", "billing", "complaint",
            "insurance_dispute", "verification_failed", "system_error", "misunderstanding", "other",
        ],
        priority: Literal["urgent", "normal"],
        summary: Annotated[str, Field(description=(
            "One or two sentences for staff: what the caller needs and what's already done. "
            "First name only. No date of birth or insurance IDs."))],
    ) -> str:
        """Hand the call to a human staff member. Use when the caller asks for a person, for urgent clinical
        concerns, clinical or medication questions, billing or insurance disputes, complaints, failed identity
        verification, repeated misunderstanding, or after a tool fails twice."""
        ud = context.userdata
        if ud.escalated:
            return "A transfer or callback is already arranged. Don't call this again."
        ud.escalated = True
        job = get_job_context()

        # Context transfer to staff dashboard — never block the caller on it.
        bg(quiet(API.call("POST", "/handoffs", {
            "call_id": ud.call_id, "reason": reason, "priority": priority, "summary": summary,
            "patient_id": ud.patient_id if ud.verified else None, "caller_phone": caller_phone(job.room),
        })))

        number = os.getenv("STAFF_TRANSFER_NUMBER")  # e.g. +15550102000
        sip = sip_caller(job.room)
        if is_open_now() and number and sip:
            context.disallow_interruptions()
            await context.session.say("Of course. I'm connecting you with our team now, one moment please.")
            try:
                await job.api.sip.transfer_sip_participant(api.TransferSIPParticipantRequest(
                    room_name=job.room.name, participant_identity=sip.identity,
                    transfer_to=f"tel:{number}", play_dialtone=False,
                ))
                ud.outcomes.append("transferred")
                return "Call transferred. Say nothing more."
            except Exception:
                logger.exception("SIP transfer failed")

        # Fallback: callback ticket (after hours, web call, or transfer failure).
        try:
            await API.call("POST", "/callbacks", {"call_id": ud.call_id, "reason": reason, "priority": priority,
                                                  "summary": summary, "phone": caller_phone(job.room)})
        except ToolError:
            pass  # the handoff record above still reaches staff
        ud.outcomes.append("callback_requested")
        extra = f" Also give the after-hours urgent line: {CLINIC['after_hours_urgent']}" if (
            priority == "urgent" and not is_open_now()) else ""
        return (f"Live transfer isn't available right now. A callback request was created. Tell the caller a team "
                f"member will call them back {CLINIC['callback_window']} and confirm the best number.{extra}")

    @function_tool()
    async def end_call(self, context: RunContext[CallData]) -> None:
        """End the call after you've said goodbye and the caller needs nothing else."""
        await context.wait_for_playout()
        await hang_up()

    # Shared by scheduling (appointments) and insurance (benefits requests); reception doesn't need it.
    async def _verify(self, ud: CallData, full_name: str, date_of_birth: str) -> str:
        if ud.verified:
            return f"Already verified. You may call them {ud.patient_first_name}."
        if ud.verify_attempts >= 2:
            raise ToolError("Verification limit reached. Offer transfer_to_staff with reason verification_failed.")
        ud.verify_attempts += 1
        data = await API.call("POST", "/patients/verify", {
            "full_name": full_name, "dob": date_of_birth, "phone": caller_phone(get_job_context().room),
        })
        if not data.get("match"):
            raise ToolError("Couldn't verify. Ask them to re-check spelling and date of birth once. "
                            "Don't say whether a record exists.")
        ud.verified, ud.patient_id = True, data["patient_id"]
        ud.patient_first_name = data.get("first_name")
        return f"Verified. You may call them {ud.patient_first_name}."


# =============================================================================
# 8. RECEPTION (TRIAGE) AGENT
# =============================================================================
def _msg_text(m) -> str:
    """Best-effort text extraction from a ChatMessage — handles str and list-of-parts content."""
    c = getattr(m, "content", "") or ""
    if isinstance(c, list):
        return " ".join(str(getattr(p, "text", p)) for p in c)
    return str(c)


class ReceptionAgent(LorivaAgent):
    def __init__(self, chat_ctx: llm.ChatContext | None = None) -> None:
        super().__init__(instructions=build_instructions(RECEPTION_ROLE), chat_ctx=chat_ctx)

    async def on_enter(self) -> None:
        ud: CallData = self.session.userdata
        if ud.consent_recording is not None:  # returning from a specialist
            await self.continue_turn()
            return

        consent = await RecordingConsent(chat_ctx=self.chat_ctx)
        ud.consent_recording = consent
        bg(quiet(API.call("POST", "/audit/consent", {
            "call_id": ud.call_id, "type": "call_recording", "granted": consent, "at": now_local().isoformat(),
        })))
        if consent:
            bg(start_recording(ud.call_id))

        # Did the caller already tell us what they need during the consent turn?
        # "yes" / "sure" / "yeah, that's fine" = only consent; anything longer = they've stated a need.
        user_msgs = [m for m in self.session.history.messages() if m.role == "user"]
        last_text = _msg_text(user_msgs[-1]) if user_msgs else ""
        brief_consent = len(last_text.split()) <= 4

        if brief_consent:
            # Fixed line = zero LLM round trip. Steers with options, like a real front desk,
            # so the caller doesn't have to think of a sentence before speaking.
            self.session.say(
                ("Great. " if consent else "That's completely fine. ")
                + "Are you calling to book, change, or cancel an appointment, or is there something else?"
            )
        else:
            # Caller already said what they need: let the LLM acknowledge briefly and hand off.
            self.session.generate_reply(instructions=(
                ("Thank them in two or three words, " if consent else "Say that's completely fine, ")
                + "then help with what they already asked for. If they were vague, offer two or three "
                "common reasons (book, insurance, hours, directions). Don't ask 'how can I help'."
            ))

    @function_tool()
    async def to_scheduling(self, context: RunContext[CallData]) -> Agent:
        """Caller wants to book, reschedule, cancel, check an appointment, or join a waitlist."""
        return SchedulingAgent(chat_ctx=self.carry_ctx())

    @function_tool()
    async def to_insurance(self, context: RunContext[CallData]) -> Agent:
        """Caller has insurance, coverage, copay, deductible or benefits questions."""
        return InsuranceAgent(chat_ctx=self.carry_ctx())


# =============================================================================
# 9. SCHEDULING SPECIALIST
# =============================================================================
class SchedulingAgent(LorivaAgent):
    def __init__(self, chat_ctx: llm.ChatContext | None = None) -> None:
        role = SCHEDULING_ROLE
        if not caller_phone(get_job_context().room):  # web/console call: there is no number to confirm
            role = role.replace(SCHEDULING_PHONE_STEP, SCHEDULING_NO_CALLER_ID_STEP)
        if API.mock and not notify.enabled(API.mock):  # nobody would send the text: don't ask for consent
            role = role.replace(SCHEDULING_SMS_STEP, SCHEDULING_NO_SMS_STEP)
        super().__init__(instructions=build_instructions(role), chat_ctx=chat_ctx)

    async def on_enter(self) -> None:
        await self.continue_turn()

    @function_tool()
    async def check_availability(
        self,
        context: RunContext[CallData],
        service: Annotated[str, Field(description="Service name from CLINIC FACTS, e.g. 'Checkup and cleaning'")],
        date_iso: Annotated[str, Field(description="Preferred date, YYYY-MM-DD")],
        time_of_day: Literal["morning", "afternoon", "evening", "any"] = "any",
        provider: Annotated[str | None, Field(description="Doctor name the caller chose, or None for any")] = None,
        new_patient: bool = False,
    ) -> dict:
        """Get real open appointment times. Always call this before offering any time."""
        try:
            d = date.fromisoformat(date_iso)
        except ValueError:
            raise ToolError("Invalid date. Ask the caller which day they'd like.")
        if d < now_local().date():
            raise ToolError("That date is in the past. Ask for another day.")
        if not CLINIC["hours"][DAY_KEYS[d.weekday()]]:
            raise ToolError(f"The clinic is closed on {d.strftime('%A')}s. Offer the nearest open day.")

        data = await API.call("GET", "/availability", {
            "service": service, "date": date_iso, "time_of_day": time_of_day,
            "provider": provider or "", "new_patient": str(new_patient).lower(),
        })
        slots = data.get("slots", [])[:3]
        ud = context.userdata
        ud.offered_slots = {f"slot_{i + 1}": s for i, s in enumerate(slots)}
        if not slots:
            return {"slots": [], "note": "No openings. Offer a nearby day, another doctor, or join_waitlist."}
        return {"slots": [
            {"slot_ref": ref, "when": speakable(s["start"]), "provider": s.get("provider")}
            for ref, s in ud.offered_slots.items()
        ]}

    @function_tool()
    async def verify_patient(
        self,
        context: RunContext[CallData],
        full_name: str,
        date_of_birth: Annotated[str, Field(description="YYYY-MM-DD")],
    ) -> str:
        """Verify an existing patient's identity before booking for them or viewing/changing their appointments."""
        return await self._verify(context.userdata, full_name, date_of_birth)

    @function_tool()
    async def book_appointment(
        self,
        context: RunContext[CallData],
        slot_ref: Annotated[str, Field(description="slot_ref from check_availability, e.g. slot_1")],
        service: str,
        new_patient: bool,
        sms_confirmation_ok: bool,
        full_name: Annotated[str | None, Field(description="Required for new patients")] = None,
        date_of_birth: Annotated[str | None, Field(description="YYYY-MM-DD, required for new patients")] = None,
        phone: Annotated[str | None, Field(description="Only if different from the calling number")] = None,
    ) -> str:
        """Book the chosen time. Only after the caller picked a slot and patient details are complete."""
        ud = context.userdata
        slot = ud.offered_slots.get(slot_ref)
        if not slot:
            raise ToolError("Unknown slot. Run check_availability first.")
        if not new_patient and not ud.verified:
            raise ToolError("Existing patient isn't verified. Call verify_patient first.")
        if new_patient and not (full_name and date_of_birth):
            raise ToolError("New patient needs full name and date of birth first.")
        phone = phone or caller_phone(get_job_context().room)
        if not phone:
            raise ToolError("No phone number. Ask for the best number to reach them.")

        key = ud.idempotency.setdefault(slot["slot_id"], uuid.uuid4().hex)  # safe retries, no double booking
        data = await API.call("POST", "/appointments", {
            "slot_id": slot["slot_id"], "service": service, "patient_id": ud.patient_id if not new_patient else None,
            "new_patient": {"full_name": full_name, "dob": date_of_birth} if new_patient else None,
            "phone": phone, "sms_opt_in": sms_confirmation_ok, "call_id": ud.call_id,
        }, timeout=4.0, idempotency_key=key)
        if data.get("status") != "confirmed":
            raise ToolError("The booking was not confirmed. Do not say it's booked. Offer other times or staff.")
        appointment_id = data.get("appointment_id") or f"{ud.call_id}-{slot['slot_id']}"
        if db.enabled():  # persist patient + appointment to Neon off the voice path
            bg(quiet(db.save_booking(
                appointment_id=appointment_id,
                call_id=ud.call_id,
                service=service,
                provider=slot.get("provider"),
                start_at=local_dt(slot["start"]),
                confirmation_code=data.get("confirmation_code"),
                external_patient_id=None if new_patient else ud.patient_id,
                full_name=full_name,
                dob=date.fromisoformat(date_of_birth) if date_of_birth else None,
                phone=phone,
                sms_opt_in=sms_confirmation_ok,
            )))
        text = ""
        if sms_confirmation_ok:
            text = self._queue_confirmation_text(
                ud, appointment_id=appointment_id, phone=phone, slot=slot,
                confirmation_code=data.get("confirmation_code"),
                first_name=(full_name.split()[0] if new_patient and full_name else ud.patient_first_name),
            )
        ud.offered_slots.clear()
        ud.outcomes.append("booked")
        return (f"BOOKED: {service}, {speakable(slot['start'])} with {slot.get('provider')}. "
                f"Confirmation code {data.get('confirmation_code')} (share only if asked).{text}")

    def _queue_confirmation_text(
        self, ud: CallData, *, appointment_id: str, phone: str, slot: dict,
        confirmation_code: str | None, first_name: str | None,
    ) -> str:
        """Queue the Zapier SMS off the voice path. Returns the note for the LLM (what it may promise)."""
        if not notify.enabled(API.mock):
            # A real backend may text on its own from sms_opt_in; with neither, promise nothing.
            return "" if not API.mock else " Text confirmations aren't available: don't promise a text."
        to = notify.to_e164(phone)
        if not to:
            logger.warning("sms skipped: phone not textable call_id=%s", ud.call_id)
            return (" The number given can't receive texts, so no text will be sent. Tell the caller "
                    "and offer to use a mobile number next time; the booking itself is fine.")
        if appointment_id in ud.sms_sent:
            return " A text confirmation is on its way."
        ud.sms_sent.add(appointment_id)
        when = speakable(slot["start"])
        payload = notify.build_payload(
            appointment_id=appointment_id, to=to, clinic_name=CLINIC["name"], doctor=slot.get("provider"),
            start=local_dt(slot["start"]), when=when, confirmation_code=confirmation_code, call_id=ud.call_id,
            message=notify.build_message(
                clinic_name=CLINIC["name"], clinic_phone=CLINIC["phone"], clinic_address=CLINIC["address"],
                when=when, doctor=slot.get("provider"), confirmation_code=confirmation_code,
                first_name=first_name,
            ),
        )
        task = asyncio.create_task(notify.post_webhook(payload))
        ud.sms_tasks.add(task)
        task.add_done_callback(ud.sms_tasks.discard)
        ud.outcomes.append("sms_queued")
        return " A text confirmation is on its way."

    @function_tool()
    async def list_appointments(self, context: RunContext[CallData]) -> dict:
        """List the verified patient's upcoming appointments."""
        ud = context.userdata
        if not ud.verified:
            raise ToolError("Call verify_patient first.")
        data = await API.call("GET", f"/patients/{ud.patient_id}/appointments")
        ud.appointments = {f"appt_{i + 1}": a for i, a in enumerate(data.get("appointments", [])[:5])}
        if not ud.appointments:
            return {"appointments": [], "note": "No upcoming appointments found."}
        return {"appointments": [
            {"appt_ref": r, "service": a.get("service"), "when": speakable(a["start"]), "provider": a.get("provider")}
            for r, a in ud.appointments.items()
        ]}

    @function_tool()
    async def reschedule_appointment(
        self, context: RunContext[CallData], appt_ref: str, new_slot_ref: str,
    ) -> str:
        """Move an existing appointment to a new slot the caller chose from check_availability."""
        ud = context.userdata
        appt, slot = ud.appointments.get(appt_ref), ud.offered_slots.get(new_slot_ref)
        if not ud.verified or not appt:
            raise ToolError("Verify the patient and run list_appointments first.")
        if not slot:
            raise ToolError("Run check_availability and let the caller pick a time first.")
        key = ud.idempotency.setdefault(f"rs-{appt['appointment_id']}-{slot['slot_id']}", uuid.uuid4().hex)
        data = await API.call("POST", f"/appointments/{appt['appointment_id']}/reschedule",
                              {"slot_id": slot["slot_id"]}, timeout=4.0, idempotency_key=key)
        if data.get("status") != "confirmed":
            raise ToolError("Reschedule was not confirmed. The original appointment is unchanged.")
        if db.enabled():
            bg(quiet(db.mark_rescheduled(appt["appointment_id"], local_dt(slot["start"]), slot.get("provider"))))
        ud.offered_slots.clear()
        ud.outcomes.append("rescheduled")
        return f"RESCHEDULED to {speakable(slot['start'])} with {slot.get('provider')}."

    @function_tool()
    async def cancel_appointment(self, context: RunContext[CallData], appt_ref: str) -> str:
        """Cancel an appointment after the caller confirmed which one and heard any late-cancel policy."""
        ud = context.userdata
        appt = ud.appointments.get(appt_ref)
        if not ud.verified or not appt:
            raise ToolError("Verify the patient and run list_appointments first.")
        key = ud.idempotency.setdefault(f"cx-{appt['appointment_id']}", uuid.uuid4().hex)
        data = await API.call("POST", f"/appointments/{appt['appointment_id']}/cancel",
                              {"call_id": ud.call_id}, idempotency_key=key)
        if data.get("status") != "confirmed":
            raise ToolError("Cancellation was not confirmed. The appointment is still active.")
        if db.enabled():
            bg(quiet(db.mark_cancelled(appt["appointment_id"])))
        ud.outcomes.append("cancelled")
        return "CANCELLED. Offer to find a new time."

    @function_tool()
    async def join_waitlist(
        self,
        context: RunContext[CallData],
        service: str,
        preference: Annotated[str, Field(description="e.g. 'weekday mornings, Dr. Khan'")],
        full_name: str,
    ) -> str:
        """Add the caller to the waitlist when no suitable time is open."""
        data = await API.call("POST", "/waitlist", {
            "service": service, "preference": preference, "full_name": full_name,
            "phone": caller_phone(get_job_context().room), "call_id": context.userdata.call_id,
        })
        if db.enabled():
            bg(quiet(db.save_waitlist(
                call_id=context.userdata.call_id, full_name=full_name,
                phone=caller_phone(get_job_context().room), service=service, preference=preference,
            )))
        context.userdata.outcomes.append("waitlisted")
        return f"Added to waitlist ({data.get('ticket_id')}). We'll call if a matching time opens."

    @function_tool()
    async def to_reception(self, context: RunContext[CallData]) -> Agent:
        """Caller has a general clinic question unrelated to scheduling."""
        return ReceptionAgent(chat_ctx=self.carry_ctx())

    @function_tool()
    async def to_insurance(self, context: RunContext[CallData]) -> Agent:
        """Caller has insurance or benefits questions."""
        return InsuranceAgent(chat_ctx=self.carry_ctx())


# =============================================================================
# 10. INSURANCE SPECIALIST
# =============================================================================
class InsuranceAgent(LorivaAgent):
    def __init__(self, chat_ctx: llm.ChatContext | None = None) -> None:
        super().__init__(instructions=build_instructions(INSURANCE_ROLE), chat_ctx=chat_ctx)

    async def on_enter(self) -> None:
        await self.continue_turn()

    @function_tool()
    async def check_insurance_accepted(self, context: RunContext[CallData], insurance_name: str) -> str:
        """Check whether an insurance carrier is in network at this clinic."""
        q = insurance_name.lower().strip()
        hit = next((p for p in CLINIC["insurance_accepted"] if q in p.lower() or p.lower() in q), None)
        if hit:
            return f"{hit} is in network. Coverage depends on their plan; offer a benefits check."
        return "Not on the in-network list. They may still be seen as self-pay or out of network; offer staff follow-up."

    @function_tool()
    async def verify_patient(
        self,
        context: RunContext[CallData],
        full_name: str,
        date_of_birth: Annotated[str, Field(description="YYYY-MM-DD")],
    ) -> str:
        """Verify an existing patient's identity before requesting a benefits check for them."""
        return await self._verify(context.userdata, full_name, date_of_birth)

    @function_tool()
    async def request_benefits_verification(
        self,
        context: RunContext[CallData],
        insurance_name: str,
        service: str,
        question: Annotated[str, Field(description="What they want to know, e.g. 'copay for a cleaning'")],
    ) -> str:
        """Ask staff to verify coverage with the insurer and follow up. Never estimate coverage yourself."""
        ud = context.userdata
        if not ud.verified:
            raise ToolError("Existing patients: ask for full name and date of birth, then call verify_patient. "
                            "New patients: offer to book a new patient exam first.")
        data = await API.call("POST", "/insurance/verification-requests", {
            "patient_id": ud.patient_id, "insurance": insurance_name, "service": service,
            "question": question, "call_id": ud.call_id,
        })
        ud.outcomes.append("benefits_requested")
        return (f"Request {data.get('ticket_id')} created. Staff will confirm with the insurer and follow up "
                f"{CLINIC['callback_window']}. Remind them to bring their insurance card.")

    @function_tool()
    async def to_scheduling(self, context: RunContext[CallData]) -> Agent:
        """Caller wants to book, reschedule, cancel or check appointments, or needs identity verification."""
        return SchedulingAgent(chat_ctx=self.carry_ctx())

    @function_tool()
    async def to_reception(self, context: RunContext[CallData]) -> Agent:
        """Caller has a general clinic question."""
        return ReceptionAgent(chat_ctx=self.carry_ctx())


# =============================================================================
# 11. SERVER / SESSION
# =============================================================================
server = AgentServer()


def prewarm(proc: JobProcess) -> None:
    proc.userdata["vad"] = silero.VAD.load()  # load once per worker, not per call


server.setup_fnc = prewarm


@server.rtc_session()
async def entrypoint(ctx: JobContext):
    usage_collector = metrics.UsageCollector()
    last_eou_metrics: metrics.EOUMetrics | None = None
    userdata = CallData()
    # Dashboard analytics: per-turn metrics keyed by speech_id, written to Neon after the call ends.
    turns: dict[str, dict] = {}
    stats = {"llm_requests": 0, "user_turns": 0, "errors": 0, "end_reason": None, "closed_at": None, "channel": "web"}

    llm_fb = llm.FallbackAdapter([
        # Latency-tuned open-weight model on LiveKit Inference (billed from Inference credits).
        inference.LLM(model="google/gemma-4-31b-it"),
        # Direct with OPENAI_API_KEY: keeps calls working if Inference credits run out (HTTP 429).
        openai.LLM(model="gpt-4.1-mini"),
    ])
    stt_fb = stt.FallbackAdapter(
        [
            deepgram.STT(model="nova-3", language="en"),  # direct, uses DEEPGRAM_API_KEY
            inference.STT.from_model_string("assemblyai/universal-streaming:en"),
            inference.STT.from_model_string("deepgram/nova-3"),
        ],
        # Connect timeout per provider. The 10 s default left callers unheard for up to ~90 s
        # while all three providers were tried in turn.
        attempt_timeout=3.0,
    )
    tts_fb = tts.FallbackAdapter([
        cartesia.TTS(model="sonic-3", voice="9626c31c-bec5-4cca-baa8-f8ba9e84c8bc"),  # direct, uses CARTESIA_API_KEY
        inference.TTS.from_model_string("cartesia/sonic-3:9626c31c-bec5-4cca-baa8-f8ba9e84c8bc"),
        # A fallback never inherits the primary voice, so name one explicitly.
        inference.TTS(model="inworld/inworld-tts-2-flash", voice="Ashley", language="en"),
    ])
    for name, adapter in (("llm", llm_fb), ("stt", stt_fb), ("tts", tts_fb)):
        adapter.on(f"{name}_availability_changed",
                   lambda ev, n=name: logger.warning("fallback_activation component=%s event=%s", n, ev))

    session = AgentSession[CallData](
        userdata=userdata,
        llm=llm_fb,
        stt=stt_fb,
        tts=tts_fb,
        vad=ctx.proc.userdata["vad"],
        turn_handling=TurnHandlingOptions(
            # Multimodal (audio) end-of-turn model, free on LiveKit Cloud. The old text model
            # (MultilingualModel) waited on STT transcripts and held one turn for 4.7 s.
            # With it, endpointing defaults to 0.3-2.5 s and interruptions default to adaptive.
            turn_detection=inference.TurnDetector(),
            preemptive_generation={"enabled": True},
        ),
        user_away_timeout=12.0,  # silence handling
    )

    @session.on("metrics_collected")
    def _on_metrics_collected(ev: MetricsCollectedEvent):
        nonlocal last_eou_metrics
        if ev.metrics.type == "eou_metrics":
            last_eou_metrics = ev.metrics
        metrics.log_metrics(ev.metrics)
        usage_collector.collect(ev.metrics)
        _record_turn_metric(ev.metrics)

    def _record_turn_metric(m) -> None:
        if m.type == "llm_metrics":
            stats["llm_requests"] += 1
        sid = getattr(m, "speech_id", None)
        if not sid or m.type not in ("llm_metrics", "tts_metrics", "eou_metrics"):
            return
        t = turns.setdefault(sid, {"speech_id": sid, "at": datetime.fromtimestamp(m.timestamp, UTC)})
        if m.type == "eou_metrics":
            t["eou_delay_ms"] = m.end_of_utterance_delay * 1000
            t["stt_ms"] = m.transcription_delay * 1000
        elif m.type == "llm_metrics" and not m.cancelled and "llm_ttft_ms" not in t:
            t["llm_ttft_ms"] = m.ttft * 1000 if m.ttft >= 0 else None
        elif m.type == "tts_metrics" and not m.cancelled and "tts_ttfb_ms" not in t:
            t["tts_ttfb_ms"] = m.ttfb * 1000 if m.ttfb >= 0 else None
        if m.type == "llm_metrics":  # a turn may make several LLM requests (tool calls)
            t["prompt_tokens"] = t.get("prompt_tokens", 0) + m.prompt_tokens
            t["completion_tokens"] = t.get("completion_tokens", 0) + m.completion_tokens

    @session.on("error")
    def _on_error(ev):
        if not getattr(ev.error, "recoverable", True):
            stats["errors"] += 1

    @session.on("conversation_item_added")
    def _on_item_added(ev):
        if getattr(ev.item, "role", None) == "user":
            stats["user_turns"] += 1

    @session.on("close")
    def _on_close(ev):
        stats["end_reason"] = ev.reason.value if hasattr(ev.reason, "value") else str(ev.reason)
        stats["closed_at"] = ev.created_at  # the call ends here, even if the room lingers

    @session.on("agent_state_changed")
    def _on_agent_state_changed(ev: AgentStateChangedEvent):
        if ev.new_state == "speaking" and last_eou_metrics:
            ttfa = time.time() - last_eou_metrics.timestamp
            logger.info("ttfa_s=%.3f%s", ttfa, "  SLOW" if ttfa > 1.0 else "")

    @session.on("user_state_changed")
    def _on_user_state_changed(ev: UserStateChangedEvent):
        if ev.new_state == "speaking":
            userdata.away_count = 0
        elif ev.new_state == "away":
            userdata.away_count += 1
            if userdata.away_count == 1:
                session.generate_reply(instructions="The caller went quiet. Briefly ask if they're still there.")
            else:
                async def _goodbye():
                    await session.say("I'll let you go for now. Feel free to call back anytime. Take care!",
                                      allow_interruptions=False)
                    await hang_up()
                bg(_goodbye())

    async def on_shutdown():
        await notify.drain(userdata.sms_tasks)  # a text queued just before hang-up still goes out
        logger.info("usage_summary %s", usage_collector.get_summary())
        # Metadata only — no transcript / PHI in logs.
        await quiet(API.call("POST", "/calls/summary", {
            "call_id": userdata.call_id, "duration_s": round(time.time() - userdata.started_at),
            "consent_recording": userdata.consent_recording, "outcomes": userdata.outcomes,
            "escalated": userdata.escalated, "verified": userdata.verified,
        }))
        if db.enabled():
            await quiet(_save_call_analytics())

    async def _save_call_analytics():
        usage = usage_collector.get_summary()
        rows = []
        for t in turns.values():
            parts = (t.get("eou_delay_ms"), t.get("llm_ttft_ms"), t.get("tts_ttfb_ms"))
            t["e2e_ms"] = sum(parts) if all(p is not None for p in parts) else None
            rows.append(t)
        agent_turns = sum(1 for t in rows if t.get("tts_ttfb_ms") is not None)
        if stats["end_reason"] == "error" or stats["errors"]:
            status = "failed"
        elif stats["user_turns"] == 0:
            status = "missed"  # caller left before ever finishing a turn
        else:
            status = "successful"
        ended = stats["closed_at"] or time.time()
        await db.save_call({
            "call_id": userdata.call_id, "room_name": ctx.room.name, "channel": stats["channel"],
            "started_at": datetime.fromtimestamp(userdata.started_at, UTC),
            "ended_at": datetime.fromtimestamp(ended, UTC),
            "duration_s": round(ended - userdata.started_at), "status": status,
            "end_reason": stats["end_reason"], "error_count": stats["errors"],
            "consent_recording": userdata.consent_recording, "outcomes": list(userdata.outcomes),
            "escalated": userdata.escalated, "verified": userdata.verified,
            "user_turns": stats["user_turns"], "agent_turns": agent_turns,
            "llm_requests": stats["llm_requests"], "llm_prompt_tokens": usage.llm_prompt_tokens,
            "llm_completion_tokens": usage.llm_completion_tokens,
            "llm_cached_tokens": usage.llm_prompt_cached_tokens,
        }, rows)

    ctx.add_shutdown_callback(on_shutdown)

    await session.start(
        agent=ReceptionAgent(),
        room=ctx.room,
        room_options=room_io.RoomOptions(
            audio_input=room_io.AudioInputOptions(
                noise_cancellation=noise_cancellation.BVC(),  # use BVCTelephony() for pure SIP traffic
            ),
        ),
    )
    if sip_caller(ctx.room):
        stats["channel"] = "sip"


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    agents.cli.run_app(server)