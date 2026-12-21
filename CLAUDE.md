# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Two apps, side by side, in one git repository rooted here. Read the `CLAUDE.md` in the folder you are changing first.

- `voice-agent/`: the Python LiveKit Agents phone receptionist for a dental clinic. It is the `uv` project, and holds `livekit.toml`, the Neon config, the database schema (`db.py`) and the `.env` files. Run agent commands from here.
- `frontend/`: the staff dashboard, with a FastAPI backend (`server.py`) and a React app (`web/`). It uses `db.py`, the `.env` files and the `uv` project from `voice-agent/`, so keep the folders next to each other.

## What crosses the boundary

Data flows one way: `agent.py` writes to Neon Postgres (bookings during the call, and `calls` / `call_turns` analytics once per call at job shutdown), and the dashboard only reads it. So:

- A schema change goes in `voice-agent/db.py` (`SCHEMA`, applied with `uv run db.py migrate`). Check `frontend/server.py`'s SQL and the matching types in `frontend/web/src/lib/api.ts` in the same change.
- A new metric or field on the dashboard usually starts in `agent.py` (what gets recorded), not in `frontend/`. Production rows only appear after the agent is redeployed to LiveKit Cloud.
- SIP room names can contain the caller's phone number. Neither app may return or log `calls.room_name` or room names.

## Quick commands (all from `voice-agent/`)

```bash
uv sync
uv run agent.py console                                                          # talk to the agent locally
uv run --group dashboard uvicorn server:app --app-dir ../frontend --port 8787    # dashboard (build web/ first: cd ../frontend/web && npm run build)
```

There is no unit test suite or CI. Checks: `npm run lint` and `npm run build` (runs `tsc -b`) in `frontend/web/`, and `uvx ruff check .` in `voice-agent/`. The only scenarios are the latency evals in `voice-agent/evals/`. See the folder CLAUDE.md for how to run them.
