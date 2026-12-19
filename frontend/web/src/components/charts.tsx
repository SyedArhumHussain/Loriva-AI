import { useState, type ReactNode } from 'react'
import { BarChart3, Table2 } from 'lucide-react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
  type TooltipContentProps,
} from 'recharts'
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent'
import { Card, CardHeader, IconButton, cx } from './ui'

export interface SeriesDef {
  key: string
  label: string
  color: string // CSS var reference, e.g. var(--color-s1)
  format?: (v: number | null) => string
}

const AXIS = { fontSize: 11, fill: 'var(--color-ink-3)' }

export function Legend({ series }: { series: SeriesDef[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 pb-2 text-xs text-ink-2">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: s.color }} aria-hidden />
          {s.label}
        </li>
      ))}
    </ul>
  )
}

/** Chart card with a chart/table toggle so every figure has an accessible table view. */
export function ChartCard({
  title, hint, series, rows, columns, children, empty, className,
}: {
  title: string
  hint?: string
  series?: SeriesDef[]
  rows: Record<string, unknown>[]
  columns: { key: string; label: string; format?: (v: never) => string }[]
  children: ReactNode
  empty?: ReactNode
  className?: string
}) {
  const [table, setTable] = useState(false)
  return (
    <Card className={cx('flex min-w-0 flex-col', className)}>
      <CardHeader
        title={title}
        hint={hint}
        actions={!empty && (
          <IconButton label={table ? 'Show chart' : 'Show as table'} onClick={() => setTable((t) => !t)} active={table}>
            {table ? <BarChart3 className="size-4" /> : <Table2 className="size-4" />}
          </IconButton>
        )}
      />
      {empty ? (
        <div className="flex flex-1 items-center justify-center">{empty}</div>
      ) : table ? (
        <div className="max-h-72 overflow-auto px-5 pb-4">
          <table className="w-full text-left text-[13px] tabular-nums">
            <thead className="sticky top-0 bg-surface text-xs text-ink-3">
              <tr>{columns.map((c) => <th key={c.key} className="py-2 pr-3 font-medium">{c.label}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  {columns.map((c) => (
                    <td key={c.key} className="py-1.5 pr-3 text-ink">
                      {c.format ? c.format(r[c.key] as never) : String(r[c.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          {series && series.length > 1 && <Legend series={series} />}
          <div className="flex-1 px-2 pb-3">{children}</div>
        </>
      )}
    </Card>
  )
}

function TooltipBox({ title, series, payload }: { title: string; series: SeriesDef[]; payload: Record<string, unknown> }) {
  return (
    <div className="min-w-40 rounded-xl bg-ink px-3 py-2 text-xs text-white shadow-xl">
      <p className="mb-1.5 font-medium text-white/70">{title}</p>
      {[...series].reverse().map((s) => (
        <p key={s.key} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-[2px]" style={{ background: s.color }} aria-hidden />
            {s.label}
          </span>
          <span className="font-medium tabular-nums">
            {(s.format ?? ((v) => (v == null ? '—' : String(v))))(payload[s.key] as number | null)}
          </span>
        </p>
      ))}
    </div>
  )
}

function makeTooltip(series: SeriesDef[], labelOf: (row: Record<string, unknown>) => string) {
  return function ChartTooltip({ active, payload }: TooltipContentProps<ValueType, NameType>) {
    if (!active || !payload?.length) return null
    const row = payload[0].payload as Record<string, unknown>
    return <TooltipBox title={labelOf(row)} series={series} payload={row} />
  }
}

export function StackedBars({
  data, series, xKey, xFormat, labelOf, yFormat, height = 240,
}: {
  data: Record<string, unknown>[]
  series: SeriesDef[]
  xKey: string
  xFormat: (v: string) => string
  labelOf: (row: Record<string, unknown>) => string
  yFormat?: (v: number) => string
  height?: number
}) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }} barCategoryGap="22%">
        <CartesianGrid vertical={false} stroke="var(--color-line)" />
        <XAxis dataKey={xKey} tickFormatter={xFormat} tick={AXIS} tickLine={false} axisLine={false} minTickGap={18} />
        <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} allowDecimals={false} tickFormatter={yFormat} />
        <Tooltip content={makeTooltip(series, labelOf)} cursor={{ fill: 'var(--color-canvas)' }} />
        {series.map((s, i) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            stackId="a"
            fill={s.color}
            stroke="var(--color-surface)"
            strokeWidth={1}
            radius={i === series.length - 1 ? [4, 4, 0, 0] : 0}
            maxBarSize={28}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ResponsiveContainer>
  )
}

/** Trend lines with the reference's soft fill under each line. One unit (ms) → one axis. */
export function TrendLines({
  data, series, xKey, xFormat, labelOf, yFormat, height = 240,
}: {
  data: Record<string, unknown>[]
  series: (SeriesDef & { soft: string })[]
  xKey: string
  xFormat: (v: string) => string
  labelOf: (row: Record<string, unknown>) => string
  yFormat?: (v: number) => string
  height?: number
}) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
        <defs>
          {series.map((s) => (
            <linearGradient key={s.key} id={`fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.soft} stopOpacity={0.9} />
              <stop offset="100%" stopColor={s.soft} stopOpacity={0.1} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid vertical={false} stroke="var(--color-line)" />
        <XAxis dataKey={xKey} tickFormatter={xFormat} tick={AXIS} tickLine={false} axisLine={false} minTickGap={18} />
        <YAxis tick={AXIS} tickLine={false} axisLine={false} width={52} tickFormatter={yFormat} />
        <Tooltip content={makeTooltip(series, labelOf)} cursor={{ stroke: 'var(--color-ink-3)', strokeDasharray: '3 3' }} />
        {series.map((s) => {
          // Sparse data (few buckets with turns) gets point markers, or a lone point would be invisible.
          const points = data.filter((d) => d[s.key] != null).length
          return (
          <Area
            key={s.key}
            type="stepAfter"
            dataKey={s.key}
            stroke={s.color}
            strokeWidth={2}
            fill={`url(#fill-${s.key})`}
            connectNulls
            dot={points <= 12 ? { r: 4, strokeWidth: 2, stroke: 'var(--color-surface)', fill: s.color } : false}
            activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--color-surface)' }}
            isAnimationActive={false}
          />
          )
        })}
      </AreaChart>
    </ResponsiveContainer>
  )
}
