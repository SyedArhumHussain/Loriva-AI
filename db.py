"""
Neon Postgres persistence for Loriva AI.

- Runtime traffic uses the pooled DATABASE_URL (PgBouncer, transaction mode), so asyncpg's
  prepared-statement cache is disabled (statement_cache_size=0).
- Schema changes run over the direct DATABASE_URL_UNPOOLED:  uv run db.py migrate
- All writes are idempotent (ON CONFLICT) because the LLM may retry a tool call.
- Holds PHI (name, date of birth, phone). Never log row contents.
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from datetime import date, datetime

import asyncpg

logger = logging.getLogger("loriva.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS patients (
    id          BIGSERIAL PRIMARY KEY,
    external_id TEXT UNIQUE,                 -- PMS patient id (existing, verified patients)
    full_name   TEXT,
    dob         DATE,
    phone       TEXT,
    sms_opt_in  BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- New patients have no PMS id yet: de-duplicate them on name + date of birth.
CREATE UNIQUE INDEX IF NOT EXISTS patients_name_dob_new
    ON patients (lower(full_name), dob) WHERE external_id IS NULL;

CREATE TABLE IF NOT EXISTS appointments (
    appointment_id    TEXT PRIMARY KEY,      -- backend appointment id
    patient_id        BIGINT NOT NULL REFERENCES patients(id),
    call_id           TEXT NOT NULL,
    service           TEXT NOT NULL,
    provider          TEXT,
    start_at          TIMESTAMPTZ NOT NULL,
    status            TEXT NOT NULL DEFAULT 'booked',   -- booked | rescheduled | cancelled
    confirmation_code TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS appointments_patient ON appointments (patient_id);

CREATE TABLE IF NOT EXISTS waitlist (
    id         BIGSERIAL PRIMARY KEY,
    call_id    TEXT NOT NULL,
    full_name  TEXT NOT NULL,
    phone      TEXT,
    service    TEXT NOT NULL,
    preference TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (call_id, service)
);

-- Call analytics for the dashboard. Metadata and metrics only: no transcript, no phone number.
CREATE TABLE IF NOT EXISTS calls (
    call_id               TEXT PRIMARY KEY,
    room_name             TEXT,
    channel               TEXT NOT NULL,             -- sip | web
    started_at            TIMESTAMPTZ NOT NULL,
    ended_at              TIMESTAMPTZ NOT NULL,
    duration_s            INTEGER NOT NULL,
    status                TEXT NOT NULL,             -- successful | failed | missed
    end_reason            TEXT,                      -- AgentSession CloseReason, if the session closed first
    error_count           INTEGER NOT NULL DEFAULT 0, -- unrecoverable pipeline errors
    consent_recording     BOOLEAN,
    outcomes              TEXT[] NOT NULL DEFAULT '{}',
    escalated             BOOLEAN NOT NULL DEFAULT FALSE,
    verified              BOOLEAN NOT NULL DEFAULT FALSE,
    user_turns            INTEGER NOT NULL DEFAULT 0,
    agent_turns           INTEGER NOT NULL DEFAULT 0,
    llm_requests          INTEGER NOT NULL DEFAULT 0,
    llm_prompt_tokens     BIGINT NOT NULL DEFAULT 0,
    llm_completion_tokens BIGINT NOT NULL DEFAULT 0,
    llm_cached_tokens     BIGINT NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS calls_started_at ON calls (started_at);
CREATE INDEX IF NOT EXISTS calls_ended_at ON calls (ended_at DESC);

-- One row per agent response (keyed by the SDK's speech_id). Latencies in milliseconds.
CREATE TABLE IF NOT EXISTS call_turns (
    call_id           TEXT NOT NULL REFERENCES calls(call_id) ON DELETE CASCADE,
    speech_id         TEXT NOT NULL,
    at                TIMESTAMPTZ NOT NULL,
    eou_delay_ms      REAL,   -- end of user speech -> turn committed
    stt_ms            REAL,   -- end of user speech -> final transcript
    llm_ttft_ms       REAL,   -- LLM request -> first token
    tts_ttfb_ms       REAL,   -- TTS request -> first audio byte
    e2e_ms            REAL,   -- eou_delay + llm_ttft + tts_ttfb (LiveKit's definition)
    prompt_tokens     INTEGER,
    completion_tokens INTEGER,
    PRIMARY KEY (call_id, speech_id)
);
CREATE INDEX IF NOT EXISTS call_turns_at ON call_turns (at);
"""

