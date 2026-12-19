# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Loriva AI: a LiveKit Agents phone receptionist ("Ava") for a dental clinic, written in Python with `livekit-agents~=1.9` (1.9.0 locked). It handles recording consent, clinic questions, scheduling (book, reschedule, cancel, waitlist), insurance questions, and escalation to staff. The staff dashboard that reads the data the agent writes is a separate app in `../frontend/`. Dependencies are managed with `uv` on Python 3.12.

## Commands

```bash
uv sync                                          # install deps from uv.lock
uv run python -m livekit.agents download-files   # one-time: fetch Silero VAD / turn-detector / noise-cancellation models
uv run agent.py console                          # talk to the agent in the terminal (local mic/speaker)
uv run agent.py dev                              # connect to LiveKit Cloud with hot reload
uv run agent.py start                            # production mode (what the Docker image runs)
uv run db.py migrate                             # apply db.SCHEMA (idempotent)
docker build -t voice-agent .
```

There is no unit test suite, Python linter config, or CI (the dashboard frontend has `npm run lint` (oxlint), and its `npm run build` type-checks with `tsc -b`). The only scenarios are in `evals/latency.yaml`, run as an audio simulation against the deployed agent: `lk agent simulate audio --agent-name "" --scenarios evals/latency.yaml -y` (it never books, so it creates no patient or appointment rows; an agent version with the analytics code still writes `calls` / `call_turns` rows). If you add tests, `tests/`, `test/`, `eval/` and `evals/` are already excluded from the Docker image by `.dockerignore`. `uvx ruff check .` works ad hoc; it reports two existing fixable issues in `agent.py` (import order, `asyncio.TimeoutError`).

### Driving the agent with `lk agent debugger`

