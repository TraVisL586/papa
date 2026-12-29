import { spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const testDir = path.join(rootDir, 'test')

const DEFAULT_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5436/papa'

// Manual smoke scripts that expect an already-running standalone HTTP server on a fixed local port.
const EXTERNAL_SERVER_SUITES = new Set([
  'abby-context.audit.mjs',
  'd1-watch.local.mjs',
  'wallet.local.mjs',
])

// PostgreSQL 17 integration suites executed sequentially under `--db`.
const DB_SUITES = new Set([
  'adaptive-postgres.local.mjs',
  'appointments-calendar.local.mjs',
  'auth-account-privacy.local.mjs',
  'auth-google-oidc.local.mjs',
  'auth-ops.local.mjs',
  'auth-password-security.local.mjs',
  'calendar-watch.local.mjs',
  'demo-mode-flows.local.mjs',
  'demo-mode-readiness.local.mjs',
  'finance-adaptive.local.mjs',
  'finance-follow-up.local.mjs',
  'finance-genui-api.local.mjs',
  'finance-group-discovery.local.mjs',
  'finance-legacy-recheck.local.mjs',
  'finance-notice-context.local.mjs',
  'finance-uc-samples.local.mjs',
  'home-postgres-boost.local.mjs',
  'inbox-batch.local.mjs',
  'migrations.local.mjs',
  'payments.mjs',
  'proactive-runtime.local.mjs',
  'repayment-demo.local.mjs',
  'repayment.local.mjs',
  'workshop-proactive.local.mjs',
  'workshop.local.mjs',
])

function parseArgs(argv) {
  let mode = null
  let listOnly = false
  for (const arg of argv) {
    if (arg === '--unit') mode = 'unit'
    else if (arg === '--db') mode = 'db'
    else if (arg === '--list') listOnly = true
    else {
      console.error(
        `Unknown flag: ${arg}\nUsage: node scripts/run-tests.mjs [--unit | --db] [--list]`,
      )
      process.exit(1)
    }
  }
  return { mode: mode ?? 'unit', listOnly }
}

async function discoverSuites() {
  const entries = await readdir(testDir, { withFileTypes: true })
  const files = entries
    .filter(
      (entry) => entry.isFile() && (entry.name.endsWith('.mjs') || entry.name.endsWith('.js')),
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))

  const unit = []
  const db = []
  const skipped = []

  for (const name of files) {
    if (name.endsWith('.live.mjs')) {
      skipped.push({ name, reason: 'live API / external credentials required' })
    } else if (name.endsWith('.browser.js')) {
      skipped.push({ name, reason: 'Playwright browser required' })
    } else if (EXTERNAL_SERVER_SUITES.has(name)) {
      skipped.push({ name, reason: 'expects pre-started local server' })
    } else if (DB_SUITES.has(name)) {
      db.push(name)
    } else if (name.endsWith('.mjs')) {
      unit.push(name)
    } else {
      skipped.push({ name, reason: 'non-unit JS asset' })
    }
  }

  return { total: files.length, unit, db, skipped }
}

function buildEnv(mode) {
  if (mode === 'unit') {
    return {
      ...process.env,
      PAPA_WORKER: '0',
    }
  }
  const databaseUrl = process.env.DATABASE_URL || DEFAULT_DATABASE_URL
  return {
    ...process.env,
    DATABASE_URL: databaseUrl,
    MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL || databaseUrl,
    ADAPTIVE_TEST_DATABASE_URL: process.env.ADAPTIVE_TEST_DATABASE_URL || databaseUrl,
    CALENDAR_TEST_DATABASE_URL: process.env.CALENDAR_TEST_DATABASE_URL || databaseUrl,
    AUTH_OPS_TEST_DATABASE_URL: process.env.AUTH_OPS_TEST_DATABASE_URL || databaseUrl,
    CALENDAR_WATCH_TEST_DATABASE_URL: process.env.CALENDAR_WATCH_TEST_DATABASE_URL || databaseUrl,
    DEMO_TEST_DATABASE_URL: process.env.DEMO_TEST_DATABASE_URL || databaseUrl,
    FINANCE_TEST_ISOLATED: process.env.FINANCE_TEST_ISOLATED || '1',
  }
}

function runSuite(name, env) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const filePath = path.join(testDir, name)
    const child = spawn(process.execPath, [filePath], {
      cwd: rootDir,
      env,
      stdio: 'inherit',
    })
    child.on('error', (err) => {
      resolve({ name, ok: false, code: -1, durationMs: Date.now() - startedAt, error: err.message })
    })
    child.on('close', (code) => {
      resolve({ name, ok: code === 0, code: code ?? 1, durationMs: Date.now() - startedAt })
    })
  })
}

const { mode, listOnly } = parseArgs(process.argv.slice(2))
const discovered = await discoverSuites()
const selected = mode === 'db' ? discovered.db : discovered.unit
const otherModeSkipped = mode === 'db' ? discovered.unit.length : discovered.db.length

console.log(
  `[run-tests:${mode}] discovered=${discovered.total} selected=${selected.length} excluded=${discovered.skipped.length} other-mode=${otherModeSkipped}`,
)
if (listOnly) {
  console.log('\nSelected:')
  for (const name of selected) console.log(`  - ${name}`)
  console.log('\nExcluded from CI default:')
  for (const item of discovered.skipped) console.log(`  - ${item.name} (${item.reason})`)
  process.exit(0)
}

if (mode === 'db') {
  const safeUrl = new URL(process.env.DATABASE_URL || DEFAULT_DATABASE_URL)
  console.log(
    `[run-tests:db] target=${safeUrl.hostname}:${safeUrl.port || '5432'}${safeUrl.pathname}`,
  )
}

const env = buildEnv(mode)
const passed = []
const failed = []

for (const name of selected) {
  console.log(`\n==> [${mode}] ${name}`)
  const result = await runSuite(name, env)
  if (result.ok) {
    passed.push(result)
    console.log(`<== PASS ${name} (${result.durationMs}ms)`)
  } else {
    failed.push(result)
    console.error(`<== FAIL ${name} (exit=${result.code}, ${result.durationMs}ms)`)
  }
}

console.log(`\n[run-tests:${mode}] Summary:`)
console.log(`  Discovered: ${discovered.total}`)
console.log(`  Selected:   ${selected.length}`)
console.log(`  Passed:     ${passed.length}`)
console.log(`  Failed:     ${failed.length}`)
console.log(
  `  Skipped:    ${discovered.skipped.length + otherModeSkipped} (${discovered.skipped.length} excluded live/browser/manual, ${otherModeSkipped} in other mode)`,
)

if (failed.length > 0) {
  console.error('\nFailed suites:')
  for (const item of failed) console.error(`  - ${item.name} (exit=${item.code})`)
  process.exit(1)
}
