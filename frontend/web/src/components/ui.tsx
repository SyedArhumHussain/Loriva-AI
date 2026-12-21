import type { ReactNode } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Info } from 'lucide-react'
import type { StreamStatus } from '../hooks/useLiveStream'
import { SECONDARY_BUTTON } from '../lib/styles'

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ')
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cx('rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]', className)}>
      {children}
    </section>
  )
}

export function CardHeader({ title, hint, actions }: { title: string; hint?: string; actions?: ReactNode }) {
  return (
    <header className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
        {hint && <InfoTip text={hint} />}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </header>
  )
}

export function IconButton({ label, onClick, active, children }: {
  label: string; onClick: () => void; active?: boolean; children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={cx(
        'grid size-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-well hover:text-ink focus-visible:outline-2 focus-visible:outline-brand',
        active && 'bg-well text-ink',
      )}
    >
      {children}
    </button>
  )
}

export function InfoTip({ text }: { text: string }) {
  return (
    <span className="group relative inline-flex">
      <button type="button" aria-label={text} className="text-ink-3 hover:text-ink-2 focus-visible:outline-2 focus-visible:outline-brand rounded">
        <Info className="size-3.5" />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute top-6 left-1/2 z-30 w-64 -translate-x-1/2 rounded-lg bg-ink px-3 py-2 text-xs leading-relaxed font-normal text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
      >
        {text}
      </span>
    </span>
  )
}

/** Delta chip as in the reference. `goodWhen` says which direction is an improvement. */
export function Delta({ value, goodWhen = 'up' }: { value: number | null; goodWhen?: 'up' | 'down' }) {
  if (value == null || !isFinite(value)) {
    return <span className="text-xs text-ink-3">No prior data</span>
  }
  const up = value >= 0
  const good = Math.abs(value) < 0.05 ? null : (up ? goodWhen === 'up' : goodWhen === 'down')
  const Icon = up ? ArrowUp : ArrowDown
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span
        className={cx(
          'inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-medium tabular-nums',
          good === null ? 'bg-well text-ink-2' : good ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad',
        )}
      >
        <Icon className="size-3" strokeWidth={2.5} aria-hidden />
        {Math.abs(value).toFixed(1)}%
      </span>
      <span className="truncate text-xs text-ink-3">vs prev. period</span>
    </span>
  )
}

export interface Kpi {
  label: string
  value: ReactNode
  sub?: ReactNode
  hint?: string
  icon?: ReactNode
}

/** A row of KPI cards: icon chip and label, a large figure, then a sub-line (delta or note). */
export function KpiStrip({ items, loading }: { items: Kpi[]; loading?: boolean }) {
  return (
    <div className={cx('grid grid-cols-2 gap-3', items.length === 4 ? 'lg:grid-cols-4' : 'md:grid-cols-3 2xl:grid-cols-6')}>
      {items.map((k) => (
        <Card key={k.label} className="flex min-w-0 flex-col gap-3 p-4">
          <div className="flex min-w-0 items-center gap-2.5 text-[13px] text-ink-2">
            {k.icon && (
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand [&>svg]:size-4" aria-hidden>
                {k.icon}
              </span>
            )}
            <span className="truncate">{k.label}</span>
            {k.hint && <InfoTip text={k.hint} />}
          </div>
          {loading ? (
            <div className="flex flex-col gap-2">
              <div className="skeleton h-8 w-24" />
              <div className="skeleton h-4 w-32" />
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="truncate text-[28px] leading-8 font-semibold tracking-[-0.03em] text-ink tabular-nums">{k.value}</div>
              <div className="flex min-h-5 min-w-0 items-center">{k.sub}</div>
            </div>
          )}
        </Card>
      ))}
    </div>
  )
}

export type Tone = 'good' | 'bad' | 'warn' | 'neutral' | 'brand' | 'info' | 'ink' | 'outline'

const toneClass: Record<Tone, string> = {
  good: 'bg-good-soft text-good',
  bad: 'bg-bad-soft text-bad',
  warn: 'bg-warn-soft text-warn',
  neutral: 'bg-well text-ink-2',
  brand: 'bg-brand-soft text-brand',
  info: 'bg-info-soft text-info',
  ink: 'bg-ink text-white',
  outline: 'bg-surface text-brand ring-1 ring-inset ring-brand/40',
}

export function Badge({ tone, icon, children }: { tone: Tone; icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap', toneClass[tone])}>
      {icon}
      {children}
    </span>
  )
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <div className="mb-1 grid size-11 place-items-center rounded-xl bg-brand-soft text-brand">{icon}</div>
      <p className="text-sm font-medium text-ink">{title}</p>
      <div className="max-w-sm text-[13px] leading-relaxed text-ink-2">{body}</div>
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-xl border border-bad/20 bg-bad-soft px-4 py-3 text-sm text-bad">
      <AlertTriangle className="size-4 shrink-0" aria-hidden />
      <span className="flex-1">{message}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="rounded-md px-2 py-1 font-medium underline-offset-2 hover:underline">
          Retry
        </button>
      )}
    </div>
  )
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-1 flex flex-wrap items-center justify-between gap-4 border-b border-line pb-5">
      <div className="min-w-0">
        <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.02em] text-ink">{title}</h1>
        {subtitle && <div className="mt-1 text-[13px] text-ink-2">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function GreyButton({ children, onClick, disabled, label }: {
  children: ReactNode; onClick?: () => void; disabled?: boolean; label?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={SECONDARY_BUTTON}
    >
      {children}
    </button>
  )
}

/** White "Live" pill for page headers: the state of the shared live-calls feed. */
export function LivePill({ status }: { status: StreamStatus }) {
  const map = {
    live: { dot: 'bg-brand-bright', label: 'Live' },
    connecting: { dot: 'bg-ink-3', label: 'Connecting' },
    reconnecting: { dot: 'bg-warn', label: 'Reconnecting' },
  }[status]
  return (
    <span role="status" aria-live="polite" className="inline-flex h-9 items-center gap-2 rounded-full border border-line bg-surface px-3.5 text-[13px] font-medium text-ink shadow-[var(--shadow-card)]">
      <span className={cx('size-2 rounded-full', map.dot, status !== 'live' && 'animate-pulse')} aria-hidden />
      {map.label}
    </span>
  )
}
