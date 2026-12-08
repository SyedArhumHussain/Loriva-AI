# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Loriva AI: a LiveKit Agents (Python, `livekit-agents~=1.3`) phone receptionist for a dental/medical clinic ("Ava"). It handles recording consent, clinic questions, scheduling (book / reschedule / cancel / waitlist), insurance questions, and escalation to staff. Dependencies are managed with `uv` (Python 3.12).

## Commands

```bash
uv sync                                          # install deps from uv.lock
uv run python -m livekit.agents download-files   # one-time: fetch Silero VAD / turn-detector / noise-cancellation models
uv run agent.py console                          # talk to the agent in the terminal (local mic/speaker)
uv run agent.py dev                              # connect to LiveKit Cloud with hot reload
uv run agent.py start                            # production mode (what the Docker image runs)
docker build -t voice-agent .
```

There is no test suite, linter config, or CI yet.

### Environment

`agent.py` loads `.env.local` first, then `.env` (`python-dotenv`, no override, so `.env.local` wins on conflicts). Together they need `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`. Optional variables that switch features on:

- `LORIVA_API_URL` / `LORIVA_API_KEY`: the clinic backend (PMS/EHR gateway). **If `LORIVA_API_URL` is unset, every backend call goes to `_mock_backend()`** in `agent.py`. Local runs use the mock by default.
- `STAFF_TRANSFER_NUMBER`: enables live SIP transfer in `transfer_to_staff`. Without it, or when the clinic is closed, or on a non-SIP (web) call, the tool creates a callback ticket instead.
- `DATABASE_URL` (pooled) / `DATABASE_URL_UNPOOLED` (direct): Neon Postgres. Written into `.env` by `neon deploy` / `neon env pull`. If `DATABASE_URL` is unset, nothing is persisted.
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`: Neon Object Storage, also written by `neon deploy`. Recordings go to the `recordings` bucket. `RECORDING_S3_*` (plus `RECORDING_S3_ENDPOINT`) override this with any other S3 bucket. Recording only starts after the caller consents.

### Neon (Postgres + Object Storage)

`neon.ts` declares the Neon services (it's linked to project `small-lake-01803017`, branch `production`). `package.json` / `node_modules` exist only for the Neon CLI and aren't part of the agent.

```bash
neon deploy              # apply neon.ts (buckets) and pull env vars into .env
uv run db.py migrate     # apply db.SCHEMA over the direct (unpooled) URL; idempotent
```

If `DATABASE_URL_UNPOOLED` is unset, `migrate` derives the direct URL by stripping `-pooler` from `DATABASE_URL`.

`db.py` holds the schema (`patients`, `appointments`, `waitlist`) and an `asyncpg` pool. The pool is created lazily per worker process. It uses `statement_cache_size=0` because `DATABASE_URL` goes through PgBouncer in transaction mode. Writes use `ON CONFLICT` so a retried tool call doesn't duplicate rows. `agent.py` calls `db.*` only after the backend confirms a booking, reschedule, cancel or waitlist entry. The calls run through `bg(quiet(...))`, so a database failure is only logged and never blocks or breaks the call.

### Deploying to LiveKit Cloud

The agent is already created on LiveKit Cloud (project `loriva-ai`). `livekit.toml` links this directory to that agent, so use `deploy` from now on, not `create`. LiveKit Cloud builds the image remotely from the `Dockerfile`.

```bash
lk agent deploy      # build + roll out a new version
lk agent status
lk agent logs        # tail production logs
lk agent rollback
```

The `lk` CLI authenticates with the API key stored for the project in `~/.livekit/cli-config.yaml`, not the one in `.env`. A `401 Unauthorized` from `lk agent …` usually means that stored key was revoked. Re-add the project (`lk project add … --default`) or run `lk cloud auth`.

## Architecture

All code is in the single file `agent.py`, split into numbered sections. `src/voice_agent/__init__.py` and the `voice-agent` script in `pyproject.toml` are leftover `uv init` scaffolding.

**Call flow (agent handoffs):**
`ReceptionAgent.on_enter` first awaits the `RecordingConsent` `AgentTask[bool]`. After consent it triages and hands off to `SchedulingAgent` or `InsuranceAgent` via `to_*` tools, which return a new `Agent`. Specialists can hand back with `to_reception` / `to_*`. All three agents subclass `LorivaAgent`, which provides the shared `transfer_to_staff` and `end_call` tools plus `carry_ctx()`. Handoffs pass along only the last 16 chat items. `ReceptionAgent.on_enter` checks `consent_recording is not None` so that returning to reception doesn't ask for consent again.

**Prompts:** each agent's instructions come from `build_instructions(ROLE)` = shared `PERSONA` + a role block + `clinic_facts()` + `today_line()`. The static text comes first so provider prompt caching applies, and the dynamic date line comes last. `CLINIC` is sample config. The prompt says the agent may only state facts from it (prices, hours, insurance list, policies). The TODO is to load it per clinic by dialed number.

**State:** `CallData` is the session `userdata` and survives handoffs. Code, not the LLM, owns the safety-critical state:
- `check_availability` refuses to run until the caller has named a day (`_caller_named_a_day`), because the LLM sometimes assumed "today". If Ava already asked, it returns `None`, so no follow-up reply is generated and the question isn't repeated. `today_line()` lists the next 8 dates with their weekday and hours, so the LLM never works out weekdays itself.
- The LLM only ever sees short refs (`slot_1`, `appt_1`). The real backend IDs live in `offered_slots` / `appointments`.
- `verified` / `verify_attempts` gate booking for existing patients, listing, rescheduling, cancelling and benefits requests. Tools raise `ToolError` if they are called out of order. Verification is capped at 2 attempts.
- `idempotency` keeps one idempotency key per slot or appointment so a retried booking can't double-book.
- `escalated` stops a second transfer.

**Backend:** `LorivaAPI.call()` has a hard 2 s timeout (4 s for writes). It turns timeouts, HTTP 409 and 4xx/5xx responses into `ToolError` messages that tell the LLM how to recover. Tools should raise `ToolError` rather than return error strings. Non-critical calls (handoff records, consent audit, recording, call summary) run fire-and-forget through `bg(quiet(...))`. `bg` keeps a reference to each task so it isn't garbage-collected.

**Worker:** uses the newer `AgentServer` API. `server.setup_fnc = prewarm` and `@server.rtc_session()` registers `entrypoint`. No `agent_name` is set, so dispatch is automatic: the agent joins every new room in the project. Explicit dispatch (for SIP dispatch rules) would need a name.

**Pipeline (in `entrypoint`):** STT → LLM → TTS. The primary models call the providers directly with our own keys (`OPENAI_API_KEY`, `DEEPGRAM_API_KEY`, `CARTESIA_API_KEY` in `.env`; plugins `livekit-agents[openai,deepgram,cartesia]`). LiveKit Inference (`inference.*`) is only used for fallbacks, because the project's Inference credits can run out (a 429 `MaxGatewayCredits` error). Each stage is wrapped in a `FallbackAdapter`:
- LLM: `openai.LLM("gpt-6-luna", reasoning_effort="none")` → `gpt-5.4-mini`. Chosen by a benchmark on 2026-11-28 that ran Ava's real prompts and tools through the SDK text test harness. gpt-6-luna was the most accurate and fastest; gpt-4.1-mini (19/24, p90 1.9 s) and gpt-5.6-luna (17/24) were rejected. Re-benchmark before you change models.
- STT: `deepgram.STT("nova-3", en)` → `assemblyai-stt-3-7-realtime-agent` via Inference. `STT_KEYTERMS` (built from `CLINIC`) goes through `stt_context_options`. `forward_chat_context=False`, because Deepgram has no chat-context input.
- TTS: `cartesia.TTS("sonic-3", voice=<same voice id>)` → `inworld/inworld-tts-1` via Inference.

Turn-taking: Silero VAD (prewarmed once per worker in `prewarm`) plus the multimodal `inference.TurnDetector()`, with fixed endpointing between 0.5 s and 2.0 s, and preemptive LLM only (no preemptive TTS). Don't lower `min_delay` below 0.5 s with Deepgram: at 0.3 s (dynamic) one sentence was split into several turns, so Ava answered half-sentences and repeated herself (the SDK logs "transcript arrives after turn has been committed"). The DEBUG line "flush audio emitter due to slow audio generation" is normal buffering (about 3 per turn), not a fault. All of this goes through `turn_handling=TurnHandlingOptions(...)`; the top-level `turn_detection` / `preemptive_generation` args and the text `MultilingualModel` are deprecated. BVC noise cancellation. Latency target: 1.2–1.5 s end to end (`turn_latency e2e_s`). `user_away_timeout=12` drives the silence handling: the first silence triggers a check-in, the second says goodbye and hangs up. `hang_up()` deletes the room.

**Latency (target < 1 s to first audio):** fixed compliance lines use `session.say()` (no LLM call). Handoffs are silent: the next agent's `on_enter` calls `continue_turn()`. A `conversation_item_added` handler logs `turn_latency e2e_s=… llm_ttft_s=… tts_ttfb_s=…` from `ChatMessage.metrics` (flagged `SLOW` above 1 s) and `user_turn eou_delay_s=…`. Per-model usage from `session.usage` and the `/calls/summary` POST run on shutdown. Don't reintroduce the session-level `metrics_collected` event or `UsageCollector`; both are deprecated.

**Observability (LiveKit Cloud Agent insights):** agent observability and PII redaction are both on for project `p_gjhlzgl81zg`. `session.start(record={"audio": False, "transcript": False, ...})` deliberately uploads traces and logs only. Cloud recording is fixed when the session starts, before `RecordingConsent` runs, so it must not capture caller audio or transcripts. Consented recordings go through egress in `start_recording()`. `ctx.log_context_fields` stamps `call_id` on every log line. The room name is left out on purpose because SIP room names can contain the caller's number. `LorivaAPI.call` opens a `loriva_api` span (method, route, status, mock; never bodies), and `quiet()` wraps every background task in a `background` span tagged `loriva.bg.task`. Use `telemetry.utils.record_exception` so exception text is redacted. To read sessions: `lk analytics session list|traces|logs|metrics <id> --user-auth` (needs `lk cloud auth --user-auth` and the Admin role). `lk agent debugger` thinks this is a Node project because of `package.json`, so pass `agent.py` explicitly, and move `package.json` aside while it starts.

## Notes

- **PHI:** logs and the call summary carry metadata only, with no transcripts. The `transfer_to_staff` summary uses first names only. Prompts forbid reading back a full date of birth or insurance ID. Keep these rules when changing logging or tools.
- LiveKit Agents changes quickly. Check current docs (LiveKit docs MCP / `reading-livekit-docs` skill) before writing SDK code rather than relying on memory.
- The Docker image never installs the `voice_agent` package (`uv sync --no-install-project`, `uv run --no-sync`). Installing it fails because `.dockerignore` excludes the `README.md` that `pyproject.toml` references. Keep `--no-sync` on any `uv run` in the Dockerfile.
- The Dockerfile downloads model files before `COPY . .` so that layer stays cached. Keep that order if you edit it. `.dockerignore` excludes `.env`, `CLAUDE.md`, and tests.
- `.env` holds LiveKit, Neon and provider (OpenAI, Deepgram, Cartesia) credentials and is git- and docker-ignored. For a LiveKit Cloud deploy, push the Neon and provider keys as agent secrets (`lk agent update-secrets`). Without the provider keys, every model call drops to the Inference fallbacks. The image does not contain `.env`.
