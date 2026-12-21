import { useEffect, useState } from 'react'
import { CircleCheck, CircleX, CreditCard, Hourglass, Landmark, PlugZap, Receipt, Wallet } from 'lucide-react'
import { Badge, Card, CardHeader, EmptyState, ErrorState, KpiStrip, PageHeader, cx } from '../components/ui'
import { api, type PaymentsResponse } from '../lib/api'

const FILTERS = ['All payments', 'Successful', 'Failed', 'Pending'] as const
const COLUMNS = ['Transaction ID', 'Date', 'Customer / account', 'Description', 'Amount', 'Status']

/**
 * There is no billing provider in this codebase yet, so the backend reports `configured: false`
 * and this page shows its structure with an honest empty state; no amounts are invented.
 */
const PAYMENT_KPIS = [
  { label: 'Total Revenue', icon: <Landmark /> },
  { label: 'Current Balance', icon: <Wallet /> },
  { label: 'Total Payments', icon: <Receipt /> },
  { label: 'Successful', icon: <CircleCheck /> },
  { label: 'Failed', icon: <CircleX /> },
  { label: 'Pending', icon: <Hourglass /> },
]

export function Payments() {
  const [data, setData] = useState<PaymentsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('All payments')

  useEffect(() => {
    api<PaymentsResponse>('/api/payments').then(setData).catch((e: Error) => setError(e.message))
  }, [])

  const notConnected = <Badge tone="neutral" icon={<PlugZap className="size-3" />}>Not connected</Badge>
  const configured = data?.configured ?? false

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Payments"
        subtitle="Billing and revenue for Loriva AI."
        actions={data && !configured && notConnected}
      />
      {error && <ErrorState message={`Couldn't load payments: ${error}`} />}

      <KpiStrip
        loading={!data && !error}
        items={PAYMENT_KPIS.map(({ label, icon }) => ({
          label, icon, value: <span className="text-ink-3">—</span>, sub: notConnected,
        }))}
      />

      <Card>
        <CardHeader title="Payment History" />
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3">
          <div role="tablist" aria-label="Payment status" className="flex gap-1 rounded-xl bg-well p-1">
            {FILTERS.map((f) => (
              <button
                key={f}
                role="tab"
                type="button"
                aria-selected={filter === f}
                disabled={!configured}
                title={configured ? undefined : 'Available once a billing provider is connected'}
                onClick={() => setFilter(f)}
                className={cx(
                  'rounded-lg px-3 py-1.5 text-xs font-medium transition-all disabled:cursor-not-allowed',
                  filter === f ? 'bg-surface text-ink shadow-[var(--shadow-pill)]' : 'text-ink-2 hover:text-ink disabled:hover:text-ink-2',
                )}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto px-5">
          <table className="w-full min-w-[720px] text-left text-[13px]">
            <thead className="text-xs text-ink-3">
              <tr>{COLUMNS.map((c) => <th key={c} className="border-b border-line py-2 pr-4 font-medium">{c}</th>)}</tr>
            </thead>
          </table>
        </div>
        <EmptyState
          icon={<CreditCard className="size-5" />}
          title="No billing integration connected"
          body={
            <>
              {data?.message ?? 'Checking billing status…'} Transactions, revenue and balances will appear
              here with status and date filters once the backend reads them from the provider.
            </>
          }
        />
      </Card>
    </div>
  )
}
