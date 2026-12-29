import { useEffect, useState } from 'react'

export const calendarDisconnectedKey = 'papa-calendar-disconnected'

export function notifyCalendarDisconnected() {
  try {
    localStorage.setItem(calendarDisconnectedKey, crypto.randomUUID())
  } catch {
    /* Other tabs refresh on visibility. */
  }
}

export type CalendarCapabilities = {
  google: 'unavailable' | 'connect' | 'read' | 'write'
  practice: boolean
  model: boolean
  voice: boolean
}

export function useCalendarCapabilities(enabled = true) {
  const [capabilities, setCapabilities] = useState<CalendarCapabilities | null>()
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let reading = false
    async function load() {
      if (reading || document.hidden) return
      reading = true
      try {
        const response = await fetch('/api/appointments/calendar/capabilities', {
          signal: controller.signal,
        })
        if (!response.ok) throw new Error()
        const next = await response.json()
        if (!controller.signal.aborted) setCapabilities(next)
      } catch {
        if (!controller.signal.aborted) setCapabilities(null)
      } finally {
        reading = false
      }
    }
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) void load()
    }
    void load()
    document.addEventListener('visibilitychange', load)
    window.addEventListener('pageshow', restore)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', load)
      window.removeEventListener('pageshow', restore)
    }
  }, [enabled])
  return capabilities
}
