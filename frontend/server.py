"""
Loriva AI dashboard backend (FastAPI). Separate process from the voice agent; it never runs in
the agent's Docker image.

    uv run --group dashboard uvicorn server:app --app-dir ../frontend --port 8787      # from voice-agent/

- Reads the same .env.local / .env as agent.py and reuses db.pool() for Postgres (read-only here).
- Every /api route except /api/health and /api/auth/login needs the signed session cookie.
- Live calls come from the LiveKit server API (one shared poller, fanned out over SSE). The browser
  reads transcripts by joining the room as a hidden, listen-only participant: nothing is stored.
- Never log room names, identities or transcripts: SIP room names can contain phone numbers.
"""

from __future__ import annotations

import ast
import asyncio
import hashlib
import hmac
import json
import logging
import os
import secrets
import sys
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from livekit import api
from pydantic import BaseModel, Field

# db.py and the .env files belong to the agent; share them rather than keeping a second copy here.
AGENT_DIR = Path(__file__).resolve().parent.parent / "voice-agent"
sys.path.insert(0, str(AGENT_DIR))
load_dotenv(AGENT_DIR / ".env.local")
load_dotenv(AGENT_DIR / ".env")

import db

logger = logging.getLogger("loriva.dashboard")

PASSWORD = os.getenv("DASHBOARD_PASSWORD", "")
SECRET = (os.getenv("DASHBOARD_SESSION_SECRET") or secrets.token_hex(32)).encode()
SESSION_COOKIE = "loriva_session"
SESSION_TTL = 12 * 3600
LIVEKIT_URL = os.getenv("LIVEKIT_URL", "")
VIEWER_PREFIX = "dashboard-"
WEB_DIST = Path(__file__).resolve().parent / "web" / "dist"

if not PASSWORD:
    sys.exit("DASHBOARD_PASSWORD is not set. Add it to voice-agent/.env.local before starting the dashboard.")


# --------------------------------------------------------------------------------------------
# Auth: one admin password -> HMAC-signed, httpOnly, SameSite=Strict session cookie
# --------------------------------------------------------------------------------------------
def _sign(payload: str) -> str:
    return hmac.new(SECRET, payload.encode(), hashlib.sha256).hexdigest()


def _new_session() -> str:
    payload = f"{int(time.time()) + SESSION_TTL}.{secrets.token_hex(8)}"
    return f"{payload}.{_sign(payload)}"


def _valid_session(value: str | None) -> bool:
    if not value or value.count(".") != 2:
        return False
    exp, nonce, sig = value.split(".")
    if not hmac.compare_digest(sig, _sign(f"{exp}.{nonce}")):
        return False
    return exp.isdigit() and int(exp) > time.time()


def require_auth(request: Request) -> None:
    if not _valid_session(request.cookies.get(SESSION_COOKIE)):
        raise HTTPException(401, "Sign in required")


_attempts: dict[str, list[float]] = {}


def _rate_limited(ip: str) -> bool:
    now = time.time()
    recent = [t for t in _attempts.get(ip, []) if now - t < 300]
    _attempts[ip] = recent
    return len(recent) >= 5


# --------------------------------------------------------------------------------------------
# Live calls: shared LiveKit poller -> SSE fan-out
# --------------------------------------------------------------------------------------------
def mask_phone(number: str | None) -> str:
    digits = "".join(c for c in number or "" if c.isdigit())
    return f"•••• {digits[-4:]}" if len(digits) >= 4 else "Unknown number"


