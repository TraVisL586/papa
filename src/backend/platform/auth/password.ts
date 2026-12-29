import crypto, { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { transaction } from '../transaction.mjs'
import { isDemoMode } from '../demo-mode.ts'
import {
  cleanupExpiredAuthState,
  createAccountSession,
  digest,
  newToken,
  rotateAccountSessions,
  type Account,
  type AccountSession,
} from './session.ts'

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_LENGTH = 64
const DUMMY_HASH = 'scrypt:00000000000000000000000000000000:' + '0'.repeat(128)
const commonPasswords = new Set([
  '123456789012345',
  '1234567890123456',
  'passwordpassword',
  'qwertyuiopasdfgh',
  '123456789123456',
])

export function strongPassword(value: string) {
  return (
    [...value].length >= 15 && !commonPasswords.has(value.toLowerCase()) && new Set(value).size > 1
  )
}

type AuthAction = 'login' | 'register'

const RATE_LIMITS: Record<AuthAction, { accountMax: number; ipMax: number }> = {
  login: { accountMax: 8, ipMax: 30 },
  register: { accountMax: 5, ipMax: 20 },
}

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      KEY_LENGTH,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (error, key) => {
        if (error) reject(error)
        else resolve(key)
      },
    )
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await scryptAsync(password, salt)
  return `scrypt:${salt.toString('hex')}:${key.toString('hex')}`
}

export async function verifyPassword(password: string, encoded?: string | null): Promise<boolean> {
  const parts = encoded?.split(':') ?? []
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    await scryptAsync(password, randomBytes(16))
    return false
  }
  const salt = Buffer.from(parts[1], 'hex')
  const expected = Buffer.from(parts[2], 'hex')
  if (salt.length !== 16 || expected.length !== KEY_LENGTH) {
    await scryptAsync(password, randomBytes(16))
    return false
  }
  const actual = await scryptAsync(password, salt)
  return timingSafeEqual(actual, expected)
}

export function normalizeUsername(value: string) {
  return value.trim().toLowerCase()
}

/**
 * Enforce distributed Postgres-backed per-account and per-IP rate limits and record the attempt
 * before running CPU-expensive scrypt hashing/verification.
 */
async function acquireAuthAttempt(
  pool: Pool,
  options: {
    action: AuthAction
    accountKey: string
    ip: string
  },
): Promise<{ allowed: true; attemptId: string } | { allowed: false; retryAfterSeconds: number }> {
  const limits = RATE_LIMITS[options.action]
  const ipHash = digest(options.ip)
  const ipHex = ipHash.toString('hex')

  return transaction(pool, async (client: PoolClient) => {
    // Acquire account lock before IP lock everywhere so concurrent requests cannot deadlock.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('auth-limit-account:' || $1 || ':' || $2, 0))",
      [options.action, options.accountKey],
    )
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('auth-limit-ip:' || $1 || ':' || $2, 0))",
      [options.action, ipHex],
    )

    const {
      rows: [quota],
    } = await client.query<{
      account_count: number
      account_retry_seconds: number | null
      ip_count: number
      ip_retry_seconds: number | null
    }>(
      `
      WITH account_window AS (
        SELECT created_at
        FROM app_auth_attempts
        WHERE action = $1
          AND account_key = $2
          AND ($1 <> 'login' OR succeeded = false)
          AND created_at > now() - interval '15 minutes'
        ORDER BY created_at DESC
        LIMIT $4
      ),
      ip_window AS (
        SELECT created_at
        FROM app_auth_attempts
        WHERE action = $1
          AND ip_hash = $3
          AND created_at > now() - interval '15 minutes'
        ORDER BY created_at DESC
        LIMIT $5
      )
      SELECT
        (SELECT count(*)::int FROM account_window) AS account_count,
        (SELECT EXTRACT(EPOCH FROM (MIN(created_at) + interval '15 minutes' - now())) FROM account_window) AS account_retry_seconds,
        (SELECT count(*)::int FROM ip_window) AS ip_count,
        (SELECT EXTRACT(EPOCH FROM (MIN(created_at) + interval '15 minutes' - now())) FROM ip_window) AS ip_retry_seconds`,
      [options.action, options.accountKey, ipHash, limits.accountMax, limits.ipMax],
    )

    const accountBlocked = quota.account_count >= limits.accountMax
    const ipBlocked = quota.ip_count >= limits.ipMax
    if (accountBlocked || ipBlocked) {
      const retryAfterSeconds = Math.max(
        1,
        accountBlocked ? Math.ceil(Number(quota.account_retry_seconds ?? 1)) : 0,
        ipBlocked ? Math.ceil(Number(quota.ip_retry_seconds ?? 1)) : 0,
      )
      return { allowed: false, retryAfterSeconds }
    }

    const {
      rows: [inserted],
    } = await client.query<{ id: string }>(
      `INSERT INTO app_auth_attempts (action, account_key, ip_hash, succeeded)
       VALUES ($1, $2, $3, false)
       RETURNING id`,
      [options.action, options.accountKey, ipHash],
    )
    return { allowed: true, attemptId: inserted.id }
  })
}

