import { useState } from 'react'
import { CalendarClock, CalendarDays, CalendarPlus, CalendarRange, CalendarSync, CalendarX, ClipboardList, RefreshCw } from 'lucide-react'
import { AppointmentList } from '../components/AppointmentList'
import { Card, CardHeader, EmptyState, GreyButton, KpiStrip, PageHeader, cx } from '../components/ui'
import type { AppointmentsResponse } from '../lib/api'
import { fmtClock, fmtDateTime, fmtInt } from '../lib/format'
import { TZ } from '../lib/range'

/** Read-only: appointments and waitlist entries Ava recorded in Postgres. Changes go through the clinic system. */
export function Appointments() {
  const [data, setData] = useState<AppointmentsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  const load = () => setReloadKey((k) => k + 1)

  const k = data?.kpi
  const kpiValue = (n: number | undefined) => (n == null ? '—' : fmtInt(n))
  const sub = (text: string) => <span className="text-xs text-ink-3">{text}</span>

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

      <KpiStrip
        loading={!data}
        items={[
          { label: 'Today', icon: <CalendarDays />, value: kpiValue(k?.today), sub: sub('Not cancelled'), hint: 'Booked or rescheduled appointments starting today in your time zone.' },
          { label: 'Next 7 Days', icon: <CalendarRange />, value: kpiValue(k?.next_7d), sub: sub('Not cancelled'), hint: 'Booked or rescheduled appointments starting in the next 7 days.' },
          { label: 'Upcoming', icon: <CalendarClock />, value: kpiValue(k?.upcoming), sub: sub('All future'), hint: 'All future appointments that are not cancelled.' },
          { label: 'Booked (30d)', icon: <CalendarPlus />, value: kpiValue(k?.booked_30d), sub: sub('By Ava'), hint: 'Appointments Ava booked on calls in the last 30 days, by booking date, any status.' },
          { label: 'Rescheduled', icon: <CalendarSync />, value: kpiValue(k?.rescheduled), sub: sub('All time'), hint: 'Appointments a caller moved to a new time. They keep their row with the new time.' },
          { label: 'Cancelled', icon: <CalendarX />, value: kpiValue(k?.cancelled), sub: sub('All time'), hint: 'Appointments a caller cancelled through Ava.' },
        ]}
      />

      <AppointmentList reloadKey={reloadKey} onData={setData} onLoadingChange={setLoading} />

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
