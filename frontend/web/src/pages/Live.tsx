import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Bot, CheckCircle2, CircleAlert, Globe, Headphones, Loader2, PhoneCall, PhoneIncoming, PhoneOff, Radio, UserRound, XCircle,
} from 'lucide-react'
import { Badge, Card, CardHeader, EmptyState, ErrorState, KpiStrip, PageHeader, cx, type Tone } from '../components/ui'
import { useLiveTranscript, type Utterance } from '../hooks/useLiveTranscript'
import type { StreamStatus } from '../hooks/useLiveStream'
import { api, type LiveCall, type LiveSnapshot, type RecentCall } from '../lib/api'
import { fmtClock, fmtDateTime, fmtDuration, fmtInt, shortId } from '../lib/format'

const RECENT_WINDOW_MS = 60 * 60 * 1000

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(t)
  }, [intervalMs])
  return now
}

function useRecent(liveIds: string) {
  const [recent, setRecent] = useState<RecentCall[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    // Refetch when the set of live calls changes. The agent saves a call when its job ends, which
    // can be ~30 s after hang-up (LiveKit's room departure timeout), so follow up a few times.
    const load = () => api<{ calls: RecentCall[] }>('/api/live/recent?limit=50')
      .then((r) => { setRecent(r.calls); setError(null) })
      .catch((e: Error) => setError(e.message))
    const timers = [1500, 15_000, 35_000, 60_000].map((ms) => window.setTimeout(load, ms))
    const i = window.setInterval(load, 60_000)
    return () => { timers.forEach(window.clearTimeout); window.clearInterval(i) }
  }, [liveIds])
  return { recent, error }
}

