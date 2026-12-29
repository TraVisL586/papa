import { useEffect, useState } from 'react'
import type { ProactiveSseEvent } from './types'

export const PROACTIVE_EVENT_BUS = 'papa:sse-event'

export interface ProactiveConnectionState {
  connected: boolean
  lastEvent: ProactiveSseEvent | null
  lastUpdatedAt: number
}

/**
 * Single app-wide authenticated EventSource('/api/events') subscription.
 * Reconnects with visibility awareness and falls back to periodic refresh ONLY if SSE drops.
 * Emits DOM CustomEvent `papa:sse-event` + domain refresh events (`papa:attention-refresh`, etc.).
 */
export function useProactiveEvents(enabled: boolean): ProactiveConnectionState {
  const [state, setState] = useState<ProactiveConnectionState>({
    connected: false,
    lastEvent: null,
    lastUpdatedAt: 0,
  })

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof EventSource === 'undefined') {
      setState({ connected: false, lastEvent: null, lastUpdatedAt: 0 })
      return
    }

    let source: EventSource | null = null
    let fallbackTimer: number | null = null
    let reconnectTimer: number | null = null
    let closed = false
    let retryDelay = 2000

    function dispatchEvent(evt: ProactiveSseEvent) {
      setState((prev) => ({
        connected: prev.connected,
        lastEvent: evt,
        lastUpdatedAt: Date.now(),
      }))
      window.dispatchEvent(new CustomEvent<ProactiveSseEvent>(PROACTIVE_EVENT_BUS, { detail: evt }))
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:attention-refresh'))
      window.dispatchEvent(new Event('papa-attention-refresh'))
      if (evt.domain === 'study') {
        window.dispatchEvent(new Event('papa:study-refresh'))
      }
      if (evt.domain === 'finance') {
        window.dispatchEvent(new Event('papa:expenses-refresh'))
      }
      if (evt.domain === 'personal') {
        window.dispatchEvent(new Event('papa:calendar-refresh'))
      }
      if (evt.type === 'goal') {
        window.dispatchEvent(new Event('papa:goals-refresh'))
      }
      if (evt.type === 'outbound') {
        window.dispatchEvent(new Event('papa:outbound-refresh'))
      }
      if (evt.type === 'action' && evt.payload?.tier === 'L2' && evt.payload?.canUndo === true) {
        const actionId =
          typeof evt.actionId === 'string'
            ? evt.actionId
            : typeof evt.payload?.actionId === 'string'
              ? evt.payload.actionId
              : undefined
        window.dispatchEvent(
          new CustomEvent('papa:undo-toast', {
            detail: {
              title: evt.title ?? 'PAPA đã tự xử lý',
              detail: evt.summary ?? 'Bạn có thể hoàn tác trong biên lai 24h.',
              actionId,
              tone: 'emerald',
              durationMs: 10_000,
            },
          }),
        )
      }
    }

    function stopFallback() {
      if (fallbackTimer !== null) {
        window.clearInterval(fallbackTimer)
        fallbackTimer = null
      }
    }

    function startFallback() {
      if (fallbackTimer !== null || closed) return
      // Only runs when SSE connection has failed, never alongside a healthy stream.
      fallbackTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          window.dispatchEvent(new Event('papa:briefing-refresh'))
          window.dispatchEvent(new Event('papa:attention-refresh'))
        }
      }, 45_000)
    }

    function connect() {
      if (closed || document.visibilityState === 'hidden') return
      source?.close()
      const es = new EventSource('/api/events', { withCredentials: true })
      source = es

      es.onopen = () => {
        retryDelay = 2000
        stopFallback()
        setState((prev) => ({ ...prev, connected: true }))
      }

      const handleMessage = (raw: MessageEvent<string>) => {
        try {
          const parsed = JSON.parse(raw.data) as ProactiveSseEvent
          dispatchEvent(parsed)
        } catch {
          // Ignore unparseable heartbeat/keepalive frames.
        }
      }

      es.onmessage = handleMessage
      for (const named of [
        'connected',
        'signal',
        'briefing',
        'action',
        'autonomy',
        'silent',
        'demo',
        'goal',
        'outbound',
      ]) {
        es.addEventListener(named, (e) => handleMessage(e as MessageEvent<string>))
      }

      es.onerror = () => {
        setState((prev) => ({ ...prev, connected: false }))
        es.close()
        if (source === es) source = null
        startFallback()
        if (!closed && document.visibilityState === 'visible') {
          if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
          reconnectTimer = window.setTimeout(connect, retryDelay)
          retryDelay = Math.min(retryDelay * 2, 30_000)
        }
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (!source) connect()
        window.dispatchEvent(new Event('papa:briefing-refresh'))
      } else {
        source?.close()
        source = null
        stopFallback()
      }
    }

    connect()
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      closed = true
      document.removeEventListener('visibilitychange', onVisibility)
      stopFallback()
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
      source?.close()
      source = null
    }
  }, [enabled])

  return state
}

/**
 * Subscribe to the single proactive SSE event bus inside feature components.
 */
export function useProactiveSubscription(
  handler: (event: ProactiveSseEvent) => void,
  filterDomains?: string[],
): void {
  useEffect(() => {
    const listener = (raw: Event) => {
      const detail = (raw as CustomEvent<ProactiveSseEvent>).detail
      if (!detail) return
      if (filterDomains && detail.domain && !filterDomains.includes(detail.domain)) return
      handler(detail)
    }
    window.addEventListener(PROACTIVE_EVENT_BUS, listener)
    return () => window.removeEventListener(PROACTIVE_EVENT_BUS, listener)
  }, [handler, filterDomains?.join(',')])
}
