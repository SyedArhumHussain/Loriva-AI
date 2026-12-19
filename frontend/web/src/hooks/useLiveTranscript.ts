import { useEffect, useState } from 'react'
import { ParticipantKind, Room, RoomEvent } from 'livekit-client'
import { api } from '../lib/api'

export interface Utterance {
  id: string // lk.segment_id: one per caller turn / agent reply, so duplicates collapse onto it
  speaker: 'agent' | 'caller'
  text: string
  final: boolean
  at: number // ms epoch, first time this segment was seen (keeps ordering stable)
}

export type ViewerStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'error'

/**
 * Joins the call's LiveKit room as a hidden, listen-only participant (token from the backend:
 * hidden, can't publish audio or data) and follows the agent's `lk.transcription` text streams.
 * Nothing is stored: the transcript only lives in this component while it's open.
 *
 * Agent replies arrive as one growing stream per segment; caller transcripts arrive as a new stream
 * for every interim update of the same segment. Accumulating per stream and *replacing* the
 * segment's text handles both, with no duplicates.
 */
export function useLiveTranscript(callId: string | null) {
  const [lines, setLines] = useState<Utterance[]>([])
  const [status, setStatus] = useState<ViewerStatus>('idle')
  const [agentState, setAgentState] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLines([])
    setAgentState(null)
    setError(null)
    if (!callId) { setStatus('idle'); return }

    let disposed = false
    const room = new Room({ adaptiveStream: false, dynacast: false })
    // segment id -> utterance. Several ids can point at one utterance: the caller's final transcript
    // can arrive under a different segment id than its interim updates.
    const segments = new Map<string, Utterance>()
    let openCaller: Utterance | null = null
    const flush = () => !disposed && setLines([...new Set(segments.values())].sort((a, b) => a.at - b.at))

    const isAgent = (identity: string) => {
      const p = room.remoteParticipants.get(identity)
      return p ? p.kind === ParticipantKind.AGENT : identity.startsWith('agent')
    }
    const readAgentState = () => {
      const agent = [...room.remoteParticipants.values()].find((p) => p.kind === ParticipantKind.AGENT)
      setAgentState(agent?.attributes['lk.agent.state'] ?? null)
    }
    // Hidden participants still keep a room open, so leave the moment the caller is gone; otherwise
    // this viewer would hold the agent's job (and its end-of-call save) open until the room times out.
    const leaveIfCallerGone = () => {
      const callerPresent = [...room.remoteParticipants.values()].some((p) => p.kind !== ParticipantKind.AGENT)
      if (!callerPresent && !disposed) {
        setStatus('ended')
        room.disconnect()
      }
    }

    room.registerTextStreamHandler('lk.transcription', async (reader, from) => {
      const attrs = reader.info.attributes ?? {}
      const id = attrs['lk.segment_id'] || reader.info.id
      const speaker = isAgent(from.identity) ? 'agent' : 'caller'
      let seg = segments.get(id)
      if (!seg && speaker === 'caller' && openCaller && !openCaller.final) seg = openCaller
      if (!seg) seg = { id, speaker, text: '', final: false, at: reader.info.timestamp || Date.now() }
      segments.set(id, seg)
      if (speaker === 'caller') openCaller = seg
      let acc = ''
      try {
        for await (const chunk of reader) {
          if (disposed) return
          acc += chunk
          seg.text = acc
          flush()
        }
        if (speaker === 'agent' || attrs['lk.transcription_final'] === 'true') {
          seg.final = true
          if (openCaller === seg) openCaller = null
        }
        flush()
      } catch {
        /* stream aborted because the call ended or we left */
      }
    })

    room
      .on(RoomEvent.ParticipantAttributesChanged, readAgentState)
      .on(RoomEvent.ParticipantConnected, readAgentState)
      .on(RoomEvent.ParticipantDisconnected, () => {
        readAgentState()
        leaveIfCallerGone()
      })
      .on(RoomEvent.Reconnecting, () => !disposed && setStatus('reconnecting'))
      .on(RoomEvent.Reconnected, () => !disposed && setStatus('connected'))
      .on(RoomEvent.Disconnected, () => !disposed && setStatus((s) => (s === 'error' ? s : 'ended')))

    setStatus('connecting')
    ;(async () => {
      try {
        const { url, token } = await api<{ url: string; token: string }>('/api/live/token', {
          method: 'POST', body: JSON.stringify({ id: callId }),
        })
        if (disposed) return
        await room.connect(url, token, { autoSubscribe: false }) // transcripts only, never audio
        if (disposed) { room.disconnect(); return }
        setStatus('connected')
        readAgentState()
        leaveIfCallerGone()
      } catch (e) {
        if (disposed) return
        setError((e as Error).message)
        setStatus('error')
      }
    })()

    return () => {
      disposed = true
      room.unregisterTextStreamHandler('lk.transcription')
      room.removeAllListeners()
      room.disconnect()
    }
  }, [callId])

  return { lines, status, agentState, error }
}