class LiveHub:
    POLL_S = 2.0

    def __init__(self) -> None:
        self._lk: api.LiveKitAPI | None = None
        self._subs: set[asyncio.Queue[str]] = set()
        self._task: asyncio.Task | None = None
        self._snapshot: dict | None = None
        self._fetched_at = 0.0
        self._rooms: dict[str, str] = {}  # room sid -> room name (names never leave the server)
        self._lock = asyncio.Lock()

    def lk(self) -> api.LiveKitAPI:
        if self._lk is None:
            self._lk = api.LiveKitAPI()  # LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET
        return self._lk

    async def close(self) -> None:
        if self._task:
            self._task.cancel()
        if self._lk:
            await self._lk.aclose()

    async def _fetch(self) -> dict:
        rooms = (await self.lk().room.list_rooms(api.ListRoomsRequest())).rooms
        parts = await asyncio.gather(
            *(self.lk().room.list_participants(api.ListParticipantsRequest(room=r.name)) for r in rooms),
            return_exceptions=True,
        )
        calls, names = [], {}
        for room, res in zip(rooms, parts, strict=True):
            if isinstance(res, BaseException):
                continue  # room closed between the two calls
            people = [p for p in res.participants if not p.identity.startswith(VIEWER_PREFIX)
                      and p.kind != api.ParticipantInfo.Kind.EGRESS]
            agent = next((p for p in people if p.kind == api.ParticipantInfo.Kind.AGENT), None)
            sip = next((p for p in people if p.kind == api.ParticipantInfo.Kind.SIP), None)
            callers = [p for p in people if p.kind in (api.ParticipantInfo.Kind.SIP, api.ParticipantInfo.Kind.STANDARD)]
            if not callers and not agent:
                continue
            sip_status = sip.attributes.get("sip.callStatus", "") if sip else ""
            if sip_status in ("ringing", "dialing") or not agent:
                state = "incoming"
            elif not callers:
                state = "ending"
            else:
                state = "ongoing"
            names[room.sid] = room.name
            started = room.creation_time_ms / 1000 if room.creation_time_ms else room.creation_time
            calls.append({
                "id": room.sid,
                "channel": "sip" if sip else "web",
                "caller": mask_phone(sip.attributes.get("sip.phoneNumber")) if sip else "Web caller",
                "started_at": datetime.fromtimestamp(started, UTC).isoformat(),
                "state": state,
                "agent_state": agent.attributes.get("lk.agent.state", "initializing") if agent else None,
                "agent_connected": agent is not None,
            })
        calls.sort(key=lambda c: c["started_at"])
        self._rooms = names
        return {"configured": True, "calls": calls, "as_of": datetime.now(UTC).isoformat()}

    async def snapshot(self, max_age: float = 3.0) -> dict:
        async with self._lock:
            if self._snapshot is None or time.time() - self._fetched_at > max_age:
                try:
                    self._snapshot = await self._fetch()
                except Exception:
                    logger.warning("live poll failed", exc_info=True)
                    self._snapshot = {"configured": True, "calls": [], "error": "Can't reach LiveKit right now",
                                      "as_of": datetime.now(UTC).isoformat()}
                self._fetched_at = time.time()
            return self._snapshot

    def room_name(self, sid: str) -> str | None:
        return self._rooms.get(sid)

    async def _poll(self) -> None:
        def fingerprint(s: dict) -> str:  # ignore as_of so an unchanged list isn't re-sent
            return json.dumps([s.get("calls"), s.get("error")])

        last = fingerprint(self._snapshot) if self._snapshot else ""  # new subscribers already got it
        while self._subs:
            await asyncio.sleep(self.POLL_S)
            snap = await self.snapshot(max_age=self.POLL_S - 0.1)
            data = json.dumps(snap)
            if fingerprint(snap) != last:
                last = fingerprint(snap)
                for q in list(self._subs):
                    if q.full():
                        q.get_nowait()  # slow client: drop the stale snapshot, keep the newest
                    q.put_nowait(data)
        self._task = None

    def subscribe(self) -> asyncio.Queue[str]:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=1)
        self._subs.add(q)
        if self._task is None:
            self._task = asyncio.create_task(self._poll())
        return q

    def unsubscribe(self, q: asyncio.Queue[str]) -> None:
        self._subs.discard(q)


hub = LiveHub()


# --------------------------------------------------------------------------------------------
# Analytics
# --------------------------------------------------------------------------------------------
_cache: dict[tuple, tuple[float, dict]] = {}
CACHE_S = 15