_pool: asyncpg.Pool | None = None
_pool_lock = asyncio.Lock()


def enabled() -> bool:
    return bool(os.getenv("DATABASE_URL"))


async def pool() -> asyncpg.Pool:
    """Lazily create one pool per worker process, inside the running event loop."""
    global _pool
    if _pool is None:
        async with _pool_lock:
            if _pool is None:
                _pool = await asyncpg.create_pool(
                    os.environ["DATABASE_URL"],
                    min_size=0,               # Neon scales to zero; don't pin idle connections
                    max_size=5,
                    statement_cache_size=0,   # required behind PgBouncer transaction pooling
                    command_timeout=5,
                )
    return _pool


async def close() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


async def save_booking(
    *,
    appointment_id: str,
    call_id: str,
    service: str,
    provider: str | None,
    start_at: datetime,
    confirmation_code: str | None,
    external_patient_id: str | None,
    full_name: str | None,
    dob: date | None,
    phone: str | None,
    sms_opt_in: bool,
) -> int:
    """Upsert the patient and record the confirmed appointment. Returns patients.id."""
    p = await pool()
    async with p.acquire() as conn, conn.transaction():
        if (neon_id := neon_patient_id(external_patient_id)) is not None:
            # Verified against Neon itself (mock backend): reuse that row.
            patient_id = await conn.fetchval(
                """UPDATE patients SET phone = COALESCE($2, phone), sms_opt_in = $3, updated_at = now()
                   WHERE id = $1 RETURNING id""",
                neon_id, phone, sms_opt_in,
            )
            if patient_id is None:
                raise LookupError("verified patient row no longer exists")
        elif external_patient_id:
            patient_id = await conn.fetchval(
                """INSERT INTO patients (external_id, full_name, dob, phone, sms_opt_in)
                   VALUES ($1, $2, $3, $4, $5)
                   ON CONFLICT (external_id) DO UPDATE SET
                       full_name  = COALESCE(EXCLUDED.full_name, patients.full_name),
                       dob        = COALESCE(EXCLUDED.dob, patients.dob),
                       phone      = COALESCE(EXCLUDED.phone, patients.phone),
                       sms_opt_in = EXCLUDED.sms_opt_in,
                       updated_at = now()
                   RETURNING id""",
                external_patient_id, full_name, dob, phone, sms_opt_in,
            )
        else:
            patient_id = await conn.fetchval(
                """INSERT INTO patients (full_name, dob, phone, sms_opt_in)
                   VALUES ($1, $2, $3, $4)
                   ON CONFLICT (lower(full_name), dob) WHERE external_id IS NULL DO UPDATE SET
                       phone      = COALESCE(EXCLUDED.phone, patients.phone),
                       sms_opt_in = EXCLUDED.sms_opt_in,
                       updated_at = now()
                   RETURNING id""",
                full_name, dob, phone, sms_opt_in,
            )
        await conn.execute(
            """INSERT INTO appointments
                   (appointment_id, patient_id, call_id, service, provider, start_at, confirmation_code)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               ON CONFLICT (appointment_id) DO NOTHING""",
            appointment_id, patient_id, call_id, service, provider, start_at, confirmation_code,
        )
    return patient_id


async def mark_rescheduled(appointment_id: str, start_at: datetime, provider: str | None) -> bool:
    """Returns True if an active appointment was moved. A cancelled one is never revived."""
    moved = await (await pool()).fetchval(
        """UPDATE appointments SET start_at = $2, provider = COALESCE($3, provider),
                  status = 'rescheduled', updated_at = now()
           WHERE appointment_id = $1 AND status = ANY($4::text[])
           RETURNING appointment_id""",
        appointment_id, start_at, provider, list(ACTIVE_STATUSES),
    )
    return moved is not None


async def mark_cancelled(appointment_id: str) -> bool:
    """Returns True if the appointment exists and is now cancelled (also on a retry)."""
    status = await (await pool()).fetchval(
        """UPDATE appointments SET status = 'cancelled',
                  updated_at = CASE WHEN status = 'cancelled' THEN updated_at ELSE now() END
           WHERE appointment_id = $1
           RETURNING status""",
        appointment_id,
    )
    return status == "cancelled"


