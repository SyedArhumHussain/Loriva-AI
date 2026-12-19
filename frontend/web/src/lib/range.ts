export type PresetKey = '24h' | '7d' | '30d' | '90d'

export type DateRange =
  | { kind: 'preset'; preset: PresetKey }
  | { kind: 'custom'; from: string; to: string } // YYYY-MM-DD, inclusive, browser-local days

export const PRESETS: { key: PresetKey; label: string; hours: number }[] = [
  { key: '24h', label: 'Last 24 hours', hours: 24 },
  { key: '7d', label: 'Last 7 days', hours: 24 * 7 },
  { key: '30d', label: 'Last 30 days', hours: 24 * 30 },
  { key: '90d', label: 'Last 90 days', hours: 24 * 90 },
]

export const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

function localMidnight(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** Resolve to concrete instants. Presets end at the next whole minute so repeated loads share the server cache. */
export function resolveRange(r: DateRange, now = new Date()): { start: Date; end: Date } {
  if (r.kind === 'custom') {
    const start = localMidnight(r.from)
    const end = localMidnight(r.to)
    end.setDate(end.getDate() + 1)
    return { start, end }
  }
  const end = new Date(Math.ceil(now.getTime() / 60000) * 60000)
  const hours = PRESETS.find((p) => p.key === r.preset)!.hours
  return { start: new Date(end.getTime() - hours * 3600_000), end }
}

export function rangeLabel(r: DateRange): string {
  if (r.kind === 'preset') return PRESETS.find((p) => p.key === r.preset)!.label
  const f = (s: string) => localMidnight(s).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
  return r.from === r.to ? f(r.from) : `${f(r.from)} – ${f(r.to)}`
}

export function todayYmd(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
