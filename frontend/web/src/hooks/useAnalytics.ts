import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type Analytics } from '../lib/api'
import { resolveRange, TZ, type DateRange } from '../lib/range'

const REFRESH_MS = 60_000

/** Loads analytics for a range; refreshes every minute while the tab is visible. Keeps the last
 *  result on screen during refetches so cards don't flash back to skeletons. */
export function useAnalytics(range: DateRange) {
  const [data, setData] = useState<Analytics | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const ctrl = useRef<AbortController | null>(null)
  const key = JSON.stringify(range)

  const load = useCallback(async () => {
    ctrl.current?.abort()
    const c = new AbortController()
    ctrl.current = c
    setLoading(true)
    const { start, end } = resolveRange(JSON.parse(key) as DateRange)
    const q = new URLSearchParams({ start: start.toISOString(), end: end.toISOString(), tz: TZ })
    try {
      const res = await api<Analytics>(`/api/analytics?${q}`, { signal: c.signal })
      if (!c.signal.aborted) { setData(res); setError(null) }
    } catch (e) {
      if (!c.signal.aborted) setError((e as Error).message)
    } finally {
      if (!c.signal.aborted) setLoading(false)
    }
  }, [key])

  useEffect(() => {
    setData(null)
    load()
    const timer = window.setInterval(() => document.visibilityState === 'visible' && load(), REFRESH_MS)
    const onVisible = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      ctrl.current?.abort()
    }
  }, [load])

  return { data, error, loading, reload: load }
}
