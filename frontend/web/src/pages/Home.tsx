import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CalendarCheck2, CalendarPlus, Headset, MessageSquareText, PhoneCall, Timer, X } from 'lucide-react'
import { AppointmentList } from '../components/AppointmentList'
import { RangePicker } from '../components/RangePicker'
import { Delta, ErrorState, KpiStrip, LivePill, PageHeader } from '../components/ui'
import { useAnalytics } from '../hooks/useAnalytics'
import type { StreamStatus } from '../hooks/useLiveStream'
import { useNow } from '../hooks/useNow'
import { api, type Analytics, type AppointmentsResponse, type LiveSnapshot, type Overview } from '../lib/api'
import { fmtClock, fmtInt, fmtMs, pctChange } from '../lib/format'
import { TZ, type DateRange } from '../lib/range'

/** Loads /api/overview now, every 30 s, and a few times after the set of live calls changes
 *  (a call is saved when its agent job ends, up to ~30 s after hang-up). */
function useOverview(liveIds: string, onData: (o: Overview) => void) {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const onDataRef = useRef(onData)
  useEffect(() => { onDataRef.current = onData })
  useEffect(() => {
    const load = () => api<Overview>(`/api/overview?${new URLSearchParams({ tz: TZ, limit: '30' })}`)
      .then((r) => { setData(r); setError(null); onDataRef.current(r) })
      .catch((e: Error) => setError(e.message))
    load()
    const timers = [15_000, 35_000, 60_000].map((ms) => window.setTimeout(load, ms))
    const i = window.setInterval(load, 30_000)
    return () => { timers.forEach(window.clearTimeout); window.clearInterval(i) }
  }, [liveIds])
  return { data, error }
}

export function Home({ live, status, range, onRange }: {
  live: LiveSnapshot | null; status: StreamStatus; range: DateRange; onRange: (r: DateRange) => void
}) {
  const calls = useMemo(() => live?.calls ?? [], [live])
  const liveIds = calls.map((c) => c.id).join(',')
  const toast = useBookingToast()
  const overview = useOverview(liveIds, toast.check)
  const analytics = useAnalytics(range)
  const [appts, setAppts] = useState<AppointmentsResponse | null>(null)
  const now = useNow(60_000)
  const today = new Date(now).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Overview"
        subtitle={<>Front desk · {today}</>}
        actions={<><RangePicker value={range} onChange={onRange} /><LivePill status={status} /></>}
      />
      {overview.error && <ErrorState message={`Couldn't load today's numbers: ${overview.error}`} />}
      {analytics.error && <ErrorState message={`Couldn't load analytics: ${analytics.error}`} onRetry={analytics.reload} />}

      <OverviewKpis
        analytics={analytics.data}
        analyticsLoading={analytics.loading && !analytics.data}
        active={live ? calls.length : null}
        booked30d={appts?.kpi.booked_30d ?? null}
        escalatedToday={overview.data?.today.escalated ?? null}
      />

      <AppointmentList onData={setAppts} />

      {toast.current && <Toast {...toast.current} onClose={toast.dismiss} />}
    </div>
  )
}

function OverviewKpis({ analytics, analyticsLoading, active, booked30d, escalatedToday }: {
  analytics: Analytics | null; analyticsLoading: boolean; active: number | null; booked30d: number | null; escalatedToday: number | null
}) {
  const c = analytics?.current
  const p = analytics?.previous
  const l = analytics?.latency
  const note = (text: string) => <span className="text-xs text-ink-3">{text}</span>
  const pending = <div className="skeleton h-4 w-28" />
  return (
    <KpiStrip
      items={[
        {
          label: 'Total Calls', icon: <PhoneCall />,
          value: analyticsLoading ? '—' : fmtInt(c ? c.completed + (active ?? 0) : null),
          sub: analyticsLoading ? pending : <Delta value={pctChange(c?.completed, p?.completed)} />,
          hint: 'Calls that started in this range and have ended, plus calls in progress right now. The change compares ended calls with the previous period of equal length.',
        },
        {
          label: 'Booked (30d)', icon: <CalendarPlus />, value: fmtInt(booked30d), sub: note('By Ava'),
          hint: 'Appointments Ava booked on calls in the last 30 days, by booking date, any status.',
        },
        {
          label: 'Sent to staff', icon: <Headset />, value: fmtInt(escalatedToday), sub: note('Today · transfer or callback'),
          hint: 'Calls today that Ava handed to the team, by live transfer or a callback request with a summary.',
        },
        {
          label: 'Avg End-to-End', icon: <Timer />,
          value: analyticsLoading ? '—' : fmtMs(l?.e2e_ms),
          sub: analyticsLoading ? pending : l?.e2e_p95_ms != null ? note(`p95 ${fmtMs(l.e2e_p95_ms)}`) : <Delta value={null} />,
          hint: "Caller stops speaking → agent audio starts: end-of-turn delay + LLM time to first token + TTS time to first byte (LiveKit's definition). Only turns with all three measurements count.",
        },
      ]}
    />
  )
}

// ----- Booking toast ------------------------------------------------------------------------------

interface ToastData { title: string; body: ReactNode; icon: ReactNode }

/** Announces calls that end with a booking while the page is open (not ones already there on load). */
function useBookingToast() {
  const seen = useRef<Set<string> | null>(null)
  const [current, setCurrent] = useState<ToastData | null>(null)

  // Called with each fresh /api/overview response.
  const check = useCallback(({ recent }: Overview) => {
    if (!seen.current) { seen.current = new Set(recent.map((c) => c.call_id)); return }
    const fresh = recent.filter((c) => !seen.current!.has(c.call_id))
    fresh.forEach((c) => seen.current!.add(c.call_id))
    const booked = fresh.find((c) => c.outcomes.includes('booked'))
    if (!booked) return
    const texted = booked.outcomes.includes('sms_queued')
    setCurrent({
      title: 'Booking confirmed',
      body: `${texted ? 'Confirmation text sent to patient' : booked.service ?? 'New appointment'} · ${fmtClock(booked.ended_at)}`,
      icon: texted ? <MessageSquareText className="size-4" /> : <CalendarCheck2 className="size-4" />,
    })
  }, [])

  useEffect(() => {
    if (!current) return
    const t = window.setTimeout(() => setCurrent(null), 8000)
    return () => window.clearTimeout(t)
  }, [current])

  return { current, check, dismiss: () => setCurrent(null) }
}

function Toast({ title, body, icon, onClose }: ToastData & { onClose: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fade-up fixed right-4 bottom-4 z-50 flex w-[min(360px,calc(100vw-2rem))] items-center gap-3 rounded-2xl bg-surface p-3.5 shadow-[var(--shadow-float)] sm:right-6 sm:bottom-6"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand" aria-hidden>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink">{title}</span>
        <span className="block truncate text-[13px] text-ink-2">{body}</span>
      </span>
      <button type="button" onClick={onClose} aria-label="Dismiss" className="grid size-7 place-items-center rounded-lg text-ink-3 hover:bg-well hover:text-ink">
        <X className="size-3.5" />
      </button>
    </div>
  )
}