`lk` decides the project is Node whenever `package.json` is present, **even if you pass `agent.py`**, and fails with "@livekit/agents not found". Move `package.json` and `package-lock.json` aside for `start` only (the running session doesn't need them gone), then restore them. Blank the database and storage variables so test bookings aren't written to the real Neon database:

```bash
mv package.json package-lock.json /tmp/ \
  && DATABASE_URL= DATABASE_URL_UNPOOLED= AWS_ENDPOINT_URL_S3= lk agent debugger start agent.py   # add --audio for STT/TTS
mv /tmp/package.json /tmp/package-lock.json .
lk agent debugger say --metrics --logs "Hi, I'd like to book a cleaning."
lk agent debugger stop
```

Text mode skips STT/TTS and has no caller ID, so it exercises the no-caller-ID path. Agent logs go to `/tmp/lk-simulate-*.log`.

**Local latency numbers are unreliable from the owner's network** (measured 2026-12-02: 5–7.5 % packet loss, upload dipping to 0.6 Mbps, ~300 ms to Deepgram). Upload stalls show up as large `transcription_delay` in `EOU metrics` (6–21 s) with no STT error, so the fallback never triggers. Separate that from LLM `ttft` before blaming a model, and measure real latency on the Cloud deployment (`ttfa_s` in `lk agent logs`).

### Environment

`agent.py` loads `.env.local` first, then `.env`. Neither overrides an existing variable, so `.env.local` wins. It needs `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`, plus `DEEPGRAM_API_KEY`, `CARTESIA_API_KEY` and `OPENAI_API_KEY`: those plugins raise at construction when the key is missing, so every call fails before any fallback can help. Optional variables that switch features on:

- `LORIVA_API_URL` / `LORIVA_API_KEY`: the clinic backend (PMS/EHR gateway). **If `LORIVA_API_URL` is unset, every backend call goes to `_mock_backend()` in `agent.py`**, so local runs use the mock by default. When `DATABASE_URL` is also set, the mock's verify / list / cancel / reschedule go to Neon through `_neon_backend()`: verification matches `patients` on name (case and spacing ignored) + DOB, the verified patient id is `neon:<patients.id>` (`save_booking` reuses that row), listing returns that patient's future `booked`/`rescheduled` rows, and cancel/reschedule answer `confirmed` only if the row was actually updated. Availability and booking stay fake, and the Neon reschedule parses the new time out of the mock slot id (`S-YYYY-MM-DD-HH:MM`), so keep that format. Without `DATABASE_URL` the mock returns the old fixed data (`P-1001`, `A-77F2`).
- `STAFF_TRANSFER_NUMBER`: turns on live SIP transfer in `transfer_to_staff`. If it is missing, the clinic is closed (`is_open_now()`), the call isn't SIP, or the transfer fails, the tool creates a callback ticket instead.
- `DATABASE_URL` (pooled) / `DATABASE_URL_UNPOOLED` (direct): Neon Postgres, written by `neon deploy` / `neon env pull`. If `DATABASE_URL` is unset, `db.enabled()` is false and nothing is persisted.
- `ZAPIER_SMS_WEBHOOK_URL` (+ `ZAPIER_SMS_SHARED_SECRET`): appointment text confirmations, in `notify.py`. After a confirmed booking with `sms_confirmation_ok`, `SchedulingAgent._queue_confirmation_text()` normalizes the number to E.164 and POSTs one JSON event (`to`, `message`, `doctor`, `appointment_start`, `confirmation_code`, `event_id`, `auth`) to the Zapier Catch Hook, off the voice path, with 3 tries on network/429/5xx. The Zap filters on `auth` and sends `message` to `to`. In-flight texts are awaited in `on_shutdown` (`notify.drain`). Texts are skipped while the backend is the mock unless `SMS_ALLOW_MOCK_BACKEND=true`; when neither the mock nor Zapier would send one, scheduling doesn't ask for text consent. Numbers given without a country code use `SMS_DEFAULT_COUNTRY_CODE` (default `1`). Logs mask the number (`***1234`).
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`: Neon Object Storage. Recordings go to the `recordings` bucket. The `RECORDING_S3_BUCKET/ENDPOINT/REGION/ACCESS_KEY/SECRET` variables override this with any other S3 bucket.

### Neon (Postgres + Object Storage)

`neon.ts` declares the Neon services: a private `recordings` bucket, and a 7-day TTL on new non-default branches. `.neon` links this directory to project `small-lake-01803017`, branch `production`. `package.json` and `node_modules` exist only for the Neon CLI. They are not part of the agent and are excluded from the Docker image.

```bash
neon deploy              # apply neon.ts and pull env vars into .env
```

`db.py` holds the schema (`patients`, `appointments`, `waitlist`, plus `calls` / `call_turns` for dashboard analytics) and an `asyncpg` pool created lazily in each worker process:

- The pool uses `statement_cache_size=0` because `DATABASE_URL` goes through PgBouncer in transaction mode.
- `migrate` uses the direct URL. If `DATABASE_URL_UNPOOLED` is unset, it removes `-pooler` from `DATABASE_URL` to get it.
- All writes use `ON CONFLICT` so a retried tool call doesn't create duplicate rows.
- `agent.py` writes bookings, changes and waitlist rows only after the backend confirms, through `bg(quiet(...))`, so a database failure is logged and never breaks the call. The exception is `_neon_backend()` (mock backend + `DATABASE_URL`), which awaits `db.*` on the voice path; a failure there becomes a `ToolError`.
- `db.close()` exists, but `agent.py` never calls it, so the pool is not closed when a worker shuts down. If you add shutdown handling, register it on the worker, not in the per-call `on_shutdown`: the pool is shared by every call in the process.

### Dashboard (`../frontend/`)

The staff dashboard lives outside this folder, in `../frontend/` (see its `CLAUDE.md`). It imports this folder's `db.py`, reads this folder's `.env.local` / `.env`, and installs its Python packages from the `dashboard` group in `pyproject.toml`, so changing the schema, `db.pool()` or those variables affects it too. `agent.py` writes the `calls` / `call_turns` rows it reads.

To test against a real room without touching production dispatch, the local agent needs an agent name so it can be dispatched explicitly. Nothing reads `LIVEKIT_AGENT_NAME` today: `@server.rtc_session()` in `agent.py` takes no `agent_name`, so you would have to add one first (for example from an env var that defaults to unset, so production keeps automatic dispatch). Production has no agent name, so it also joins any room you create (it wakes from scale-to-zero ~25 s later and greets again). `lk agent debugger stop` kills the worker without running shutdown callbacks, so it never writes a `calls` row.

### Deploying to LiveKit Cloud

`livekit.toml` already links this directory to an existing Cloud agent, so use `deploy`, not `create`. LiveKit Cloud builds the image remotely from the `Dockerfile`. **`lk agent deploy` fails with "package @livekit/agents not found"** because it sees the Neon CLI's `package.json` and assumes a Node project. Move `package.json` and `package-lock.json` aside while deploying, then restore them.

As of 2026-12-20 production still runs `LMiLZnQpamvG` (deployed 2026-12-02 ~22:05 UTC), which **predates** the Zapier texts, the Neon-backed mock (`_neon_backend()`) and the dashboard call analytics. It has: Gemma primary, calendar, shared `verify_patient`, multimodal `TurnDetector`, consent endpointing cap. The only other version still listed is `kuGo5zeyzxNs` (detector without the cap). Check `lk agent versions` before assuming production matches the code. It scales to zero when idle ("Sleeping"), so `lk agent logs` fails until a call wakes it.

As of 2026-12-20, Cloud secrets hold the three provider keys, `DATABASE_URL` / `DATABASE_URL_UNPOOLED` and the `AWS_*` storage variables, but **not** `LORIVA_API_URL`, `STAFF_TRANSFER_NUMBER` or any `ZAPIER_SMS_*`. Production calls therefore use the mock backend (fake bookings that are still written to Neon), never live-transfer and never text. Check with `lk agent secrets`.

```bash
export LIVEKIT_LEGACY_AUTH=1   # required here, see below
lk agent deploy | lk agent status | lk agent logs | lk agent rollback
lk agent update-secrets      # push Neon / backend env vars; the image never contains .env
```

**`lk` 3.x uses the signed-in user by default, not an API key.** The default user on this machine belongs to a different LiveKit account, so a plain `lk agent …` fails with "livekit.toml … names a project that isn't one of …'s". Pass `--legacy-auth` (or set `LIVEKIT_LEGACY_AUTH=1`, as above) to use the `loriva-ai` API key saved in `~/.livekit/cli-config.yaml`; `livekit.toml` then selects the project. Don't fix it by changing the default user or project: other projects use them. `lk agent debugger` is separate and takes its key from `.env`. A `401 Unauthorized` with `--legacy-auth` probably means the saved key was revoked; re-adding it or running `lk cloud auth` needs the owner's interactive terminal.

## Architecture

The agent is `agent.py`, in numbered sections (1 clinic config … 11 server/session), plus `db.py` (Neon) and `notify.py` (SMS webhook). `src/voice_agent/` and the `voice-agent` script in `pyproject.toml` are leftover `uv init` scaffolding. Keep `src/voice_agent/` unless you also remove the build settings from `pyproject.toml`: the package build fails without it.

**Call flow (agent handoffs):** `ReceptionAgent.on_enter` awaits the `RecordingConsent` `AgentTask[bool]`. It then logs a consent audit event and starts egress recording only if the caller agreed. If the caller's last message is four words or fewer (treated as only the consent answer), it speaks a fixed line with `session.say()`, which saves an LLM round trip; otherwise `generate_reply` picks up the request they already made. The `to_scheduling` / `to_insurance` / `to_reception` tools hand off by returning a new `Agent`. All agents subclass `LorivaAgent`, which provides:

- the shared `transfer_to_staff` and `end_call` tools;
- `carry_ctx()`, which passes the last 16 chat items without instructions;
- `continue_turn()`: specialists call it in `on_enter`, so handoffs are silent and the next agent answers right away. Known gap: when a caller asks a mixed question, reception sometimes answers part of it before handing off, and the specialist repeats that part, because the spoken text isn't in the carried context yet.

When reception is re-entered, `consent_recording is not None` skips the consent step.

**Prompts:** each agent's instructions are `build_instructions(ROLE)`: `PERSONA` (speaking style, truth, safety, privacy and escalation rules), then a role block, then `clinic_facts()`, then `today_line()`. The static text comes first for provider prompt caching, and the dynamic part comes last: the open/closed line plus a 15-day `CALENDAR` of ISO dates with weekday and CLOSED markers, in clinic time (America/New_York, not the developer's local time). The calendar exists because Gemma booked "Friday" as a Saturday when left to work dates out itself; keep it. `check_availability` also refuses days with no `CLINIC["hours"]`. `CLINIC` is sample data and the only facts Ava may state. The TODO is to load it per clinic by dialed number. `SchedulingAgent.__init__` swaps `SCHEDULING_PHONE_STEP` for `SCHEDULING_NO_CALLER_ID_STEP` when the room has no SIP caller (web, console), because `book_appointment` raises `ToolError` without a phone number. It swaps `SCHEDULING_SMS_STEP` for `SCHEDULING_NO_SMS_STEP` in the same way when nobody would send a text. These are `str.replace` calls on the role text, so a step reworded outside its constant silently stops being swapped.

**State is owned by code, not the LLM.** `CallData` is the session `userdata` and survives handoffs:

- The LLM only sees short refs (`slot_1`, `appt_1`). Real backend IDs live in `offered_slots` / `appointments`.
- `verified` / `verify_attempts` gate existing-patient booking, listing, rescheduling, cancelling and benefits requests. Verification is capped at 2 attempts. `LorivaAgent._verify()` holds the logic; `SchedulingAgent` and `InsuranceAgent` each expose a thin `verify_patient` tool (reception has none). An already-verified caller doesn't use up an attempt.
- Tools raise `ToolError` when called out of order, and the message tells the LLM how to recover. Raise `ToolError` rather than returning error strings.
- `idempotency` keeps one key per slot or appointment action, sent as `Idempotency-Key`, so a retry can't double-book.
- `escalated` prevents a second transfer.
- `away_count` drives silence handling with `user_away_timeout=12`. The first silence gets a check-in; the second gets a goodbye and `hang_up()`, which deletes the room. Known gap: during an STT outage the caller looks silent, so the agent can hang up on someone who is talking.

**Backend:** `LorivaAPI.call()` has a 2 s timeout (callers pass 4 s for booking and rescheduling). It maps timeouts, client errors, 409, 4xx and 5xx to `ToolError`, and logs `tool_latency`. Calls that aren't critical (handoff records, consent audit, recording, call summary on shutdown) are fire-and-forget through `bg()`. `bg()` keeps task references so they aren't garbage-collected. Wrap them in `quiet()` so failures are only logged.

**Worker and pipeline:** an `AgentServer` with `setup_fnc = prewarm`, where Silero VAD is loaded once per process, and `@server.rtc_session()` on `entrypoint`. No `agent_name` is set, so dispatch is automatic: the agent joins every room. SIP dispatch rules would need explicit dispatch with a name.

Each stage is a `FallbackAdapter` (logs `fallback_activation`). STT and TTS call the provider directly first with our own keys (`DEEPGRAM_API_KEY`, `CARTESIA_API_KEY`). The LLM is the other way round: the primary is on LiveKit Inference and direct OpenAI (`OPENAI_API_KEY`) is the backup, because the project's Inference credits have run out before (HTTP 429 `MaxGatewayCredits`):

- LLM: Inference `google/gemma-4-31b-it` → `openai.LLM("gpt-4.1-mini")`. The owner chose Gemma as primary (2026-12-03, after briefly switching back to OpenAI); it measured 0.3–0.9 s to first token against 1.1–2.3 s for gpt-4.1-mini. Don't add Inference `openai/gpt-4.1-mini` back: it retires 2027-01-14.
- STT: `deepgram.STT("nova-3", en)` → Inference `assemblyai/universal-streaming:en` → `deepgram/nova-3`, with `attempt_timeout=3.0` (the 10 s default left callers unheard for ~90 s during an outage).
- TTS: `cartesia.TTS("sonic-3", voice=<id>)` → Inference with the same voice → `inworld/inworld-tts-2-flash` voice `Ashley` (a fallback never inherits the primary's voice).

Check model IDs against the LiveKit model catalog before changing them; retired IDs fail silently into the next fallback.

**Turn handling** is `TurnHandlingOptions(turn_detection=inference.TurnDetector(), preemptive_generation=...)`, plus BVC noise cancellation (`BVCTelephony()` is noted as the option for pure SIP).

- `TurnDetector` is the multimodal (audio) end-of-turn model: the full `v1` on LiveKit Cloud and in `dev` mode, the local `v1-mini` under `console` / `lk agent debugger` and as a fallback. It sets endpointing to 0.3–2.5 s, and interruptions default to adaptive on Cloud.
- It waits the full `max_delay` on one- or two-word answers, so `RecordingConsent` overrides endpointing to 0.3–1.0 s (Cloud simulation: consent answers 2.5 s → 0.6–1.0 s; other turns 0.58 s). Short answers elsewhere ("existing patient") can still take 2.5 s. A lower session `max_delay` would fix that, but it risks cutting callers off mid phone number or date of birth.
- It replaced the deprecated text `MultilingualModel`, which held one turn of a 2026-12-02 dashboard session for 4.7 s. In that session STT (0.1–0.6 s), LLM (0.35–1.9 s) and TTS (0.12–0.36 s) were fine. `pyproject.toml` still installs the `turn-detector` extra, so `download-files` still bakes the old model into the image although `agent.py` no longer imports it.

As of 2026-12-09 the direct Cartesia key returns HTTP 402 (payment required), so every call falls back to Inference `cartesia/sonic-3` with the same voice.

Metrics still use the deprecated `metrics_collected` event and `UsageCollector` (move to `session_usage_updated` / `ChatMessage.metrics` before v2.0), and log `ttfa_s` (flagged `SLOW` above 1 s) and a `usage_summary` on shutdown.

When a session feels slow, read the dashboard's latency breakdown per turn (end-to-end, end-of-turn, transcription, LLM TTFT, TTS TTFB) or run `evals/latency.yaml` as an audio simulation against the deployment (see the file header) before changing models. `lk agent simulate export <run>` returns the per-turn metrics as JSON.

## Notes

- **PHI:** logs and the `/calls/summary` POST carry metadata only, never transcripts. Prompts forbid reading back a full date of birth or insurance ID, and failed verification must not reveal whether a record exists. Keep these rules when you change logging, prompts or tools.
- LiveKit Agents changes quickly. Check current docs (the LiveKit docs MCP or the `reading-livekit-docs` skill) before writing SDK code instead of relying on memory.
- The Docker image never installs the `voice_agent` package (`uv sync --no-install-project`, `uv run --no-sync`). Installing it would fail because `.dockerignore` excludes the `README.md` that `pyproject.toml` references. Keep `--no-sync` on any `uv run` in the Dockerfile.
- The Dockerfile downloads model files before `COPY . .` so that layer stays cached. Keep that order. Keep `HF_HOME=/app/.cache/huggingface`: with the default `/root/.cache`, downloaded models don't reach the production stage. That's how the old text turn detector failed with `Could not find file "model_q8.onnx"`.
