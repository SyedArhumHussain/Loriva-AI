# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Commands below start from `frontend/`.

## Where to change things

- A page: `web/src/pages/` (`Home` = Overview, `Live`, `Appointments`, `Doctors`, `Payments`, `Login`). The call-performance analytics (KPIs + charts) live in `web/src/components/CallPerformance.tsx` and render on the Live calls page. A new page also needs a route in `web/src/App.tsx` and a link in `SECTIONS` in `web/src/components/Sidebar.tsx`.
- Shared UI and charts: `web/src/components/`. Colours and other design tokens: `web/src/index.css` (deep-green sidebar, green `brand`); the logo lives in `web/src/components/Logo.tsx` and `web/public/favicon.svg`, keep them in step.
- API routes and SQL: `server.py`. The response types in `web/src/lib/api.ts` mirror it, so change both together.
- What gets recorded about a call: `../voice-agent/agent.py` and `../voice-agent/db.py`, not here.

## Dashboard

A separate app for clinic staff: FastAPI backend `server.py` plus a React + Vite + Tailwind frontend in `web/` (Overview, Live calls + call performance, Appointments, Doctors, Payments). The sidebar collapses to an icon rail; the choice is kept in `localStorage` (`loriva.sidebar.collapsed`). It never runs in the agent's image. It shares three things with `../voice-agent/`: `db.py` (the schema and connection pool), the `.env.local` / `.env` files, and the `uv` project, whose `dashboard` dependency group holds its Python packages. The two folders must stay side by side.

```bash
cd web && npm install && npm run build      # type-check and build into web/dist (restart the server after the first build)
cd ../voice-agent && uv run --group dashboard uvicorn server:app --app-dir ../frontend --port 8787   # serves API + built app
cd web && npm run dev                        # optional: Vite on :5173, proxies /api to :8787
cd web && npm run lint                       # oxlint; existing warnings, no errors
```

- Needs `DASHBOARD_PASSWORD` (the server refuses to start without it) and optionally `DASHBOARD_SESSION_SECRET` (else sessions reset on restart). Sign-in is that one admin password → HMAC-signed httpOnly cookie; every `/api` route except `/api/health`, `/api/auth/login` and `/api/auth/logout` requires it. Login is rate limited per IP.
- **Analytics** come from `calls` / `call_turns`, written by `agent.py` once per call when the job shuts down (`_save_call_analytics()` via `quiet()`): status, outcomes, turn and token counts, plus per-turn `eou_delay_ms`, `stt_ms` (transcription delay), `llm_ttft_ms`, `tts_ttfb_ms` and `e2e_ms` = EOU + TTFT + TTFB (LiveKit's definition; only when all three exist). Status: `failed` = close reason `error` or an unrecoverable session error; `missed` = no user message; else `successful`. Duration ends at session close, not job shutdown. No transcripts are stored, and no phone column, but `calls.room_name` is saved and SIP room names can contain the caller's number: never return or log it. Rows only exist for calls handled by an agent version with this code: redeploy before expecting production data.
- `/api/analytics` is ONE SQL statement (`ANALYTICS_SQL`): each Neon round trip from the owner's network costs ~0.8 s. Results are cached 15 s.
- **Live** uses no storage: one shared poller lists rooms with the LiveKit server API every 2 s while anyone is subscribed, fanned out over SSE (`/api/live/stream`). Room names never leave the server (SIP room names can contain phone numbers); the browser uses room SIDs. For a transcript, `/api/live/token` mints a hidden, publish-nothing token and the browser follows the agent's `lk.transcription` text streams. **Hidden participants still keep a room open**: the viewer must leave as soon as the caller is gone, or the agent job (and its call save) stays alive until the browser closes. Caller finals can arrive under a different segment id than their interims; `useLiveTranscript` merges them.
- **Appointments** (`/api/appointments`): read-only view of `appointments` ⨝ `patients` plus `waitlist`, in ONE SQL statement (`APPOINTMENTS_SQL`): KPIs, the filtered page (view upcoming/past/all, status, ILIKE search with escaped wildcards, limit/offset) and the latest 25 waitlist rows. Phones are masked server-side and `dob` / `external_id` are never selected into the response. Rows written while production runs on the mock backend are mock bookings. Edits belong in the clinic system, not here.
- **Overview** (`web/src/pages/Home.tsx`): cards for Total Calls and Avg End-to-End (from `/api/analytics`, same date range as Live calls), Booked (30d) (from `/api/appointments` KPIs) and Sent to staff today (`/api/overview`), then the shared Appointment List (`web/src/components/AppointmentList.tsx`, also used on Appointments). `/api/overview` (`OVERVIEW_SQL`) returns today's `escalated` count and the latest calls joined by `call_id` to their appointment or waitlist row; the latest calls only drive the "Booking confirmed" toast, shown for calls that end while the page is open. There is no "pickup time" measurement; don't show one.
- **Doctors** (`/api/doctors`, ONE SQL statement `DOCTORS_SQL`): every provider named on an appointment, grouped by trimmed, case-folded name, with distinct patient count, appointment counts and the booked patients (masked phone, never `dob` / `external_id`). The specialty label comes from `CLINIC` in `../voice-agent/agent.py`, read with `ast.literal_eval` (never import `agent.py` here: it loads the voice pipeline), so keep `CLINIC` a plain literal. Doctors with no bookings don't appear.
- **Payments**: no billing provider exists; `/api/payments` returns `configured: false` and the page shows an empty state. Don't add placeholder numbers.
