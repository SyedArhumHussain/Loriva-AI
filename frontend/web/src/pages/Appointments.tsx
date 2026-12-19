import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarClock, CalendarX2, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, Loader2, RefreshCw, Search, XCircle } from 'lucide-react'
import { Badge, Card, CardHeader, EmptyState, ErrorState, GreyButton, KpiStrip, PageHeader, cx, type Tone } from '../components/ui'
import { api, type AppointmentStatus, type AppointmentsResponse } from '../lib/api'
import { fmtClock, fmtDateTime, fmtInt } from '../lib/format'
import { TZ } from '../lib/range'

const VIEWS = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'past', label: 'Past' },
  { key: 'all', label: 'All' },
] as const
const STATUSES = [
  { key: 'all', label: 'All statuses' },
  { key: 'booked', label: 'Booked' },
  { key: 'rescheduled', label: 'Rescheduled' },
  { key: 'cancelled', label: 'Cancelled' },
] as const
type View = (typeof VIEWS)[number]['key']
type StatusFilter = (typeof STATUSES)[number]['key']

const PAGE = 25
const REFRESH_MS = 60_000

const STATUS_BADGE: Record<AppointmentStatus, { tone: Tone; label: string; Icon: typeof CheckCircle2 }> = {
  booked: { tone: 'good', label: 'Booked', Icon: CheckCircle2 },
  rescheduled: { tone: 'info', label: 'Rescheduled', Icon: CalendarClock },
  cancelled: { tone: 'bad', label: 'Cancelled', Icon: XCircle },
}

function StatusBadge({ status }: { status: AppointmentStatus }) {
  const b = STATUS_BADGE[status] ?? { tone: 'neutral' as Tone, label: status, Icon: CheckCircle2 }
  return <Badge tone={b.tone} icon={<b.Icon className="size-3" aria-hidden />}>{b.label}</Badge>
}

function dayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const tomorrow = new Date(today)
  tomorrow.setDate(today.getDate() + 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow'
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

function Tabs<K extends string>({ label, items, value, onChange }: {
  label: string; items: readonly { key: K; label: string }[]; value: K; onChange: (k: K) => void
}) {
  return (
    <div role="tablist" aria-label={label} className="flex max-w-full gap-1 overflow-x-auto rounded-xl bg-well p-1">
      {items.map((t) => (
        <button
          key={t.key}
          role="tab"
          type="button"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          className={cx(
            'rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:outline-2 focus-visible:outline-brand',
            value === t.key ? 'bg-surface text-ink shadow-[var(--shadow-pill)]' : 'text-ink-2 hover:text-ink',
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}

/** Read-only: appointments and waitlist entries Ava recorded in Postgres. Changes go through the clinic system. */
export function Appointments() {
  const [view, setView] = useState<View>('upcoming')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [query, setQuery] = useState('')
  const [q, setQ] = useState('') // debounced
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState<AppointmentsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setQ(query.trim()), 300)
    return () => clearTimeout(t)
  }, [query])

  // Any filter change goes back to the first page.
  useEffect(() => setOffset(0), [view, status, q])

  const load = useCallback(() => {
    abort.current?.abort()
    const ctl = new AbortController()
    abort.current = ctl
    setLoading(true)
    const params = new URLSearchParams({ view, status, q, limit: String(PAGE), offset: String(offset), tz: TZ })
    api<AppointmentsResponse>(`/api/appointments?${params}`, { signal: ctl.signal })
      .then((d) => { setData(d); setError(null) })
      .catch((e: Error) => { if (e.name !== 'AbortError') setError(e.message) })
      .finally(() => { if (!ctl.signal.aborted) setLoading(false) })
  }, [view, status, q, offset])

  useEffect(() => {
    load()
    const tick = setInterval(() => { if (document.visibilityState === 'visible') load() }, REFRESH_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(tick)
      document.removeEventListener('visibilitychange', onVisible)
      abort.current?.abort()
    }
  }, [load])

  const k = data?.kpi
  const kpiValue = (n: number | undefined) => (n == null ? '—' : fmtInt(n))
  const sub = (text: string) => <span className="text-xs text-ink-3">{text}</span>
  const first = data && data.matched > 0 ? offset + 1 : 0
  const last = data ? Math.min(offset + PAGE, data.matched) : 0

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Appointments"
        subtitle={<>Bookings Ava made on calls, from the clinic database. Times shown in {TZ}.</>}
        actions={
          <>
            {data && <span className="text-xs text-ink-3">Updated {fmtClock(data.as_of)}</span>}
            <GreyButton onClick={load} disabled={loading} label="Refresh appointments">
              <RefreshCw className={cx('size-4', loading && 'animate-spin')} aria-hidden /> Refresh
            </GreyButton>
          </>
        }
      />
      {error && <ErrorState message={`Couldn't load appointments: ${error}`} onRetry={load} />}

      <KpiStrip
        loading={!data && !error}
        items={[
          { label: 'Today', value: kpiValue(k?.today), sub: sub('Not cancelled'), hint: 'Booked or rescheduled appointments starting today in your time zone.' },
          { label: 'Next 7 Days', value: kpiValue(k?.next_7d), sub: sub('Not cancelled'), hint: 'Booked or rescheduled appointments starting in the next 7 days.' },
          { label: 'Upcoming', value: kpiValue(k?.upcoming), sub: sub('All future'), hint: 'All future appointments that are not cancelled.' },
          { label: 'Booked (30d)', value: kpiValue(k?.booked_30d), sub: sub('By Ava'), hint: 'Appointments Ava booked on calls in the last 30 days, by booking date, any status.' },
          { label: 'Rescheduled', value: kpiValue(k?.rescheduled), sub: sub('All time'), hint: 'Appointments a caller moved to a new time. They keep their row with the new time.' },
          { label: 'Cancelled', value: kpiValue(k?.cancelled), sub: sub('All time'), hint: 'Appointments a caller cancelled through Ava.' },
        ]}
      />

      <Card>
        <CardHeader
          title="Appointment List"
          hint="Status is what Ava recorded: booked, rescheduled or cancelled. Past appointments still show 'Booked'; attendance isn't tracked here."
        />
        <div className="flex flex-wrap items-center gap-2 px-5 pb-3">
          <Tabs label="Time" items={VIEWS} value={view} onChange={setView} />
          <Tabs label="Status" items={STATUSES} value={status} onChange={setStatus} />
          <label className="relative ml-auto w-full sm:w-64">
            <span className="sr-only">Search appointments</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              type="search"
              value={query}
              maxLength={64}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Patient, service, provider, code"
              className="h-9 w-full rounded-xl border border-line bg-surface pr-3 pl-9 text-[13px] text-ink placeholder:text-ink-3 focus:border-ink-3 focus:outline-none"
            />
          </label>
        </div>

        <div className={cx('overflow-x-auto px-5 transition-opacity', loading && data && 'opacity-60')}>
          <table className="w-full min-w-[880px] text-left text-[13px]">
            <thead className="text-xs text-ink-3">
              <tr>
                {['Date & time', 'Patient', 'Service', 'Provider', 'Status', 'Confirmation', 'Booked'].map((c) => (
                  <th key={c} className="border-b border-line py-2 pr-4 font-medium">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!data && !error && Array.from({ length: 5 }, (_, i) => (
                <tr key={i}><td colSpan={7} className="py-2.5"><div className="skeleton h-5 w-full" /></td></tr>
              ))}
              {data?.appointments.map((a) => (
                <tr key={a.id} className={cx('border-b border-line/70 last:border-0', a.status === 'cancelled' && 'text-ink-3')}>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <div className="font-medium text-ink">{dayLabel(a.start_at)}</div>
                    <div className="text-xs text-ink-3 tabular-nums">{fmtClock(a.start_at)}</div>
                  </td>
                  <td className="py-3 pr-4">
                    <div className="flex items-center gap-2">
                      <span className={cx('font-medium', a.status !== 'cancelled' && 'text-ink')}>{a.patient}</span>
                      <Badge tone={a.new_patient ? 'brand' : 'neutral'}>{a.new_patient ? 'New' : 'Existing'}</Badge>
                    </div>
                    <div className="text-xs text-ink-3 tabular-nums">{a.phone}</div>
                  </td>
                  <td className="py-3 pr-4">{a.service}</td>
                  <td className="py-3 pr-4 whitespace-nowrap">{a.provider ?? <span className="text-ink-3">—</span>}</td>
                  <td className="py-3 pr-4"><StatusBadge status={a.status} /></td>
                  <td className="py-3 pr-4 font-mono text-xs">{a.confirmation_code ?? <span className="text-ink-3">—</span>}</td>
                  <td className="py-3 pr-4 whitespace-nowrap text-ink-2 tabular-nums">{fmtDateTime(a.booked_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {data && data.appointments.length === 0 && (
          <EmptyState
            icon={<CalendarX2 className="size-5" />}
            title={q || status !== 'all' ? 'No appointments match these filters' : view === 'upcoming' ? 'No upcoming appointments' : 'No appointments yet'}
            body={q || status !== 'all'
              ? 'Try another search or status.'
              : 'Appointments appear here as soon as Ava books one on a call.'}
          />
        )}

        {data && data.matched > 0 && (
          <div className="flex items-center justify-between gap-3 px-5 py-3 text-xs text-ink-2">
            <span className="tabular-nums">{fmtInt(first)}–{fmtInt(last)} of {fmtInt(data.matched)}</span>
            <div className="flex items-center gap-1">
              {loading && <Loader2 className="mr-1 size-3.5 animate-spin text-ink-3" aria-label="Loading" />}
              <button
                type="button"
                onClick={() => setOffset(Math.max(0, offset - PAGE))}
                disabled={offset === 0}
                aria-label="Previous page"
                className="grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-well hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:outline-brand"
              >
                <ChevronLeft className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => setOffset(offset + PAGE)}
                disabled={last >= data.matched}
                aria-label="Next page"
                className="grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-well hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:outline-brand"
              >
                <ChevronRight className="size-4" />
              </button>
            </div>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Waitlist"
          hint="Callers Ava added to the waitlist when no slot suited them. Newest first; the latest 25 are shown."
          actions={data && <span className="text-xs text-ink-3 tabular-nums">{fmtInt(data.waitlist_total)} total</span>}
        />
        {data && data.waitlist.length > 0 ? (
          <div className="overflow-x-auto px-5 pb-2">
            <table className="w-full min-w-[640px] text-left text-[13px]">
              <thead className="text-xs text-ink-3">
                <tr>
                  {['Patient', 'Service', 'Preference', 'Added'].map((c) => (
                    <th key={c} className="border-b border-line py-2 pr-4 font-medium">{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.waitlist.map((w) => (
                  <tr key={w.id} className="border-b border-line/70 last:border-0">
                    <td className="py-3 pr-4">
                      <div className="font-medium text-ink">{w.patient}</div>
                      <div className="text-xs text-ink-3 tabular-nums">{w.phone}</div>
                    </td>
                    <td className="py-3 pr-4">{w.service}</td>
                    <td className="py-3 pr-4 text-ink-2">{w.preference || '—'}</td>
                    <td className="py-3 pr-4 whitespace-nowrap text-ink-2 tabular-nums">{fmtDateTime(w.added_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : data ? (
          <EmptyState
            icon={<ClipboardList className="size-5" />}
            title="Waitlist is empty"
            body="When no time works for a caller, Ava can add them to the waitlist; they'll be listed here."
          />
        ) : (
          <div className="px-5 pb-5"><div className="skeleton h-16 w-full" /></div>
        )}
      </Card>
    </div>
  )
}
