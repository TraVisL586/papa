import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { DEMO_SCENARIO_IDS, ProactiveBriefingSchema } from '../dist/shared/proactive.js'

const database = process.env.DEMO_TEST_DATABASE_URL || process.env.DATABASE_URL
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
  'PAPA v2 Demo Mode executes all 4 practical scenarios and isolates demo@papa.local',
  { skip: !database },
  async (t) => {
    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    const envKeys = [
      'NODE_ENV',
      'DATABASE_URL',
      'PAPA_DEMO_MODE',
      'PAPA_PUBLIC_ORIGIN',
      'PAPA_AI',
      'PAPA_WORKER',
    ]
    const prev = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]))
    Object.assign(process.env, {
      NODE_ENV: 'production',
      DATABASE_URL: database,
      PAPA_DEMO_MODE: '1',
      PAPA_PUBLIC_ORIGIN: origin,
      PAPA_AI: '0',
      PAPA_WORKER: '0',
    })
    const app = buildApp({ pool })
    await app.ready()
    t.after(async () => {
      await app.close()
      await pool.end()
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    })

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/demo/login',
      headers: { origin },
    })
    assert.equal(loginRes.statusCode, 200, loginRes.body)
    const cookie = mergeCookies('', loginRes.headers['set-cookie'])
    assert.equal(loginRes.json().account.email, 'demo@papa.local')

    for (const id of DEMO_SCENARIO_IDS) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/demo/scenarios/${id}`,
        headers: { origin, cookie },
      })
      assert.equal(res.statusCode, 200, `${id}: ${res.body}`)
      const body = res.json()
      assert.equal(body.ok, true)
      assert.equal(body.scenarioId, id)
      const parsed = ProactiveBriefingSchema.safeParse(body.briefing)
      assert.equal(parsed.success, true, `Briefing invalid for scenario ${id}`)
    }

    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/demo/reset',
      headers: { origin, cookie },
    })
    assert.equal(resetRes.statusCode, 200)
    assert.equal(resetRes.json().briefing.pulse.pendingDecisions, 0)

    // Ensure regular account cannot trigger demo reset
    const tag = randomBytes(4).toString('hex')
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin },
      payload: { username: `v2user_${tag}`, password: 'strong-v2-password-15' },
    })
    assert.equal(reg.statusCode, 201)
    const regCookie = mergeCookies('', reg.headers['set-cookie'])
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/demo/reset',
      headers: { origin, cookie: regCookie },
    })
    assert.equal(blocked.statusCode, 403)
    await pool.query('DELETE FROM app_accounts WHERE username = $1', [`v2user_${tag}`])
  },
)
