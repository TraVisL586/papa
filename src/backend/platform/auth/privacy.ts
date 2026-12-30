import type { Pool, PoolClient } from 'pg'
import { transaction } from '../transaction.mjs'
import { digest, lockRecentSession, newToken, type AccountSession } from './session.ts'

export const accountPolicyVersion = '2026-12-01'
export type AccountPurpose = 'terms' | 'privacy' | 'ai-memory' | 'calendar-read' | 'calendar-write'

const memoryTables = [
  'agent_conversational_memories',
  'agent_adaptive_preferences',
  'agent_adaptive_evidence',
  'agent_private_skills',
] as const
const proactiveOwnerTables = [
  'life_signals',
  'autonomy_policies',
  'proactive_action_ledger',
  'proactive_briefings',
  'proactive_attention_log',
] as const
const v2OwnerTables = [
  'owner_ai_providers',
  'mcp_servers',
  'mcp_tool_cache',
  'mcp_tool_policies',
  'study_ics_feeds',
  'study_deadlines',
  'expense_entries',
  'recurring_bills',
  'monthly_budgets',
  'proactive_watchers',
  'standing_goals',
  'outbound_channels',
  'os_notification_events',
  'llm_rpd_usage',
  'owner_ai_usage_budgets',
] as const
const recipientTables = [
  'agent_conversation_summaries',
  'agent_chat_turns',
  'appointment_preferences',
  'appointment_cases',
  'appointment_calendar_authorizations',
  'appointment_calendar_connections',
  'personal_profiles',
  'actionable_inbox',
  'push_subscriptions',
  'shopping_watches',
  'shopping_conversations',
  'shopping_stock_fixtures',
  'test_payments',
  'workshop_conflict_alerts',
  'workshop_registrations',
  'workshop_profiles',
  'workshop_watches',
  'finance_cashflow_watches',
  'finance_repayment_cases',
  'wallet_demo_sessions',
  'demo_cases',
] as const

export function hasCurrentPolicy(db: Pool | PoolClient, owner: string) {
  return db
    .query<{ accepted: boolean }>(
      `SELECT count(DISTINCT purpose)=2 AS accepted
    FROM app_account_policy_events WHERE account_id=$1 AND version=$2 AND granted AND purpose IN ('terms','privacy')`,
      [owner, accountPolicyVersion],
    )
    .then(({ rows }) => rows[0].accepted)
}

export function recordPolicy(
  db: PoolClient,
  accountId: string,
  purpose: AccountPurpose,
  granted: boolean,
) {
  return db.query(
    `INSERT INTO app_account_policy_events (account_id, purpose, version, granted)
    SELECT id, $2, $3, $4 FROM app_accounts WHERE id=$1`,
    [accountId, purpose, accountPolicyVersion, granted],
  )
}

