import { useMemo } from 'react'
import {
  AudioLines, BarChart3, CheckCheck, CircleCheck, CircleX, Clock, Coins, Mic, PhoneCall, PhoneMissed, Radio, RefreshCw, Sparkles, Timer,
} from 'lucide-react'
import { ChartCard, StackedBars, TrendLines, type SeriesDef } from './charts'
import { RangePicker } from './RangePicker'
import {
  Card, CardHeader, Delta, EmptyState, ErrorState, GreyButton, KpiStrip, cx, type Kpi,
} from './ui'
import { useAnalytics } from '../hooks/useAnalytics'
import type { Analytics, LiveSnapshot } from '../lib/api'
import { fmtBucket, fmtCompact, fmtDuration, fmtInt, fmtMs, pctChange } from '../lib/format'
import type { DateRange } from '../lib/range'

const NO_DATA_BODY = (
  <>
    Calls are recorded when they end, once the updated voice agent is running. Pick a wider range,
    or place a test call.
  </>
)

/**
 * Call performance analytics for a date range: call outcome KPIs, voice-pipeline latency and token
 * KPIs, then the charts. Shown on the Live calls page.
 */
export function CallPerformance({ range, onRange, live }: { range: DateRange; onRange: (r: DateRange) => void; live: LiveSnapshot | null }) {
  const { data, error, loading, reload } = useAnalytics(range)
  const active = live?.calls.length ?? null
  const showSkeleton = loading && !data

  return (
    <section className="flex flex-col gap-4" aria-labelledby="perf-title">
      <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="perf-title" className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Call performance</h2>
          <p className="mt-0.5 text-[13px] text-ink-2">
            {data ? `Ended calls in this range · ${data.range.bucket === 'hour' ? 'hourly' : 'daily'} buckets · ${data.range.tz}` : 'Voice agent analytics'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <GreyButton onClick={reload} label="Refresh analytics" disabled={loading}>
            <RefreshCw className={cx('size-4', loading && 'animate-spin')} aria-hidden />
            <span className="hidden sm:inline">Refresh</span>
          </GreyButton>
          <RangePicker value={range} onChange={onRange} />
        </div>
      </div>

      {error && <ErrorState message={`Couldn't load analytics: ${error}`} onRetry={reload} />}

      <CallKpis data={data} active={active} loading={showSkeleton} />
      <AiKpis data={data} loading={showSkeleton} />

      {showSkeleton ? (
        <div className="grid gap-4 lg:grid-cols-3">
          {[0, 1, 2].map((i) => <Card key={i} className="h-80 p-5"><div className="skeleton h-full w-full" /></Card>)}
        </div>
      ) : data ? (
        <Charts data={data} />
      ) : null}
    </section>
  )
}

function CallKpis({ data, active, loading }: { data: Analytics | null; active: number | null; loading: boolean }) {
  const c = data?.current
  const p = data?.previous
  const items: Kpi[] = [
    {
      label: 'Total Calls', icon: <PhoneCall />, value: fmtInt(c ? c.completed + (active ?? 0) : null),
      sub: <Delta value={pctChange(c?.completed, p?.completed)} />,
      hint: 'Calls that started in this range and have ended, plus calls in progress right now. The change compares ended calls with the previous period of equal length.',
    },
    {
      label: 'Successful', icon: <CircleCheck />, value: fmtInt(c?.successful), sub: <Delta value={pctChange(c?.successful, p?.successful)} />,
      hint: 'Ended calls where the caller spoke at least once and the voice pipeline had no unrecoverable error.',
    },
    {
      label: 'Failed', icon: <CircleX />, value: fmtInt(c?.failed), sub: <Delta value={pctChange(c?.failed, p?.failed)} goodWhen="down" />,
      hint: 'Calls that ended because of an unrecoverable LLM, speech-to-text or text-to-speech error.',
    },
    {
      label: 'Missed', icon: <PhoneMissed />, value: fmtInt(c?.missed), sub: <Delta value={pctChange(c?.missed, p?.missed)} goodWhen="down" />,
      hint: 'Calls where the caller left before saying anything. Calls that never reached the agent are not visible to it and are not counted.',
    },
    {
      label: 'Active Calls', icon: <Radio />, value: fmtInt(active),
      sub: <span className="text-xs text-ink-3">Right now, from LiveKit</span>,
      hint: 'Calls in progress at this moment. Not affected by the date range.',
    },
    {
      label: 'Completed', icon: <CheckCheck />, value: fmtInt(c?.completed), sub: <Delta value={pctChange(c?.completed, p?.completed)} />,
      hint: 'Calls that started in this range and have ended.',
    },
  ]
  return <KpiStrip items={items} loading={loading} />
}

function AiKpis({ data, loading }: { data: Analytics | null; loading: boolean }) {
  const l = data?.latency
  const pl = data?.previous_latency
  const c = data?.current
  const p = data?.previous
  const tokens = c ? c.prompt_tokens + c.completion_tokens : null
  const prevTokens = p ? p.prompt_tokens + p.completion_tokens : null
  const items: Kpi[] = [
    {
      label: 'Avg LLM TTFT', icon: <Sparkles />, value: fmtMs(l?.llm_ttft_ms), sub: <Delta value={pctChange(l?.llm_ttft_ms, pl?.llm_ttft_ms)} goodWhen="down" />,
      hint: 'Time from sending a request to the LLM until its first token arrives, averaged over agent turns.',
    },
    {
      label: 'Avg End-to-End', icon: <Timer />, value: fmtMs(l?.e2e_ms),
      sub: l?.e2e_p95_ms != null
        ? <span className="text-xs text-ink-3">p95 {fmtMs(l.e2e_p95_ms)}</span>
        : <Delta value={null} />,
      hint: 'Caller stops speaking → agent audio starts: end-of-turn delay + LLM time to first token + TTS time to first byte (LiveKit\'s definition). Only turns with all three measurements count.',
    },
    {
      label: 'Avg Call Duration', icon: <Clock />, value: fmtDuration(c?.avg_duration_s),
      sub: <Delta value={pctChange(c?.avg_duration_s, p?.avg_duration_s)} />,
    },
    {
      label: 'STT Latency', icon: <Mic />, value: fmtMs(l?.stt_ms), sub: <Delta value={pctChange(l?.stt_ms, pl?.stt_ms)} goodWhen="down" />,
      hint: 'Time from the end of the caller\'s speech to the final transcript, averaged over turns.',
    },
    {
      label: 'TTS Latency', icon: <AudioLines />, value: fmtMs(l?.tts_ttfb_ms), sub: <Delta value={pctChange(l?.tts_ttfb_ms, pl?.tts_ttfb_ms)} goodWhen="down" />,
      hint: 'Time from sending text to the TTS provider until the first audio byte, averaged over agent turns.',
    },
    {
      label: 'LLM Tokens', icon: <Coins />, value: fmtCompact(tokens),
      sub: <Delta value={pctChange(tokens, prevTokens)} goodWhen="down" />,
      hint: 'Input plus output tokens across all LLM requests in this range.',
    },
  ]
  return <KpiStrip items={items} loading={loading} />
}

const CALL_SERIES: SeriesDef[] = [
  { key: 'successful', label: 'Successful', color: 'var(--color-s1)', format: (v) => fmtInt(v) },
  { key: 'failed', label: 'Failed', color: 'var(--color-s2)', format: (v) => fmtInt(v) },
  { key: 'missed', label: 'Missed', color: 'var(--color-s3)', format: (v) => fmtInt(v) },
]
const LAT_SERIES = [
  { key: 'e2e_ms', label: 'End-to-end', color: 'var(--color-s1)', soft: 'var(--color-s1-soft)', format: fmtMs },
  { key: 'llm_ttft_ms', label: 'LLM TTFT', color: 'var(--color-s3)', soft: 'var(--color-s3-soft)', format: fmtMs },
]
const TOKEN_SERIES: SeriesDef[] = [
  { key: 'prompt_tokens', label: 'Input tokens', color: 'var(--color-s1)', format: (v) => fmtInt(v) },
  { key: 'completion_tokens', label: 'Output tokens', color: 'var(--color-s3)', format: (v) => fmtInt(v) },
]

function Charts({ data }: { data: Analytics }) {
  const bucket = data.range.bucket
  const xFormat = (v: string) => fmtBucket(v, bucket)
  const labelOf = (r: Record<string, unknown>) =>
    new Date(r.t as string).toLocaleString([], bucket === 'hour'
      ? { weekday: 'short', hour: 'numeric', minute: '2-digit' }
      : { weekday: 'short', month: 'short', day: 'numeric' })
  const rows = data.series as unknown as Record<string, unknown>[]
  const noCalls = data.current.completed === 0
  const noTurns = data.latency.turns === 0
  const empty = (title: string) => <EmptyState icon={<BarChart3 className="size-5" />} title={title} body={NO_DATA_BODY} />
  const timeCol = { key: 't', label: bucket === 'hour' ? 'Hour' : 'Day', format: (v: string) => labelOf({ t: v }) }

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-12">
        <OutcomeBreakdown data={data} className="lg:col-span-5" />
        <ChartCard
          className="lg:col-span-7"
          title="Calls Over Time"
          hint="Ended calls per bucket, split by outcome. The same counts cover successful vs. failed calls and overall call volume."
          series={CALL_SERIES}
          rows={rows}
          columns={[timeCol, ...CALL_SERIES.map((s) => ({ key: s.key, label: s.label, format: fmtInt }))]}
          empty={noCalls && empty('No calls in this range')}
        >
          <StackedBars data={rows} series={CALL_SERIES} xKey="t" xFormat={xFormat} labelOf={labelOf} />
        </ChartCard>
      </div>
      <div className="grid gap-4 lg:grid-cols-12">
        <ChartCard
          className="lg:col-span-5"
          title="Response Latency Trend (ms)"
          hint="Average per bucket, in milliseconds. Gaps mean no agent turns in that bucket."
          series={LAT_SERIES}
          rows={rows}
          columns={[timeCol, ...LAT_SERIES.map((s) => ({ key: s.key, label: s.label, format: fmtMs }))]}
          empty={noTurns && empty('No latency measurements yet')}
        >
          <TrendLines data={rows} series={LAT_SERIES} xKey="t" xFormat={xFormat} labelOf={labelOf} yFormat={(v) => fmtCompact(v)} />
        </ChartCard>
        <LatencyByStage data={data} className="lg:col-span-3" />
        <TokenUsage data={data} rows={rows} xFormat={xFormat} labelOf={labelOf} timeCol={timeCol} className="lg:col-span-4" />
      </div>
    </>
  )
}

