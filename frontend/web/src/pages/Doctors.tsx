import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CalendarClock, CalendarDays, ClipboardList, RefreshCw, Search, Stethoscope, UsersRound,
} from 'lucide-react'
import { StatusBadge, Tabs } from '../components/AppointmentList'
import {
  Badge, Card, CardHeader, EmptyState, ErrorState, GreyButton, KpiStrip, PageHeader, cx,
} from '../components/ui'
import { useNow } from '../hooks/useNow'
import { api, type Doctor, type DoctorsResponse } from '../lib/api'
import { dayLabel, fmtClock, fmtDateTime, fmtInt } from '../lib/format'
import { TZ } from '../lib/range'

const VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'past', label: 'Past' },
] as const
type View = (typeof VIEWS)[number]['key']

/** Read-only: each doctor in the appointments table and the patients Ava booked with them. */
export function Doctors() {
  const [data, setData] = useState<DoctorsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  const fetchDoctors = useCallback(() => {
    api<DoctorsResponse>(`/api/doctors?${new URLSearchParams({ tz: TZ })}`)
      .then((r) => { setData(r); setError(null) })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => { fetchDoctors() }, [fetchDoctors])
  const load = () => { setLoading(true); fetchDoctors() }

  const doctors = useMemo(() => data?.doctors ?? [], [data])
  const q = query.trim().toLowerCase()
  const listed = doctors.filter((d) => !q || `${d.name} ${d.specialty ?? ''}`.toLowerCase().includes(q))
  // The selected doctor, or the one with the most patients.
  const current = doctors.find((d) => d.name === selected) ?? doctors[0] ?? null
  const note = (text: string) => <span className="text-xs text-ink-3">{text}</span>

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Doctors"
        subtitle={<>Patients Ava booked with each doctor, from the appointments in the clinic database. Times shown in {TZ}.</>}
        actions={
          <>
            {data && <span className="text-xs text-ink-3">Updated {fmtClock(data.as_of)}</span>}
            <GreyButton onClick={load} disabled={loading} label="Refresh doctors">
              <RefreshCw className={cx('size-4', loading && 'animate-spin')} aria-hidden /> Refresh
            </GreyButton>
          </>
        }
      />
      {error && <ErrorState message={`Couldn't load doctors: ${error}`} onRetry={load} />}

      <KpiStrip
        loading={!data && !error}
        items={[
          { label: 'Doctors', icon: <Stethoscope />, value: fmtInt(data?.doctors.length), sub: note('With at least one booking') },
          {
            label: 'Patients', icon: <UsersRound />, value: fmtInt(data?.total_patients), sub: note('Booked with any doctor'),
            hint: 'Distinct patients with at least one appointment that names a doctor.',
          },
          {
            label: 'Appointments', icon: <ClipboardList />, value: fmtInt(data?.total_appointments), sub: note('All time, any status'),
            hint: data?.without_provider ? `${data.without_provider} more appointment(s) have no doctor recorded and are not counted here.` : 'Appointments that name a doctor, any status.',
          },
          {
            label: 'Upcoming', icon: <CalendarClock />, value: fmtInt(data ? doctors.reduce((n, d) => n + d.upcoming, 0) : null),
            sub: note('Future, not cancelled'),
          },
        ]}
      />

      <div className="grid gap-4 xl:grid-cols-12">
        <Card className="flex flex-col xl:col-span-4">
          <CardHeader title="Doctors" hint="Every doctor named on an appointment, with the number of distinct patients booked with them." />
          <label className="relative mx-5 mb-3 block">
            <span className="sr-only">Search doctors</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Name or specialty"
              className="h-9 w-full rounded-xl border border-line bg-surface pr-3 pl-9 text-[13px] outline-none placeholder:text-ink-3 focus:border-brand/50 focus:ring-4 focus:ring-brand/10"
            />
          </label>
          {!data && !error ? (
            <div className="flex flex-col gap-2 px-5 pb-5">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-16" />)}</div>
          ) : listed.length === 0 ? (
            <EmptyState
              icon={<Stethoscope className="size-5" />}
              title={doctors.length ? 'No doctors match' : 'No bookings yet'}
              body={doctors.length ? 'Try another name or specialty.' : 'Doctors appear here once Ava books an appointment with them.'}
            />
          ) : (
            <ul className="flex flex-col gap-1 px-3 pb-3" aria-label="Doctors">
              {listed.map((d) => {
                const active = d === current
                return (
                  <li key={d.name}>
                    <button
                      type="button"
                      onClick={() => setSelected(d.name)}
                      aria-pressed={active}
                      className={cx(
                        'grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-brand',
                        active ? 'bg-brand-soft ring-1 ring-brand/25' : 'hover:bg-canvas',
                      )}
                    >
                      <Avatar name={d.name} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-ink">{d.name}</span>
                        <span className="block truncate text-xs text-ink-2">{d.specialty ?? 'Specialty not listed'}</span>
                      </span>
                      <span className="text-right">
                        <span className="block text-sm font-semibold text-ink tabular-nums">{fmtInt(d.patients)}</span>
                        <span className="block text-[11px] text-ink-3">patient{d.patients === 1 ? '' : 's'}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>

        {current ? (
          <DoctorPatients key={current.name} doctor={current} className="xl:col-span-8" />
        ) : (
          <Card className="flex items-center justify-center xl:col-span-8">
            {data && <EmptyState icon={<UsersRound className="size-5" />} title="No patients yet" body="Booked patients appear here per doctor." />}
          </Card>
        )}
      </div>
    </div>
  )
}

function DoctorPatients({ doctor: d, className }: { doctor: Doctor; className?: string }) {
  const [view, setView] = useState<View>('all')
  const [query, setQuery] = useState('')
  const now = useNow(60_000)
  // How many appointments each patient has with this doctor.
  const visits = useMemo(() => {
    const m = new Map<number, number>()
    d.rows.forEach((r) => m.set(r.patient_id, (m.get(r.patient_id) ?? 0) + 1))
    return m
  }, [d])
  const q = query.trim().toLowerCase()
  const rows = d.rows.filter((r) =>
    (view === 'all' || (view === 'upcoming' ? Date.parse(r.start_at) >= now && r.status !== 'cancelled' : Date.parse(r.start_at) < now)) &&
    (!q || `${r.patient} ${r.service} ${r.confirmation_code ?? ''}`.toLowerCase().includes(q)),
  )
  const stats = [
    { label: 'Patients', value: d.patients },
    { label: 'Appointments', value: d.appointments },
    { label: 'Upcoming', value: d.upcoming },
    { label: 'Booked (30d)', value: d.booked_30d },
    { label: 'Cancelled', value: d.cancelled },
  ]

  return (
    <Card className={cx('flex min-w-0 flex-col', className)}>
      <div className="flex flex-wrap items-center gap-4 px-5 pt-5 pb-4">
        <Avatar name={d.name} large />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[17px] font-semibold tracking-[-0.01em] text-ink">{d.name}</h2>
          <p className="truncate text-[13px] text-ink-2">{d.specialty ?? 'Specialty not listed'}</p>
        </div>
        <p className="flex items-center gap-1.5 text-xs text-ink-2">
          <CalendarDays className="size-3.5 text-ink-3" aria-hidden />
          {d.next_at ? <>Next: {dayLabel(d.next_at)}, {fmtClock(d.next_at)}</> : 'No upcoming appointments'}
        </p>
      </div>

      <dl className="mx-5 grid grid-cols-3 gap-2 rounded-xl bg-canvas px-4 py-3 sm:grid-cols-5">
        {stats.map((s) => (
          <div key={s.label} className="min-w-0">
            <dt className="truncate text-[11px] text-ink-3">{s.label}</dt>
            <dd className="text-lg font-semibold text-ink tabular-nums">{fmtInt(s.value)}</dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-wrap items-center gap-2 px-5 pt-4 pb-3">
        <h3 className="mr-auto text-[15px] font-semibold text-ink">Booked patients</h3>
        <Tabs label="Time" items={VIEWS} value={view} onChange={setView} />
        <label className="relative w-full sm:w-56">
          <span className="sr-only">Search this doctor's patients</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Patient, service, code"
            className="h-9 w-full rounded-xl border border-line bg-surface pr-3 pl-9 text-[13px] outline-none placeholder:text-ink-3 focus:border-brand/50 focus:ring-4 focus:ring-brand/10"
          />
        </label>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={<UsersRound className="size-5" />}
          title={q ? 'No patients match' : view === 'upcoming' ? 'No upcoming appointments' : view === 'past' ? 'No past appointments' : 'No appointments'}
          body={q ? 'Try another search.' : 'Appointments Ava books with this doctor appear here.'}
        />
      ) : (
        <div className="overflow-x-auto px-5 pb-4">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead className="text-xs text-ink-3">
              <tr>
                {['Patient', 'Service', 'Date & time', 'Status', 'Visits', 'Confirmation'].map((c) => (
                  <th key={c} className="border-b border-line py-2 pr-4 font-medium">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={cx('border-b border-line/70 last:border-0', r.status === 'cancelled' && 'text-ink-3')}>
                  <td className="py-3 pr-4">
                    <div className={cx('font-medium', r.status !== 'cancelled' && 'text-ink')}>{r.patient}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs whitespace-nowrap text-ink-3 tabular-nums">
                      {r.phone}
                      <Badge tone={r.new_patient ? 'brand' : 'neutral'}>{r.new_patient ? 'New' : 'Existing'}</Badge>
                    </div>
                  </td>
                  <td className="py-3 pr-4">{r.service}</td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <div className="font-medium text-ink">{dayLabel(r.start_at)}</div>
                    <div className="text-xs text-ink-3 tabular-nums">{fmtClock(r.start_at)}</div>
                  </td>
                  <td className="py-3 pr-4"><StatusBadge status={r.status} /></td>
                  <td className="py-3 pr-4 tabular-nums" title="Appointments this patient has with this doctor">{visits.get(r.patient_id) ?? 1}</td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <div className="font-mono text-xs">{r.confirmation_code ?? <span className="text-ink-3">—</span>}</div>
                    <div className="text-xs text-ink-3 tabular-nums">Booked {fmtDateTime(r.booked_at)}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-auto border-t border-line px-5 py-3 text-xs text-ink-3">
        {fmtInt(rows.length)} of {fmtInt(d.appointments)} appointments · {fmtInt(d.patients)} distinct patient{d.patients === 1 ? '' : 's'}
      </p>
    </Card>
  )
}

function Avatar({ name, large }: { name: string; large?: boolean }) {
  const initials = name.replace(/^dr\.?\s+/i, '').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase()
  return (
    <span
      className={cx('grid shrink-0 place-items-center rounded-full bg-brand-soft font-semibold text-brand', large ? 'size-12 text-base' : 'size-10 text-sm')}
      aria-hidden
    >
      {initials}
    </span>
  )
}
