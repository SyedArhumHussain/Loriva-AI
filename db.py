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
        if external_patient_id:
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


async def mark_rescheduled(appointment_id: str, start_at: datetime, provider: str | None) -> None:
    await (await pool()).execute(
        """UPDATE appointments SET start_at = $2, provider = COALESCE($3, provider),
                  status = 'rescheduled', updated_at = now()
           WHERE appointment_id = $1""",
        appointment_id, start_at, provider,
    )


async def mark_cancelled(appointment_id: str) -> None:
    await (await pool()).execute(
        "UPDATE appointments SET status = 'cancelled', updated_at = now() WHERE appointment_id = $1",
        appointment_id,
    )


async def save_waitlist(*, call_id: str, full_name: str, phone: str | None, service: str, preference: str) -> None:
    await (await pool()).execute(
        """INSERT INTO waitlist (call_id, full_name, phone, service, preference)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (call_id, service) DO NOTHING""",
        call_id, full_name, phone, service, preference,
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
