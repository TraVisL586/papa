import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { routeAgentChat } from '../dist/backend/modules/agent/routing/scope.js'
import { createShoppingChat } from '../dist/backend/modules/agent/subagents/shopping/shopping-agent.js'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { accountPolicyVersion } from '../dist/backend/platform/auth/privacy.js'
import { recordRun, updateRun, readRuns } from '../dist/backend/platform/jobs/repository.js'

const database = process.env.DEMO_TEST_DATABASE_URL || process.env.AUTH_OPS_TEST_DATABASE_URL
const origin = 'https://demo.papa.example'
const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const stream = (...parts) => ({
  stream: new ReadableStream({
    start(c) {
      parts.forEach((p) => c.enqueue(p))
      c.close()
    },
  }),
})
const tool = (toolName, args, toolCallId = randomUUID()) =>
  stream(
    { type: 'tool-call', toolCallId, toolName, input: JSON.stringify(args) },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  )
const finish = (reason) => ({ type: 'finish', finishReason: { unified: reason }, usage })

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
    const maxAgeZero = attrs.some((attr) => attr.toLowerCase() === 'max-age=0')
    if (maxAgeZero || !value) jar.delete(name)
    else jar.set(name, value)
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

test('personal & self-travel phrases route to personal and never fall back to stale shopping context', async (t) => {
  assert.equal(routeAgentChat('xem lịch hôm nay', false, true).kind, 'personal')
  assert.equal(routeAgentChat('cuộc hẹn sắp tới', false, true).kind, 'personal')
  assert.equal(routeAgentChat('tự đi', true, true).kind, 'personal')
  assert.equal(routeAgentChat('mình tự đi', true, true).kind, 'personal')
  assert.equal(routeAgentChat('đi bộ', true, true).kind, 'personal')
  assert.equal(
    routeAgentChat('Mình không đặt xe cho cuộc hẹn này, gợi ý phương án khác giúp mình', true, true)
      .kind,
    'personal',
  )

  const previousAi = process.env.PAPA_AI
  process.env.PAPA_AI = '0'
  t.after(() => {
    if (previousAi === undefined) delete process.env.PAPA_AI
    else process.env.PAPA_AI = previousAi
  })

  const product = {
    id: 561181,
    sku: 'B12191',
    name: 'Set brownie mini · Test',
    url: 'https://abby.vn/s/b',
    price: 75000,
    online: true,
    image: null,
    pack: null,
  }
  const app = Fastify()
  const guest = createGuests()
  const shopping = createShoppingChat(app, {
    models: {
      shopping: new MockLanguageModelV3({
        doStream: [
          tool('search_products', { query: 'brownie' }),
          tool('present_products', { selections: [{ productIds: [product.id] }] }),
          stream(
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: 'Có set brownie mini ở Abby.' },
            { type: 'text-end', id: 't' },
            finish('stop'),
          ),
        ],
      }),
    },
    catalog: { search: async () => [product], offers: async () => [product] },
  })
  const homeModel = new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: 'text', text: 'Xin chào.' }],
      finishReason: { unified: 'stop' },
      usage,
    }),
  })
  registerHomeChat(app, guest, null, null, {
    homeModel,
    homeDecision: ({ message }) => (message.includes('brownie') ? 'shopping' : 'shopping'),
  })
  registerShopping(app, guest, {}, undefined, {
    chat: shopping,
    readCatalogOffers: async () => [
      { ...product, price: 75000, stock: { 'Phan Huy Thực': 'out' } },
    ],
  })
  t.after(() => app.close())

  const shopTurn = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: { id: randomUUID(), message: 'Làm 2 mẻ brownie mini ở Abby' },
  })
  assert.equal(shopTurn.statusCode, 200, shopTurn.body)
  assert.equal(shopTurn.json().response.route, 'shopping')

  const cookie = mergeCookies('', shopTurn.headers['set-cookie'])
  const travelTurn = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { cookie },
    payload: { id: randomUUID(), message: 'tự đi' },
  })
  assert.equal(travelTurn.statusCode, 200, travelTurn.body)
  assert.equal(travelTurn.json().response.route, 'personal')
})