def _parse_ts(value: str, name: str) -> datetime:
    try:
        ts = datetime.fromisoformat(value)  # 3.11+ accepts a trailing Z
    except ValueError:
        raise HTTPException(422, f"{name} must be an ISO-8601 timestamp") from None
    if ts.tzinfo is None:
        raise HTTPException(422, f"{name} must include a time zone offset")
    return ts.astimezone(UTC)


def _num(v, digits: int = 1):
    return None if v is None else round(float(v), digits)


_SUMMARY_COLS = """
       count(*)                                         AS completed,
       count(*) FILTER (WHERE status = 'successful')    AS successful,
       count(*) FILTER (WHERE status = 'failed')        AS failed,
       count(*) FILTER (WHERE status = 'missed')        AS missed,
       avg(duration_s)                                  AS avg_duration_s,
       coalesce(sum(llm_prompt_tokens), 0)              AS prompt_tokens,
       coalesce(sum(llm_completion_tokens), 0)          AS completion_tokens,
       coalesce(sum(llm_cached_tokens), 0)              AS cached_tokens,
       coalesce(sum(llm_requests), 0)                   AS llm_requests"""

_LATENCY_COLS = """
       count(*)                                             AS turns,
       avg(llm_ttft_ms)                                     AS llm_ttft_ms,
       avg(e2e_ms)                                          AS e2e_ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY e2e_ms) AS e2e_p95_ms,
       avg(stt_ms)                                          AS stt_ms,
       avg(tts_ttfb_ms)                                     AS tts_ttfb_ms,
       avg(eou_delay_ms)                                    AS eou_delay_ms"""

# Everything in ONE statement: each round trip to Neon can cost hundreds of ms.
# $1 start, $2 end, $3 previous-period start, $4 bucket unit, $5 time zone.
ANALYTICS_SQL = f"""
WITH
cur  AS (SELECT {_SUMMARY_COLS} FROM calls WHERE started_at >= $1 AND started_at < $2),
prev AS (SELECT {_SUMMARY_COLS} FROM calls WHERE started_at >= $3 AND started_at < $1),
lat  AS (SELECT {_LATENCY_COLS} FROM call_turns WHERE at >= $1 AND at < $2),
plat AS (SELECT {_LATENCY_COLS} FROM call_turns WHERE at >= $3 AND at < $1),
cs AS (
    SELECT date_trunc($4, started_at AT TIME ZONE $5)    AS bucket,
           count(*) FILTER (WHERE status = 'successful') AS successful,
           count(*) FILTER (WHERE status = 'failed')     AS failed,
           count(*) FILTER (WHERE status = 'missed')     AS missed,
           coalesce(sum(llm_prompt_tokens), 0)           AS prompt_tokens,
           coalesce(sum(llm_completion_tokens), 0)       AS completion_tokens
    FROM calls WHERE started_at >= $1 AND started_at < $2 GROUP BY 1),
ls AS (
    SELECT date_trunc($4, at AT TIME ZONE $5) AS bucket, avg(e2e_ms) AS e2e_ms, avg(llm_ttft_ms) AS llm_ttft_ms
    FROM call_turns WHERE at >= $1 AND at < $2 GROUP BY 1)
SELECT (SELECT row_to_json(cur)  FROM cur)  AS current,
       (SELECT row_to_json(prev) FROM prev) AS previous,
       (SELECT row_to_json(lat)  FROM lat)  AS latency,
       (SELECT row_to_json(plat) FROM plat) AS previous_latency,
       (SELECT coalesce(json_agg(cs), '[]') FROM cs) AS calls_series,
       (SELECT coalesce(json_agg(ls), '[]') FROM ls) AS latency_series
"""


def _summary(row: dict) -> dict:
    return {k: (_num(v) if k == "avg_duration_s" else int(v)) for k, v in row.items()}


