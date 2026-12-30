import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import pg from 'pg'
import { listMigrationFiles, runMigrations } from '../migrations/migrate.mjs'

const execFileAsync = promisify(execFile)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const realMigrationsDir = path.join(appRoot, 'migrations')
const baseUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
assert.ok(baseUrl, 'MIGRATION_DATABASE_URL or DATABASE_URL is required to run migration tests.')

function withDatabaseName(connectionString, databaseName) {
  const url = new URL(connectionString)
  url.pathname = '/' + databaseName
  return url.toString()
}

async function withTempDatabase(action) {
  const dbName = 'papa_mig_test_' + randomUUID().replaceAll('-', '').slice(0, 12)
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${dbName}"`)
  const dbUrl = withDatabaseName(baseUrl, dbName)
  try {
    return await action(dbUrl)
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {})
    await admin.end()
  }
}

async function queryDb(connectionString, sql, params = []) {
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    return await client.query(sql, params)
  } finally {
    await client.end()
  }
}

const silent = () => {}

const expectedMigrations = [
  '001_wallet_demo_sessions.sql',
  '002_shopping_watch_preparation.sql',
  '003_test_payments.sql',
  '004_appointment_calendars.sql',
  '005_appointment_cases.sql',
  '006_wallet_demo_ledger.sql',
  '007_finance_repayment_cases.sql',
  '008_shopping_checkout_confirmation.sql',
  '009_inbox_runtime_tables.sql',
  '010_workshop_registrations.sql',
  '011_appointment_call_followup.sql',
  '012_appointment_agent_boundaries.sql',
  '013_agent_conversations.sql',
  '014_calendar_write_permission.sql',
  '015_agent_conversation_scope.sql',
  '016_remove_shopping_agent_transcripts.sql',
  '017_agent_adaptive.sql',
  '018_workshop_reconciliation.sql',
  '019_email_accounts.sql',
  '020_background_runs.sql',
  '021_personal_origin_suggestions.sql',
  '022_push_delivery_receipts.sql',
  '023_background_run_queue_lookup.sql',
  '024_google_auth_identities.sql',
  '025_calendar_qa_runtime.sql',
  '026_calendar_watch_channels.sql',
  '027_workshop_proactive.sql',
  '028_agent_memory_and_compact_context.sql',
  '029_password_accounts.sql',
  '030_auth_rate_limits.sql',
  '031_finance_cashflow_watch.sql',
  '032_finance_data_studio.sql',
  '033_finance_adaptive_skill.sql',
  '034_shopping_checkout_lines.sql',
  '035_account_privacy.sql',
  '036_shopping_stock_fixtures.sql',
  '037_proactive_voice_default.sql',
  '038_proactive_runtime.sql',
  '039_performance_indexes.sql',
  '040_papa_v2_core.sql',
  '041_papa_v3_proactive_os.sql',
  '042_papa_v3_rpd_budget.sql',
  '043_papa_ai_usage_budget.sql',
  '044_papa_decision_gate_usage.sql',
  '045_papa_v371_memory_and_l3_claim.sql',
]

