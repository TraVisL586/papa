import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import pg from 'pg'
import { buildApp } from '../dist/backend/app.js'
import { runMigrations } from '../migrations/migrate.mjs'

const base = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
assert.ok(base, 'A local PostgreSQL admin URL is required')
const name = 'papa_repay_demo_test_' + randomUUID().replaceAll('-', '').slice(0, 12)
const admin = new pg.Client({ connectionString: base })
await admin.connect()
await admin.query(`CREATE DATABASE "${name}"`)
const url = new URL(base)
url.pathname = '/' + name

const prevEnv = {
  DATABASE_URL: process.env.DATABASE_URL,
  NODE_ENV: process.env.NODE_ENV,
  HOST: process.env.HOST,
  PAPA_DEMO_MODE: process.env.PAPA_DEMO_MODE,
  PAPA_FINANCE_DEMO: process.env.PAPA_FINANCE_DEMO,
}
process.env.DATABASE_URL = url.href
process.env.NODE_ENV = 'test'
process.env.HOST = '0.0.0.0'
process.env.PAPA_DEMO_MODE = '1'
delete process.env.PAPA_FINANCE_DEMO

let app
try {
  await runMigrations({ connectionString: url.href, logger: () => {} })
  app = buildApp()
  await app.ready()

  async function session() {
    const opened = await app.inject('/api/wallet')
    assert.equal(opened.statusCode, 200)
    assert.equal(opened.json().financeSandboxAvailable, true)
    assert.equal(opened.json().financeDemoAvailable, false)
    const cookie = opened.headers['set-cookie'].split(';')[0]
    return async (path, payload, status = 200) => {
      const response = await app.inject({
        method: payload === undefined ? 'GET' : 'POST',
        url: path,
        headers: { cookie },
        ...(payload === undefined ? {} : { payload }),
      })
      assert.equal(response.statusCode, status, response.body)
      return response.body ? response.json() : null
    }
  }

  const first = await session()
  const other = await session()
  await first('/api/wallet/demo/transactions', { amountVnd: 1 }, 404)
  await first('/api/repayments/demo', { scenario: 'memo' }, 400)
  const group = await first('/api/repayments/demo', {})
  assert.equal(group.receivedVnd, 200_000)
  assert.equal(group.remainingVnd, 200_000)
  assert.equal((await first('/api/repayments/demo', {})).id, group.id)
  const read = '/api/repayments/' + group.id
  await other(read, undefined, 404)
  const review = (elapsedHours) =>
    first('/api/repayments/demo/review', { caseId: group.id, elapsedHours })
  const notices = async (recipient) =>
    (await recipient('/api/inbox')).items.filter((item) => item.path === group.path)
  await review(71)
  await wait(1300)
  assert.equal((await notices(first)).length, 0)
  await review(72)
  for (let times = 0; times < 24 && (await notices(first)).length === 0; times++) await wait(250)
  assert.equal((await notices(first)).length, 1)
  await review(72)
  await wait(1300)
  assert.equal((await notices(first)).length, 1)
  assert.equal((await notices(other)).length, 0)
  assert.equal((await first(read)).needsReview.length, 1)
  console.log(
    'PASS repayment sandbox demo · clean DB · 71/72h worker · duplicate trigger · ownership · local-only intake',
  )
} finally {
  if (app) await app.close()
  for (const [key, value] of Object.entries(prevEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
  await admin.end()
}