def _latency(row: dict) -> dict:
    return {"turns": int(row["turns"]), **{k: _num(row[k]) for k in
            ("llm_ttft_ms", "e2e_ms", "e2e_p95_ms", "stt_ms", "tts_ttfb_ms", "eou_delay_ms")}}


def _buckets(start: datetime, end: datetime, unit: str, tz: ZoneInfo) -> list[datetime]:
    cur = start.astimezone(tz).replace(tzinfo=None, minute=0, second=0, microsecond=0)
    if unit == "day":
        cur = cur.replace(hour=0)
    step = timedelta(hours=1) if unit == "hour" else timedelta(days=1)
    last = end.astimezone(tz).replace(tzinfo=None)
    out = []
    while cur < last and len(out) < 400:
        out.append(cur)
        cur += step
    return out


async def analytics(start: datetime, end: datetime, tz_name: str) -> dict:
    try:
        tz = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(422, "Unknown time zone") from None
    if end <= start:
        raise HTTPException(422, "end must be after start")
    if end - start > timedelta(days=366):
        raise HTTPException(422, "Range can't be longer than 366 days")

    key = (start.isoformat(), end.isoformat(), tz_name)
    hit = _cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]

    span = end - start
    unit = "hour" if span <= timedelta(days=2) else "day"
    prev_start = start - span
    row = await (await db.pool()).fetchrow(ANALYTICS_SQL, start, end, prev_start, unit, tz_name)
    cur, prev, lat, prev_lat = (json.loads(row[k]) for k in ("current", "previous", "latency", "previous_latency"))
    parse = lambda b: datetime.fromisoformat(b)
    calls_rows = [{**r, "bucket": parse(r["bucket"])} for r in json.loads(row["calls_series"])]
    lat_rows = [{**r, "bucket": parse(r["bucket"])} for r in json.loads(row["latency_series"])]

    by_calls = {r["bucket"]: r for r in calls_rows}
    by_lat = {r["bucket"]: r for r in lat_rows}
    series = []
    for b in _buckets(start, end, unit, tz):
        c, lt = by_calls.get(b), by_lat.get(b)
        series.append({
            "t": b.replace(tzinfo=tz).isoformat(),
            "successful": int(c["successful"]) if c else 0,
            "failed": int(c["failed"]) if c else 0,
            "missed": int(c["missed"]) if c else 0,
            "prompt_tokens": int(c["prompt_tokens"]) if c else 0,
            "completion_tokens": int(c["completion_tokens"]) if c else 0,
            "e2e_ms": _num(lt["e2e_ms"]) if lt else None,
            "llm_ttft_ms": _num(lt["llm_ttft_ms"]) if lt else None,
        })

    result = {
        "range": {"start": start.isoformat(), "end": end.isoformat(), "bucket": unit, "tz": tz_name},
        "current": _summary(cur), "previous": _summary(prev),
        "latency": _latency(lat), "previous_latency": _latency(prev_lat),
        "series": series,
    }
    _cache[key] = (time.time() + CACHE_S, result)
    if len(_cache) > 200:
        _cache.clear()
    return result


# --------------------------------------------------------------------------------------------
# App
# --------------------------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    yield
    await hub.close()
    await db.close()