test(
  'readRuns balances all background job kinds and /api/auth/session announces Demo Mode',
  { skip: !database },
  async (t) => {
    const runTag = randomBytes(4).toString('hex')
    const username = `demo_flow_${runTag}`

    const envKeys = [
      'NODE_ENV',
      'DATABASE_URL',
      'HOST',
      'PAPA_AUTH',
      'PAPA_DEMO_MODE',
      'PAPA_PUBLIC_ORIGIN',
      'PAPA_AI',
      'PAPA_STOCK_DEMO',
    ]
    const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    Object.assign(process.env, {
      NODE_ENV: 'production',
      DATABASE_URL: database,
      PAPA_DEMO_MODE: '1',
      PAPA_PUBLIC_ORIGIN: origin,
      PAPA_AI: '0',
    })
    delete process.env.HOST
    delete process.env.PAPA_STOCK_DEMO

    t.after(() => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })

    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    const app = buildApp({ homeDecision: () => 'personal' })
    await app.ready()
    t.after(async () => {
      await app.close()
      await pool.end()
    })

    // Public session endpoint announces Interactive Demo Mode before login.
    const guestSession = await app.inject('/api/auth/session')
    assert.equal(guestSession.statusCode, 200)
    assert.equal(guestSession.json().demoMode, true)
    assert.equal(guestSession.json().account, null)

    // Register account & sign in with __Host-papa-session.
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin },
      payload: { username, password: 'demo-pass-value-15' },
    })
    assert.equal(register.statusCode, 201, register.body)
    const cookie = mergeCookies('', register.headers['set-cookie'])
    assert.match(cookie, /__Host-papa-session=/)
    const headers = { cookie, origin }
    const accountId = register.json().account.id
    const policyRes = await app.inject({
      method: 'POST',
      url: '/api/auth/policy',
      headers,
      payload: { version: accountPolicyVersion, terms: true, privacy: true },
    })
    assert.equal(policyRes.statusCode, 204, policyRes.body)

    // Flood app_background_runs with 50 newest silent shopping-stock rows and verify other kinds remain visible.
    const resourceAppt = randomUUID()
    const resourceRepay = randomUUID()
    const resourceAdapt = randomUUID()
    const resourceShop = randomUUID()

    await recordRun(pool, {
      ownerId: accountId,
      kind: 'appointment-reminder',
      key: `appt:${runTag}`,
      resourceId: resourceAppt,
      scheduledAt: new Date(Date.now() - 120_000),
    })
    await updateRun(
      pool,
      { ownerId: accountId, kind: 'appointment-reminder', key: `appt:${runTag}` },
      { state: 'completed' },
    )

    await recordRun(pool, {
      ownerId: accountId,
      kind: 'repayment-review',
      key: `repay:${runTag}`,
      resourceId: resourceRepay,
      scheduledAt: new Date(Date.now() - 110_000),
    })
    await updateRun(
      pool,
      { ownerId: accountId, kind: 'repayment-review', key: `repay:${runTag}` },
      { state: 'completed' },
    )

    await recordRun(pool, {
      ownerId: accountId,
      kind: 'adaptive-review',
      key: `adapt:${runTag}`,
      resourceId: resourceAdapt,
      scheduledAt: new Date(Date.now() - 100_000),
    })
    await updateRun(
      pool,
      { ownerId: accountId, kind: 'adaptive-review', key: `adapt:${runTag}` },
      {
        state: 'completed',
        reason: 'adaptive-insufficient-evidence',
      },
    )

    for (let i = 0; i < 50; i++) {
      const key = `shop:${runTag}:${i}`
      await recordRun(pool, {
        ownerId: accountId,
        kind: 'shopping-stock',
        key,
        resourceId: resourceShop,
        scheduledAt: new Date(),
      })
      await updateRun(
        pool,
        { ownerId: accountId, kind: 'shopping-stock', key },
        {
          state: 'completed',
          reason: 'no-stock-transition',
        },
      )
    }

    const fakeBoss = { getJobById: async () => null }
    const balanced = await readRuns(pool, fakeBoss, accountId)
    const kinds = new Set(balanced.map((item) => item.kind))
    assert.equal(kinds.has('appointment-reminder'), true)
    assert.equal(kinds.has('repayment-review'), true)
    assert.equal(kinds.has('adaptive-review'), true)
    assert.equal(kinds.has('shopping-stock'), true)

    const opsRes = await app.inject({ url: '/api/ops/jobs', headers: { cookie } })
    assert.equal(opsRes.statusCode, 200)
    const opsKinds = new Set(opsRes.json().jobs.map((item) => item.kind))
    assert.equal(opsKinds.has('appointment-reminder'), true)
    assert.equal(opsKinds.has('repayment-review'), true)
  },
)
