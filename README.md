<div align="center">

<!-- Replace with your hosted logo URL -->
<img width="1837" height="926" alt="image" src="https://github.com/user-attachments/assets/3cf13579-9dcc-4950-9a18-6833e62ca3e1" />" 

# Loriva AI

**The AI Front Desk for Dental and Specialty Clinics**

[![Website](https://img.shields.io/badge/website-app.loriva.ai%2Ffront--desk-0f766e?style=flat-square&logo=googlechrome&logoColor=white)](https://app.loriva.ai/front-desk)
[![Release](https://img.shields.io/badge/release-v1.0.0-2563eb?style=flat-square)](https://github.com/your-org/loriva-ai/releases)
[![CI](https://img.shields.io/badge/CI-passing-16a34a?style=flat-square&logo=githubactions&logoColor=white)](https://github.com/your-org/loriva-ai/actions)
[![License](https://img.shields.io/badge/license-MIT-111827?style=flat-square)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-mcp%20%7C%20api-334155?style=flat-square)](#-customization-guide)
[![X](https://img.shields.io/badge/X-@loriva__ai-000000?style=flat-square&logo=x&logoColor=white)](https://x.com/loriva_ai)

**Python · LiveKit · Silero VAD · Librosa · TypeScript · Vector Database · PostgreSQL · pgvector · Twilio · Zapier**

</div>

---

## Overview

**Loriva AI** answers your clinic’s phone line, books appointments against live provider availability, and sends confirmations and reminders by SMS. Clinical, urgent, or unclear calls are warm-transferred to your staff with a short summary, so every patient reaches the right person without repeating themselves.

> **Safety first:** Loriva AI never gives medical advice.

The repository contains two apps that work side by side:

- **`voice-agent/`** — **Ava**, the real-time phone receptionist. Answers calls, checks live availability, books/reschedules appointments, captures intake details, and triggers SMS notifications.
- **`frontend/`** — The staff dashboard. Displays live calls, call outcomes, latency metrics, bookings, escalations, and provider schedules.

```text
Caller ──> voice-agent/agent.py ──> Database (db.py / pgvector) ──> frontend/server.py ──> frontend/web/
                    │
                    └──> notify.py (Twilio SMS confirmation)
```

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Core & AI Orchestration** | **Python**, **LiveKit**, **Silero VAD**, **Librosa**, LLM + Redis session memory |
| **Speech Pipeline** | Whisper / Deepgram (STT) · Cartesia / ElevenLabs (TTS) |
| **Data & Semantic Search** | **PostgreSQL**, **pgvector**, **Vector Database**, Supabase / Neon |
| **Frontend Dashboard** | **TypeScript**, React, FastAPI (`server.py`) |
| **Telephony & Automation** | **Twilio**, **Zapier**, SendGrid |
| **DevOps & Tooling** | `uv`, Docker, LiveKit Cloud |

---

## Key Capabilities

- **Answers Every Call** — Patients reach a natural voice immediately, day or night, with no phone menu.
- **Books & Reschedules** — Real-time slot verification against live provider availability prevents double-booking.
- **Answers Routine Questions** — Hours, directions, prep instructions, and clinic policies answered consistently.
- **SMS & Email Reminders** — Confirmations and reminders sent automatically on the clinic’s schedule via **Twilio**.
- **No-Show Recovery** — Missed visits receive a follow-up message with a one-step rebooking path.
- **Intake & Insurance Capture** — Collects pre-visit and insurance details with minimum-necessary data handling.
- **Staff Escalation with Context** — Clinical, urgent, or ambiguous calls route to staff with a short summary.
- **Automated Workflows** — Connects booking and notification events to external tools through **Zapier**.

---

## Built for Specialty Clinics

| Vertical | Workflow Highlights | Example Call |
| :--- | :--- | :--- |
| **Dental** | Six-month hygiene recalls, new-patient booking with insurance capture, cancellation backfill | *“Can I move my cleaning to next week?”* |
| **Dermatology** | Medical vs. cosmetic routing, annual skin-check scheduling, procedure prep instructions | *“I want to book a skin check.”* |
| **Med-Spas** | Consultation booking by service/provider, package rebooking, deposit policy questions | *“I’d like a consult for laser treatment.”* |
| **Physical Therapy** | Recurring plan-of-care scheduling, waitlist backfill, non-clinical referral intake | *“Can I book my next three sessions?”* |

---

## Call Flow & Architecture

```text
Caller ──> STT (Whisper/Deepgram) ──> LLM Orchestration ──> TTS (Cartesia/ElevenLabs) ──> Booking Engine
                                              │
                                      LiveKit + Twilio
                                              │
                             PostgreSQL + pgvector + Redis
```

1. **Greeting & Intent Capture** — Identifies patient type (new/existing) and call intent.
2. **Live Availability Check** — Queries provider schedule and locks the selected slot immediately.
3. **Queue & Confirmation** — Assigns queue context, confirms booking, and sends an SMS summary.
4. **Dashboard Sync** — Writes structured records to **PostgreSQL** and updates the **TypeScript** live dashboard.

---

## Project Structure

```text
loriva-ai/
├── voice-agent/                  # Ava — AI phone receptionist
│   ├── agent.py                  # Main agent logic (numbered sections 1–11)
│   ├── db.py                     # PostgreSQL / pgvector schema & queries
│   ├── notify.py                 # Twilio SMS wording & delivery
│   ├── evals/                    # Automated test calls & latency benchmarks
│   ├── .env                      # Secrets (never commit)
│   ├── pyproject.toml            # Python dependencies
│   └── Dockerfile                # LiveKit Cloud container
│
└── frontend/                     # Staff dashboard
    ├── server.py                 # FastAPI backend
    └── web/                      # TypeScript/React app
        └── src/
            ├── pages/            # Home (Overview), Live, Appointments, Doctors, Payments, Login
            ├── components/       # Charts, cards, Sidebar, logo, date picker
            ├── lib/api.ts        # Typed API client
            └── index.css         # Theme & styling
```

> Keep `voice-agent/` and `frontend/` side by side: the dashboard uses `db.py`, `.env` files, and Python packages from `voice-agent/`.

---

## Getting Started

### Prerequisites

- Python 3.10+ and [`uv`](https://github.com/astral-sh/uv)
- Node.js 18+
- PostgreSQL with `pgvector` enabled
- LiveKit, Twilio, and LLM/STT/TTS API keys

### 1. Configure Environment

```bash
cp voice-agent/.env.example voice-agent/.env
# Fill in database, LiveKit, Twilio, STT/TTS, and LLM credentials
```

### 2. Test the Voice Agent in Terminal

```bash
cd voice-agent
uv run agent.py console
```

### 3. Start the Staff Dashboard

```bash
cd voice-agent
uv run --group dashboard uvicorn server:app --app-dir ../frontend --port 8787
```

Open `http://localhost:8787`.

### 4. Rebuild Frontend After UI Changes

```bash
cd frontend/web
npm run build
```

---

## Customization Guide

### Changing the Phone Agent

`agent.py` is split into numbered sections. Search for the section heading (e.g. `# 2. PROMPTS`):

| Goal | Where to edit |
| :--- | :--- |
| Clinic name, hours, doctors, services, prices, insurance | `agent.py` §1 `CLINIC` |
| Voice persona, safety & privacy rules | `agent.py` §2 `PERSONA` |
| Booking / insurance / reception steps | `agent.py` §2 `SCHEDULING_ROLE`, `INSURANCE_ROLE`, `RECEPTION_ROLE` |
| Call memory | `agent.py` §3 `CallData` |
| Booking system API (mock backend) | `agent.py` §4 `LorivaAPI`, `_mock_backend` |
| Hang-up, caller ID, recording | `agent.py` §5 |
| Recording consent | `agent.py` §6 `RecordingConsent` |
| Transfer, identity check, tools | `agent.py` §7 `LorivaAgent` |
| Greeting & call routing | `agent.py` §8 `ReceptionAgent` |
| Book / reschedule / cancel / waitlist | `agent.py` §9 `SchedulingAgent` |
| Insurance questions | `agent.py` §10 `InsuranceAgent` |
| Voice, STT, LLM, silence handling | `agent.py` §11 entrypoint |
| Database tables & vector queries | `db.py` |
| SMS wording & sending | `notify.py` |

**Adding a new capability:** Add a `@function_tool()` method to the relevant agent in §7–§10, then reference it in that agent’s role text in §2.

### Changing the Dashboard

| Goal | File |
| :--- | :--- |
| Overview (key numbers + appointment list) | `frontend/web/src/pages/Home.tsx` |
| Live calls | `frontend/web/src/pages/Live.tsx` |
| Call performance stats & charts (on Live calls) | `frontend/web/src/components/CallPerformance.tsx` |
| Appointments | `frontend/web/src/pages/Appointments.tsx` |
| Appointment list (on Overview + Appointments) | `frontend/web/src/components/AppointmentList.tsx` |
| Doctors and their booked patients | `frontend/web/src/pages/Doctors.tsx` |
| Payments | `frontend/web/src/pages/Payments.tsx` |
| Authentication | `frontend/web/src/pages/Login.tsx` |
| Navigation (sidebar) | `frontend/web/src/components/Sidebar.tsx` |
| Logo | `frontend/web/src/components/Logo.tsx` + `frontend/web/public/favicon.svg` |
| Charts, cards, buttons | `frontend/web/src/components/` |
| Colors & styling | `frontend/web/src/index.css` |
| Page data contracts | `frontend/server.py` + `frontend/web/src/lib/api.ts` |

**Adding a new page:** Create in `pages/`, register the route in `web/src/App.tsx`, and add a link in `SECTIONS` in `Sidebar.tsx`.

---

## Security & Privacy

- Never commit `.env` or `.env.local`.
- Recording consent is collected via `RecordingConsent` before recording starts.
- Clinical questions and emergencies always escalate to staff; the AI does not provide medical advice.
- Intake collection follows minimum-necessary data handling.

---

<div align="center">

**Loriva AI** — Fewer routine tasks for your front desk. Every patient reaches the right person.

[Book a Demo](https://app.loriva.ai/front-desk) · [Documentation](#customization-guide)

</div>