app = FastAPI(title="Loriva AI dashboard", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


class Login(BaseModel):
    password: str = Field(min_length=1, max_length=512)


class TokenRequest(BaseModel):
    id: str = Field(min_length=3, max_length=64, pattern=r"^RM_[A-Za-z0-9]+$")


@app.get("/api/health")
async def health():
    return {"ok": True}


@app.post("/api/auth/login")
async def login(body: Login, request: Request, response: Response):
    ip = request.client.host if request.client else "?"
    if _rate_limited(ip):
        raise HTTPException(429, "Too many attempts. Wait a few minutes and try again.")
    if not hmac.compare_digest(body.password.encode(), PASSWORD.encode()):
        _attempts.setdefault(ip, []).append(time.time())
        raise HTTPException(401, "Incorrect password")
    response.set_cookie(SESSION_COOKIE, _new_session(), max_age=SESSION_TTL, httponly=True,
                        samesite="strict", secure=request.url.scheme == "https", path="/")
    return {"ok": True}


@app.post("/api/auth/logout")
async def logout(response: Response):
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@app.get("/api/auth/me", dependencies=[Depends(require_auth)])
async def me():
    return {"ok": True}


@app.get("/api/analytics", dependencies=[Depends(require_auth)])
async def get_analytics(start: str = Query(...), end: str = Query(...), tz: str = Query("UTC", max_length=64)):
    if not db.enabled():
        raise HTTPException(503, "DATABASE_URL is not configured")
    return await analytics(_parse_ts(start, "start"), _parse_ts(end, "end"), tz)


@app.get("/api/live/calls", dependencies=[Depends(require_auth)])
async def live_calls():
    return await hub.snapshot()


@app.get("/api/live/stream", dependencies=[Depends(require_auth)])
async def live_stream(request: Request):
    async def events():
        q = hub.subscribe()
        try:
            yield f"event: snapshot\ndata: {json.dumps(await hub.snapshot())}\n\n"
            while not await request.is_disconnected():
                try:
                    data = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"event: snapshot\ndata: {data}\n\n"
                except TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            hub.unsubscribe(q)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.get("/api/live/recent", dependencies=[Depends(require_auth)])
async def live_recent(limit: int = Query(8, ge=1, le=50)):
    if not db.enabled():
        return {"calls": []}
    rows = await (await db.pool()).fetch(
        """SELECT call_id, channel, status, duration_s, ended_at, outcomes, user_turns
           FROM calls ORDER BY ended_at DESC LIMIT $1""", limit)
    return {"calls": [{**dict(r), "ended_at": r["ended_at"].isoformat()} for r in rows]}


@app.post("/api/live/token", dependencies=[Depends(require_auth)])
async def live_token(body: TokenRequest):
    await hub.snapshot()
    room = hub.room_name(body.id)
    if not room:
        raise HTTPException(404, "That call has ended")
    token = (
        api.AccessToken()
        .with_identity(f"{VIEWER_PREFIX}{secrets.token_hex(6)}")
        .with_name("Loriva dashboard")
        .with_ttl(timedelta(minutes=30))
        .with_grants(api.VideoGrants(room_join=True, room=room, hidden=True, can_publish=False,
                                     can_publish_data=False, can_subscribe=True))
        .to_jwt()
    )
    return {"url": LIVEKIT_URL, "token": token}


@app.get("/api/payments", dependencies=[Depends(require_auth)])
async def payments():
    # No billing provider or payment tables exist in this codebase yet (audited 2026-12-09).
    return {
        "configured": False,
        "message": "No billing integration is connected yet. Connect a payment provider "
                   "(for example Stripe) on the backend to see revenue and transactions here.",
        "transactions": [],
    }


# --------------------------------------------------------------------------------------------
# Appointments (read-only view of what agent.py wrote via db.save_booking / mark_* / save_waitlist)
# --------------------------------------------------------------------------------------------
# One statement (one Neon round trip): KPIs, the filtered page, its total, and the waitlist.
# Patients' date of birth and full phone number never leave this query.
APPOINTMENTS_SQL = """
WITH base AS (
    SELECT a.appointment_id, a.call_id, a.service, a.provider, a.start_at, a.status,
           a.confirmation_code, a.created_at, a.updated_at,
           p.full_name, p.phone, (p.external_id IS NULL) AS new_patient
    FROM appointments a JOIN patients p ON p.id = a.patient_id
),
filtered AS (
    SELECT * FROM base
    WHERE ($1 = 'all' OR ($1 = 'upcoming' AND start_at >= now()) OR ($1 = 'past' AND start_at < now()))
      AND ($2 = 'all' OR status = $2)
      AND ($3 = '' OR full_name ILIKE $3 ESCAPE '\\' OR service ILIKE $3 ESCAPE '\\'
           OR provider ILIKE $3 ESCAPE '\\' OR confirmation_code ILIKE $3 ESCAPE '\\')
),
page AS (
    SELECT * FROM filtered
    ORDER BY CASE WHEN $1 = 'upcoming' THEN start_at END ASC, start_at DESC, appointment_id
    LIMIT $4 OFFSET $5
),
kpi AS (
    SELECT
        count(*) FILTER (WHERE status <> 'cancelled'
                         AND (start_at AT TIME ZONE $6)::date = (now() AT TIME ZONE $6)::date) AS today,
        count(*) FILTER (WHERE status <> 'cancelled' AND start_at >= now()
                         AND start_at < now() + interval '7 days')                        AS next_7d,
        count(*) FILTER (WHERE status <> 'cancelled' AND start_at >= now())                 AS upcoming,
        count(*) FILTER (WHERE created_at >= now() - interval '30 days')                    AS booked_30d,
        count(*) FILTER (WHERE status = 'rescheduled')                                      AS rescheduled,
        count(*) FILTER (WHERE status = 'cancelled')                                        AS cancelled,
        count(*)                                                                            AS total
    FROM base
)
SELECT
    (SELECT row_to_json(kpi) FROM kpi) AS kpi,
    (SELECT count(*) FROM filtered) AS matched,
    (SELECT coalesce(json_agg(page), '[]') FROM page) AS rows,
    (SELECT coalesce(json_agg(w ORDER BY w.created_at DESC), '[]')
       FROM (SELECT id, call_id, full_name, phone, service, preference, created_at
             FROM waitlist ORDER BY created_at DESC LIMIT 25) w) AS waitlist,
    (SELECT count(*) FROM waitlist) AS waitlist_total
"""


def _like(q: str) -> str:
    q = q.strip()
    if not q:
        return ""
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


@app.get("/api/appointments", dependencies=[Depends(require_auth)])
async def get_appointments(
    view: str = Query("upcoming", pattern="^(upcoming|past|all)$"),
    status: str = Query("all", pattern="^(all|booked|rescheduled|cancelled)$"),
    q: str = Query("", max_length=64),
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0, le=100_000),
    tz: str = Query("UTC", max_length=64),
):
    if not db.enabled():
        raise HTTPException(503, "Database is not configured")
    try:
        ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(400, "Unknown time zone") from None
    row = await (await db.pool()).fetchrow(APPOINTMENTS_SQL, view, status, _like(q), limit, offset, tz)

    def appt(r: dict) -> dict:
        return {
            "id": r["appointment_id"], "call_id": r["call_id"], "service": r["service"],
            "provider": r["provider"], "start_at": r["start_at"], "status": r["status"],
            "confirmation_code": r["confirmation_code"], "booked_at": r["created_at"],
            "updated_at": r["updated_at"], "patient": r["full_name"] or "Unknown",
            "phone": mask_phone(r["phone"]), "new_patient": r["new_patient"],
        }

    def wait(r: dict) -> dict:
        return {"id": r["id"], "call_id": r["call_id"], "patient": r["full_name"],
                "phone": mask_phone(r["phone"]), "service": r["service"],
                "preference": r["preference"], "added_at": r["created_at"]}

    return {
        "as_of": datetime.now(UTC).isoformat(),
        "kpi": json.loads(row["kpi"]),
        "matched": row["matched"],
        "appointments": [appt(r) for r in json.loads(row["rows"])],
        "waitlist": [wait(r) for r in json.loads(row["waitlist"])],
        "waitlist_total": row["waitlist_total"],
    }


