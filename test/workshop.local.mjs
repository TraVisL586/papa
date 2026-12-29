import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import pg from 'pg'
import Fastify from 'fastify'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { registerNotifications } from '../dist/backend/modules/notifications/routes.mjs'
import { registerWorkshop } from '../dist/backend/modules/workshop/routes.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'

const baseUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
assert.ok(baseUrl, 'MIGRATION_DATABASE_URL or DATABASE_URL is required to run workshop tests.')

function withDatabaseName(connectionString, databaseName) {
  const url = new URL(connectionString)
  url.pathname = '/' + databaseName
  return url.toString()
}

async function withTempDatabase(action) {
  const dbName = 'papa_ws_test_' + randomUUID().replaceAll('-', '').slice(0, 12)
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${dbName}"`)
  const dbUrl = withDatabaseName(baseUrl, dbName)
  const pool = new pg.Pool({ connectionString: dbUrl })
  try {
    return await action(dbUrl, pool)
  } finally {
    try {
      await pool.end()
      await admin.query(`DROP DATABASE "${dbName}"`)
    } finally {
      await admin.end()
    }
  }
}

function cookieHeader(response) {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  assert.ok(first, 'Expected Set-Cookie header')
  return first.split(';')[0]
}

function restoreEnv(name, previousValue) {
  if (previousValue === undefined) delete process.env[name]
  else process.env[name] = previousValue
}