export function Live({ snapshot, status }: { snapshot: LiveSnapshot | null; status: StreamStatus }) {
  const calls = useMemo(() => snapshot?.calls ?? [], [snapshot])
  const [selected, setSelected] = useState<string | null>(null)
  const [selectedEnded, setSelectedEnded] = useState(false)
  const now = useNow()
  const liveIds = calls.map((c) => c.id).join(',')
  const { recent, error: recentError } = useRecent(liveIds)

  // Auto-select the first call; mark the open one as ended when it leaves the live list.
  useEffect(() => {
    if (!snapshot) return
    if (selected && !calls.some((c) => c.id === selected)) setSelectedEnded(true)
    if (!selected && calls.length) { setSelected(calls[0].id); setSelectedEnded(false) }
  }, [snapshot, calls, selected])

  const recentCount = recent?.filter((r) => now - new Date(r.ended_at).getTime() < RECENT_WINDOW_MS).length ?? null
  const selectedCall = calls.find((c) => c.id === selected) ?? null

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Live Calls"
        subtitle="Calls in progress right now. Transcripts stream live and are never stored."
        actions={<ConnectionPill status={status} />}
      />
      {snapshot?.error && <ErrorState message={snapshot.error} />}

      <KpiStrip
        loading={!snapshot}
        items={[
          { label: 'Active Calls', value: fmtInt(calls.length), sub: <span className="text-xs text-ink-3">In progress now</span> },
          { label: 'Incoming', value: fmtInt(calls.filter((c) => c.state === 'incoming').length), sub: <span className="text-xs text-ink-3">Ringing or waiting for the agent</span>, hint: 'SIP calls still ringing, or rooms the agent has not joined yet.' },
          { label: 'Ongoing', value: fmtInt(calls.filter((c) => c.state === 'ongoing').length), sub: <span className="text-xs text-ink-3">Caller talking with Ava</span> },
          { label: 'Completed (1h)', value: fmtInt(recentCount), sub: <span className="text-xs text-ink-3">Ended in the last hour</span>, hint: 'Calls that ended in the last 60 minutes, from the call log.' },
        ]}
      />

      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="flex min-h-[420px] flex-col lg:col-span-5">
          <CardHeader title="Active Calls" hint="Caller numbers are masked. Durations count from when the call's room opened." />
          {!snapshot ? (
            <div className="flex flex-col gap-2 px-5 pb-5">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-16" />)}</div>
          ) : calls.length === 0 ? (
            <div className="flex flex-1 items-center">
              <EmptyState icon={<PhoneCall className="size-5" />} title="No active calls" body="New calls appear here automatically as soon as they connect." />
            </div>
          ) : (
            <ul className="flex flex-col gap-1 px-3 pb-3" aria-label="Active calls">
              {calls.map((c) => (
                <li key={c.id}>
                  <CallRow call={c} now={now} selected={c.id === selected}
                    onSelect={() => { setSelected(c.id); setSelectedEnded(false) }} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <ConversationViewer
          key={selected ?? 'none'}
          callId={selected}
          call={selectedCall}
          ended={selectedEnded}
          now={now}
          className="lg:col-span-7"
        />
      </div>

      <RecentTable recent={recent} error={recentError} />
    </div>
  )
}

function ConnectionPill({ status }: { status: StreamStatus }) {
  const map = {
    live: { tone: 'good' as Tone, label: 'Live', icon: <Radio className="size-3.5" /> },
    connecting: { tone: 'neutral' as Tone, label: 'Connecting', icon: <Loader2 className="size-3.5 animate-spin" /> },
    reconnecting: { tone: 'warn' as Tone, label: 'Reconnecting', icon: <Loader2 className="size-3.5 animate-spin" /> },
  }[status]
  return <span role="status" aria-live="polite"><Badge tone={map.tone} icon={map.icon}>{map.label}</Badge></span>
}

const AGENT_STATE: Record<string, { label: string; tone: Tone }> = {
  initializing: { label: 'Starting', tone: 'neutral' },
  listening: { label: 'Listening', tone: 'info' },
  thinking: { label: 'Thinking', tone: 'warn' },
  speaking: { label: 'Speaking', tone: 'brand' },
}

function AgentStateBadge({ state }: { state: string | null }) {
  if (!state) return <Badge tone="neutral" icon={<Bot className="size-3" />}>No agent</Badge>
  const s = AGENT_STATE[state] ?? { label: state, tone: 'neutral' as Tone }
  return <Badge tone={s.tone} icon={<Bot className="size-3" />}>{s.label}</Badge>
}

function CallStateBadge({ state }: { state: LiveCall['state'] }) {
  if (state === 'incoming') return <Badge tone="warn" icon={<PhoneIncoming className="size-3" />}>Incoming</Badge>
  if (state === 'ending') return <Badge tone="neutral" icon={<PhoneOff className="size-3" />}>Ending</Badge>
  return <Badge tone="good" icon={<PhoneCall className="size-3" />}>Ongoing</Badge>
}

function CallRow({ call, now, selected, onSelect }: { call: LiveCall; now: number; selected: boolean; onSelect: () => void }) {
  const seconds = (now - new Date(call.started_at).getTime()) / 1000
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cx(
        'fade-up grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-brand',
        selected ? 'bg-brand-soft ring-1 ring-brand/25' : 'hover:bg-canvas',
      )}
    >
      <span className="grid size-9 place-items-center rounded-lg bg-well text-ink-2" aria-hidden>
        {call.channel === 'sip' ? <PhoneCall className="size-4" /> : <Globe className="size-4" />}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{call.caller}</span>
        <span className="block truncate text-xs text-ink-3">
          {call.channel === 'sip' ? 'Phone' : 'Web'} · #{shortId(call.id)} · since {fmtClock(call.started_at)}
        </span>
      </span>
      <span className="flex flex-col items-end gap-1">
        <span className="text-sm font-medium tabular-nums">{fmtDuration(seconds)}</span>
        <span className="flex gap-1"><CallStateBadge state={call.state} /><AgentStateBadge state={call.agent_state} /></span>
      </span>
    </button>
  )
}

function ConversationViewer({ callId, call, ended, now, className }: {
  callId: string | null; call: LiveCall | null; ended: boolean; now: number; className?: string
}) {
  const { lines, status, agentState, error } = useLiveTranscript(ended || call?.state === 'ending' ? null : callId)
  const [kept, setKept] = useState<Utterance[]>([])
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  // Keep the transcript on screen after the call ends (still only in memory).
  useEffect(() => { if (lines.length) setKept(lines) }, [lines])
  const shown = lines.length ? lines : kept

  useEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [shown])

  const isEnded = ended || status === 'ended' || call?.state === 'ending'
  return (
    <Card className={cx('flex min-h-[420px] flex-col', className)}>
      <CardHeader
        title="Live Conversation"
        hint="You join the call's room as a hidden listener: you can't be heard and no audio is played. The transcript starts from the moment you open the call."
        actions={callId && (
          isEnded
            ? <Badge tone="neutral" icon={<PhoneOff className="size-3" />}>Call ended</Badge>
            : <AgentStateBadge state={agentState ?? call?.agent_state ?? null} />
        )}
      />
      {!callId ? (
        <div className="flex flex-1 items-center">
          <EmptyState icon={<Headphones className="size-5" />} title="Select a call" body="Pick an active call to follow its conversation in real time." />
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 border-y border-line bg-canvas/60 px-5 py-2 text-xs text-ink-2">
            <span className="truncate">#{shortId(callId)} · {call?.caller ?? 'Caller'}</span>
            <span className="flex items-center gap-1.5 tabular-nums">
              {status === 'connecting' && <><Loader2 className="size-3 animate-spin" /> Joining…</>}
              {status === 'reconnecting' && <><Loader2 className="size-3 animate-spin" /> Reconnecting…</>}
              {status === 'connected' && !isEnded && call && <>{fmtDuration((now - new Date(call.started_at).getTime()) / 1000)}</>}
            </span>
          </div>
          {error && <div className="px-5 pt-3"><ErrorState message={`Couldn't open the live conversation: ${error}`} /></div>}
          <div
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget
              pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
            }}
            className="flex max-h-[520px] min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4"
            aria-live="polite"
            aria-label="Conversation transcript"
          >
            {shown.length === 0 && !error && (
              <p className="m-auto text-center text-[13px] text-ink-3">
                {isEnded ? 'The call ended before anything was said.' : status === 'connected' ? 'Listening… new messages will appear here.' : 'Connecting to the call…'}
              </p>
            )}
            {shown.map((u) => <Bubble key={u.id} u={u} />)}
          </div>
        </>
      )}
    </Card>
  )
}

