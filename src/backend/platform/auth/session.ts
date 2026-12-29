import { createHash, randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'

export type Account = { id: string; username: string; email?: string | null; hasPassword?: boolean }
export type AccountSession = {
  id: string
  tokenHash: Buffer
  account: Account
  googleLinked: boolean
  policyComplete: boolean
  recent: boolean
  recentUntil: Date | null
  memoryEnabled: boolean
}

export const sessionDays = 30
export const newToken = () => randomBytes(32).toString('base64url')
export const digest = (value: string) => createHash('sha256').update(value).digest()

function cookieReader(name: string) {
  const tokenPattern = new RegExp('(?:^|;\\s*)' + name + '=([A-Za-z0-9_-]{43})(?:;|$)')
  return (request: FastifyRequest) => request.headers.cookie?.match(tokenPattern)?.[1]
}

function appendCookie(reply: FastifyReply, value: string) {
  const existing = reply.getHeader('Set-Cookie')
  if (!existing) reply.header('Set-Cookie', value)
  else if (Array.isArray(existing)) {
    if (!existing.includes(value)) reply.header('Set-Cookie', [...existing, value])
  } else if (String(existing) !== value) {
    reply.header('Set-Cookie', [String(existing), value])
  }
}

export function sessionCookies(secure: boolean) {
  const name = secure ? '__Host-papa-session' : 'papa-session'
  return {
    token: cookieReader(name),
    set(reply: FastifyReply, token?: string) {
      const age = token ? sessionDays * 86400 : 0
      appendCookie(
        reply,
        `${name}=${token ?? ''}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`,
      )
    },
  }
}

export function oauthBindingCookies(secure: boolean) {
  const name = secure ? '__Host-papa-oauth' : 'papa-oauth'
  return {
    token: cookieReader(name),
    set(reply: FastifyReply, token?: string) {
      const age = token ? 600 : 0
      appendCookie(
        reply,
        `${name}=${token ?? ''}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`,
      )
    },
  }
}

export async function readAccountSession(
  pool: Pool,
  token: string,
  policyVersion: string,
): Promise<AccountSession | null> {
  const tokenHash = digest(token)
  const {
    rows: [row],
  } = await pool.query<{
    id: string
    account_id: string
    username: string
    email: string | null
    has_password: boolean
    google_linked: boolean
    policy_complete: boolean
    recent: boolean
    recent_until: Date | null
    memory_enabled: boolean
    touch: boolean
  }>(
    `
    SELECT s.id, s.account_id, a.username, a.email,
      (a.password_hash IS NOT NULL) AS has_password,
      EXISTS (SELECT 1 FROM app_google_identities g WHERE g.account_id = a.id) AS google_linked,
      (SELECT count(DISTINCT purpose)=2 FROM app_account_policy_events
        WHERE account_id=a.id AND version=$2 AND granted AND purpose IN ('terms','privacy')) AS policy_complete,
      COALESCE(s.authenticated_at > now() - interval '5 minutes', false) AS recent,
      LEAST(s.authenticated_at + interval '5 minutes', s.expires_at) AS recent_until,
      a.ai_memory_enabled AS memory_enabled,
      (s.last_seen_at IS NULL OR s.last_seen_at <= now() - interval '10 minutes') AS touch
    FROM app_sessions s
    JOIN app_accounts a ON a.id = s.account_id
    WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash, policyVersion],
  )
  if (row?.touch)
    await pool.query('UPDATE app_sessions SET last_seen_at=now() WHERE id=$1', [row.id])
  return row
    ? {
        id: row.id,
        tokenHash,
        account: {
          id: row.account_id,
          username: row.username,
          email: row.email,
          hasPassword: row.has_password,
        },
        googleLinked: row.google_linked,
        policyComplete: row.policy_complete,
        recent: row.recent,
        recentUntil: row.recent ? row.recent_until : null,
        memoryEnabled: row.memory_enabled,
      }
    : null
}

export function createAccountSession(client: PoolClient, accountId: string, token: string) {
  return client.query(
    `INSERT INTO app_sessions (token_hash, account_id, expires_at, authenticated_at, last_seen_at)
    VALUES ($1, $2, now() + $3 * interval '1 day', now(), now())`,
    [digest(token), accountId, sessionDays],
  )
}

export async function lockRecentSession(client: PoolClient, session: AccountSession) {
  const result = await client.query(
    `SELECT 1 FROM app_sessions WHERE id=$1 AND account_id=$2 AND token_hash=$3
    AND expires_at>clock_timestamp() AND authenticated_at>clock_timestamp()-interval '5 minutes' FOR UPDATE`,
    [session.id, session.account.id, session.tokenHash],
  )
  return Boolean(result.rowCount)
}

export async function rotateAccountSessions(client: PoolClient, session: AccountSession) {
  const token = newToken()
  const changed = await client.query(
    `UPDATE app_sessions SET token_hash=$3, last_seen_at=now(),
    expires_at=now() + $4 * interval '1 day'
    WHERE id=$1 AND account_id=$2 AND expires_at>clock_timestamp() AND token_hash=$5
      AND authenticated_at > clock_timestamp() - interval '5 minutes'`,
    [session.id, session.account.id, digest(token), sessionDays, session.tokenHash],
  )
  if (!changed.rowCount) return null
  await client.query('DELETE FROM app_sessions WHERE account_id=$1 AND id<>$2', [
    session.account.id,
    session.id,
  ])
  await client.query('DELETE FROM app_oauth_states WHERE account_id=$1', [session.account.id])
  return token
}

/** Remove expired OAuth states, expired account sessions, and stale auth rate-limit attempts. */
export async function cleanupExpiredAuthState(client: PoolClient | Pool) {
  await client.query('DELETE FROM app_sessions WHERE expires_at <= now()')
  await client.query('DELETE FROM app_oauth_states WHERE expires_at <= now()')
  await client.query("DELETE FROM app_auth_attempts WHERE created_at <= now() - interval '1 day'")
}
