import { useCallback, useEffect, useState } from 'react'

export type LayoutMode = 'canvas' | 'stream' | 'split'

const STORAGE_KEY = 'papa.layoutMode'
const VALID_MODES = new Set<LayoutMode>(['canvas', 'stream', 'split'])

export function isLayoutMode(value: string | null | undefined): value is LayoutMode {
  return typeof value === 'string' && VALID_MODES.has(value as LayoutMode)
}

function readInitialLayoutMode(): LayoutMode {
  if (typeof window === 'undefined') return 'canvas'
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('layout')
    if (isLayoutMode(fromQuery)) return fromQuery
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (isLayoutMode(stored)) return stored
  } catch {
    // Storage unavailable; fall back to default.
  }
  return 'canvas'
}

export function useLayoutMode(): [LayoutMode, (next: LayoutMode) => void] {
  const [mode, setModeState] = useState<LayoutMode>(readInitialLayoutMode)

  const setMode = useCallback((next: LayoutMode) => {
    setModeState(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Ignore storage write restriction.
    }
    try {
      const url = new URL(window.location.href)
      url.searchParams.set('layout', next)
      window.history.replaceState(window.history.state, '', url)
    } catch {
      // Ignore history restriction.
    }
  }, [])

  useEffect(() => {
    const onPopState = () => {
      const fromQuery = new URLSearchParams(window.location.search).get('layout')
      if (isLayoutMode(fromQuery)) setModeState(fromQuery)
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY && isLayoutMode(event.newValue)) {
        setModeState(event.newValue)
      }
    }
    const onSet = (event: Event) => {
      const next = (event as CustomEvent<{ mode?: string }>).detail?.mode
      if (isLayoutMode(next)) setMode(next)
    }
    window.addEventListener('popstate', onPopState)
    window.addEventListener('storage', onStorage)
    window.addEventListener('papa:set-layout', onSet)
    return () => {
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('papa:set-layout', onSet)
    }
  }, [setMode])

  return [mode, setMode]
}