function Bubble({ u }: { u: Utterance }) {
  const agent = u.speaker === 'agent'
  return (
    <div className={cx('fade-up flex max-w-[85%] gap-2.5', agent ? 'self-start' : 'flex-row-reverse self-end')}>
      <span className={cx('mt-5 grid size-7 shrink-0 place-items-center rounded-full', agent ? 'bg-ink text-white' : 'bg-s1-soft text-[#1d6fb8]')} aria-hidden>
        {agent ? <Bot className="size-3.5" /> : <UserRound className="size-3.5" />}
      </span>
      <div className={cx('flex flex-col gap-1', !agent && 'items-end')}>
        <span className="text-[11px] text-ink-3">
          {agent ? 'Ava (AI agent)' : 'Caller'} · {new Date(u.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
        </span>
        <p className={cx(
          'rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed',
          agent ? 'rounded-tl-md bg-canvas text-ink' : 'rounded-tr-md bg-ink text-white',
          !u.final && 'opacity-70',
        )}>
          {u.text || '…'}
        </p>
      </div>
    </div>
  )
}

const STATUS_BADGE: Record<RecentCall['status'], { tone: Tone; label: string; icon: ReactNode }> = {
  successful: { tone: 'good', label: 'Successful', icon: <CheckCircle2 className="size-3" /> },
  failed: { tone: 'bad', label: 'Failed', icon: <XCircle className="size-3" /> },
  missed: { tone: 'warn', label: 'Missed', icon: <CircleAlert className="size-3" /> },
}

function RecentTable({ recent, error }: { recent: RecentCall[] | null; error: string | null }) {
  const rows = recent?.slice(0, 8) ?? null
  return (
    <Card>
      <CardHeader title="Recently Completed" hint="The last calls to end, from the call log. Updates when a live call finishes." />
      {error && <div className="px-5 pb-4"><ErrorState message={`Couldn't load recent calls: ${error}`} /></div>}
      {!rows && !error ? (
        <div className="flex flex-col gap-2 px-5 pb-5">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-9" />)}</div>
      ) : rows && rows.length === 0 ? (
        <EmptyState icon={<PhoneOff className="size-5" />} title="No completed calls yet" body="Calls show up here once they end." />
      ) : rows && (
        <div className="overflow-x-auto px-5 pb-4">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead className="text-xs text-ink-3">
              <tr>
                {['Call ID', 'Channel', 'Ended', 'Duration', 'Status', 'Outcome'].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.call_id} className="border-t border-line">
                  <td className="py-2.5 pr-4 font-mono text-xs">{r.call_id}</td>
                  <td className="py-2.5 pr-4">{r.channel === 'sip' ? 'Phone' : 'Web'}</td>
                  <td className="py-2.5 pr-4 tabular-nums">{fmtDateTime(r.ended_at)}</td>
                  <td className="py-2.5 pr-4 tabular-nums">{fmtDuration(r.duration_s)}</td>
                  <td className="py-2.5 pr-4"><Badge tone={STATUS_BADGE[r.status].tone} icon={STATUS_BADGE[r.status].icon}>{STATUS_BADGE[r.status].label}</Badge></td>
                  <td className="py-2.5 pr-4 text-ink-2">{r.outcomes.length ? r.outcomes.map((o) => o.replace('_', ' ')).join(', ') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