export async function completeAccountPolicy(pool: Pool, accountId: string) {
  await transaction(pool, async (client: PoolClient) => {
    await client.query('SELECT id FROM app_accounts WHERE id=$1 FOR UPDATE', [accountId])
    for (const purpose of ['terms', 'privacy'] as const) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM app_account_policy_events
        WHERE account_id=$1 AND purpose=$2 AND version=$3 AND granted`,
        [accountId, purpose, accountPolicyVersion],
      )
      if (!rowCount) await recordPolicy(client, accountId, purpose, true)
    }
  })
}

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function memoryGrant(
  db: Pool | PoolClient,
  owner: string,
  requireAccount: boolean,
  lock = false,
) {
  if (!uuidRe.test(owner)) return requireAccount ? null : 'guest'
  if (lock) {
    const {
      rows: [guard],
    } = await db.query<{ allowed: boolean }>(
      'SELECT pg_try_advisory_xact_lock_shared(hashtextextended($1, 71)) AS allowed',
      [owner],
    )
    if (!guard.allowed) return null
    const account = await db.query('SELECT 1 FROM app_accounts WHERE id=$1 FOR SHARE', [owner])
    if (!account.rowCount) return requireAccount ? null : 'guest'
  }
  const {
    rows: [account],
  } = await db.query<{ ai_memory_enabled: boolean; event: string | null }>(
    `
    SELECT ai_memory_enabled, (SELECT e.id::text FROM app_account_policy_events e
      WHERE e.account_id=a.id AND e.purpose='ai-memory' AND e.granted ORDER BY e.id DESC LIMIT 1) AS event
    FROM app_accounts a WHERE id=$1`,
    [owner],
  )
  if (!account) return requireAccount ? null : 'guest'
  return account.ai_memory_enabled ? account.event : null
}

export async function allowMemory(
  db: Pool | PoolClient,
  owner: string,
  requireAccount: boolean,
  lock = false,
  expected?: string,
) {
  if (!uuidRe.test(owner))
    return expected === undefined ? !requireAccount : expected === (requireAccount ? null : 'guest')
  if (expected !== undefined)
    return expected === (await memoryGrant(db, owner, requireAccount, lock))
  if (lock) return (await memoryGrant(db, owner, requireAccount, true)) !== null
  const {
    rows: [account],
  } = await db.query<{ ai_memory_enabled: boolean }>(
    'SELECT ai_memory_enabled FROM app_accounts WHERE id=$1',
    [owner],
  )
  return account?.ai_memory_enabled ?? !requireAccount
}

export async function setMemory(
  pool: Pool,
  owner: string,
  enabled: boolean,
  onMemoryDisabledInTx?: (client: PoolClient, ownerId: string) => Promise<void>,
) {
  await transaction(pool, async (client: PoolClient) => {
    await client.query('SELECT id FROM app_accounts WHERE id=$1 FOR UPDATE', [owner])
    const result = await client.query(
      `UPDATE app_accounts SET ai_memory_enabled=$2
      WHERE id=$1 AND ai_memory_enabled IS DISTINCT FROM $2`,
      [owner, enabled],
    )
    if (result.rowCount) await recordPolicy(client, owner, 'ai-memory', enabled)
    if (!enabled) {
      for (const table of memoryTables)
        await client.query(`DELETE FROM ${table} WHERE owner_id=$1`, [owner])
      await client.query('DELETE FROM agent_conversation_summaries WHERE recipient=$1', [owner])
      const {
        rows: [queue],
      } = await client.query<{ present: boolean }>(
        "SELECT to_regclass('pgboss.job') IS NOT NULL AS present",
      )
      if (queue.present) {
        await client.query(
          `DELETE FROM pgboss.job WHERE data->>'ownerId'=$1 AND name=ANY($2::text[])`,
          [
            owner,
            [
              'papa-agent-task-memory',
              'papa-agent-adaptive',
              'papa-finance-adaptive',
              'papa-agent-compact-context',
              'papa-ops-terminal-failures',
            ],
          ],
        )
        await client.query(
          `DELETE FROM pgboss.job
           WHERE data->>'ownerId'=$1 AND name='papa-signal-dispatch'
             AND EXISTS (
               SELECT 1 FROM life_signals s
               WHERE s.id::text = pgboss.job.data->>'signalId'
                 AND s.owner_id = $1
                 AND (s.domain = 'memory' OR s.signal_type LIKE 'memory.%')
             )`,
          [owner],
        )
      }
      await client.query(
        `UPDATE app_background_runs SET state='cancelled', reason='memory-disabled', updated_at=now()
        WHERE owner_id=$1 AND kind='adaptive-review' AND state IN ('queued','running')`,
        [owner],
      )
      await onMemoryDisabledInTx?.(client, owner)
    }
  })
}

export function exportAccount(pool: Pool, session: AccountSession) {
  return transaction(pool, async (client: PoolClient) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    const account = await client.query('SELECT 1 FROM app_accounts WHERE id=$1 FOR SHARE', [
      session.account.id,
    ])
    if (!account.rowCount || !(await lockRecentSession(client, session))) return null
    return readAccountData(client, session.account.id)
  })
}

async function readAccountData(db: PoolClient, owner: string) {
  const result: Record<string, unknown> = {}
  const omissions = [
    'refresh_token_ciphertext',
    'api_key_ciphertext',
    'secret_ciphertext',
    'headers_ciphertext',
    'env_ciphertext',
    'pretix_order_secret',
    'stripe_checkout_session_id',
    'stripe_checkout_url',
    'checkout_url',
    'auth',
    'p256dh',
    'endpoint',
    'google_identity_hash',
  ]
  const groups = [
    {
      tables: recipientTables.filter((table) => table !== 'appointment_calendar_authorizations'),
      key: 'recipient',
    },
    {
      tables: [...memoryTables, ...proactiveOwnerTables, ...v2OwnerTables, 'app_background_runs'],
      key: 'owner_id',
    },
    { tables: ['app_account_policy_events'], key: 'account_id' },
  ] as const
  for (const { tables, key } of groups) {
    for (const table of tables) {
      const {
        rows: [present],
      } = await db.query<{ exists: boolean }>('SELECT to_regclass($1) IS NOT NULL AS exists', [
        `public.${table}`,
      ])
      if (!present?.exists) continue
      const { rows } = await db.query<{ item: unknown }>(
        `SELECT to_jsonb(record) - $2::text[] AS item FROM ${table} record WHERE ${key}=$1`,
        [owner, omissions],
      )
      result[table] = rows.map((row) => row.item)
    }
  }
  const {
    rows: [profile],
  } = await db.query('SELECT id,username,email,ai_memory_enabled FROM app_accounts WHERE id=$1', [
    owner,
  ])
  result.account = profile
  for (const [table, sql] of [
    ['wallet_demo_transactions', 'SELECT * FROM wallet_demo_transactions WHERE recipient=$1'],
    [
      'finance_repayment_decisions',
      'SELECT d.* FROM finance_repayment_decisions d JOIN finance_repayment_cases c ON c.id=d.case_id WHERE c.recipient=$1',
    ],
    [
      'inbox_messages',
      'SELECT m.* FROM inbox_messages m JOIN demo_cases c ON c.id=m.case_id WHERE c.recipient=$1',
    ],
    [
      'google_identity',
      'SELECT issuer,email,created_at FROM app_google_identities WHERE account_id=$1',
    ],
    [
      'sessions',
      'SELECT authenticated_at,last_seen_at,expires_at FROM app_sessions WHERE account_id=$1 AND expires_at>now()',
    ],
  ] as const) {
    const { rows } = await db.query(sql, [owner])
    result[table] = rows
  }
  return result
}

export function queueGoogleRevocation(
  client: PoolClient,
  owner: string,
  ciphertext: string,
  identityHash: Buffer | null,
) {
  return client.query(
    `INSERT INTO app_google_revocations (recipient, token_ciphertext, google_identity_hash)
    VALUES ($1,$2,$3) ON CONFLICT (recipient) DO UPDATE SET token_ciphertext=EXCLUDED.token_ciphertext,
    google_identity_hash=EXCLUDED.google_identity_hash, state='pending', attempts=0, retry_at=now(),
    changed_at=clock_timestamp()`,
    [owner, ciphertext, identityHash],
  )
}

export async function calendarRevocationBlocks(
  db: Pool | PoolClient,
  owner: string,
  startedAt?: string,
  identityHash?: Buffer,
) {
  const result = await db.query(
    `SELECT 1 FROM app_google_revocations
    WHERE (recipient=$1 OR google_identity_hash=$3) AND (state='pending' OR changed_at >= $2::timestamptz) LIMIT 1`,
    [owner, startedAt ?? null, identityHash ?? null],
  )
  return Boolean(result.rowCount)
}

async function queueCalendarRevocation(client: PoolClient, owner: string) {
  const {
    rows: [calendar],
  } = await client.query<{ refresh_token_ciphertext: string; google_identity_hash: Buffer | null }>(
    'SELECT refresh_token_ciphertext,google_identity_hash FROM appointment_calendar_connections WHERE recipient=$1',
    [owner],
  )
  if (calendar)
    await queueGoogleRevocation(
      client,
      owner,
      calendar.refresh_token_ciphertext,
      calendar.google_identity_hash,
    )
}

async function purgeAccountWorkspace(client: PoolClient, owner: string) {
  const {
    rows: [queue],
  } = await client.query<{ present: boolean }>(
    "SELECT to_regclass('pgboss.job') IS NOT NULL AS present",
  )
  if (queue.present)
    await client.query(
      `DELETE FROM pgboss.job WHERE data->>'ownerId'=$1 OR data->>'recipient'=$1
    OR data->>'sessionId'=$1
    OR (name='actionable-inbox-push' AND data->>'id' IN (SELECT id::text FROM actionable_inbox WHERE recipient=$2))
    OR (name='demo-notifications' AND data->>'caseId' IN (SELECT id::text FROM demo_cases WHERE recipient=$2))
    OR (name LIKE 'abby-cart-watch-%' AND data->>'id' IN (SELECT id::text FROM shopping_watches WHERE recipient=$2))
    OR id IN (SELECT queue_job_id FROM app_background_runs WHERE owner_id=$2)`,
      [owner, owner],
    )
  for (const table of [
    ...memoryTables,
    ...proactiveOwnerTables,
    ...v2OwnerTables,
    'app_background_runs',
  ]) {
    const {
      rows: [present],
    } = await client.query<{ exists: boolean }>('SELECT to_regclass($1) IS NOT NULL AS exists', [
      `public.${table}`,
    ])
    if (present?.exists) {
      await client.query(`DELETE FROM ${table} WHERE owner_id=$1`, [owner])
    }
  }
  await client.query(
    'DELETE FROM finance_repayment_decisions WHERE case_id IN (SELECT id FROM finance_repayment_cases WHERE recipient=$1)',
    [owner],
  )
  await client.query(
    'DELETE FROM inbox_messages WHERE case_id IN (SELECT id FROM demo_cases WHERE recipient=$1)',
    [owner],
  )
  for (const table of recipientTables)
    await client.query(`DELETE FROM ${table} WHERE recipient=$1`, [owner])
}

export async function deleteAccount(pool: Pool, session: AccountSession) {
  const owner = session.account.id
  const receipt = newToken()
  return transaction(pool, async (client: PoolClient) => {
    const {
      rows: [contact],
    } = await client.query<{ email: string | null }>('SELECT email FROM app_accounts WHERE id=$1', [
      owner,
    ])
    if (contact?.email)
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-email:' || $1, 0))", [
        contact.email,
      ])
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 11))', [owner])
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 71))', [owner])
    const {
      rows: [account],
    } = await client.query<{ username: string; email: string | null }>(
      'SELECT username,email FROM app_accounts WHERE id=$1 FOR UPDATE',
      [owner],
    )
    if (!account || !(await lockRecentSession(client, session))) return null
    await client.query(
      'INSERT INTO app_account_deletions (account_id,receipt_hash) VALUES ($1,$2)',
      [owner, digest(receipt)],
    )
    await queueCalendarRevocation(client, owner)
    if (account.email)
      await client.query('DELETE FROM app_login_links WHERE email=$1', [account.email])
    await client.query('DELETE FROM app_auth_attempts WHERE account_key=ANY($1::text[])', [
      [account.username, account.email].filter(Boolean),
    ])
    await purgeAccountWorkspace(client, owner)
    await client.query('DELETE FROM app_accounts WHERE id=$1', [owner])
    return receipt
  })
}

export async function deletionStatus(pool: Pool, receipt: string) {
  const {
    rows: [row],
  } = await pool.query<{ google: string | null }>(
    `SELECT g.state AS google
    FROM app_account_deletions d LEFT JOIN app_google_revocations g ON g.recipient=d.account_id
    WHERE d.receipt_hash=$1 AND d.requested_at > now() - interval '30 days'`,
    [digest(receipt)],
  )
  return row && { local: 'complete', google: row.google ?? 'not-required' }
}
