export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Fired when any request comes back 401, so the app can drop back to the sign-in screen. */
export const AUTH_LOST = 'loriva:auth-lost'

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers || {}) },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401 && path !== '/api/auth/login') window.dispatchEvent(new Event(AUTH_LOST))
    throw new ApiError(res.status, body?.error || `Request failed (${res.status})`)
  }
  return body as T
}

// ---- Response types (mirror frontend/server.py) ----
export interface Summary {
  completed: number
  successful: number
  failed: number
  missed: number
  avg_duration_s: number | null
  prompt_tokens: number
  completion_tokens: number
  cached_tokens: number
  llm_requests: number
}
export interface Latency {
  turns: number
  llm_ttft_ms: number | null
  e2e_ms: number | null
  e2e_p95_ms: number | null
  stt_ms: number | null
  tts_ttfb_ms: number | null
  eou_delay_ms: number | null
}
export interface SeriesPoint {
  t: string
  successful: number
  failed: number
  missed: number
  prompt_tokens: number
  completion_tokens: number
  e2e_ms: number | null
  llm_ttft_ms: number | null
}
export interface Analytics {
  range: { start: string; end: string; bucket: 'hour' | 'day'; tz: string }
  current: Summary
  previous: Summary
  latency: Latency
  previous_latency: Latency
  series: SeriesPoint[]
}
export interface LiveCall {
  id: string
  channel: 'sip' | 'web'
  caller: string
  started_at: string
  state: 'incoming' | 'ongoing' | 'ending'
  agent_state: string | null
  agent_connected: boolean
}
export interface LiveSnapshot {
  configured: boolean
  calls: LiveCall[]
  as_of: string
  error?: string
}
export interface RecentCall {
  call_id: string
  channel: 'sip' | 'web'
  status: 'successful' | 'failed' | 'missed'
  duration_s: number
  ended_at: string
  outcomes: string[]
  user_turns: number
}
export interface PaymentsResponse {
  configured: boolean
  message: string
  transactions: unknown[]
}
export type AppointmentStatus = 'booked' | 'rescheduled' | 'cancelled'
export interface Appointment {
  id: string
  call_id: string
  service: string
  provider: string | null
  start_at: string
  status: AppointmentStatus
  confirmation_code: string | null
  booked_at: string
  updated_at: string
  patient: string
  phone: string
  new_patient: boolean
}
export interface WaitlistEntry {
  id: number
  call_id: string
  patient: string
  phone: string
  service: string
  preference: string | null
  added_at: string
}
export interface AppointmentsResponse {
  as_of: string
  kpi: { today: number; next_7d: number; upcoming: number; booked_30d: number; rescheduled: number; cancelled: number; total: number }
  matched: number
  appointments: Appointment[]
  waitlist: WaitlistEntry[]
  waitlist_total: number
}

/** /api/overview: today's calls sent to staff (viewer's local day) and the latest calls. */
export interface OverviewCall {
  call_id: string
  channel: 'sip' | 'web'
  status: 'successful' | 'failed' | 'missed'
  duration_s: number
  ended_at: string
  outcomes: string[]
  escalated: boolean
  service: string | null
  /** null when no appointment was booked on the call, so new vs existing is unknown */
  new_patient: boolean | null
  /** masked, e.g. "•••• 0142"; null when the call has no linked patient */
  phone: string | null
}
export interface Overview {
  as_of: string
  today: { calls: number; escalated: number }
  recent: OverviewCall[]
}

/** /api/doctors: every provider in the appointments table, with the patients booked with them. */
export interface DoctorAppointment {
  id: string
  patient_id: number
  patient: string
  /** masked, e.g. "•••• 0142" */
  phone: string
  new_patient: boolean
  service: string
  start_at: string
  status: AppointmentStatus
  confirmation_code: string | null
  booked_at: string
}
export interface Doctor {
  name: string
  /** from agent.py's CLINIC config when the name matches; null otherwise */
  specialty: string | null
  patients: number
  appointments: number
  upcoming: number
  today: number
  booked_30d: number
  cancelled: number
  next_at: string | null
  rows: DoctorAppointment[]
}
export interface DoctorsResponse {
  as_of: string
  total_patients: number
  total_appointments: number
  without_provider: number
  doctors: Doctor[]
}
