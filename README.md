# Loriva AI

Two apps that work together:

- **`voice-agent/`**: Ava, the phone receptionist. Answers calls, books appointments, saves them to the database.
- **`frontend/`**: the staff dashboard. Shows what happened on the calls.

```
caller ──> voice-agent/agent.py ──> database (voice-agent/db.py) ──> frontend/server.py ──> frontend/web/
                    └──> notify.py (text confirmation)
```

Keep the two folders side by side: the dashboard uses `db.py`, the `.env` files and the Python packages from `voice-agent/`.

## I want to change the phone agent

`agent.py` is split into numbered sections. Search for the section heading, for example `# 2. PROMPTS`.

| I want to change... | Go to |
|---|---|
| Clinic name, hours, doctors, services, prices, insurance, policies | `agent.py` section 1, `CLINIC` |
| How Ava speaks, safety and privacy rules | `agent.py` section 2, `PERSONA` |
| The steps for booking, insurance or reception | `agent.py` section 2, `SCHEDULING_ROLE`, `INSURANCE_ROLE`, `RECEPTION_ROLE` |
| What is remembered during a call | `agent.py` section 3, `CallData` |
| The connection to the clinic's booking system (a mock for now) | `agent.py` section 4, `LorivaAPI`, `_mock_backend` |
| Hanging up, caller number, call recording | `agent.py` section 5 |
| The recording consent question | `agent.py` section 6, `RecordingConsent` |
| Transfer to staff, ending a call, checking identity | `agent.py` section 7, `LorivaAgent` |
| The greeting and who handles the call | `agent.py` section 8, `ReceptionAgent` |
| Book, reschedule, cancel, waitlist | `agent.py` section 9, `SchedulingAgent` |
| Insurance questions | `agent.py` section 10, `InsuranceAgent` |
| Voice, speech recognition, AI model, silence handling | `agent.py` section 11, `entrypoint` |
| Database tables and queries | `db.py` |
| The text message wording and sending | `notify.py` |

**Adding something new Ava can do:** add a `@function_tool()` method to the agent in section 7 to 10 that should have it, then mention it in that agent's role text in section 2.

## I want to change the dashboard

| I want to change... | Go to |
|---|---|
| Overview page (key numbers and the appointment list) | `frontend/web/src/pages/Home.tsx` |
| Call performance statistics and charts (on Live calls) | `frontend/web/src/components/CallPerformance.tsx` |
| Live calls page | `frontend/web/src/pages/Live.tsx` |
| Appointments page | `frontend/web/src/pages/Appointments.tsx` |
| Appointment list (on Overview and Appointments) | `frontend/web/src/components/AppointmentList.tsx` |
| Doctors page (doctors and their booked patients, from the database) | `frontend/web/src/pages/Doctors.tsx` |
| Payments page | `frontend/web/src/pages/Payments.tsx` |
| Sign-in page | `frontend/web/src/pages/Login.tsx` |
| Side menu | `frontend/web/src/components/Sidebar.tsx` |
| Logo | `frontend/web/src/components/Logo.tsx` and `frontend/web/public/favicon.svg` |
| Charts, cards, buttons, date picker | `frontend/web/src/components/` |
| Colours and styling | `frontend/web/src/index.css` |
| The data a page receives | `frontend/server.py` and `frontend/web/src/lib/api.ts`, together |

**Adding a new page:** create it in `pages/`, add its route in `web/src/App.tsx`, and add its link in `Sidebar.tsx`.

## Setup files (rarely changed)

| File | Purpose |
|---|---|
| `voice-agent/.env`, `.env.local` | Keys and passwords. Never share these. |
| `voice-agent/pyproject.toml`, `uv.lock`, `.python-version` | Python packages and version, for both apps |
| `voice-agent/src/voice_agent/` | Placeholder that `pyproject.toml` needs. Leave it. |
| `voice-agent/README.md` | Short folder overview. `pyproject.toml` needs this file, so don't delete it. |
| `voice-agent/Dockerfile`, `.dockerignore`, `livekit.toml` | Putting the agent online with LiveKit Cloud |
| `voice-agent/neon.ts`, `.neon`, `package.json`, `package-lock.json` | Neon database tool |
| `voice-agent/evals/` | Test calls that measure speed |
| `CLAUDE.md` files | Notes for Claude Code |

## Run it

From `voice-agent/`:

```bash
uv run agent.py console     # talk to Ava in the terminal
uv run --group dashboard uvicorn server:app --app-dir ../frontend --port 8787     # dashboard at http://localhost:8787
```

After changing anything in `frontend/web/src/`, rebuild it from `frontend/web/` with `npm run build`.