def _check_tz(tz: str) -> None:
    try:
        ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(400, "Unknown time zone") from None


# --------------------------------------------------------------------------------------------
# Overview: today's calls sent to staff, and the latest calls (for the "booking confirmed" toast)
# --------------------------------------------------------------------------------------------
# One statement (one Neon round trip). "Today" is the viewer's local day. A call is linked to the
# appointment or waitlist entry made on it by call_id; reschedules and cancellations update the
# original booking's row, so a call that only rescheduled has no linked patient.
OVERVIEW_SQL = """
WITH b AS (SELECT (date_trunc('day', now() AT TIME ZONE $1)) AT TIME ZONE $1 AS day_start),
today AS (
    SELECT count(*) AS calls, count(*) FILTER (WHERE escalated) AS escalated
    FROM calls, b WHERE started_at >= b.day_start
),
recent AS (
    SELECT c.call_id, c.channel, c.status, c.duration_s, c.ended_at, c.outcomes, c.escalated,
           coalesce(a.service, w.service) AS service, coalesce(p.phone, w.phone) AS phone,
           CASE WHEN a.appointment_id IS NULL THEN NULL ELSE (p.external_id IS NULL) END AS new_patient
    FROM calls c
    LEFT JOIN LATERAL (SELECT * FROM appointments x WHERE x.call_id = c.call_id
                       ORDER BY x.created_at DESC LIMIT 1) a ON true
    LEFT JOIN patients p ON p.id = a.patient_id
    LEFT JOIN LATERAL (SELECT * FROM waitlist y WHERE y.call_id = c.call_id
                       ORDER BY y.created_at DESC LIMIT 1) w ON true
    ORDER BY c.ended_at DESC
    LIMIT $2
)
SELECT
    (SELECT row_to_json(today) FROM today) AS today,
    (SELECT coalesce(json_agg(recent ORDER BY recent.ended_at DESC), '[]') FROM recent) AS recent
"""


