import { createHash } from 'node:crypto'
import { meetingPreparation, videoMeetingLink } from './meeting-preparation.mjs'
import { parseTokenKey, sealToken, unsealToken } from '../../platform/auth/token-seal.ts'

export const CALENDAR_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly'
export const CALENDAR_WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned'
const scope = CALENDAR_READ_SCOPE
const writeScope = CALENDAR_WRITE_SCOPE
const authorizeEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth'
const tokenEndpoint = 'https://oauth2.googleapis.com/token'
const primaryEventsEndpoint = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const eventFields =
  'nextPageToken,items(id,etag,status,summary,description,location,start,end,eventType,organizer(self),transparency,hangoutLink,conferenceData(entryPoints(entryPointType,uri)),updated)'

export class CalendarRequestError extends Error {
  constructor(reason) {
    super('Google Calendar request failed')
    this.reason = reason
  }
}

function normalizeEvent(event) {
  const dateTime = event.start?.dateTime
  const allDay = !dateTime && /^\d{4}-\d{2}-\d{2}$/.test(event.start?.date ?? '')
  const startAt =
    dateTime && Number.isFinite(Date.parse(dateTime)) ? new Date(dateTime).toISOString() : null
  if (typeof event.id !== 'string' || (!startAt && !allDay)) return null
  const endTime = event.end?.dateTime
  const location = typeof event.location === 'string' ? event.location.trim().slice(0, 1000) : ''
  const preparation = event.status === 'cancelled' ? null : meetingPreparation(event)
  const status =
    event.status === 'cancelled'
      ? 'cancelled'
      : allDay || (event.eventType && event.eventType !== 'default')
        ? 'not-travel'
        : videoMeetingLink(location) || (preparation?.joinUrl && !location)
          ? 'online'
          : !location
            ? 'missing-location'
            : 'in-person'

  return {
    id: event.id,
    etag: typeof event.etag === 'string' ? event.etag : undefined,
    organizedHere:
      event.organizer?.self === true && (!event.eventType || event.eventType === 'default'),
    title:
      typeof event.summary === 'string' && event.summary.trim()
        ? event.summary.trim().slice(0, 300)
        : 'Cuộc hẹn',
    source: 'google',
    status,
    location,
    startAt,
    endAt: endTime && Number.isFinite(Date.parse(endTime)) ? new Date(endTime).toISOString() : null,
    allDayDate: allDay ? event.start.date : null,
    updatedAt: event.updated ?? null,
    preparation,
  }
}

