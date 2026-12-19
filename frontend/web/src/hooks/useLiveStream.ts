import { useEffect, useState } from 'react'
import { api, type LiveSnapshot } from '../lib/api'

export type StreamStatus = 'connecting' | 'live' | 'reconnecting'

/**
 * One Server-Sent Events connection for the whole app (nav badge, Home "Active calls", Live page).
 * The browser reconnects EventSource by itself after network blips; if the server refuses the
 * stream (e.g. session expired) the source closes, so we check auth and retry with backoff.
 */
export function useLiveStream(enabled: boolean) {
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null)
  const [status, setStatus] = useState<StreamStatus>('connecting')

  useEffect(() => {
    if (!enabled) return
    let es: EventSource | null = null
    let retry: number | undefined
    let attempt = 0
    let disposed = false

    const connect = () => {
      if (disposed) return
      es = new EventSource('/api/live/stream')
      es.addEventListener('open', () => { attempt = 0; setStatus('live') })
      es.addEventListener('snapshot', (e) => {
        setSnapshot(JSON.parse((e as MessageEvent<string>).data))
        setStatus('live')
      })
      es.addEventListener('error', () => {
        setStatus('reconnecting')
        if (es?.readyState === EventSource.CLOSED) {
          es = null
          api('/api/auth/me').catch(() => undefined) // a 401 here signs the app out
          retry = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempt++))
        }
      })
    }
    connect()
    return () => {
      disposed = true
      window.clearTimeout(retry)
      es?.close()
    }
  }, [enabled])

  return { snapshot, status }
}
