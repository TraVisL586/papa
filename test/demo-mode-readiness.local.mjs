import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { accountPolicyVersion } from '../dist/backend/platform/auth/privacy.js'

const database = process.env.DEMO_TEST_DATABASE_URL || process.env.AUTH_OPS_TEST_DATABASE_URL
const origin = 'https://demo.papa.example'

function mergeCookies(existing, setCookieHeader) {
  const jar = new Map(
    existing
      ? existing.split(/;\s*/).map((pair) => {
          const idx = pair.indexOf('=')
          return [pair.slice(0, idx), pair.slice(idx + 1)]
        })
      : [],
  )
  const headers = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : []
  for (const raw of headers) {
    const [kv, ...attrs] = raw.split(/;\s*/)
    const idx = kv.indexOf('=')
    const name = kv.slice(0, idx)
    const value = kv.slice(idx + 1)
    if (attrs.some((attr) => attr.toLowerCase() === 'max-age=0') || !value) jar.delete(name)
    else jar.set(name, value)
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

test(
  'Demo Mode enforces PAPA_DEMO_MODE flag in production HTTPS mode and isolates demo persona from regular accounts',
  { skip: !database },
  async (t) => {
    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    const runTag = randomBytes(4).toString('hex')
    const regularUsername = `member_${runTag}`

    const envKeys = [
      'NODE_ENV',
      'DATABASE_URL',
      'HOST',
      'PAPA_AUTH',
      'PAPA_DEMO_MODE',
      'PAPA_PUBLIC_ORIGIN',
      'PAPA_AI',
      'PAPA_WORKER',
    ]
    const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    t.after(async () => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await pool.end()
    })

    // 1. Disabled in production returns 404 for all /api/demo/* routes.
    Object.assign(process.env, {
      NODE_ENV: 'production',
      DATABASE_URL: database,
      PAPA_DEMO_MODE: '0',
      PAPA_PUBLIC_ORIGIN: origin,
      PAPA_AI: '0',
      PAPA_WORKER: '0',
    })
    delete process.env.HOST

    const offApp = buildApp()
    await offApp.ready()
    assert.equal((await offApp.inject('/api/auth/session')).json().demoMode, undefined)
    assert.equal((await offApp.inject('/api/demo/status')).statusCode, 404)
    assert.equal(
      (await offApp.inject({ method: 'POST', url: '/api/demo/login', headers: { origin } }))
        .statusCode,
      404,
    )
    await offApp.close()

    // 2. Enabled in production HTTPS mode exposes /api/demo/* and isolates demo@papa.local.
    process.env.PAPA_DEMO_MODE = '1'
    const app = buildApp()
    await app.ready()
    t.after(() => app.close())

    assert.equal((await app.inject('/api/auth/session')).json().demoMode, true)
    const status = await app.inject('/api/demo/status')
    assert.equal(status.statusCode, 200, status.body)
    assert.equal(status.json().enabled, true)

    const demoLogin = await app.inject({
      method: 'POST',
      url: '/api/demo/login',
      headers: { origin },
    })
    assert.equal(demoLogin.statusCode, 200, demoLogin.body)
    const demoCookie = mergeCookies('', demoLogin.headers['set-cookie'])
    assert.match(demoCookie, /__Host-papa-session=/)
    assert.equal(demoLogin.json().account.email, 'demo@papa.local')

    // Clear rate-limit rows left by prior local test runs in shared dev DB.
    await pool.query('DELETE FROM app_auth_attempts')

    // Regular user registers independently and does not see demo persona's briefing actions.
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin },
      payload: { username: regularUsername, password: 'member-safe-password-15' },
    })
    assert.equal(register.statusCode, 201, register.body)
    const regularCookie = mergeCookies('', register.headers['set-cookie'])
    const policyRes = await app.inject({
      method: 'POST',
      url: '/api/auth/policy',
      headers: { cookie: regularCookie, origin },
      payload: { version: accountPolicyVersion, terms: true, privacy: true },
    })
    assert.equal(policyRes.statusCode, 204, policyRes.body)

    const scenario = await app.inject({
      method: 'POST',
      url: '/api/demo/scenarios/study-calendar-triage',
      headers: { cookie: demoCookie, origin },
    })
    assert.equal(scenario.statusCode, 200, scenario.body)

    const demoBriefing = await app.inject({
      url: '/api/briefing/current',
      headers: { cookie: demoCookie },
    })
    assert.equal(demoBriefing.statusCode, 200)
    assert.ok(demoBriefing.json().pulse.pendingDecisions >= 1)

    const regularBriefing = await app.inject({
      url: '/api/briefing/current',
      headers: { cookie: regularCookie },
    })
    assert.equal(regularBriefing.statusCode, 200)
    assert.equal(regularBriefing.json().pulse.pendingDecisions, 0)

    // Clean reset clears demo persona only.
    const reset = await app.inject({
      method: 'POST',
      url: '/api/demo/reset',
      headers: { cookie: demoCookie, origin },
    })
    assert.equal(reset.statusCode, 200, reset.body)
  },
)