export function createGoogleCalendar(
  { clientId, clientSecret, redirectUri, tokenKey },
  request = fetch,
  onInvalid,
) {
  const fields = {
    GOOGLE_CALENDAR_CLIENT_ID: clientId,
    GOOGLE_CALENDAR_CLIENT_SECRET: clientSecret,
    GOOGLE_CALENDAR_REDIRECT_URI: redirectUri,
    GOOGLE_CALENDAR_TOKEN_KEY: tokenKey,
  }
  if (!Object.values(fields).some((value) => value?.trim())) return null
  const missing = Object.keys(fields).filter((name) => !fields[name]?.trim())
  const invalid = []
  if (redirectUri?.trim()) {
    let callback
    try {
      callback = new URL(redirectUri)
    } catch {
      /* Report the field below. */
    }
    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(callback?.hostname)
    if (
      !callback ||
      callback.username ||
      callback.password ||
      callback.search ||
      callback.hash ||
      callback.pathname !== '/api/appointments/calendar/callback' ||
      !(callback.protocol === 'https:' || (callback.protocol === 'http:' && isLoopback))
    ) {
      invalid.push('GOOGLE_CALENDAR_REDIRECT_URI')
    }
  }
  const key = parseTokenKey(tokenKey)
  if (tokenKey?.trim() && !key) invalid.push('GOOGLE_CALENDAR_TOKEN_KEY')
  if (missing.length || invalid.length) {
    onInvalid?.({ missing, invalid })
    return null
  }
  const accessTokens = new Map()
  const tokenCacheKey = (value) => createHash('sha256').update(value).digest('base64url')
  function invalidateAccessToken(refreshToken) {
    if (refreshToken) accessTokens.delete(tokenCacheKey(refreshToken))
  }

  async function resolveAccessToken(
    refreshToken,
    signal,
    { forceRefresh = false, requireWriteScope = false } = {},
  ) {
    const keyId = tokenCacheKey(refreshToken)
    if (!forceRefresh) {
      const cached = accessTokens.get(keyId)
      const scopes = typeof cached?.scope === 'string' ? cached.scope.split(/\s+/) : undefined
      if (
        cached &&
        cached.expiresAt > Date.now() + 60_000 &&
        (!requireWriteScope || scopes?.includes(writeScope))
      ) {
        return {
          accessToken: cached.accessToken,
          scope: cached.scope,
          rotatedToken: undefined,
          fromCache: true,
        }
      }
    }
    const result = await token({ refresh_token: refreshToken, grant_type: 'refresh_token' }, signal)
    const ttlSeconds =
      typeof result.expires_in === 'number' && Number.isFinite(result.expires_in)
        ? result.expires_in
        : 0
    if (ttlSeconds > 120) {
      accessTokens.set(keyId, {
        accessToken: result.access_token,
        scope: typeof result.scope === 'string' ? result.scope : undefined,
        expiresAt: Date.now() + Math.min(50 * 60_000, (ttlSeconds - 60) * 1000),
      })
    } else {
      accessTokens.delete(keyId)
    }
    return {
      accessToken: result.access_token,
      scope: result.scope,
      rotatedToken: result.refresh_token,
      fromCache: false,
    }
  }

  async function fetchResponse(url, options = {}) {
    const timeout = AbortSignal.timeout(8000)
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
    try {
      return await request(url, { ...options, signal })
    } catch {
      throw new CalendarRequestError('unavailable')
    }
  }

  async function readJson(response) {
    try {
      return await response.json()
    } catch {
      throw new CalendarRequestError('unavailable')
    }
  }

  async function token(params, signal) {
    const response = await fetchResponse(tokenEndpoint, {
      method: 'POST',
      signal,
      body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }),
    })
    const data = await readJson(response)
    if (data?.error === 'invalid_grant') throw new CalendarRequestError('authorization-expired')
    if (!response.ok || typeof data?.access_token !== 'string')
      throw new CalendarRequestError('unavailable')
    const scopes = typeof data.scope === 'string' ? data.scope.split(/\s+/) : undefined
    if (scopes && !scopes.includes(scope) && !scopes.includes(writeScope))
      throw new CalendarRequestError('scope-missing')
    return data
  }

  function authorizationUrl(state, verifier, write = false) {
    const url = new URL(authorizeEndpoint)
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope: write ? scope + ' ' + writeScope : scope,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })
    return url.href
  }

  async function exchange(code, verifier, writeRequested = false) {
    const result = await token({
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    })
    if (typeof result.refresh_token !== 'string' || !result.refresh_token)
      throw new CalendarRequestError('offline-access-missing')
    const canWrite =
      typeof result.scope === 'string' && result.scope.split(/\s+/).includes(writeScope)
    if (writeRequested && !canWrite) throw new CalendarRequestError('write-scope-missing')
    return { refreshToken: result.refresh_token, canWrite }
  }

  async function writeEvent(refreshToken, { action, id, etag, title, startAt, endAt, location }) {
    const signal = AbortSignal.timeout(16_000)
    const run = async (forceRefresh) => {
      const tokens = await resolveAccessToken(refreshToken, signal, {
        forceRefresh,
        requireWriteScope: true,
      })
      if (typeof tokens.scope === 'string' && !tokens.scope.split(/\s+/).includes(writeScope)) {
        throw new CalendarRequestError('write-scope-missing')
      }
      const url = new URL(
        action === 'create'
          ? primaryEventsEndpoint
          : primaryEventsEndpoint + '/' + encodeURIComponent(id),
      )
      if (action !== 'create') url.searchParams.set('sendUpdates', 'all')
      const headers = { Authorization: 'Bearer ' + tokens.accessToken }
      const body =
        action === 'cancel'
          ? undefined
          : JSON.stringify({
              ...(action === 'create' ? { id } : {}),
              summary: title,
              location,
              start: { dateTime: startAt },
              end: { dateTime: endAt },
            })
      const response = await fetchResponse(url, {
        signal,
        body,
        method: { create: 'POST', update: 'PATCH', cancel: 'DELETE' }[action],
        headers: {
          ...headers,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(etag ? { 'If-Match': etag } : {}),
        },
      })
      return { response, headers, rotatedToken: tokens.rotatedToken, fromCache: tokens.fromCache }
    }
    let attempt = await run(false)
    if (attempt.response.status === 401 && attempt.fromCache) {
      invalidateAccessToken(refreshToken)
      attempt = await run(true)
    }
    const { response, headers, rotatedToken } = attempt
    if (action === 'create' && response.status === 409) {
      const existing = await fetchResponse(
        new URL(primaryEventsEndpoint + '/' + encodeURIComponent(id)),
        { headers, signal },
      )
      const data = existing.ok ? await readJson(existing) : null
      if (
        data?.status !== 'cancelled' &&
        data?.id === id &&
        data.summary === title &&
        (data.location ?? '') === location &&
        Date.parse(data.start?.dateTime) === Date.parse(startAt) &&
        Date.parse(data.end?.dateTime) === Date.parse(endAt)
      )
        return rotatedToken
    }
    if ([404, 409, 410, 412].includes(response.status))
      throw new CalendarRequestError('event-changed')
    if (response.status === 401) {
      invalidateAccessToken(refreshToken)
      throw new CalendarRequestError('authorization-expired')
    }
    if (
      response.status === 403 &&
      (response.headers.get('www-authenticate')?.includes('insufficient_scope') ||
        (await readJson(response))?.error?.errors?.some((item) =>
          ['insufficientPermissions', 'forbiddenForNonOrganizer'].includes(item.reason),
        ))
    ) {
      invalidateAccessToken(refreshToken)
      throw new CalendarRequestError('write-scope-missing')
    }
    if (!response.ok) throw new CalendarRequestError('unavailable')
    return rotatedToken
  }

  function seal(refreshToken, sessionId) {
    return sealToken(key, refreshToken, sessionId)
  }

  function unseal(stored, sessionId) {
    try {
      return unsealToken(key, stored, sessionId)
    } catch {
      throw new CalendarRequestError('authorization-expired')
    }
  }

  async function listEvents(refreshToken, start, end, outerSignal) {
    const timeout = AbortSignal.timeout(12_000)
    const signal = outerSignal ? AbortSignal.any([timeout, outerSignal]) : timeout
    const fetchAll = async (forceRefresh) => {
      const { accessToken, rotatedToken, fromCache } = await resolveAccessToken(
        refreshToken,
        signal,
        { forceRefresh },
      )
      const events = []
      const seenPages = new Set()
      let pageToken
      do {
        const url = new URL(primaryEventsEndpoint)
        url.search = new URLSearchParams({
          timeMin: start.toISOString(),
          timeMax: end.toISOString(),
          singleEvents: 'true',
          orderBy: 'startTime',
          showDeleted: 'false',
          maxResults: '250',
          fields: eventFields,
        })
        if (pageToken) url.searchParams.set('pageToken', pageToken)
        const response = await fetchResponse(url, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal,
        })
        if (response.status === 401) {
          invalidateAccessToken(refreshToken)
          if (fromCache) return null
          throw new CalendarRequestError('authorization-expired')
        }
        if (
          response.status === 403 &&
          (response.headers.get('www-authenticate')?.includes('insufficient_scope') ||
            (await readJson(response))?.error?.errors?.some(
              (item) => item.reason === 'insufficientPermissions',
            ))
        ) {
          invalidateAccessToken(refreshToken)
          throw new CalendarRequestError('scope-missing')
        }
        if (!response.ok) throw new CalendarRequestError('unavailable')
        const data = await readJson(response)
        if (!data || (data.items && !Array.isArray(data.items)))
          throw new CalendarRequestError('unavailable')
        for (const item of data.items ?? []) {
          if (!item || typeof item !== 'object') continue
          const event = normalizeEvent(item)
          if (event) events.push(event)
        }
        pageToken = data.nextPageToken
        if (
          pageToken &&
          (typeof pageToken !== 'string' || seenPages.has(pageToken) || seenPages.size >= 20)
        ) {
          throw new CalendarRequestError('unavailable')
        }
        if (pageToken) seenPages.add(pageToken)
      } while (pageToken)
      return { events, rotatedToken }
    }
    return (await fetchAll(false)) ?? (await fetchAll(true))
  }

  async function watchEvents(refreshToken, { id, token: channelToken, address }) {
    const signal = AbortSignal.timeout(12_000)
    const send = (tokens) =>
      fetchResponse(primaryEventsEndpoint + '/watch', {
        method: 'POST',
        signal,
        headers: {
          Authorization: 'Bearer ' + tokens.accessToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id,
          token: channelToken,
          type: 'web_hook',
          address,
          params: { ttl: '86400' },
        }),
      })
    let tokens = await resolveAccessToken(refreshToken, signal)
    let response = await send(tokens)
    if (response.status === 401 && tokens.fromCache) {
      invalidateAccessToken(refreshToken)
      tokens = await resolveAccessToken(refreshToken, signal, { forceRefresh: true })
      response = await send(tokens)
    }
    const body = await readJson(response)
    const expiry = Number(body?.expiration)
    if (
      !response.ok ||
      body?.id !== id ||
      typeof body.resourceId !== 'string' ||
      !body.resourceId ||
      !Number.isSafeInteger(expiry) ||
      expiry <= Date.now()
    )
      throw new CalendarRequestError('watch-unavailable')
    return {
      resource: body.resourceId,
      expiresAt: new Date(expiry),
      rotatedToken: tokens.rotatedToken,
    }
  }

  return {
    authorizationUrl,
    exchange,
    listEvents,
    writeEvent,
    watchEvents,
    seal,
    unseal,
    invalidateAccessToken,
  }
}