@app.get("/api/overview", dependencies=[Depends(require_auth)])
async def get_overview(tz: str = Query("UTC", max_length=64), limit: int = Query(20, ge=1, le=50)):
    if not db.enabled():
        raise HTTPException(503, "Database is not configured")
    _check_tz(tz)
    row = await (await db.pool()).fetchrow(OVERVIEW_SQL, tz, limit)
    today = json.loads(row["today"])

    def call(r: dict) -> dict:
        return {
            "call_id": r["call_id"], "channel": r["channel"], "status": r["status"],
            "duration_s": r["duration_s"], "ended_at": r["ended_at"], "outcomes": r["outcomes"],
            "escalated": r["escalated"], "service": r["service"], "new_patient": r["new_patient"],
            "phone": mask_phone(r["phone"]) if r["phone"] else None,
        }

    return {
        "as_of": datetime.now(UTC).isoformat(),
        "today": {"calls": today["calls"], "escalated": today["escalated"]},
        "recent": [call(r) for r in json.loads(row["recent"])],
    }


# --------------------------------------------------------------------------------------------
# Doctors: every provider in the appointments table, with the patients booked with them
# --------------------------------------------------------------------------------------------
_clinic_cache: tuple[float, dict] | None = None


def clinic_config() -> dict:
    """CLINIC in agent.py is a plain literal. Read it with ast instead of importing agent.py, which
    would load the whole voice pipeline into the dashboard. Re-read when the file changes."""
    global _clinic_cache
    path = AGENT_DIR / "agent.py"
    try:
        mtime = path.stat().st_mtime
        if _clinic_cache and _clinic_cache[0] == mtime:
            return _clinic_cache[1]
        for node in ast.parse(path.read_text()).body:
            target = node.target if isinstance(node, ast.AnnAssign) else (
                node.targets[0] if isinstance(node, ast.Assign) and len(node.targets) == 1 else None)
            if isinstance(target, ast.Name) and target.id == "CLINIC" and node.value is not None:
                _clinic_cache = (mtime, ast.literal_eval(node.value))
                return _clinic_cache[1]
    except (OSError, SyntaxError, ValueError):
        logger.exception("could not read CLINIC from agent.py")
    return {}


def specialty_by_doctor() -> dict[str, str]:
    """Doctor name (lower case) -> specialty, from agent.py's CLINIC. Only a label for the cards."""
    return {name.strip().lower(): spec
            for spec, docs in clinic_config().get("specialties", {}).items() for name, _ in docs}