export async function registerPasswordAccount(
  pool: Pool,
  options: {
    username: string
    password: string
    ip?: string
    oldSession?: string
  },
): Promise<
  | { ok: true; account: Account; token: string }
  | { ok: false; reason: 'username-taken' }
  | { ok: false; reason: 'rate-limited'; retryAfterSeconds: number }
> {
  const username = normalizeUsername(options.username)
  if (isDemoMode() && (username === 'demo' || username === 'demo@papa.local')) {
    return { ok: false, reason: 'username-taken' }
  }
  const attempt = await acquireAuthAttempt(pool, {
    action: 'register',
    accountKey: username,
    ip: options.ip ?? 'unknown',
  })
  if (!attempt.allowed) {
    return { ok: false, reason: 'rate-limited', retryAfterSeconds: attempt.retryAfterSeconds }
  }

  const passwordHash = await hashPassword(options.password)
  return transaction(pool, async (client: PoolClient) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('auth-username:' || $1, 0))",
      [username],
    )
    const {
      rows: [account],
    } = await client.query<{ id: string; username: string; email: string | null }>(
      `
      INSERT INTO app_accounts (username, password_hash)
      VALUES ($1, $2)
      ON CONFLICT (username) DO NOTHING
      RETURNING id, username, email`,
      [username, passwordHash],
    )
    if (!account) return { ok: false, reason: 'username-taken' }
    await client.query('UPDATE app_auth_attempts SET succeeded = true WHERE id = $1', [
      attempt.attemptId,
    ])
    if (options.oldSession)
      await client.query('DELETE FROM app_sessions WHERE token_hash = $1', [
        digest(options.oldSession),
      ])
    await cleanupExpiredAuthState(client)
    const token = newToken()
    await createAccountSession(client, account.id, token)
    return { ok: true, account: { ...account, hasPassword: true }, token }
  })
}

export async function loginWithPassword(
  pool: Pool,
  options: {
    username: string
    password: string
    ip?: string
    oldSession?: string
  },
): Promise<
  | { ok: true; account: Account; token: string }
  | { ok: false; reason: 'invalid-credentials' }
  | { ok: false; reason: 'rate-limited'; retryAfterSeconds: number }
> {
  const username = normalizeUsername(options.username)
  const attempt = await acquireAuthAttempt(pool, {
    action: 'login',
    accountKey: username,
    ip: options.ip ?? 'unknown',
  })
  if (!attempt.allowed) {
    return { ok: false, reason: 'rate-limited', retryAfterSeconds: attempt.retryAfterSeconds }
  }

  const {
    rows: [row],
  } = await pool.query<Account & { password_hash: string | null }>(
    `
    SELECT id, username, email, password_hash
    FROM app_accounts
    WHERE username = $1 OR email = $1
    ORDER BY (username = $1) DESC
    LIMIT 1`,
    [username],
  )
  const valid = await verifyPassword(options.password, row?.password_hash ?? DUMMY_HASH)
  if (!row || !row.password_hash || !valid) return { ok: false, reason: 'invalid-credentials' }

  return transaction(pool, async (client: PoolClient) => {
    const locked = await client.query(
      'SELECT id FROM app_accounts WHERE id=$1 AND password_hash=$2 FOR UPDATE',
      [row.id, row.password_hash],
    )
    if (!locked.rowCount) return { ok: false as const, reason: 'invalid-credentials' as const }
    await client.query('UPDATE app_auth_attempts SET succeeded = true WHERE id = $1', [
      attempt.attemptId,
    ])
    if (options.oldSession)
      await client.query('DELETE FROM app_sessions WHERE token_hash = $1', [
        digest(options.oldSession),
      ])
    await cleanupExpiredAuthState(client)
    const token = newToken()
    await createAccountSession(client, row.id, token)
    return {
      ok: true,
      account: { id: row.id, username: row.username, email: row.email, hasPassword: true },
      token,
    }
  })
}

export async function setAccountPassword(
  pool: Pool,
  session: AccountSession,
  password: string,
  change: boolean,
) {
  const passwordHash = await hashPassword(password)
  return transaction(pool, async (client: PoolClient) => {
    const {
      rows: [account],
    } = await client.query<{ has_password: boolean }>(
      'SELECT password_hash IS NOT NULL AS has_password FROM app_accounts WHERE id=$1 FOR UPDATE',
      [session.account.id],
    )
    if (!account) return { reason: 'login-required' } as const
    if (account.has_password !== change)
      return { reason: change ? 'password-not-set' : 'password-already-set' } as const
    const token = await rotateAccountSessions(client, session)
    if (!token) return { reason: 'login-required' } as const
    await client.query('UPDATE app_accounts SET password_hash=$2 WHERE id=$1', [
      session.account.id,
      passwordHash,
    ])
    return {
      token,
      account: { ...session.account, hasPassword: true, googleLinked: session.googleLinked },
    }
  })
}
