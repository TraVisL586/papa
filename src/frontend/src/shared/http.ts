export function post(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

export async function connectGoogleCalendar(write = false, returnTo?: string) {
  const response = await fetch('/api/appointments/calendar/connect', post({ write, returnTo }))
  if (!response.ok) {
    const result = (await response.json().catch(() => ({}))) as { code?: string }
    throw new Error(result.code ?? 'calendar-authorization-unavailable')
  }
  const { url } = await response.json()
  const authorization = new URL(url)
  if (authorization.origin !== 'https://accounts.google.com')
    throw new Error('Invalid Google authorization URL')
  window.location.assign(authorization.href)
}
