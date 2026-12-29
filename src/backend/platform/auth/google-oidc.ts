import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as cryptoVerify,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  CALENDAR_READ_SCOPE,
  CALENDAR_WRITE_SCOPE,
} from '../../modules/appointments/google-calendar.mjs'
import { transaction } from '../transaction.mjs'
import { calendarRevocationBlocks, recordPolicy } from './privacy.ts'
import {
  cleanupExpiredAuthState,
  createAccountSession,
  digest,
  newToken,
  type Account,
} from './session.ts'
import { parseTokenKey, sealToken } from './token-seal.ts'

const authorizeEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth'
const tokenEndpoint = 'https://oauth2.googleapis.com/token'
const certsEndpoint = 'https://www.googleapis.com/oauth2/v3/certs'
const canonicalIssuer = 'https://accounts.google.com'
const validIssuers = new Set(['https://accounts.google.com', 'accounts.google.com'])
const callbackPaths = new Set(['/api/auth/google/callback', '/api/appointments/calendar/callback'])

export type GoogleOidcErrorReason =
  'denied' | 'email_unverified' | 'conflict' | 'invalid' | 'failed'

export class GoogleOidcError extends Error {
  reason: GoogleOidcErrorReason
  constructor(reason: GoogleOidcErrorReason, message = 'Google OAuth failed') {
    super(message)
    this.reason = reason
  }
}

export type GoogleOidcConfig = {
  clientId?: string
  clientSecret?: string
  redirectUri?: string
  tokenKey?: string
}

export type GoogleOAuthResult = {
  issuer: string
  subject: string
  email: string
  refreshToken?: string
  canReadCalendar: boolean
  canWriteCalendar: boolean
}

export type GoogleOidcClient = NonNullable<ReturnType<typeof createGoogleOidc>>

function validRedirectUri(value?: string): string | undefined {
  if (!value?.trim()) return undefined
  try {
    const url = new URL(value.trim())
    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      callbackPaths.has(url.pathname) &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback))
    ) {
      return url.href
    }
  } catch {
    return undefined
  }
  return undefined
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GoogleOidcError('failed', 'Invalid JWT JSON segment')
  }
  return parsed as Record<string, unknown>
}

function maxAgeSeconds(header: string | null): number {
  const match = header?.match(/max-age=(\d+)/i)
  const parsed = match ? Number(match[1]) : 300
  if (!Number.isFinite(parsed)) return 300
  return Math.max(60, Math.min(3600, parsed))
}