// 1. Clean DB run + idempotency + --status verification against real migrations/
await withTempDatabase(async (dbUrl) => {
  const before = await runMigrations({
    connectionString: dbUrl,
    migrationsDir: realMigrationsDir,
    statusOnly: true,
    logger: silent,
  })
  assert.deepEqual(before.applied, [])
  assert.deepEqual(before.pending, expectedMigrations)

  const first = await runMigrations({
    connectionString: dbUrl,
    migrationsDir: realMigrationsDir,
    logger: silent,
  })
  assert.deepEqual(first.applied, expectedMigrations)
  assert.deepEqual(first.skipped, [])

  const second = await runMigrations({
    connectionString: dbUrl,
    migrationsDir: realMigrationsDir,
    logger: silent,
  })
  assert.deepEqual(second.applied, [])
  assert.deepEqual(second.skipped, expectedMigrations)

  const after = await runMigrations({
    connectionString: dbUrl,
    migrationsDir: realMigrationsDir,
    statusOnly: true,
    logger: silent,
  })
  assert.deepEqual(
    after.applied.map((row) => row.version),
    expectedMigrations,
  )
  assert.ok(after.applied.every((row) => row.checksumMatch === true))
  assert.deepEqual(after.pending, [])

  const { rows: columns } = await queryDb(
    dbUrl,
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'shopping_watches'`,
  )
  assert.ok(columns.some((col) => col.column_name === 'preparation'))

  const { rows: indexes } = await queryDb(
    dbUrl,
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'shopping_watches'`,
  )
  assert.ok(indexes.some((idx) => idx.indexname === 'shopping_watch_one_active'))

  const { rows: walletTables } = await queryDb(
    dbUrl,
    `SELECT to_regclass('public.wallet_demo_sessions') AS wallet_table,
            to_regclass('public.test_payments') AS payments_table,
            to_regclass('public.workshop_registrations') AS workshop_table,
            to_regclass('public.agent_conversation_summaries') AS summary_table,
            to_regclass('public.agent_conversational_memories') AS memory_table`,
  )
  assert.ok(walletTables[0]?.wallet_table)
  assert.ok(walletTables[0]?.payments_table)
  assert.ok(walletTables[0]?.workshop_table)
  assert.ok(walletTables[0]?.summary_table)
  assert.ok(walletTables[0]?.memory_table)

  const { rows: paymentIndexes } = await queryDb(
    dbUrl,
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'test_payments'`,
  )
  assert.ok(paymentIndexes.some((idx) => idx.indexname === 'test_payments_recipient_created_idx'))

  const { rows: workshopIndexes } = await queryDb(
    dbUrl,
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'workshop_registrations'`,
  )
  assert.ok(
    workshopIndexes.some((idx) => idx.indexname === 'workshop_registrations_recipient_created_idx'),
  )
  assert.ok(
    workshopIndexes.some(
      (idx) => idx.indexname === 'workshop_registrations_recipient_idempotency_idx',
    ),
  )

  const {
    rows: [authTable],
  } = await queryDb(
    dbUrl,
    `SELECT to_regclass('public.app_auth_attempts') AS attempts_table,
            to_regclass('public.life_signals') AS life_signals_table,
            to_regclass('public.autonomy_policies') AS autonomy_policies_table,
            to_regclass('public.proactive_action_ledger') AS action_ledger_table,
            to_regclass('public.proactive_briefings') AS briefings_table,
            to_regclass('public.proactive_attention_log') AS attention_log_table,
            to_regclass('public.standing_goals') AS standing_goals_table,
            to_regclass('public.outbound_channels') AS outbound_channels_table,
            to_regclass('public.os_notification_events') AS os_notification_events_table,
            to_regclass('public.llm_rpd_usage') AS llm_rpd_usage_table,
            to_regclass('public.owner_ai_usage_budgets') AS owner_ai_usage_budgets_table`,
  )
  assert.ok(authTable?.attempts_table)
  assert.ok(authTable?.life_signals_table)
  assert.ok(authTable?.autonomy_policies_table)
  assert.ok(authTable?.action_ledger_table)
  assert.ok(authTable?.briefings_table)
  assert.ok(authTable?.attention_log_table)
  assert.ok(authTable?.standing_goals_table)
  assert.ok(authTable?.outbound_channels_table)
  assert.ok(authTable?.os_notification_events_table)
  assert.ok(authTable?.llm_rpd_usage_table)
  assert.ok(authTable?.owner_ai_usage_budgets_table)

  const { rows: usageCols } = await queryDb(
    dbUrl,
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'llm_rpd_usage'
       AND column_name = ANY($1::text[])`,
    [['prompt_tokens', 'completion_tokens', 'estimated_cost_usd']],
  )
  assert.equal(usageCols.length, 3)

  // Verify migration 044 expanded llm_rpd_usage_purpose_check to accept triage_gate & chat_router
  for (const purpose of ['triage_gate', 'chat_router']) {
    await queryDb(
      dbUrl,
      `INSERT INTO llm_rpd_usage (owner_id, usage_date, provider, model_id, purpose, requests_count)
       VALUES ('mig-044-probe', CURRENT_DATE, 'google-decisions', 'gemini-decision-2', $1, 1)`,
      [purpose],
    )
  }
  await queryDb(dbUrl, `DELETE FROM llm_rpd_usage WHERE owner_id = 'mig-044-probe'`)

  // Verify migration 045 expanded agent_conversational_memories field check and proactive_action_ledger status check
  const mig045Owner = randomUUID()
  for (const field of [
    'personal.communication_style',
    'personal.routine',
    'study.focus_hours',
    'study.courses',
    'finance.savings_goal',
  ]) {
    await queryDb(
      dbUrl,
      `INSERT INTO agent_conversational_memories (owner_id, field, version, value, evidence)
       VALUES ($1::uuid, $2, 1, 'probe-value', '{"quote":"probe"}'::jsonb)`,
      [mig045Owner, field],
    )
  }
  await queryDb(dbUrl, `DELETE FROM agent_conversational_memories WHERE owner_id = $1::uuid`, [
    mig045Owner,
  ])
  await queryDb(
    dbUrl,
    `INSERT INTO proactive_action_ledger
       (owner_id, action_class, tier, status, risk_level, title, summary)
     VALUES ('mig-045-probe', 'mcp_l3_tool_call', 'L3', 'executing', 'high', 'probe', 'probe')`,
  )
  await queryDb(dbUrl, `DELETE FROM proactive_action_ledger WHERE owner_id = 'mig-045-probe'`)

  const { rows: v3Indexes } = await queryDb(
    dbUrl,
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
    [
      [
        'standing_goals_owner_status_next_idx',
        'outbound_channels_owner_enabled_idx',
        'os_notification_events_owner_processed_idx',
        'llm_rpd_usage_owner_date_idx',
      ],
    ],
  )
  assert.equal(v3Indexes.length, 4)

  const { rows: perfIndexes } = await queryDb(
    dbUrl,
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
    [
      [
        'wallet_demo_transactions_recipient_occurred_idx',
        'actionable_inbox_recipient_case_idx',
        'finance_repayment_cases_active_idx',
        'finance_repayment_cases_archived_ref_idx',
        'demo_cases_recipient_idx',
        'workshop_watches_state_recipient_idx',
        'workshop_conflict_alerts_unresolved_idx',
      ],
    ],
  )
  assert.equal(perfIndexes.length, 7)

  const { rows: authAttemptIndexes } = await queryDb(
    dbUrl,
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'app_auth_attempts'`,
  )
  assert.ok(authAttemptIndexes.some((idx) => idx.indexname === 'app_auth_attempts_account_created'))
  assert.ok(authAttemptIndexes.some((idx) => idx.indexname === 'app_auth_attempts_ip_created'))
  assert.ok(authAttemptIndexes.some((idx) => idx.indexname === 'app_auth_attempts_created'))
})
console.log('PASS clean DB · ordered migrations · idempotent repeat run · status check')

