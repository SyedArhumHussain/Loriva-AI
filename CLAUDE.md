# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Two apps, side by side, in one git repository rooted here. Read the `CLAUDE.md` in the folder you are changing first.

- `voice-agent/`: the Python LiveKit Agents phone receptionist for a dental clinic. It is the `uv` project, and holds `livekit.toml`, the Neon config, the database schema (`db.py`) and the `.env` files. Run agent commands from here.
- `frontend/`: the staff dashboard, with a FastAPI backend (`server.py`) and a React app (`web/`). It uses `db.py`, the `.env` files and the `uv` project from `voice-agent/`, so keep the folders next to each other.