# ---------------------------------------------------------------------------
# Reads used by the mock backend (no LORIVA_API_URL): Neon is then the only record
# of a caller's bookings, so verify / list / cancel / reschedule work against it.
# Patient ids handed to agent.py carry NEON_PATIENT_PREFIX so save_booking can tell
# a Neon row id apart from a clinic-system (PMS) id.
# ---------------------------------------------------------------------------
NEON_PATIENT_PREFIX = "neon:"
ACTIVE_STATUSES = ("booked", "rescheduled")


async def find_patient(full_name: str, dob: date) -> tuple[str, str] | None:
    """Match name (case and spacing ignored) + date of birth. Returns (patient ref, stored full name)."""
    row = await (await pool()).fetchrow(
        """SELECT id, full_name FROM patients
           WHERE lower(regexp_replace(btrim(full_name), '\\s+', ' ', 'g'))
                 = lower(regexp_replace(btrim($1), '\\s+', ' ', 'g'))
             AND dob = $2
           ORDER BY updated_at DESC
           LIMIT 1""",
        full_name, dob,
    )
    return (f"{NEON_PATIENT_PREFIX}{row['id']}", row["full_name"]) if row else None


def neon_patient_id(ref: str | None) -> int | None:
    if ref and ref.startswith(NEON_PATIENT_PREFIX):
        return int(ref.removeprefix(NEON_PATIENT_PREFIX))
    return None


async def upcoming_appointments(patient_ref: str, limit: int = 5) -> list[asyncpg.Record]:
    pid = neon_patient_id(patient_ref)
    if pid is None:
        return []
    return await (await pool()).fetch(
        """SELECT appointment_id, service, provider, start_at FROM appointments
           WHERE patient_id = $1 AND status = ANY($2::text[]) AND start_at >= now()
           ORDER BY start_at
           LIMIT $3""",
        pid, list(ACTIVE_STATUSES), limit,
    )


async def save_waitlist(*, call_id: str, full_name: str, phone: str | None, service: str, preference: str) -> None:
    await (await pool()).execute(
        """INSERT INTO waitlist (call_id, full_name, phone, service, preference)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (call_id, service) DO NOTHING""",
        call_id, full_name, phone, service, preference,
    )


async def save_call(call: dict, turns: list[dict]) -> None:
    """Record one finished call and its per-turn metrics. Idempotent on call_id."""
    p = await pool()
    async with p.acquire() as conn, conn.transaction():
        await conn.execute(
            """INSERT INTO calls (call_id, room_name, channel, started_at, ended_at, duration_s, status,
                   end_reason, error_count, consent_recording, outcomes, escalated, verified,
                   user_turns, agent_turns, llm_requests, llm_prompt_tokens, llm_completion_tokens,
                   llm_cached_tokens)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
               ON CONFLICT (call_id) DO NOTHING""",
            call["call_id"], call["room_name"], call["channel"], call["started_at"], call["ended_at"],
            call["duration_s"], call["status"], call["end_reason"], call["error_count"],
            call["consent_recording"], call["outcomes"], call["escalated"], call["verified"],
            call["user_turns"], call["agent_turns"], call["llm_requests"], call["llm_prompt_tokens"],
            call["llm_completion_tokens"], call["llm_cached_tokens"],
        )
        if turns:
            await conn.executemany(
                """INSERT INTO call_turns (call_id, speech_id, at, eou_delay_ms, stt_ms, llm_ttft_ms,
                       tts_ttfb_ms, e2e_ms, prompt_tokens, completion_tokens)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                   ON CONFLICT (call_id, speech_id) DO NOTHING""",
                [(call["call_id"], t["speech_id"], t["at"], t.get("eou_delay_ms"), t.get("stt_ms"),
                  t.get("llm_ttft_ms"), t.get("tts_ttfb_ms"), t.get("e2e_ms"), t.get("prompt_tokens"),
                  t.get("completion_tokens")) for t in turns],
            )


async def migrate() -> None:
    """Apply SCHEMA over the direct (unpooled) connection."""
    url = os.getenv("DATABASE_URL_UNPOOLED") or os.environ["DATABASE_URL"].replace("-pooler", "")
    conn = await asyncpg.connect(url)
    try:
        await conn.execute(SCHEMA)
    finally:
        await conn.close()
    print("schema applied")


if __name__ == "__main__":
    from dotenv import load_dotenv

    load_dotenv(".env.local")
    load_dotenv()
    if sys.argv[1:] == ["migrate"]:
        asyncio.run(migrate())
    else:
        sys.exit("usage: uv run db.py migrate")