/** Funnel card in the reference's style: hatched columns with solid bars and percentage chips. */
function OutcomeBreakdown({ data, className }: { data: Analytics; className?: string }) {
  const c = data.current
  const cols = [
    { label: 'All calls', value: c.completed, base: true },
    { label: 'Successful', value: c.successful },
    { label: 'Failed', value: c.failed },
    { label: 'Missed', value: c.missed },
  ]
  return (
    <Card className={cx('flex flex-col', className)}>
      <CardHeader title="Call Outcome Breakdown" hint="Share of ended calls in this range by outcome." />
      {c.completed === 0 ? (
        <div className="flex flex-1 items-center"><EmptyState icon={<BarChart3 className="size-5" />} title="No calls in this range" body={NO_DATA_BODY} /></div>
      ) : (
        <ul className="grid flex-1 grid-cols-4 gap-2 px-5 pb-4" aria-label="Call outcomes">
          {cols.map((col) => {
            const pct = (col.value / c.completed) * 100
            return (
              <li key={col.label} className="flex min-w-0 flex-col items-center gap-2">
                <div className={cx('relative flex h-56 w-full items-end overflow-hidden rounded-xl', col.base ? 'bg-brand-soft' : 'hatch')}>
                  {!col.base && col.value === 0 ? (
                    <div className="flex w-full flex-col items-center pb-3">
                      <span className="mb-2 rounded-full bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink-2 shadow-[var(--shadow-pill)] tabular-nums">0%</span>
                      <span className="text-[13px] font-medium text-ink-2 tabular-nums">0</span>
                    </div>
                  ) : (
                    <div
                      className={cx('relative flex w-full flex-col items-center justify-end rounded-xl pb-3 transition-[height] duration-500', col.base ? 'h-full' : 'bg-brand')}
                      style={col.base ? undefined : { height: `${Math.max(pct, 12)}%` }}
                    >
                      {!col.base && (
                        <span className="absolute -top-8 rounded-full bg-surface px-1.5 py-0.5 text-[11px] font-medium text-brand shadow-[var(--shadow-pill)] tabular-nums">
                          {pct.toFixed(1)}%
                        </span>
                      )}
                      <span className={cx('text-[13px] font-medium tabular-nums', col.base ? 'text-ink' : 'text-white')}>{fmtInt(col.value)}</span>
                      <span className={cx('mt-1 h-0.5 w-5 rounded-full', col.base ? 'bg-brand' : 'bg-white/70')} aria-hidden />
                    </div>
                  )}
                </div>
                <span className="truncate text-xs text-ink-2">{col.label}</span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

/** Horizontal bars like the reference's "Spend by Channel"; the slowest stage is highlighted. */
function LatencyByStage({ data, className }: { data: Analytics; className?: string }) {
  const l = data.latency
  const stages = useMemo(() => [
    { label: 'Speech-to-text', value: l.stt_ms },
    { label: 'End of turn', value: l.eou_delay_ms },
    { label: 'LLM first token', value: l.llm_ttft_ms },
    { label: 'TTS first byte', value: l.tts_ttfb_ms },
  ], [l])
  const max = Math.max(...stages.map((s) => s.value ?? 0), 1)
  const slowest = stages.reduce((a, b) => ((b.value ?? -1) > (a.value ?? -1) ? b : a))
  return (
    <Card className={cx('flex flex-col', className)}>
      <CardHeader title="Latency by Stage" hint="Average per agent turn, in milliseconds. End of turn includes speech-to-text, so the stages overlap and don't add up to end-to-end." />
      {l.turns === 0 ? (
        <div className="flex flex-1 items-center"><EmptyState icon={<BarChart3 className="size-5" />} title="No measurements yet" body="Appears after the first recorded agent turn." /></div>
      ) : (
        <ul className="flex flex-1 flex-col justify-center gap-4 px-5 pb-5">
          {stages.map((s) => {
            const hi = s === slowest
            return (
              <li key={s.label} className="grid gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="text-ink-2">{s.label}</span>
                  <span className={cx('tabular-nums', hi ? 'font-medium text-ink' : 'text-ink-2')}>{fmtMs(s.value)}</span>
                </div>
                <div className="h-3 rounded-[4px] bg-canvas">
                  <div
                    className="h-full rounded-[4px]"
                    style={{
                      width: `${((s.value ?? 0) / max) * 100}%`,
                      background: hi
                        ? 'repeating-linear-gradient(135deg, var(--color-s1) 0 3px, var(--color-s1-mid) 3px 6px)'
                        : 'var(--color-s1-soft)',
                    }}
                  />
                </div>
              </li>
            )
          })}
          <li className="text-[11px] text-ink-3">{fmtInt(l.turns)} agent turns measured</li>
        </ul>
      )}
    </Card>
  )
}

function TokenUsage({ data, rows, xFormat, labelOf, timeCol, className }: {
  data: Analytics
  rows: Record<string, unknown>[]
  xFormat: (v: string) => string
  labelOf: (r: Record<string, unknown>) => string
  timeCol: { key: string; label: string; format: (v: string) => string }
  className?: string
}) {
  const c = data.current
  const stats = [
    { label: 'Input', value: c.prompt_tokens },
    { label: 'Output', value: c.completion_tokens },
    { label: 'Total', value: c.prompt_tokens + c.completion_tokens },
    { label: 'Requests', value: c.llm_requests },
  ]
  return (
    <ChartCard
      className={className}
      title="LLM Token Usage"
      hint="Tokens summed over all LLM requests, including fallback models. Cached input tokens are included in input."
      series={TOKEN_SERIES}
      rows={rows}
      columns={[timeCol, ...TOKEN_SERIES.map((s) => ({ key: s.key, label: s.label, format: fmtInt }))]}
      empty={c.llm_requests === 0 && <EmptyState icon={<BarChart3 className="size-5" />} title="No LLM usage yet" body={NO_DATA_BODY} />}
    >
      <dl className="mx-3 mb-2 grid grid-cols-4 gap-2 rounded-xl bg-canvas px-3 py-2">
        {stats.map((s) => (
          <div key={s.label} className="min-w-0">
            <dt className="text-[11px] text-ink-3">{s.label}</dt>
            <dd className="truncate text-sm font-medium tabular-nums" title={fmtInt(s.value)}>{fmtCompact(s.value)}</dd>
          </div>
        ))}
      </dl>
      <StackedBars data={rows} series={TOKEN_SERIES} xKey="t" xFormat={xFormat} labelOf={labelOf} yFormat={(v) => fmtCompact(v)} height={190} />
    </ChartCard>
  )
}