async function createPretixMockServer({ organizer, token }) {
  const state = {
    failMode: false,
    failNextCreateOrder: false,
    loseNextCreateOrderResponse: false,
    listEventsCalls: 0,
    createOrderCalls: [],
    ordersBySlug: new Map(),
    events: [
      {
        slug: 'brownie-ws',
        name: { vi: 'Workshop Làm Bánh Brownie Cuối Tuần', en: 'Weekend Brownie Workshop' },
        location: 'Studio Bánh Ngọt\nQuận 1, TP.HCM',
        date_from: '2026-12-05T09:00:00+07:00',
        date_to: '2026-12-05T11:30:00+07:00',
        currency: 'VND',
        locale: 'en',
        locales: ['en', 'vi'],
        testmode: true,
      },
      {
        slug: 'free-finance-ws',
        name: { en: 'Quản Lý Chi Tiêu Sinh Viên' },
        location: { vi: 'Thư viện UIT, Thủ Đức' },
        date_from: '2026-12-07T14:00:00+07:00',
        date_to: '2026-12-07T16:00:00+07:00',
        currency: 'VND',
        locale: 'en',
        locales: ['en'],
        testmode: true,
      },
      {
        slug: 'sold-out-ws',
        name: 'Workshop Pha Chế Matcha (Hết chỗ)',
        location: 'Quận 3, TP.HCM',
        date_from: '2026-12-09T18:00:00+07:00',
        date_to: '2026-12-09T20:00:00+07:00',
        currency: 'VND',
        locale: 'en',
        locales: ['en'],
        testmode: true,
      },
      {
        slug: 'live-mode-ws',
        name: 'Workshop Live Mode (Phải bị chặn)',
        location: 'Quận 1, TP.HCM',
        date_from: '2026-12-10T09:00:00+07:00',
        date_to: '2026-12-10T12:00:00+07:00',
        currency: 'VND',
        locale: 'en',
        locales: ['en'],
        testmode: false,
      },
      {
        slug: 'eur-test-ws',
        name: 'Workshop Không Dùng VND',
        location: 'Online',
        date_from: '2026-12-12T09:00:00+07:00',
        date_to: '2026-12-12T10:00:00+07:00',
        currency: 'EUR',
        locale: 'en',
        locales: ['en'],
        testmode: true,
      },
    ],
    itemsBySlug: new Map([
      [
        'brownie-ws',
        [{ id: 101, name: { vi: 'Vé tiêu chuẩn' }, default_price: '150000.00', active: true }],
      ],
      ['free-finance-ws', [{ id: 201, name: 'Vé miễn phí', default_price: '0.00', active: true }]],
      ['sold-out-ws', [{ id: 301, name: 'Vé thường', default_price: '200000.00', active: true }]],
      ['live-mode-ws', [{ id: 401, name: 'Vé live', default_price: '300000.00', active: true }]],
      ['eur-test-ws', [{ id: 501, name: 'Standard', default_price: '15.00', active: true }]],
    ]),
    quotasBySlug: new Map([
      ['brownie-ws', [{ id: 1, items: [101], available: true, available_number: 5 }]],
      ['free-finance-ws', [{ id: 2, items: [201], available: true, available_number: 10 }]],
      ['sold-out-ws', [{ id: 3, items: [301], available: false, available_number: 0 }]],
      ['live-mode-ws', [{ id: 4, items: [401], available: true, available_number: 12 }]],
      ['eur-test-ws', [{ id: 5, items: [501], available: true, available_number: 8 }]],
    ]),
  }

  let sequence = 1
  const server = http.createServer((req, res) => {
    const sendJson = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    if (req.headers.authorization !== `Token ${token}`) {
      return sendJson(401, { detail: 'Invalid token' })
    }
    if (state.failMode) {
      return sendJson(500, { detail: 'Simulated Pretix outage' })
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = reqUrl.pathname
    const prefix = `/api/v1/organizers/${organizer}/events`

    if (req.method === 'GET' && pathname === `${prefix}/`) {
      state.listEventsCalls += 1
      return sendJson(200, {
        count: state.events.length,
        next: null,
        previous: null,
        results: state.events,
      })
    }

    const eventMatch = new RegExp(
      `^${prefix}/([^/]+)/(?:(items|quotas|orders)(?:/([^/]+))?/)?$`,
    ).exec(pathname)
    if (!eventMatch) {
      return sendJson(404, { detail: 'Not found' })
    }

    const slug = decodeURIComponent(eventMatch[1])
    const resource = eventMatch[2]
    const resourceId = eventMatch[3] ? decodeURIComponent(eventMatch[3]) : null
    const event = state.events.find((item) => item.slug === slug)
    if (!event) {
      return sendJson(404, { detail: 'Event not found' })
    }

    if (req.method === 'GET' && !resource) {
      return sendJson(200, event)
    }
    if (req.method === 'GET' && resource === 'items') {
      return sendJson(200, { results: state.itemsBySlug.get(slug) ?? [] })
    }
    if (req.method === 'GET' && resource === 'quotas') {
      assert.equal(reqUrl.searchParams.get('with_availability'), 'true')
      return sendJson(200, { results: state.quotasBySlug.get(slug) ?? [] })
    }
    if (req.method === 'GET' && resource === 'orders' && resourceId) {
      const existing = (state.ordersBySlug.get(slug) ?? []).find(
        (order) => order.code === resourceId,
      )
      if (!existing) {
        return sendJson(404, { detail: 'Order not found' })
      }
      return sendJson(200, existing)
    }
    if (req.method === 'GET' && resource === 'orders' && !resourceId) {
      const emailFilter = reqUrl.searchParams.get('email')
      const orders = (state.ordersBySlug.get(slug) ?? []).filter(
        (order) => !emailFilter || order.email === emailFilter,
      )
      return sendJson(200, { count: orders.length, next: null, previous: null, results: orders })
    }
    if (req.method === 'POST' && resource === 'orders') {
      const chunks = []
      req.on('data', (chunk) => chunks.push(chunk))
      req.on('end', () => {
        if (state.failNextCreateOrder) {
          state.failNextCreateOrder = false
          return sendJson(500, { detail: 'Simulated failure before Pretix persisted order' })
        }

        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        state.createOrderCalls.push({ slug, body })
        assert.equal(body.testmode, true, 'Order payload must explicitly enforce testmode=true')
        assert.equal(body.send_mail, false, 'Order payload must suppress emails in sandbox tests')

        const itemId = body.positions?.[0]?.item
        const quotas = (state.quotasBySlug.get(slug) ?? []).filter((q) => q.items.includes(itemId))
        for (const q of quotas) {
          if (typeof q.available_number === 'number') {
            q.available_number = Math.max(0, q.available_number - 1)
            q.available = q.available_number > 0
          }
        }

        const code = `WS${String(sequence++).padStart(4, '0')}`
        const secret = `sec_${randomUUID().replaceAll('-', '')}`
        const createdOrder = {
          code,
          secret,
          status: body.status ?? 'n',
          testmode: true,
          email: body.email,
          comment: body.comment ?? '',
          positions: body.positions ?? [],
        }
        const existingList = state.ordersBySlug.get(slug) ?? []
        existingList.push(createdOrder)
        state.ordersBySlug.set(slug, existingList)

        if (state.loseNextCreateOrderResponse) {
          state.loseNextCreateOrderResponse = false
          return sendJson(500, { detail: 'Simulated dropped response after Pretix created order' })
        }
        return sendJson(201, createdOrder)
      })
      return
    }

    return sendJson(404, { detail: 'Unsupported method or route' })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

const organizer = 'papa-demo'
const token = 'test_pretix_token_' + randomUUID().replaceAll('-', '')
const mock = await createPretixMockServer({ organizer, token })

const prevDbUrl = process.env.DATABASE_URL
const prevSessionSecret = process.env.SESSION_SECRET
const prevPretixBase = process.env.PRETIX_BASE_URL
const prevPretixOrg = process.env.PRETIX_ORGANIZER
const prevPretixToken = process.env.PRETIX_API_TOKEN

try {
  // 1-6. End-to-end tests against migrated PostgreSQL + Mock Pretix API
  await withTempDatabase(async (dbUrl, pool) => {
    await runMigrations({ connectionString: dbUrl, logger: () => {} })

    process.env.DATABASE_URL = dbUrl
    process.env.SESSION_SECRET = 'workshop-test-secret'
    delete process.env.PRETIX_BASE_URL
    delete process.env.PRETIX_ORGANIZER
    delete process.env.PRETIX_API_TOKEN

    const app = buildApp({
      pool,
      workshop: {
        pretixBaseUrl: mock.baseUrl,
        pretixOrganizer: organizer,
        pretixApiToken: token,
        cacheTtlMs: 30_000,
      },
    })

    try {
      // Case 1: List events filters testmode === true & VND, caches response, and includes wallet note
      const walletInit = await app.inject({
        method: 'POST',
        url: '/api/wallet/demo',
        payload: {
          revision: 0,
          balanceVnd: 500_000,
          bills: {
            electricity: { amountVnd: null, dueDate: null, paid: false },
            water: { amountVnd: null, dueDate: null, paid: false },
          },
        },
      })
      assert.equal(walletInit.statusCode, 200)
      const sessionACookie = cookieHeader(walletInit)

      const eventsRes1 = await app.inject({
        method: 'GET',
        url: '/api/workshop/events',
        headers: { cookie: sessionACookie },
      })
      assert.equal(eventsRes1.statusCode, 200)
      const eventsBody1 = eventsRes1.json()
      assert.equal(eventsBody1.source, 'sandbox')
      assert.equal(eventsBody1.fromCache, false)
      assert.deepEqual(
        eventsBody1.events.map((e) => e.slug),
        ['brownie-ws', 'free-finance-ws', 'sold-out-ws'],
      )
      assert.ok(!eventsBody1.events.some((e) => e.slug === 'live-mode-ws'))
      assert.ok(!eventsBody1.events.some((e) => e.slug === 'eur-test-ws'))
      assert.equal(eventsBody1.events[0].defaultPriceVnd, 150_000)
      assert.equal(eventsBody1.events[0].availableNumber, 5)
      assert.equal(eventsBody1.events[2].available, false)
      assert.equal(eventsBody1.wallet?.balanceVnd, 500_000)
      assert.equal(mock.state.listEventsCalls, 1)

      const eventsRes2 = await app.inject({
        method: 'GET',
        url: '/api/workshop/events',
        headers: { cookie: sessionACookie },
      })
      assert.equal(eventsRes2.statusCode, 200)
      assert.equal(eventsRes2.json().fromCache, true)
      assert.equal(mock.state.listEventsCalls, 1)
      console.log(
        'PASS 1. Pretix Test Mode filtering, VND-only check, short cache & wallet summary',
      )

      // Case 2: Register test workshop order, persist in DB, enforce idempotency, hide secret
      const idemKey = 'idem-workshop-001'
      const regRes = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'brownie-ws',
          itemId: 101,
          attendeeName: 'Nguyễn Minh Anh',
          attendeeEmail: 'minhanh@example.org',
          idempotencyKey: idemKey,
        },
      })
      assert.equal(regRes.statusCode, 201)
      const regBody = regRes.json()
      assert.equal(regBody.reused, false)
      assert.equal(regBody.source, 'sandbox')
      assert.match(regBody.path, /^\/workshop\/[a-f0-9-]{36}$/)
      assert.equal(regBody.registration.path, regBody.path)
      assert.equal(regBody.registration.pretixOrderCode, 'WS0001')
      assert.equal(regBody.registration.pretixStatus, 'n')
      assert.equal(regBody.registration.status, 'pending')
      assert.equal(regBody.registration.amountVnd, 150_000)
      assert.equal(Object.hasOwn(regBody.registration, 'pretixOrderSecret'), false)
      assert.equal(Object.hasOwn(regBody.registration, 'pretix_order_secret'), false)
      assert.equal(mock.state.createOrderCalls.length, 1)

      const {
        rows: [dbRow],
      } = await pool.query('SELECT * FROM workshop_registrations WHERE id = $1', [
        regBody.registration.id,
      ])
      assert.ok(dbRow)
      assert.equal(dbRow.event_slug, 'brownie-ws')
      assert.equal(dbRow.pretix_order_code, 'WS0001')
      assert.ok(dbRow.pretix_order_secret?.startsWith('sec_'))
      assert.equal(dbRow.status, 'pending')

      const repeatRes = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'brownie-ws',
          itemId: 101,
          attendeeName: 'Nguyễn Minh Anh',
          attendeeEmail: 'minhanh@example.org',
          idempotencyKey: idemKey,
        },
      })
      assert.equal(repeatRes.statusCode, 200)
      assert.equal(repeatRes.json().reused, true)
      assert.equal(repeatRes.json().registration.id, regBody.registration.id)
      assert.equal(mock.state.createOrderCalls.length, 1)

      const conflictKeyRes = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'free-finance-ws',
          attendeeName: 'Nguyễn Minh Anh',
          attendeeEmail: 'minhanh@example.org',
          idempotencyKey: idemKey,
        },
      })
      assert.equal(conflictKeyRes.statusCode, 409)
      console.log('PASS 2. Test order creation, DB persistence, secret protection & idempotency')

      // Case 3: Re-open same registration and list registrations in same browser session
      const listRegRes = await app.inject({
        method: 'GET',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
      })
      assert.equal(listRegRes.statusCode, 200)
      assert.equal(listRegRes.json().items.length, 1)
      assert.equal(listRegRes.json().items[0].id, regBody.registration.id)

      const detailRes = await app.inject({
        method: 'GET',
        url: `/api/workshop/registrations/${regBody.registration.id}`,
        headers: { cookie: sessionACookie },
      })
      assert.equal(detailRes.statusCode, 200)
      const detailBody = detailRes.json()
      assert.equal(detailBody.id, regBody.registration.id)
      assert.equal(detailBody.pretixOrderCode, 'WS0001')
      assert.equal(detailBody.wallet?.balanceVnd, 500_000)
      console.log('PASS 3. Re-open workshop registration within the same session')

      // Case 4: Other browser session gets 404; invalid UUID gets 404
      const otherListRes = await app.inject({
        method: 'GET',
        url: '/api/workshop/registrations',
      })
      assert.equal(otherListRes.statusCode, 200)
      assert.deepEqual(otherListRes.json().items, [])
      const sessionBCookie = cookieHeader(otherListRes)

      const crossSessionRes = await app.inject({
        method: 'GET',
        url: `/api/workshop/registrations/${regBody.registration.id}`,
        headers: { cookie: sessionBCookie },
      })
      assert.equal(crossSessionRes.statusCode, 404)

      const invalidUuidRes = await app.inject({
        method: 'GET',
        url: '/api/workshop/registrations/not-a-valid-uuid',
        headers: { cookie: sessionACookie },
      })
      assert.equal(invalidUuidRes.statusCode, 404)
      console.log('PASS 4. Cross-session isolation returns 404')

      // Case 5: Block live-mode event registration and sold-out registration
      const liveAttempt = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'live-mode-ws',
          attendeeName: 'Nguyễn Minh Anh',
          attendeeEmail: 'minhanh@example.org',
        },
      })
      assert.equal(liveAttempt.statusCode, 409)
      assert.equal(liveAttempt.json().code, 'PRETIX_LIVE_EVENT_BLOCKED')
      assert.equal(mock.state.createOrderCalls.length, 1)

      const soldOutAttempt = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'sold-out-ws',
          attendeeName: 'Nguyễn Minh Anh',
          attendeeEmail: 'minhanh@example.org',
        },
      })
      assert.equal(soldOutAttempt.statusCode, 409)
      assert.equal(soldOutAttempt.json().code, 'PRETIX_SOLD_OUT')
      assert.equal(mock.state.createOrderCalls.length, 1)
      console.log('PASS 5. Live-mode event and sold-out event are blocked before order creation')

      // Case 6a: Pretix upstream error returns 502 cleanly
      mock.state.failMode = true
      const upstreamEventsErr = await app.inject({
        method: 'GET',
        url: '/api/workshop/events?refresh=1',
        headers: { cookie: sessionACookie },
      })
      assert.equal(upstreamEventsErr.statusCode, 502)
      assert.equal(upstreamEventsErr.json().code, 'PRETIX_UPSTREAM_ERROR')

      const upstreamRegisterErr = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'free-finance-ws',
          attendeeName: 'Nguyễn Minh Anh',
          attendeeEmail: 'minhanh@example.org',
        },
      })
      assert.equal(upstreamRegisterErr.statusCode, 502)
      mock.state.failMode = false

      // Case 6a-2: Pretix creates order then response is dropped -> auto-recovered without creating duplicate order
      const lostRespOrdersBefore = mock.state.createOrderCalls.length
      mock.state.loseNextCreateOrderResponse = true
      const recoveredRes = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'brownie-ws',
          itemId: 101,
          attendeeName: 'Trần Gia Bảo',
          attendeeEmail: 'giabao@example.org',
          idempotencyKey: 'idem-recover-001',
        },
      })
      assert.equal(recoveredRes.statusCode, 201)
      assert.equal(recoveredRes.json().registration.reconcileState, 'synced')
      assert.ok(recoveredRes.json().registration.pretixOrderCode)
      assert.equal(mock.state.createOrderCalls.length, lostRespOrdersBefore + 1)

      // Retry with same idempotencyKey reuses recovered order cleanly
      const recoveredRetry = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'brownie-ws',
          itemId: 101,
          attendeeName: 'Trần Gia Bảo',
          attendeeEmail: 'giabao@example.org',
          idempotencyKey: 'idem-recover-001',
        },
      })
      assert.equal(recoveredRetry.statusCode, 200)
      assert.equal(recoveredRetry.json().reused, true)
      assert.equal(mock.state.createOrderCalls.length, lostRespOrdersBefore + 1)

      // Case 6a-3: Pretix POST /orders fails BEFORE creating order -> intent saved as needs_reconcile; retry creates 1 order cleanly
      mock.state.failNextCreateOrder = true
      const failedBeforeCreate = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'brownie-ws',
          itemId: 101,
          attendeeName: 'Lê Minh Khôi',
          attendeeEmail: 'minhkhoi@example.org',
          idempotencyKey: 'idem-recover-002',
        },
      })
      assert.equal(failedBeforeCreate.statusCode, 502)
      assert.equal(failedBeforeCreate.json().code, 'PRETIX_UPSTREAM_ERROR')
      assert.match(failedBeforeCreate.json().path ?? '', /^\/workshop\/[a-f0-9-]{36}$/)

      const pendingIntentDetail = await app.inject({
        method: 'GET',
        url: `/api/workshop/registrations/${failedBeforeCreate.json().registrationId}`,
        headers: { cookie: sessionACookie },
      })
      assert.equal(pendingIntentDetail.statusCode, 200)
      assert.equal(pendingIntentDetail.json().reconcileState, 'needs_reconcile')
      assert.equal(pendingIntentDetail.json().pretixOrderCode, null)

      const retryAfterVerify = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: sessionACookie },
        payload: {
          eventSlug: 'brownie-ws',
          itemId: 101,
          attendeeName: 'Lê Minh Khôi',
          attendeeEmail: 'minhkhoi@example.org',
          idempotencyKey: 'idem-recover-002',
        },
      })
      assert.equal(retryAfterVerify.statusCode, 201)
      assert.equal(retryAfterVerify.json().reused, false)
      assert.equal(
        retryAfterVerify.json().registration.id,
        failedBeforeCreate.json().registrationId,
      )
      assert.equal(retryAfterVerify.json().registration.reconcileState, 'synced')
      assert.ok(retryAfterVerify.json().registration.pretixOrderCode)
      assert.equal(mock.state.createOrderCalls.length, lostRespOrdersBefore + 2)

      // Case 6a-4: Reconcile syncs Pretix order status transition ('n' -> 'p' confirmed)
      const orderToConfirm = (mock.state.ordersBySlug.get('brownie-ws') ?? []).find(
        (o) => o.code === retryAfterVerify.json().registration.pretixOrderCode,
      )
      assert.ok(orderToConfirm)
      orderToConfirm.status = 'p'

      const reconcileStatusRes = await app.inject({
        method: 'POST',
        url: `/api/workshop/registrations/${retryAfterVerify.json().registration.id}/reconcile`,
        headers: { cookie: sessionACookie },
        payload: {},
      })
      assert.equal(reconcileStatusRes.statusCode, 200)
      assert.equal(reconcileStatusRes.json().foundOnPretix, true)
      assert.equal(reconcileStatusRes.json().pretixStatus, 'p')
      assert.equal(reconcileStatusRes.json().status, 'confirmed')
      assert.equal(reconcileStatusRes.json().reconcileState, 'synced')

      // Case 6b: Verify PH05 publishNotice contract compatibility
      const noticeApp = Fastify()
      const noticeGuest = createGuests()
      const notifications = registerNotifications(noticeApp, noticeGuest)
      registerWorkshop(noticeApp, noticeGuest, pool, notifications, {
        pretixBaseUrl: mock.baseUrl,
        pretixOrganizer: organizer,
        pretixApiToken: token,
      })
      await noticeApp.ready()
      try {
        const noticeOk = await notifications.publishNotice(pool, {
          sessionId: dbRow.recipient,
          caseKind: 'workshop',
          caseId: dbRow.id,
          title: 'Đã giữ chỗ workshop thử',
          body: 'Mã đơn Pretix WS0001 đã lưu.',
          path: `/workshop/${dbRow.id}`,
          dedupeKey: `workshop/${dbRow.id}/registered`,
        })
        assert.equal(noticeOk.created, true)

        await assert.rejects(() =>
          notifications.publishNotice(pool, {
            sessionId: randomUUID(),
            caseKind: 'workshop',
            caseId: dbRow.id,
            title: 'Sai phiên',
            body: 'Không được phép phát tin khác phiên.',
            path: `/workshop/${dbRow.id}`,
            dedupeKey: `workshop/${dbRow.id}/wrong`,
          }),
        )
      } finally {
        await noticeApp.close()
      }
      console.log('PASS 6a. Pretix upstream error handling (502) & PH05 publishNotice contract')
    } finally {
      await app.close()
      delete process.env.DATABASE_URL
    }
  })

  // Case 6c: Missing Pretix env config -> 503 while rest of app stays healthy
  await withTempDatabase(async (dbUrl, pool) => {
    await runMigrations({ connectionString: dbUrl, logger: () => {} })
    delete process.env.DATABASE_URL
    delete process.env.PRETIX_BASE_URL
    delete process.env.PRETIX_ORGANIZER
    delete process.env.PRETIX_API_TOKEN

    const unconfiguredApp = buildApp({ pool })
    try {
      const health = await unconfiguredApp.inject({ method: 'GET', url: '/api/health' })
      assert.equal(health.statusCode, 200)
      assert.deepEqual(health.json(), { status: 'ok' })

      const events = await unconfiguredApp.inject({ method: 'GET', url: '/api/workshop/events' })
      assert.equal(events.statusCode, 503)
      assert.equal(events.json().code, 'PRETIX_NOT_CONFIGURED')

      const register = await unconfiguredApp.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        payload: {
          eventSlug: 'brownie-ws',
          attendeeName: 'Test User',
          attendeeEmail: 'test@example.org',
        },
      })
      assert.equal(register.statusCode, 503)
      assert.equal(register.json().code, 'PRETIX_NOT_CONFIGURED')
    } finally {
      await unconfiguredApp.close()
    }
  })

  // Case 6d: Unmigrated database -> 503 before touching Pretix
  await withTempDatabase(async (_dbUrl, pool) => {
    const ordersBefore = mock.state.createOrderCalls.length
    const unmigratedApp = buildApp({
      pool,
      workshop: {
        pretixBaseUrl: mock.baseUrl,
        pretixOrganizer: organizer,
        pretixApiToken: token,
      },
    })
    try {
      const register = await unmigratedApp.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        payload: {
          eventSlug: 'brownie-ws',
          attendeeName: 'Test User',
          attendeeEmail: 'test@example.org',
        },
      })
      assert.equal(register.statusCode, 503)
      assert.equal(register.json().code, 'DATABASE_NOT_MIGRATED')
      assert.equal(mock.state.createOrderCalls.length, ordersBefore)
    } finally {
      await unmigratedApp.close()
    }
  })
  console.log(
    'PASS 6b. Missing Pretix config & unmigrated DB return 503 safely without orphan orders',
  )
} finally {
  restoreEnv('DATABASE_URL', prevDbUrl)
  restoreEnv('SESSION_SECRET', prevSessionSecret)
  restoreEnv('PRETIX_BASE_URL', prevPretixBase)
  restoreEnv('PRETIX_ORGANIZER', prevPretixOrg)
  restoreEnv('PRETIX_API_TOKEN', prevPretixToken)
  await mock.close()
}
