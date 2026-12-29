import { useEffect, useState } from 'react'
import { post } from '../../shared/http'

export type Account = {
  id: string
  username: string
  email?: string | null
  hasPassword?: boolean
  googleLinked?: boolean
}
export type AccountState = {
  required: boolean
  available: boolean
  passwordAvailable?: boolean
  emailLinkAvailable?: boolean
  googleAvailable?: boolean
  demoAvailable?: boolean
  demoMode?: boolean
  policyComplete?: boolean
  policyVersion?: string
  recentAuthentication?: boolean
  recentAuthenticationUntil?: string | null
  aiMemoryEnabled?: boolean
  account: Account | null
}

const ACCOUNT_CHANGED_EVENT = 'papa-account-changed'

export function useAccount() {
  const [state, setState] = useState<AccountState>()
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let controller: AbortController | undefined
    let lastCheckedAt = 0
    async function read(force = false) {
      if (!force && Date.now() - lastCheckedAt < 15_000) return
      controller?.abort()
      const request = new AbortController()
      controller = request
      try {
        const response = await fetch('/api/auth/session', {
          signal: request.signal,
          cache: 'no-store',
        })
        if (!response.ok) throw new Error('Session unavailable')
        const value: AccountState = await response.json()
        if (request.signal.aborted) return
        lastCheckedAt = Date.now()
        setState((prev) => (JSON.stringify(prev) === JSON.stringify(value) ? prev : value))
        setError(false)
      } catch {
        if (!request.signal.aborted) setError(true)
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === ACCOUNT_CHANGED_EVENT) void read(true)
    }
    const onLocalAccountChange = () => {
      void read(true)
    }
    const onVisible = () => {
      if (!document.hidden) void read(false)
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted || !document.hidden) void read(event.persisted)
    }
    void read(true)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('storage', onStorage)
    window.addEventListener(ACCOUNT_CHANGED_EVENT, onLocalAccountChange)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      controller?.abort()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(ACCOUNT_CHANGED_EVENT, onLocalAccountChange)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [reload])
  useEffect(() => {
    if (!state?.recentAuthentication || !state.recentAuthenticationUntil) return
    const timer = window.setTimeout(
      () => {
        setState((current) =>
          current === state ? { ...state, recentAuthentication: false } : current,
        )
      },
      Math.max(0, Date.parse(state.recentAuthenticationUntil) - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [state])
  return { state, error, refresh: () => setReload((reload) => reload + 1) }
}

export async function setAccountPassword(
  password: string,
  change = false,
): Promise<{ account: Account }> {
  const response = await fetch('/api/auth/password', {
    ...post({ password }),
    method: change ? 'PATCH' : 'POST',
  })
  const payload = (await response.json().catch(() => ({}))) as { code?: string; account?: Account }
  if (!response.ok || !payload.account) {
    throw Object.assign(new Error(payload.code || 'password-update-failed'), {
      status: response.status,
      code: payload.code,
    })
  }
  notifyAccountChanged()
  return { account: payload.account }
}

export function notifyAccountChanged() {
  try {
    localStorage.setItem(ACCOUNT_CHANGED_EVENT, String(Date.now()))
  } catch {
    /* Ignore storage errors. */
  }
  window.dispatchEvent(new Event(ACCOUNT_CHANGED_EVENT))
}

export async function startGoogleAuth(mode: 'login' | 'link', returnTo?: string) {
  const endpoint = mode === 'link' ? '/api/auth/google/link' : '/api/auth/google/start'
  const response = await fetch(endpoint, post(returnTo ? { returnTo } : {}))
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { code?: string }
    throw new Error(payload.code ?? 'google-sign-in-unavailable')
  }
  const { url } = await response.json()
  const authorization = new URL(url)
  if (authorization.origin !== 'https://accounts.google.com')
    throw new Error('Invalid Google authorization URL')
  window.location.assign(authorization.href)
}

export async function closeAccountNotifications() {
  try {
    const registration = await navigator.serviceWorker?.getRegistration()
    for (const notice of (await registration?.getNotifications()) ?? []) notice.close()
  } catch {
    /* The account session has already ended. */
  }
}

export async function signOut() {
  const response = await fetch('/api/auth/logout', post({}))
  if (!response.ok) throw new Error('Sign-out failed')
  await closeAccountNotifications()
  try {
    localStorage.setItem(ACCOUNT_CHANGED_EVENT, String(Date.now()))
  } catch {
    /* The current page will reload. */
  }
  location.replace('/')
}