export function createGoogleOidc(
  config: GoogleOidcConfig,
  request: typeof fetch = fetch,
  onInvalid?: (fields: { missing: string[]; invalid: string[] }) => void,
) {
  const clientId = config.clientId?.trim()
  const clientSecret = config.clientSecret?.trim()
  const redirectUri = config.redirectUri?.trim()
  const validRedirect = validRedirectUri(redirectUri)
  const rawTokenKey = config.tokenKey?.trim()
  const tokenKey = parseTokenKey(rawTokenKey)

  const missing: string[] = []
  const invalid: string[] = []
  if (!clientId && !clientSecret && !redirectUri) return null
  if (!clientId) missing.push('GOOGLE_AUTH_CLIENT_ID')
  if (!clientSecret) missing.push('GOOGLE_AUTH_CLIENT_SECRET')
  if (!redirectUri) missing.push('GOOGLE_AUTH_REDIRECT_URI')
  else if (!validRedirect) invalid.push('GOOGLE_AUTH_REDIRECT_URI')
  if (rawTokenKey && !tokenKey) invalid.push('GOOGLE_CALENDAR_TOKEN_KEY')
  if (missing.length || invalid.length) {
    onInvalid?.({ missing, invalid })
    if (missing.length || invalid.includes('GOOGLE_AUTH_REDIRECT_URI')) return null
  }
  if (!clientId || !clientSecret || !validRedirect) return null

  let cachedKeys = new Map<string, KeyObject>()
  let cacheExpiresAt = 0
  let lastFetchAt = 0

  async function fetchJson(url: string, options: RequestInit = {}) {
    const timeout = AbortSignal.timeout(8000)
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
    const response = await request(url, { ...options, redirect: 'error', signal })
    const data = await response.json().catch(() => null)
    return { response, data }
  }

  async function loadPublicKey(kid: string): Promise<KeyObject | undefined> {
    const now = Date.now()
    if (now < cacheExpiresAt && cachedKeys.has(kid)) return cachedKeys.get(kid)
    if (now < cacheExpiresAt && now - lastFetchAt < 10_000) return undefined

    lastFetchAt = now
    const { response, data } = await fetchJson(certsEndpoint)
    if (!response.ok || !data || !Array.isArray((data as { keys?: unknown[] }).keys)) {
      throw new GoogleOidcError('failed', 'Google JWKS unavailable')
    }
    const next = new Map<string, KeyObject>()
    for (const jwk of (data as { keys: JsonWebKey[] }).keys) {
      if (jwk && jwk.kty === 'RSA' && typeof jwk.kid === 'string' && jwk.kid) {
        try {
          next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }))
        } catch {
          /* Skip malformed JWK */
        }
      }
    }
    cachedKeys = next
    cacheExpiresAt = now + maxAgeSeconds(response.headers.get('cache-control')) * 1000
    return cachedKeys.get(kid)
  }

  async function verifyIdToken(
    idToken: string,
    expectedNonceHash: Buffer,
  ): Promise<{ issuer: string; subject: string; email: string }> {
    const parts = idToken.split('.')
    if (parts.length !== 3) throw new GoogleOidcError('failed', 'Malformed id_token')
    const [headerB64, payloadB64, signatureB64] = parts
    const header = decodeBase64UrlJson(headerB64)
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      throw new GoogleOidcError('failed', 'Unsupported id_token header')
    }
    const key = await loadPublicKey(header.kid)
    if (!key) throw new GoogleOidcError('failed', 'Unknown id_token signing key')
    const verified = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`, 'ascii'),
      key,
      Buffer.from(signatureB64, 'base64url'),
    )
    if (!verified) throw new GoogleOidcError('failed', 'Invalid id_token signature')

    const claims = decodeBase64UrlJson(payloadB64)
    const nowSec = Math.floor(Date.now() / 1000)
    if (typeof claims.iss !== 'string' || !validIssuers.has(claims.iss)) {
      throw new GoogleOidcError('failed', 'Invalid id_token issuer')
    }
    if (claims.aud !== clientId || (claims.azp !== undefined && claims.azp !== clientId)) {
      throw new GoogleOidcError('failed', 'Invalid id_token audience')
    }
    if (typeof claims.exp !== 'number' || claims.exp <= nowSec - 30) {
      throw new GoogleOidcError('failed', 'Expired id_token')
    }
    if (typeof claims.iat !== 'number' || claims.iat > nowSec + 300) {
      throw new GoogleOidcError('failed', 'Invalid id_token iat')
    }
    if (
      typeof claims.nonce !== 'string' ||
      !timingSafeEqual(digest(claims.nonce), expectedNonceHash)
    ) {
      throw new GoogleOidcError('failed', 'Invalid id_token nonce')
    }
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) {
      throw new GoogleOidcError('failed', 'Missing id_token sub')
    }
    if (claims.email_verified !== true) {
      throw new GoogleOidcError('email_unverified', 'Google account email is not verified')
    }
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''
    if (!email || email.length > 254) {
      throw new GoogleOidcError('failed', 'Missing id_token email')
    }
    return { issuer: canonicalIssuer, subject: claims.sub, email }
  }

  return {
    tokenKey,
    canConnectCalendar: Boolean(tokenKey),
    authorizationUrl({
      state,
      verifier,
      nonce,
      includeCalendar = Boolean(tokenKey),
    }: {
      state: string
      verifier: string
      nonce: string
      includeCalendar?: boolean
    }) {
      const scopes = [
        'openid',
        'email',
        'profile',
        ...(includeCalendar ? [CALENDAR_READ_SCOPE, CALENDAR_WRITE_SCOPE] : []),
      ]
      const url = new URL(authorizeEndpoint)
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: validRedirect,
        response_type: 'code',
        scope: scopes.join(' '),
        state,
        nonce,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        prompt: includeCalendar ? 'select_account consent' : 'select_account',
        ...(includeCalendar ? { access_type: 'offline' } : {}),
      }).toString()
      return url.href
    },
    async exchangeAndVerify(
      code: string,
      verifier: string,
      expectedNonceHash: Buffer,
    ): Promise<GoogleOAuthResult> {
      let exchanged: { response: Response; data: unknown }
      try {
        exchanged = await fetchJson(tokenEndpoint, {
          method: 'POST',
          body: new URLSearchParams({
            code,
            code_verifier: verifier,
            redirect_uri: validRedirect,
            grant_type: 'authorization_code',
            client_id: clientId,
            client_secret: clientSecret,
          }),
        })
      } catch (error) {
        if (error instanceof GoogleOidcError) throw error
        throw new GoogleOidcError('failed', 'Token exchange failed')
      }
      const data = exchanged.data as Record<string, unknown> | null
      if (!exchanged.response.ok || typeof data?.id_token !== 'string') {
        throw new GoogleOidcError('failed', 'Invalid Google token response')
      }
      const identity = await verifyIdToken(data.id_token, expectedNonceHash)
      const scopes = typeof data.scope === 'string' ? data.scope.split(/\s+/) : []
      const canWriteCalendar = scopes.includes(CALENDAR_WRITE_SCOPE)
      const canReadCalendar = scopes.includes(CALENDAR_READ_SCOPE) || canWriteCalendar
      const refreshToken =
        typeof data.refresh_token === 'string' && data.refresh_token
          ? data.refresh_token
          : undefined
      return { ...identity, refreshToken, canReadCalendar, canWriteCalendar }
    },
  }
}

export async function issueGoogleOAuthState(
  pool: Pool,
  options: {
    mode: 'login' | 'link'
    accountId?: string
    sessionId?: string
    returnTo: string
  },
) {
  const state = newToken()
  const binding = newToken()
  const nonce = newToken()
  const verifier = newToken()
  await pool.query('DELETE FROM app_oauth_states WHERE expires_at <= now()')
  await pool.query(
    `
    INSERT INTO app_oauth_states (state_hash, binding_hash, nonce_hash, verifier, mode, account_id, session_id, return_to, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + interval '10 minutes')`,
    [
      digest(state),
      digest(binding),
      digest(nonce),
      verifier,
      options.mode,
      options.accountId ?? null,
      options.sessionId ?? null,
      options.returnTo,
    ],
  )
  return { state, binding, nonce, verifier }
}

export async function consumeGoogleOAuthState(pool: Pool, state: string, binding?: string) {
  if (!binding || !/^[A-Za-z0-9_-]{43}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(binding))
    return null
  const {
    rows: [row],
  } = await pool.query<{
    binding_hash: Buffer
    nonce_hash: Buffer
    verifier: string
    mode: 'login' | 'link'
    account_id: string | null
    session_id: string | null
    return_to: string
  }>(
    `
    DELETE FROM app_oauth_states WHERE state_hash = $1 AND binding_hash=$2 AND expires_at > now()
    RETURNING binding_hash, nonce_hash, verifier, mode, account_id, session_id, return_to`,
    [digest(state), digest(binding)],
  )
  if (!row || !timingSafeEqual(row.binding_hash, digest(binding))) return null
  return {
    nonceHash: row.nonce_hash,
    verifier: row.verifier,
    mode: row.mode,
    accountId: row.account_id,
    sessionId: row.session_id,
    returnTo: row.return_to,
  }
}

export async function completeGoogleOAuth(
  pool: Pool,
  options: {
    issuer: string
    subject: string
    email: string
    mode: 'login' | 'link'
    linkAccountId?: string | null
    linkSessionId?: string | null
    exchangeStartedAt: string
    refreshToken?: string
    canReadCalendar: boolean
    canWriteCalendar: boolean
    tokenKey: Buffer | null
    oldSession?: string
  },
): Promise<
  | { ok: true; account: Account; sessionToken: string; calendarConnected: boolean }
  | { ok: false; reason: 'conflict' }
> {
  return transaction(pool, async (client: PoolClient) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('auth-google:' || $1 || ':' || $2, 0))",
      [options.issuer, options.subject],
    )
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-email:' || $1, 0))", [
      options.email,
    ])

    const {
      rows: [existingIdentity],
    } = await client.query<{ account_id: string }>(
      `
      SELECT account_id FROM app_google_identities WHERE issuer = $1 AND subject = $2`,
      [options.issuer, options.subject],
    )

    let account: Account | undefined
    const knownAccountId =
      options.mode === 'link' ? options.linkAccountId : existingIdentity?.account_id
    if (knownAccountId)
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 11))', [knownAccountId])
    if (options.mode === 'link') {
      if (!options.linkAccountId || !options.linkSessionId || !options.oldSession)
        return { ok: false, reason: 'conflict' }
      if (existingIdentity && existingIdentity.account_id !== options.linkAccountId) {
        return { ok: false, reason: 'conflict' }
      }
      const {
        rows: [otherIdentity],
      } = await client.query(
        `
        SELECT 1 FROM app_google_identities WHERE account_id = $1 AND NOT (issuer = $2 AND subject = $3)`,
        [options.linkAccountId, options.issuer, options.subject],
      )
      if (otherIdentity) return { ok: false, reason: 'conflict' }

      const {
        rows: [linked],
      } = await client.query<Account>(
        'SELECT id, username, email FROM app_accounts WHERE id = $1 FOR UPDATE',
        [options.linkAccountId],
      )
      if (!linked) return { ok: false, reason: 'conflict' }
      const proof = await client.query(
        `SELECT 1 FROM app_sessions WHERE id=$1 AND account_id=$2 AND token_hash=$3
        AND expires_at>clock_timestamp() AND authenticated_at>clock_timestamp()-interval '5 minutes' FOR UPDATE`,
        [options.linkSessionId, linked.id, digest(options.oldSession)],
      )
      if (!proof.rowCount) return { ok: false, reason: 'conflict' }
      await client.query(
        `
        INSERT INTO app_google_identities (issuer, subject, account_id, email)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (issuer, subject) DO UPDATE SET email = EXCLUDED.email`,
        [options.issuer, options.subject, linked.id, options.email],
      )
      account = linked
    } else if (existingIdentity) {
      const {
        rows: [found],
      } = await client.query<Account>(
        'SELECT id, username, email FROM app_accounts WHERE id = $1 FOR UPDATE',
        [existingIdentity.account_id],
      )
      const identity = await client.query(
        'UPDATE app_google_identities SET email = $3 WHERE issuer = $1 AND subject = $2',
        [options.issuer, options.subject, options.email],
      )
      if (!identity.rowCount) return { ok: false, reason: 'conflict' }
      account = found
    } else {
      const { rowCount: existingAccount } = await client.query(
        'SELECT 1 FROM app_accounts WHERE email=$1',
        [options.email],
      )
      if (existingAccount) return { ok: false, reason: 'conflict' }
      const {
        rows: [created],
      } = await client.query<Account>(
        'INSERT INTO app_accounts (email, username) VALUES ($1, $1) ON CONFLICT (username) DO NOTHING RETURNING id, username, email',
        [options.email],
      )
      if (!created) return { ok: false, reason: 'conflict' }
      await client.query(
        `
        INSERT INTO app_google_identities (issuer, subject, account_id, email)
        VALUES ($1, $2, $3, $4)`,
        [options.issuer, options.subject, created.id, options.email],
      )
      account = created
    }

    if (!account) return { ok: false, reason: 'conflict' }

    let calendarConnected = false
    const identityHash = digest(JSON.stringify([options.issuer, options.subject]))
    if (
      options.tokenKey &&
      options.refreshToken &&
      (options.canReadCalendar || options.canWriteCalendar) &&
      !(await calendarRevocationBlocks(client, account.id, options.exchangeStartedAt, identityHash))
    ) {
      const sealedToken = sealToken(options.tokenKey, options.refreshToken, account.id)
      await client.query(
        `
        INSERT INTO appointment_calendar_connections (recipient, refresh_token_ciphertext, can_write, google_identity_hash)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (recipient) DO UPDATE SET
          refresh_token_ciphertext = EXCLUDED.refresh_token_ciphertext,
          connected_at = now(),
          synced_at = NULL,
          snapshot_attempt_at = NULL,
          can_write = EXCLUDED.can_write,
          google_identity_hash = EXCLUDED.google_identity_hash`,
        [account.id, sealedToken, options.canWriteCalendar, identityHash],
      )
      await recordPolicy(client, account.id, 'calendar-read', true)
      await recordPolicy(client, account.id, 'calendar-write', options.canWriteCalendar)
      await client.query(
        "DELETE FROM appointment_cases WHERE recipient = $1 AND source = 'google'",
        [account.id],
      )
      calendarConnected = true
    }

    if (options.oldSession)
      await client.query('DELETE FROM app_sessions WHERE token_hash = $1', [
        digest(options.oldSession),
      ])
    await cleanupExpiredAuthState(client)
    const sessionToken = newToken()
    await createAccountSession(client, account.id, sessionToken)
    return { ok: true, account, sessionToken, calendarConnected }
  })
}