# One statement (one Neon round trip). Doctors are grouped by provider name, trimmed and case-folded.
# Patients' date of birth, external id and full phone number never leave this query.
DOCTORS_SQL = """
WITH base AS (
    SELECT lower(btrim(a.provider)) AS doc_key, btrim(a.provider) AS provider,
           a.appointment_id, a.service, a.start_at, a.status, a.confirmation_code, a.created_at,
           p.id AS patient_id, p.full_name, p.phone, (p.external_id IS NULL) AS new_patient
    FROM appointments a JOIN patients p ON p.id = a.patient_id
    WHERE a.provider IS NOT NULL AND btrim(a.provider) <> ''
),
doc AS (
    SELECT doc_key,
           max(provider) AS name,
           count(DISTINCT patient_id)                                                     AS patients,
           count(*)                                                                       AS appointments,
           count(*) FILTER (WHERE status <> 'cancelled' AND start_at >= now())            AS upcoming,
           count(*) FILTER (WHERE status <> 'cancelled'
                            AND (start_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date) AS today,
           count(*) FILTER (WHERE created_at >= now() - interval '30 days')               AS booked_30d,
           count(*) FILTER (WHERE status = 'cancelled')                                   AS cancelled,
           min(start_at) FILTER (WHERE status <> 'cancelled' AND start_at >= now())      AS next_at,
           json_agg(json_build_object(
               'id', appointment_id, 'patient_id', patient_id, 'patient', full_name, 'phone', phone,
               'new_patient', new_patient, 'service', service, 'start_at', start_at, 'status', status,
               'confirmation_code', confirmation_code, 'booked_at', created_at
           ) ORDER BY start_at DESC) AS rows
    FROM base GROUP BY doc_key
)
SELECT
    (SELECT count(DISTINCT patient_id) FROM base) AS total_patients,
    (SELECT count(*) FROM base) AS total_appointments,
    (SELECT count(*) FROM appointments WHERE provider IS NULL OR btrim(provider) = '') AS without_provider,
    (SELECT coalesce(json_agg(doc ORDER BY doc.patients DESC, doc.name), '[]') FROM doc) AS doctors
"""


@app.get("/api/doctors", dependencies=[Depends(require_auth)])
async def get_doctors(tz: str = Query("UTC", max_length=64)):
    if not db.enabled():
        raise HTTPException(503, "Database is not configured")
    _check_tz(tz)
    row = await (await db.pool()).fetchrow(DOCTORS_SQL, tz)
    specs = specialty_by_doctor()

    def appt(r: dict) -> dict:
        return {"id": r["id"], "patient_id": r["patient_id"], "patient": r["patient"] or "Unknown",
                "phone": mask_phone(r["phone"]), "new_patient": r["new_patient"], "service": r["service"],
                "start_at": r["start_at"], "status": r["status"], "confirmation_code": r["confirmation_code"],
                "booked_at": r["booked_at"]}

    def doctor(d: dict) -> dict:
        return {"name": d["name"], "specialty": specs.get(d["doc_key"]), "patients": d["patients"],
                "appointments": d["appointments"], "upcoming": d["upcoming"], "today": d["today"],
                "booked_30d": d["booked_30d"], "cancelled": d["cancelled"], "next_at": d["next_at"],
                "rows": [appt(r) for r in d["rows"]]}

    return {
        "as_of": datetime.now(UTC).isoformat(),
        "total_patients": row["total_patients"],
        "total_appointments": row["total_appointments"],
        "without_provider": row["without_provider"],
        "doctors": [doctor(d) for d in json.loads(row["doctors"])],
    }


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    return JSONResponse({"error": exc.detail}, status_code=exc.status_code)


# Built frontend (npm run build in frontend/web). In development Vite serves it instead.
if WEB_DIST.exists():
    app.mount("/assets", StaticFiles(directory=WEB_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "Not found")
        file = (WEB_DIST / path).resolve()
        if path and file.is_file() and WEB_DIST in file.parents:
            return FileResponse(file)
        return FileResponse(WEB_DIST / "index.html")
