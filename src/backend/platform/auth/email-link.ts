import type { Pool, PoolClient } from 'pg'
import { transaction } from '../transaction.mjs'
import {
  cleanupExpiredAuthState,
  createAccountSession,
  digest,
  newToken,
  type Account,
} from './session.ts'

export type SendLoginLink = (email: string, url: URL) => Promise<void>

/** Build the default Resend email delivery transport when API credentials are configured. */
export function resendLoginLink(onFailure?: (status: number) => void): SendLoginLink | undefined {
  const key = process.env.RESEND_API_KEY
  const from = process.env.PAPA_AUTH_FROM
  if (!key || !from) return
  return async (email, url) => {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({
        from,
        to: [email],
        subject: 'Liên kết đăng nhập PAPA',
        text: `Mở liên kết để đăng nhập PAPA. Liên kết dùng một lần và hết hạn sau 15 phút.\n\n${url.href}\n\nNếu bạn không yêu cầu đăng nhập, hãy bỏ qua email này.`,
      }),
    })
    await response.body?.cancel()
    if (!response.ok) {
      onFailure?.(response.status)
      throw new Error('Email delivery failed')
    }
  }
}

/** Issue a single-use login link token capped at 3 per email and 30 per IP within 15 minutes. */
export async function issueLoginLink(pool: Pool, rawEmail: string, ip: string, returnTo: string) {
  const email = rawEmail.trim().toLowerCase()
  const token = newToken()
  const ipHash = digest(ip)
  return transaction(pool, async (client: PoolClient) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-email:' || $1, 0))", [
      email,
    ])
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-ip:' || $1, 0))", [
      ipHash.toString('hex'),
    ])
    const {
      rows: [quota],
    } = await client.query<{ email_total: number; ip_total: number }>(
      `
      SELECT
        (SELECT count(*)::int FROM app_login_links WHERE email = $1 AND created_at > now() - interval '15 minutes') AS email_total,
        (SELECT count(*)::int FROM app_login_links WHERE ip_hash = $2 AND created_at > now() - interval '15 minutes') AS ip_total`,
      [email, ipHash],
    )
    if (quota.email_total >= 3 || quota.ip_total >= 30) return
    await client.query(
      `
      INSERT INTO app_login_links (token_hash, email, ip_hash, return_to, expires_at)
      VALUES ($1, $2, $3, $4, now() + interval '15 minutes')`,
      [digest(token), email, ipHash, returnTo],
    )
    return token
  })
}

/** Consume a login link token and open a session while preserving existing email account IDs. */
export async function exchangeLoginLink(
  pool: Pool,
  token: string,
  oldSession?: string,
): Promise<{ account: Account; token: string; returnTo: string } | undefined> {
  return transaction(pool, async (client: PoolClient) => {
    const tokenHash = digest(token)
    const {
      rows: [pending],
    } = await client.query<{ email: string }>(
      'SELECT email FROM app_login_links WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp()',
      [tokenHash],
    )
    if (!pending) return
    const email = pending.email.trim().toLowerCase()
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-email:' || $1, 0))", [
      email,
    ])
    const {
      rows: [link],
    } = await client.query<{ return_to: string }>(
      `
      UPDATE app_login_links SET consumed_at = now()
      WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > clock_timestamp()
      RETURNING return_to`,
      [tokenHash],
    )
    if (!link) return
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('auth-username:' || $1, 0))",
      [email],
    )

    // Prevent unverified username-only accounts (email IS NULL) from colliding with verified email links.
    const {
      rows: [unverifiedUsername],
    } = await client.query<{ id: string }>(
      'SELECT id FROM app_accounts WHERE username = $1 AND email IS NULL',
      [email],
    )
    if (unverifiedUsername) return

    const {
      rows: [account],
    } = await client.query<{
      id: string
      username: string
      email: string | null
      has_password: boolean
    }>(
      `
      INSERT INTO app_accounts (email, username) VALUES ($1, $1)
      ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
      RETURNING id, username, email, (password_hash IS NOT NULL) AS has_password`,
      [email],
    )
    if (!account) return

    if (oldSession)
      await client.query('DELETE FROM app_sessions WHERE token_hash = $1', [digest(oldSession)])
    await cleanupExpiredAuthState(client)
    const sessionToken = newToken()
    await createAccountSession(client, account.id, sessionToken)
    return {
      account: {
        id: account.id,
        username: account.username,
        email: account.email,
        hasPassword: account.has_password,
      },
      token: sessionToken,
      returnTo: link.return_to,
    }
  })
}
