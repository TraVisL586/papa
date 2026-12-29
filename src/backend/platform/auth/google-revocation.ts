import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import { transaction } from '../transaction.mjs'
import { parseTokenKey, unsealToken } from './token-seal.ts'

const queue = 'papa-google-revocation'

export async function processGoogleRevocations(
  pool: Pool,
  key: Buffer | null,
  request: typeof fetch = fetch,
) {
  await pool.query(`WITH expired AS (
    DELETE FROM app_account_deletions d WHERE requested_at <= now() - interval '30 days'
      AND NOT EXISTS (SELECT 1 FROM app_google_revocations g WHERE g.recipient=d.account_id AND g.state='pending')
    RETURNING account_id
  ) DELETE FROM app_google_revocations WHERE recipient IN (SELECT account_id FROM expired)`)
  const { rows: pending } = await pool.query<{
    recipient: string
  }>(`SELECT recipient FROM app_google_revocations
    WHERE state='pending' AND retry_at<=now() ORDER BY retry_at LIMIT 12`)
  for (const { recipient } of pending) {
    await transaction(pool, async (client: PoolClient) => {
      // Share the Calendar connection lock so provider retries cannot revoke a newer reconnect.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 11))', [recipient])
      const {
        rows: [grant],
      } = await client.query<{ token_ciphertext: string; attempts: number }>(
        "SELECT token_ciphertext, attempts FROM app_google_revocations WHERE recipient=$1 AND state='pending' AND retry_at<=now() FOR UPDATE",
        [recipient],
      )
      if (!grant) return
      let complete = false
      if (key) {
        try {
          const token = unsealToken(key, grant.token_ciphertext, recipient)
          const response = await request('https://oauth2.googleapis.com/revoke', {
            method: 'POST',
            body: new URLSearchParams({ token }),
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
          })
          const problem = response.status === 400 ? await response.json().catch(() => null) : null
          if (response.status !== 400) await response.body?.cancel()
          complete = response.ok || problem?.error === 'invalid_token'
        } catch {
          /* Keep the encrypted grant for a bounded retry. */
        }
      }
      const attempts = grant.attempts + 1
      const state = complete ? 'complete' : attempts >= 8 ? 'needs-attention' : 'pending'
      await client.query(
        `UPDATE app_google_revocations SET state=$2, attempts=$3,
        token_ciphertext=CASE WHEN $2='pending' THEN token_ciphertext ELSE NULL END,
        retry_at=now() + $4 * interval '1 minute', changed_at=clock_timestamp() WHERE recipient=$1`,
        [recipient, state, attempts, Math.min(6 * 60, 2 ** attempts)],
      )
    })
  }
}

export function registerGoogleRevocationWorker(app: FastifyInstance, pool: Pool, boss: PgBoss) {
  app.addHook('onReady', async () => {
    if (process.env.PAPA_WORKER === '0') return
    await boss.createQueue(queue)
    await boss.work(queue, async () =>
      processGoogleRevocations(pool, parseTokenKey(process.env.GOOGLE_CALENDAR_TOKEN_KEY)),
    )
    await boss.schedule(queue, '* * * * *')
  })
}