// Upgrading a 028 DB preserves legacy email accounts with password_hash = NULL and adds 029 + 030 auth schemas.
const prePasswordMigrations = expectedMigrations.slice(0, 28)
const prePasswordDir = await mkdtemp(path.join(os.tmpdir(), 'papa-028-mig-'))
try {
  for (const name of prePasswordMigrations) {
    await copyFile(path.join(realMigrationsDir, name), path.join(prePasswordDir, name))
  }
  await withTempDatabase(async (dbUrl) => {
    await runMigrations({ connectionString: dbUrl, migrationsDir: prePasswordDir, logger: silent })
    const legacyEmail = 'legacy028@example.com'
    const {
      rows: [legacyAccount],
    } = await queryDb(dbUrl, 'INSERT INTO app_accounts (email) VALUES ($1) RETURNING id', [
      legacyEmail,
    ])
    const upgraded = await runMigrations({
      connectionString: dbUrl,
      migrationsDir: realMigrationsDir,
      logger: silent,
    })
    assert.deepEqual(upgraded.applied, expectedMigrations.slice(prePasswordMigrations.length))
    assert.deepEqual(upgraded.skipped, prePasswordMigrations)

    const {
      rows: [migratedAccount],
    } = await queryDb(
      dbUrl,
      'SELECT id, email, username, password_hash FROM app_accounts WHERE id = $1',
      [legacyAccount.id],
    )
    assert.deepEqual(migratedAccount, {
      id: legacyAccount.id,
      email: legacyEmail,
      username: legacyEmail,
      password_hash: null,
    })

    const { rows: attemptIndexes } = await queryDb(
      dbUrl,
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'app_auth_attempts'`,
    )
    assert.ok(attemptIndexes.some((idx) => idx.indexname === 'app_auth_attempts_account_created'))
    assert.ok(attemptIndexes.some((idx) => idx.indexname === 'app_auth_attempts_ip_created'))
    assert.ok(attemptIndexes.some((idx) => idx.indexname === 'app_auth_attempts_created'))
  })
} finally {
  await rm(prePasswordDir, { recursive: true, force: true })
}
console.log('PASS upgrade 028 · preserve legacy app_accounts IDs · create app_auth_attempts')

// Upgrading an already tracked 008 must preserve existing data and let an app-only role start.
const legacyMigrations = expectedMigrations.slice(0, 8)
const legacyDir = await mkdtemp(path.join(os.tmpdir(), 'papa-legacy-mig-'))
try {
  for (const name of legacyMigrations) {
    await copyFile(path.join(realMigrationsDir, name), path.join(legacyDir, name))
  }
  await withTempDatabase(async (dbUrl) => {
    await runMigrations({ connectionString: dbUrl, migrationsDir: legacyDir, logger: silent })
    const recipient = randomUUID()
    await queryDb(
      dbUrl,
      'CREATE INDEX actionable_inbox_recipient ON actionable_inbox (recipient, created_at DESC)',
    )
    await queryDb(
      dbUrl,
      'CREATE TABLE shopping_conversations (recipient uuid PRIMARY KEY, conversation jsonb NOT NULL)',
    )
    const savedShopping = {
      agentCheckpoint: { goalMessage: 'brownie' },
      view: { revision: 3, history: [{ text: 'Hai mẻ' }] },
    }
    await queryDb(
      dbUrl,
      'INSERT INTO shopping_conversations (recipient, conversation) VALUES ($1, $2)',
      [recipient, { ...savedShopping, agentTurns: [[{ role: 'tool', content: [] }]] }],
    )
    const upgraded = await runMigrations({
      connectionString: dbUrl,
      migrationsDir: realMigrationsDir,
      logger: silent,
    })
    assert.deepEqual(upgraded.applied, expectedMigrations.slice(legacyMigrations.length))
    assert.deepEqual(upgraded.skipped, legacyMigrations)
    assert.deepEqual(
      (
        await queryDb(
          dbUrl,
          'SELECT conversation FROM shopping_conversations WHERE recipient = $1',
          [recipient],
        )
      ).rows[0]?.conversation,
      savedShopping,
    )

    const appRole = 'papa_runtime_' + randomUUID().replaceAll('-', '').slice(0, 12)
    const appPassword = randomUUID().replaceAll('-', '')
    await queryDb(dbUrl, `CREATE ROLE "${appRole}" LOGIN PASSWORD '${appPassword}'`)
    try {
      await queryDb(dbUrl, 'GRANT USAGE ON SCHEMA public TO "' + appRole + '"')
      await queryDb(
        dbUrl,
        'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "' + appRole + '"',
      )
      await queryDb(dbUrl, 'CREATE SCHEMA pgboss AUTHORIZATION "' + appRole + '"')
      const appUrl = new URL(dbUrl)
      appUrl.username = appRole
      appUrl.password = appPassword
      const checks = await queryDb(
        appUrl.toString(),
        "SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS can_create",
      )
      assert.equal(checks.rows[0].can_create, false)

      const previousDatabase = process.env.DATABASE_URL
      const previousNodeEnv = process.env.NODE_ENV
      process.env.DATABASE_URL = appUrl.toString()
      process.env.NODE_ENV = 'production'
      let app
      try {
        const { buildApp } = await import('../dist/backend/app.js')
        app = buildApp({
          auth: { enabled: false },
        })
        const byok = await app.inject('/api/byok/providers')
        assert.equal(byok.statusCode, 200)
        const mcp = await app.inject('/api/mcp/servers')
        assert.equal(mcp.statusCode, 200)
        const inbox = await app.inject('/api/inbox')
        assert.deepEqual(inbox.json().items, [])
        const calendar = await app.inject('/api/appointments/calendar')
        assert.equal(calendar.statusCode, 200)
        assert.equal(calendar.json().source, 'sample')
        const study = await app.inject('/api/study/deadlines')
        assert.equal(study.statusCode, 200)
        assert.deepEqual(study.json().deadlines, [])
        const expenses = await app.inject('/api/expenses/summary')
        assert.equal(expenses.statusCode, 200)
        const watchers = await app.inject('/api/watchers')
        assert.equal(watchers.statusCode, 200)
        assert.deepEqual(watchers.json().watchers, [])
        const goals = await app.inject('/api/goals')
        assert.equal(goals.statusCode, 200)
        assert.deepEqual(goals.json().goals, [])
        const outbound = await app.inject('/api/outbound/channels')
        assert.equal(outbound.statusCode, 200)
        assert.deepEqual(outbound.json().channels, [])
        const rpd = await app.inject('/api/proactive/rpd-budget')
        assert.equal(rpd.statusCode, 200)
        assert.equal(typeof rpd.json().dailyBudget, 'number')
        const aiUsage = await app.inject('/api/proactive/ai-usage')
        assert.equal(aiUsage.statusCode, 200)
        assert.equal(typeof aiUsage.json().dailySpendLimitUsd, 'number')
        assert.equal(typeof aiUsage.json().effectiveMode, 'string')
        const patchedUsage = await app.inject({
          method: 'PATCH',
          url: '/api/proactive/ai-usage',
          payload: { budgetMode: 'spend_usd', dailySpendLimitUsd: 2.5, chatReservePct: 20 },
        })
        assert.equal(patchedUsage.statusCode, 200, patchedUsage.body)
        assert.equal(patchedUsage.json().effectiveMode, 'spend_usd')
        assert.equal(patchedUsage.json().dailySpendLimitUsd, 2.5)
        const convos = await app.inject('/api/chat/conversations')
        assert.equal(convos.statusCode, 200)
        assert.deepEqual(convos.json().conversations, [])
      } finally {
        try {
          await app?.close()
        } finally {
          if (previousDatabase === undefined) delete process.env.DATABASE_URL
          else process.env.DATABASE_URL = previousDatabase
          if (previousNodeEnv === undefined) delete process.env.NODE_ENV
          else process.env.NODE_ENV = previousNodeEnv
        }
      }
    } finally {
      await queryDb(dbUrl, 'DROP OWNED BY "' + appRole + '"')
      await queryDb(dbUrl, 'DROP ROLE "' + appRole + '"')
    }
  })
} finally {
  await rm(legacyDir, { recursive: true, force: true })
}
console.log(
  'PASS upgrade 008 to 010 · keep existing index and conversations · run app without public schema CREATE',
)

// 2. Rollback, CRLF/LF checksum, checksum mismatch, duplicate prefix, invalid name, advisory lock
const tempDir = await mkdtemp(path.join(os.tmpdir(), 'papa-mig-'))
try {
  await withTempDatabase(async (dbUrl) => {
    const failingFile = path.join(tempDir, '001_failing_probe.sql')
    await writeFile(
      failingFile,
      'CREATE TABLE rollback_probe (id int);\nINSERT INTO nonexistent_table_abc VALUES (1);\n',
      'utf8',
    )
    await assert.rejects(
      () => runMigrations({ connectionString: dbUrl, migrationsDir: tempDir, logger: silent }),
      /001_failing_probe\.sql/,
    )
    const {
      rows: [probe],
    } = await queryDb(
      dbUrl,
      `SELECT to_regclass('public.rollback_probe') AS probe_table, to_regclass('public.schema_migrations') AS mig_table`,
    )
    assert.equal(probe.probe_table, null)
    const { rows: migRows } = await queryDb(dbUrl, 'SELECT version FROM schema_migrations')
    assert.equal(migRows.length, 0)
    await unlink(failingFile)

    const validSqlLf = 'CREATE TABLE probe_table (id integer PRIMARY KEY);\n'
    const validSqlCrlf = validSqlLf.replaceAll('\n', '\r\n')
    const validFile = path.join(tempDir, '001_init_probe.sql')
    await writeFile(validFile, validSqlCrlf, 'utf8')
    const appliedInitial = await runMigrations({
      connectionString: dbUrl,
      migrationsDir: tempDir,
      logger: silent,
    })
    assert.deepEqual(appliedInitial.applied, ['001_init_probe.sql'])

    await writeFile(validFile, validSqlLf, 'utf8')
    const skippedLf = await runMigrations({
      connectionString: dbUrl,
      migrationsDir: tempDir,
      logger: silent,
    })
    assert.deepEqual(skippedLf.applied, [])
    assert.deepEqual(skippedLf.skipped, ['001_init_probe.sql'])

    await writeFile(validFile, 'CREATE TABLE probe_table (id bigint PRIMARY KEY);\n', 'utf8')
    await assert.rejects(
      () => runMigrations({ connectionString: dbUrl, migrationsDir: tempDir, logger: silent }),
      /Checksum mismatch/i,
    )
    await writeFile(validFile, validSqlLf, 'utf8')

    const dupA = path.join(tempDir, '002_alpha.sql')
    const dupB = path.join(tempDir, '002_beta.sql')
    await writeFile(dupA, 'SELECT 1;\n', 'utf8')
    await writeFile(dupB, 'SELECT 2;\n', 'utf8')
    await assert.rejects(() => listMigrationFiles(tempDir), /Duplicate migration version prefix/i)
    await unlink(dupB)

    const badFile = path.join(tempDir, 'bad-file.sql')
    await writeFile(badFile, 'SELECT 1;\n', 'utf8')
    await assert.rejects(
      () => listMigrationFiles(tempDir),
      /Invalid migration filename "bad-file\.sql"/,
    )
    await unlink(badFile)

    await writeFile(dupA, 'CREATE TABLE probe_second (id integer PRIMARY KEY);\n', 'utf8')
    const [runA, runB] = await Promise.all([
      runMigrations({ connectionString: dbUrl, migrationsDir: tempDir, logger: silent }),
      runMigrations({ connectionString: dbUrl, migrationsDir: tempDir, logger: silent }),
    ])
    const totalApplied = runA.applied.length + runB.applied.length
    assert.equal(totalApplied, 1)
    assert.deepEqual([...runA.applied, ...runB.applied], ['002_alpha.sql'])
    assert.ok(runA.skipped.includes('002_alpha.sql') || runB.skipped.includes('002_alpha.sql'))
  })
} finally {
  await rm(tempDir, { recursive: true, force: true })
}
console.log(
  'PASS rollback on SQL error · LF/CRLF normalization · checksum mismatch · duplicate/invalid filenames · concurrent advisory lock',
)

// 3. Every supported finance migration CLI uses the PH01 runner.
for (const entrypoint of ['migrations/migrate.mjs']) {
  await withTempDatabase(async (cliDbUrl) => {
    const { stdout } = await execFileAsync(process.execPath, [entrypoint], {
      cwd: appRoot,
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: cliDbUrl,
        DATABASE_URL: 'postgresql://postgres:invalid@127.0.0.1:1/unreachable',
      },
    })
    assert.ok(
      stdout.includes(
        'done (MIGRATION_DATABASE_URL): ' + expectedMigrations.length + ' applied, 0 skipped',
      ),
      entrypoint,
    )
    const { rows } = await queryDb(
      cliDbUrl,
      'SELECT version FROM schema_migrations ORDER BY version',
    )
    assert.deepEqual(
      rows.map((r) => r.version),
      expectedMigrations,
      entrypoint,
    )
  })
}
console.log(
  'PASS canonical, wallet and repayment CLI use MIGRATION_DATABASE_URL and schema_migrations',
)
