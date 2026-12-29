import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import Fastify from 'fastify'
import pg from 'pg'
import Stripe from 'stripe'
import { MockLanguageModelV3 } from 'ai/test'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { recordTestPayment as writeWalletPayment } from '../dist/backend/modules/wallet/payments.mjs'
import { registerNotifications } from '../dist/backend/modules/notifications/routes.mjs'
import { registerPayments } from '../dist/backend/modules/payments/routes.mjs'
import { registerWorkshop } from '../dist/backend/modules/workshop/routes.mjs'
import {
  createWorkshopProactive,
  matchesWorkshopPreference,
} from '../dist/backend/modules/workshop/proactive.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'

const baseUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
assert.ok(
  baseUrl,
  'MIGRATION_DATABASE_URL or DATABASE_URL is required to run workshop proactive tests.',
)

function withDatabaseName(connectionString, databaseName) {
  const url = new URL(connectionString)
  url.pathname = '/' + databaseName
  return url.toString()
}

async function withTempDatabase(action) {
  const dbName = 'papa_ws_pro_' + randomUUID().replaceAll('-', '').slice(0, 12)
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${dbName}"`)
  const dbUrl = withDatabaseName(baseUrl, dbName)
  const pool = new pg.Pool({ connectionString: dbUrl })
  pool.on('error', () => {})
  try {
    return await action(dbUrl, pool)
  } finally {
    await pool.end().catch(() => {})
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {})
    await admin.end()
  }
}

function cookieHeader(response) {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  assert.ok(first, 'Expected Set-Cookie header')
  return first.split(';')[0]
}

async function createPretixMock({ organizer, token }) {
  const dayPlus = (days) =>
    new Date(Date.now() + days * 86_400_000).toLocaleDateString('sv-SE', {
      timeZone: 'Asia/Ho_Chi_Minh',
    })
  const brownieDay = dayPlus(3)
  const coffeeDay = dayPlus(5)
  const state = {
    events: [
      {
        slug: 'brownie-ws',
        name: { vi: 'Workshop Làm Bánh Brownie' },
        location: 'Quận 1, TP.HCM',
        date_from: `${brownieDay}T09:00:00+07:00`,
        date_to: `${brownieDay}T11:30:00+07:00`,
        currency: 'VND',
        locale: 'vi',
        locales: ['vi'],
        testmode: true,
      },
      {
        slug: 'coffee-ws',
        name: { vi: 'Workshop Cà Phê Pour-Over' },
        location: 'Quận 3, TP.HCM',
        date_from: `${coffeeDay}T14:00:00+07:00`,
        date_to: `${coffeeDay}T16:30:00+07:00`,
        currency: 'VND',
        locale: 'vi',
        locales: ['vi'],
        testmode: true,
      },
    ],
    itemsBySlug: new Map([
      [
        'brownie-ws',
        [{ id: 101, name: { vi: 'Vé chuẩn' }, default_price: '150000.00', active: true }],
      ],
      [
        'coffee-ws',
        [{ id: 201, name: { vi: 'Vé chuẩn' }, default_price: '120000.00', active: true }],
      ],
    ]),
    quotasBySlug: new Map([
      ['brownie-ws', [{ id: 1, items: [101], available: true, available_number: 6 }]],
      ['coffee-ws', [{ id: 2, items: [201], available: true, available_number: 5 }]],
    ]),
    ordersBySlug: new Map(),
  }
  let seq = 1
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== `Token ${token}`)
      return send(401, { detail: 'Invalid token' })
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const prefix = `/api/v1/organizers/${organizer}/events`
    if (req.method === 'GET' && url.pathname === `${prefix}/`) {
      return send(200, { results: state.events })
    }
    const m = new RegExp(`^${prefix}/([^/]+)/(?:(items|quotas|orders)(?:/([^/]+))?/)?$`).exec(
      url.pathname,
    )
    if (!m) return send(404, { detail: 'Not found' })
    const slug = decodeURIComponent(m[1])
    const resType = m[2]
    const resId = m[3] ? decodeURIComponent(m[3]) : null
    const evt = state.events.find((e) => e.slug === slug)
    if (!evt) return send(404, { detail: 'Event not found' })
    if (req.method === 'GET' && !resType) return send(200, evt)
    if (req.method === 'GET' && resType === 'items')
      return send(200, { results: state.itemsBySlug.get(slug) ?? [] })
    if (req.method === 'GET' && resType === 'quotas')
      return send(200, { results: state.quotasBySlug.get(slug) ?? [] })
    if (req.method === 'GET' && resType === 'orders' && resId) {
      const found = (state.ordersBySlug.get(slug) ?? []).find((o) => o.code === resId)
      return found ? send(200, found) : send(404, { detail: 'Not found' })
    }
    if (req.method === 'GET' && resType === 'orders') {
      return send(200, { results: state.ordersBySlug.get(slug) ?? [] })
    }
    if (req.method === 'POST' && resType === 'orders') {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const created = {
          code: `WS${String(seq++).padStart(4, '0')}`,
          secret: `sec_${randomUUID().replaceAll('-', '')}`,
          status: body.status ?? 'n',
          testmode: true,
          email: body.email,
          comment: body.comment ?? '',
          positions: body.positions ?? [],
        }
        const list = state.ordersBySlug.get(slug) ?? []
        list.push(created)
        state.ordersBySlug.set(slug, list)
        return send(201, created)
      })
      return
    }
    return send(404, { detail: 'Unsupported' })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    state,
    brownieDay,
    coffeeDay,
    close: () => new Promise((r) => server.close(r)),
  }
}

const organizer = 'papa-uj-demo'
const token = 'tok_' + randomUUID().replaceAll('-', '')
const mock = await createPretixMock({ organizer, token })
const webhookSecret = 'whsec_test_' + randomUUID().replaceAll('-', '')
const realStripe = new Stripe('sk_test_' + '0'.repeat(24))

const prevDb = process.env.DATABASE_URL
const prevSecret = process.env.SESSION_SECRET
const prevPublic = process.env.APP_PUBLIC_URL

try {
  await withTempDatabase(async (dbUrl, pool) => {
    await runMigrations({ connectionString: dbUrl, logger: () => {} })
    process.env.DATABASE_URL = dbUrl
    process.env.SESSION_SECRET = 'uj-secret'
    process.env.APP_PUBLIC_URL = 'https://papa.example.test'

    const remoteSessions = new Map()
    const stripeMock = {
      checkout: {
        sessions: {
          create: async (params) => {
            const id = 'cs_test_' + randomUUID().replaceAll('-', '')
            remoteSessions.set(id, { id, status: 'open', payment_status: 'unpaid' })
            return { id, livemode: false, url: `https://checkout.stripe.com/c/pay/${id}` }
          },
          retrieve: async (id) => remoteSessions.get(id),
          expire: async (id) => ({ id, status: 'expired' }),
        },
      },
      webhooks: realStripe.webhooks,
    }

    const app = buildApp({
      pool,
      payments: {
        stripe: stripeMock,
        webhookSecret,
        recordTestPayment: (input) => writeWalletPayment(pool, input),
      },
      workshop: {
        pretixBaseUrl: mock.baseUrl,
        pretixOrganizer: organizer,
        pretixApiToken: token,
        cacheTtlMs: 0,
      },
    })

    try {
      await app.ready()

      // Initialize session A wallet with 500.000 VND and a 400.000 VND bill due in 2 days -> available 100.000 VND
      const wInit = await app.inject({ method: 'GET', url: '/api/wallet' })
      const cookieA = cookieHeader(wInit)
      const rev0 = wInit.json().revision
      const dueIn2Days = new Date(Date.now() + 2 * 86_400_000).toLocaleDateString('sv-SE', {
        timeZone: 'Asia/Ho_Chi_Minh',
      })
      await app.inject({
        method: 'POST',
        url: '/api/wallet/demo',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: {
          revision: rev0,
          balanceVnd: 500_000,
          bills: {
            electricity: { amountVnd: 400_000, dueDate: dueIn2Days, paid: false },
            water: { amountVnd: null, dueDate: null, paid: false },
          },
        },
      })

      // Set UJ1 preference keywords to 'brownie' (150k > 100k available -> UJ1 must stay SILENT!)
      await app.inject({
        method: 'POST',
        url: '/api/workshop/profile',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { preferredKeywords: ['brownie'], maxBudgetVnd: 300_000 },
      })

      const scanInsufficient = (
        await app.inject({
          method: 'POST',
          url: '/api/workshop/proactive/run',
          headers: { cookie: cookieA, 'content-type': 'application/json' },
          payload: {},
        })
      ).json()
      assert.equal(
        scanInsufficient.uj1.length,
        0,
        'UJ1 must stay silent when wallet available after 7d bills < ticket price',
      )

      // Mark electricity bill paid -> available becomes 500.000 -> UJ1 notifies for brownie-ws ONLY (coffee-ws doesn't match 'brownie')
      const wNow = (
        await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })
      ).json()
      await app.inject({
        method: 'POST',
        url: '/api/wallet/demo',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: {
          revision: wNow.revision,
          balanceVnd: 500_000,
          bills: {
            electricity: { amountVnd: 400_000, dueDate: dueIn2Days, paid: true },
            water: { amountVnd: null, dueDate: null, paid: false },
          },
        },
      })

      const scanUJ1 = (
        await app.inject({
          method: 'POST',
          url: '/api/workshop/proactive/run',
          headers: { cookie: cookieA, 'content-type': 'application/json' },
          payload: {},
        })
      ).json()
      assert.equal(scanUJ1.uj1.length, 1)
      assert.equal(scanUJ1.uj1[0].eventSlug, 'brownie-ws')
      assert.equal(scanUJ1.uj1[0].notice.created, true)

      // Repeat UJ1 scan must NOT spam duplicate notices
      const scanRepeat = (
        await app.inject({
          method: 'POST',
          url: '/api/workshop/proactive/run',
          headers: { cookie: cookieA, 'content-type': 'application/json' },
          payload: {},
        })
      ).json()
      assert.equal(scanRepeat.uj1.length, 0)

      // Verify UJ1 watch detail route opens cleanly
      const watchDetail = await app.inject({
        method: 'GET',
        url: `/api/workshop/watches/${scanUJ1.uj1[0].watchId}`,
        headers: { cookie: cookieA },
      })
      assert.equal(watchDetail.statusCode, 200)
      assert.equal(watchDetail.json().eventSlug, 'brownie-ws')

      // UJ2: User marks coffee-ws as interested -> quota 5 (> 2) stays silent -> drop quota to 2 -> fires 1 notice
      await app.inject({
        method: 'POST',
        url: '/api/workshop/watches',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { eventSlug: 'coffee-ws', state: 'interested' },
      })
      const scanAbundant = (
        await app.inject({
          method: 'POST',
          url: '/api/workshop/proactive/run',
          headers: { cookie: cookieA, 'content-type': 'application/json' },
          payload: {},
        })
      ).json()
      assert.equal(scanAbundant.uj2.length, 0)

      mock.state.quotasBySlug.get('coffee-ws')[0].available_number = 2
      const scanScarcity = (
        await app.inject({
          method: 'POST',
          url: '/api/workshop/proactive/run',
          headers: { cookie: cookieA, 'content-type': 'application/json' },
          payload: {},
        })
      ).json()
      assert.equal(scanScarcity.uj2.length, 1)
      assert.equal(scanScarcity.uj2[0].eventSlug, 'coffee-ws')
      assert.equal(scanScarcity.uj2[0].availableNumber, 2)

      // UJ3: Register brownie-ws -> Stripe Checkout (mode: workshop) -> webhook confirms + debits wallet + calendar sync
      const regRes = await app.inject({
        method: 'POST',
        url: '/api/workshop/registrations',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: {
          eventSlug: 'brownie-ws',
          itemId: 101,
          attendeeName: 'Nguyễn Minh Anh',
          attendeeEmail: 'minhanh@example.org',
          idempotencyKey: 'workshop-case-01',
        },
      })
      assert.equal(regRes.statusCode, 201)
      const regId = regRes.json().registration.id

      const payCheckout = await app.inject({
        method: 'POST',
        url: '/api/payments/checkout',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { mode: 'workshop', registrationId: regId },
      })
      assert.equal(payCheckout.statusCode, 201)
      const checkout = payCheckout.json()
      assert.equal(checkout.caseKind, 'workshop')
      assert.equal(checkout.caseId, regId)

      const sessionIdA = (
        await pool.query(`SELECT recipient FROM workshop_registrations WHERE id = $1`, [regId])
      ).rows[0].recipient
      const nowSec = Math.floor(Date.now() / 1000)
      const eventPayload = JSON.stringify({
        id: 'evt_ws_' + randomUUID().replaceAll('-', ''),
        object: 'event',
        created: nowSec,
        livemode: false,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: checkout.stripeCheckoutSessionId,
            object: 'checkout.session',
            livemode: false,
            created: nowSec,
            mode: 'payment',
            currency: 'vnd',
            amount_total: 150_000,
            payment_status: 'paid',
            status: 'complete',
            client_reference_id: checkout.paymentId,
            metadata: {
              paymentId: checkout.paymentId,
              sessionId: sessionIdA,
              caseKind: 'workshop',
              caseId: regId,
            },
          },
        },
      })
      const sig = Stripe.webhooks.generateTestHeaderString({
        payload: eventPayload,
        secret: webhookSecret,
      })
      const whRes = await app.inject({
        method: 'POST',
        url: '/api/payments/stripe/webhook',
        headers: { 'content-type': 'application/json; charset=utf-8', 'stripe-signature': sig },
        payload: eventPayload,
      })
      assert.equal(whRes.statusCode, 200)
      assert.equal(whRes.json().applied, true)

      const walletAfterPay = (
        await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })
      ).json()
      assert.equal(walletAfterPay.balanceVnd, 350_000)

      const calSynced = await app.inject({
        method: 'POST',
        url: `/api/workshop/registrations/${regId}/calendar-synced`,
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: {},
      })
      assert.equal(calSynced.statusCode, 200)
      assert.equal(calSynced.json().status, 'confirmed')
      assert.ok(calSynced.json().calendarSyncedAt)

      // UJ4: Insert all-day appointment (must stay silent), then overlapping appointment (must alert with alternatives & draft)
      await pool.query(
        `INSERT INTO appointment_cases (id, recipient, source, event_ref, event, version)
         VALUES ($1, $2, 'google', 'allday-1', $3::jsonb, 1)`,
        [
          randomUUID(),
          sessionIdA,
          JSON.stringify({
            id: 'allday-1',
            title: 'Sinh nhật bạn (cả ngày)',
            status: 'in-person',
            allDayDate: mock.brownieDay,
          }),
        ],
      )
      const scanAllDay = (
        await app.inject({
          method: 'POST',
          url: '/api/workshop/proactive/run',
          headers: { cookie: cookieA, 'content-type': 'application/json' },
          payload: {},
        })
      ).json()
      assert.equal(scanAllDay.uj4.length, 0, 'All-day events must not trigger UJ4 overlap alerts')

      await pool.query(
        `INSERT INTO appointment_cases (id, recipient, source, event_ref, event, version)
         VALUES ($1, $2, 'google', 'overlap-1', $3::jsonb, 1)`,
        [
          randomUUID(),
          sessionIdA,
          JSON.stringify({
            id: 'overlap-1',
            title: 'Họp gấp với khách hàng',
            status: 'in-person',
            startAt: `${mock.brownieDay}T09:30:00+07:00`,
            endAt: `${mock.brownieDay}T10:30:00+07:00`,
            location: 'Quận 7, TP.HCM',
          }),
        ],
      )
      const scanOverlap = (
        await app.inject({
          method: 'POST',
          url: '/api/workshop/proactive/run',
          headers: { cookie: cookieA, 'content-type': 'application/json' },
          payload: {},
        })
      ).json()
      assert.equal(scanOverlap.uj4.length, 1)
      assert.equal(scanOverlap.uj4[0].conflictKind, 'overlap')

      const detailWithConflict = (
        await app.inject({
          method: 'GET',
          url: `/api/workshop/registrations/${regId}`,
          headers: { cookie: cookieA },
        })
      ).json()
      assert.equal(detailWithConflict.conflicts.length, 1)
      assert.ok(detailWithConflict.alternativeEvents.some((e) => e.slug === 'coffee-ws'))
      assert.ok(detailWithConflict.lateMessageDraft)

      // Inbox contains UJ1, UJ2, UJ3, UJ4 notices
      const inbox = (
        await app.inject({ method: 'GET', url: '/api/inbox', headers: { cookie: cookieA } })
      ).json()
      assert.ok(inbox.items.some((item) => item.title.includes('Gợi ý sự kiện hợp gu')))
      assert.ok(inbox.items.some((item) => item.title.includes('Sắp hết chỗ cuối')))
      assert.ok(inbox.items.some((item) => item.title.includes('Cảnh báo trùng lịch')))

      // Cancel registration from UJ4 resolves conflict cleanly
      const cancelReg = await app.inject({
        method: 'POST',
        url: `/api/workshop/registrations/${regId}/cancel`,
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: {},
      })
      assert.equal(cancelReg.statusCode, 200)
      assert.equal(cancelReg.json().status, 'cancelled')
      assert.equal(cancelReg.json().conflicts.length, 0)

      console.log(
        'PASS workshop-proactive · UJ1 preference+7d-wallet+calendar · UJ2 scarcity<=2 · UJ3 Pretix+Stripe+Calendar · UJ4 conflict+all-day-silent+cancel',
      )
    } finally {
      await app.close()
    }
  })
} finally {
  if (prevDb === undefined) delete process.env.DATABASE_URL
  else process.env.DATABASE_URL = prevDb
  if (prevSecret === undefined) delete process.env.SESSION_SECRET
  else process.env.SESSION_SECRET = prevSecret
  if (prevPublic === undefined) delete process.env.APP_PUBLIC_URL
  else process.env.APP_PUBLIC_URL = prevPublic
  await mock.close()
}

test('Workshop scan continues after 100 unique owners and resumes queued work after restart', async () => {
  await withTempDatabase(async (dbUrl, pool) => {
    await runMigrations({ connectionString: dbUrl, logger: () => {} })
    const queue = 'workshop-proactive-scan'
    const interested = 'ffffffff-0000-4000-8000-000000000002'
    const registered = 'ffffffff-0000-4000-8000-000000000001'
    const duplicate = '40000000-0000-4000-8000-000000000001'
    const endsAt = new Date(Date.now() + 25 * 3600_000).toISOString()
    const startsAt = new Date(Date.now() + 24 * 3600_000).toISOString()
    await pool.query(`INSERT INTO workshop_profiles (recipient)
      SELECT ('40000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid FROM generate_series(1, 102) AS i`)
    await pool.query(
      `INSERT INTO workshop_watches (id, recipient, event_slug, event_name, state)
      VALUES ($1, $2, 'brownie-scan', 'Brownie QA', 'interested'), ($3, $4, 'brownie-scan', 'Brownie QA', 'suggested')`,
      [randomUUID(), interested, randomUUID(), duplicate],
    )
    await pool.query(
      `INSERT INTO workshop_registrations (id, recipient, event_slug, event_name, amount_vnd)
      VALUES ($1, $2, 'different-workshop', 'Workshop QA', 0)`,
      [randomUUID(), registered],
    )

    let catalogReads = 0
    const pretix = {
      configured: true,
      async listEvents() {
        catalogReads++
        return {
          events: [
            {
              slug: 'brownie-scan',
              name: 'Brownie QA',
              startsAt,
              endsAt,
              location: null,
              available: true,
              availableNumber: 2,
              defaultPriceVnd: 0,
            },
          ],
        }
      },
    }
    let app
    process.env.DATABASE_URL = dbUrl
    async function start(holdNext = false) {
      app = Fastify()
      const guest = () => interested
      const notifications = registerNotifications(app, guest)
      const boss = notifications.boss
      if (holdNext) {
        const send = boss.send.bind(boss)
        boss.send = (name, data, options) =>
          send(
            name,
            data,
            name === queue && data?.after
              ? { ...options, startAfter: new Date(Date.now() + 60_000) }
              : options,
          )
      }
      registerWorkshop(app, guest, pool, notifications, { pretix })
      await app.ready()
      const schedule = (await boss.getSchedules()).find((entry) => entry.name === queue)
      assert.equal(schedule.options.group.id, queue)
      await boss.unschedule(queue)
      return boss
    }
    async function completed(boss, id) {
      for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
        const job = await boss.getJobById(queue, id)
        if (job?.state === 'completed') return job.output
        if (job?.state === 'failed') assert.fail('Workshop scan job failed')
        await delay(100)
      }
      assert.fail('Workshop scan job did not complete')
    }

    try {
      let boss = await start(true)
      const rootId = await boss.send(queue, {}, { group: { id: queue } })
      assert.ok(rootId)
      const first = await completed(boss, rootId)
      assert.equal(first.sessions, 100)
      assert.equal(first.failed, 0)
      assert.equal(first.next, '40000000-0000-4000-8000-000000000100')
      assert.equal(catalogReads, 1)
      const queued = await boss.findJobs(queue, { data: { after: first.next }, queued: true })
      assert.equal(queued.length, 1)
      const continuation = queued[0].id
      assert.equal(
        await boss.send(queue, { after: first.next }, { id: continuation, group: { id: queue } }),
        null,
      )
      await app.close()
      app = undefined

      boss = await start()
      await pool.query('UPDATE pgboss.job SET start_after = now() WHERE name = $1 AND id = $2', [
        queue,
        continuation,
      ])
      assert.deepEqual(await completed(boss, continuation), {
        sessions: 4,
        failed: 0,
        uj1: 0,
        uj2: 1,
        uj4: 0,
        next: null,
      })
      assert.equal(catalogReads, 2)
      const inbox = await app.inject('/api/inbox')
      assert.equal(
        inbox.json().items.filter((notice) => notice.title.startsWith('Sắp hết chỗ cuối')).length,
        1,
      )
    } finally {
      if (app) await app.close()
      if (prevDb === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = prevDb
    }
  })
})

test('Workshop notices and their delivered markers roll back together and can be retried', async () => {
  await withTempDatabase(async (dbUrl, pool) => {
    await runMigrations({ connectionString: dbUrl, logger: () => {} })
    const recipient = randomUUID()
    const watchId = randomUUID()
    const registrationId = randomUUID()
    const startsAt = new Date(Date.now() + 24 * 3600_000).toISOString()
    const endsAt = new Date(Date.now() + 25 * 3600_000).toISOString()
    const offer = {
      name: 'Brownie QA',
      location: null,
      startsAt: new Date(Date.now() + 30 * 3600_000).toISOString(),
      endsAt: new Date(Date.now() + 31 * 3600_000).toISOString(),
      available: true,
      availableNumber: 2,
      defaultPriceVnd: 0,
    }
    await pool.query(
      `INSERT INTO workshop_profiles (recipient, preferred_keywords) VALUES ($1, '["brownie"]')`,
      [recipient],
    )
    await pool.query(
      `INSERT INTO workshop_watches (id, recipient, event_slug, event_name, state)
      VALUES ($1, $2, 'scarcity', 'Brownie QA', 'interested')`,
      [watchId, recipient],
    )
    await pool.query(
      `INSERT INTO workshop_registrations (id, recipient, event_slug, event_name, amount_vnd, starts_at, ends_at)
      VALUES ($1, $2, 'registered', 'Workshop QA', 0, $3, $4)`,
      [registrationId, recipient, startsAt, endsAt],
    )
    await pool.query(
      `INSERT INTO appointment_cases (id, recipient, source, event_ref, event, version)
      VALUES ($1, $2, 'google', 'qa-existing', $3, 2)`,
      [
        randomUUID(),
        recipient,
        { id: 'qa-existing', title: 'Họp QA', status: 'online', startAt: startsAt, endAt: endsAt },
      ],
    )

    let failPublish = true
    const proactive = createWorkshopProactive({
      pool,
      notifications: {
        async publishNotice(client, notice) {
          const noticeId = randomUUID()
          await client.query(
            `INSERT INTO actionable_inbox (id, recipient, case_kind, case_id, title, body, path, dedupe_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              noticeId,
              notice.sessionId,
              notice.caseKind,
              notice.caseId,
              notice.title,
              notice.body,
              notice.path,
              notice.dedupeKey,
            ],
          )
          if (failPublish) throw new Error('Simulated failure after writing to the inbox')
          return { noticeId, created: true }
        },
      },
    })
    const suggestion = { ...offer, slug: 'suggestion' }
    const shortage = { ...offer, slug: 'scarcity' }
    const runUJ1 = (event) => proactive.evaluateUJ1ForSession(recipient, { events: [event] })
    const runUJ2 = (event) => proactive.evaluateUJ2ForSession(recipient, { events: [event] })
    const runUJ4 = () => proactive.evaluateUJ4ForSession(recipient)
    assert.deepEqual(await runUJ1({ ...suggestion, defaultPriceVnd: null }), [])
    assert.deepEqual(await runUJ2({ ...shortage, defaultPriceVnd: null }), [])

    await assert.rejects(runUJ1(suggestion), /Simulated failure/)
    await assert.rejects(runUJ2(shortage), /Simulated failure/)
    await assert.rejects(runUJ4(), /Simulated failure/)
    assert.equal(
      (
        await pool.query(
          `SELECT 1 FROM workshop_watches WHERE recipient = $1 AND event_slug = 'suggestion'`,
          [recipient],
        )
      ).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT uj2_notified_at FROM workshop_watches WHERE id = $1', [watchId]))
        .rows[0].uj2_notified_at,
      null,
    )
    assert.equal(
      (
        await pool.query('SELECT 1 FROM workshop_conflict_alerts WHERE registration_id = $1', [
          registrationId,
        ])
      ).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM actionable_inbox WHERE recipient = $1', [recipient]))
        .rowCount,
      0,
    )

    failPublish = false
    assert.equal((await runUJ1(suggestion)).length, 1)
    assert.equal((await runUJ2(shortage)).length, 1)
    assert.equal((await runUJ4()).length, 1)
    assert.deepEqual(await runUJ1(suggestion), [])
    assert.deepEqual(await runUJ2(shortage), [])
    assert.deepEqual(await runUJ4(), [])
    assert.equal(
      (await pool.query('SELECT 1 FROM actionable_inbox WHERE recipient = $1', [recipient]))
        .rowCount,
      3,
    )
  })
})

test('matchesWorkshopPreference handles UI preset categories and bigint string budgets', () => {
  const concertEvt = {
    slug: 'anh-trai-say-hi-concert-0712',
    name: 'Concert Anh Trai "Say Hi"',
    defaultPriceVnd: 250_000,
  }
  const indieEvt = {
    slug: 'acoustic-indie-0312',
    name: 'Đêm Nhạc Acoustic Indie',
    defaultPriceVnd: 220_000,
  }
  const standupEvt = {
    slug: 'standup-comedy-1212',
    name: 'Stand-up Comedy: Chuyện Văn Phòng',
    defaultPriceVnd: 200_000,
  }
  const potteryEvt = {
    slug: 'gom-thu-cong-q2',
    name: 'Workshop Làm Gốm Thủ Công',
    defaultPriceVnd: 180_000,
  }
  const brownieEvt = {
    slug: 'brownie-ws',
    name: 'Workshop Làm Bánh Brownie Cuối Tuần',
    defaultPriceVnd: 150_000,
  }

  assert.equal(
    matchesWorkshopPreference(concertEvt, {
      preferred_keywords: ['Nhạc sống & Concert'],
      max_budget_vnd: '300000',
    }).matched,
    true,
  )
  assert.equal(
    matchesWorkshopPreference(indieEvt, {
      preferred_keywords: ['Nhạc sống & Concert'],
      max_budget_vnd: '300000',
    }).matched,
    true,
  )
  assert.equal(
    matchesWorkshopPreference(standupEvt, { preferred_keywords: ['Hài độc thoại (Stand-up)'] })
      .matched,
    true,
  )
  assert.equal(
    matchesWorkshopPreference(potteryEvt, { preferred_keywords: ['Hội thảo & Workshop'] }).matched,
    true,
  )
  assert.equal(
    matchesWorkshopPreference(brownieEvt, {
      preferred_keywords: ['brownie'],
      max_budget_vnd: '100000',
    }).matched,
    false,
  )
  assert.equal(
    matchesWorkshopPreference(potteryEvt, { preferred_keywords: ['Workshop làm bánh'] }).matched,
    false,
  )
})

test('Workshop proactive integrates chat memory and hybrid LLM ranking with deterministic fallback', async () => {
  await withTempDatabase(async (dbUrl, pool) => {
    await runMigrations({ connectionString: dbUrl, logger: () => {} })

    const recipientChatOnly = randomUUID()
    const recipientLlmCap = randomUUID()
    const recipientFallback = randomUUID()
    const baseStart = new Date(Date.now() + 48 * 3600_000)

    const sampleCatalog = [
      {
        slug: 'indie-chill-night',
        name: 'Đêm Nhạc Acoustic Indie Sài Gòn',
        location: 'Quận 3',
        startsAt: new Date(baseStart.getTime()).toISOString(),
        endsAt: new Date(baseStart.getTime() + 2 * 3600_000).toISOString(),
        available: true,
        availableNumber: 12,
        defaultPriceVnd: 200_000,
      },
      {
        slug: 'standup-friday',
        name: 'Stand-up Comedy Cuối Tuần',
        location: 'Quận 1',
        startsAt: new Date(baseStart.getTime() + 24 * 3600_000).toISOString(),
        endsAt: new Date(baseStart.getTime() + 26 * 3600_000).toISOString(),
        available: true,
        availableNumber: 8,
        defaultPriceVnd: 180_000,
      },
      {
        slug: 'too-expensive-gala',
        name: 'Gala Nhạc Acoustic VIP',
        location: 'Quận 1',
        startsAt: new Date(baseStart.getTime() + 48 * 3600_000).toISOString(),
        endsAt: new Date(baseStart.getTime() + 50 * 3600_000).toISOString(),
        available: true,
        availableNumber: 5,
        defaultPriceVnd: 900_000,
      },
      {
        slug: 'extra-acoustic-1',
        name: 'Phiên Nhạc Acoustic Cuối Tuần 1',
        location: 'Quận 1',
        startsAt: new Date(baseStart.getTime() + 72 * 3600_000).toISOString(),
        endsAt: new Date(baseStart.getTime() + 74 * 3600_000).toISOString(),
        available: true,
        availableNumber: 10,
        defaultPriceVnd: 150_000,
      },
      {
        slug: 'extra-acoustic-2',
        name: 'Phiên Nhạc Acoustic Cuối Tuần 2',
        location: 'Quận 1',
        startsAt: new Date(baseStart.getTime() + 96 * 3600_000).toISOString(),
        endsAt: new Date(baseStart.getTime() + 98 * 3600_000).toISOString(),
        available: true,
        availableNumber: 10,
        defaultPriceVnd: 160_000,
      },
      {
        slug: 'extra-acoustic-3',
        name: 'Phiên Nhạc Acoustic Cuối Tuần 3',
        location: 'Quận 1',
        startsAt: new Date(baseStart.getTime() + 120 * 3600_000).toISOString(),
        endsAt: new Date(baseStart.getTime() + 122 * 3600_000).toISOString(),
        available: true,
        availableNumber: 10,
        defaultPriceVnd: 170_000,
      },
    ]

    for (const rid of [recipientChatOnly, recipientLlmCap, recipientFallback]) {
      await pool.query(
        `INSERT INTO wallet_demo_sessions (recipient, revision, balance_vnd, balance_recorded_at, bill)
         VALUES ($1, 1, 500000, now(), '{"electricity":{"amountVnd":0,"dueDate":null,"paid":true},"water":{"amountVnd":0,"dueDate":null,"paid":true}}'::jsonb)`,
        [rid],
      )
    }

    // 1. User has NO workshop_profiles row, only chat memory in agent_conversational_memories
    await pool.query(
      `INSERT INTO agent_conversational_memories (owner_id, field, version, value, evidence)
       VALUES
         ($1, 'workshop.interests', 1, 'Nhạc acoustic indie, stand-up comedy', '{"turnId":"t1","quote":"mê nhạc acoustic indie"}'::jsonb),
         ($1, 'workshop.budget', 1, 'Dưới 300k', '{"turnId":"t1","quote":"tầm dưới 300k"}'::jsonb),
         ($1, 'workshop.schedule', 1, 'Cuối tuần', '{"turnId":"t1","quote":"cuối tuần rảnh"}'::jsonb)`,
      [recipientChatOnly],
    )

    const published = []
    const stubNotifications = {
      async publishNotice(client, notice) {
        const noticeId = randomUUID()
        await client.query(
          `INSERT INTO actionable_inbox (id, recipient, case_kind, case_id, title, body, path, dedupe_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            noticeId,
            notice.sessionId,
            notice.caseKind,
            notice.caseId,
            notice.title,
            notice.body,
            notice.path,
            notice.dedupeKey,
          ],
        )
        published.push(notice)
        return { noticeId, created: true }
      },
    }

    const proactiveNoAi = createWorkshopProactive({
      pool,
      pretix: {
        configured: true,
        async listEvents() {
          return { events: sampleCatalog }
        },
      },
      notifications: stubNotifications,
    })
    const memOutcome = await proactiveNoAi.evaluateSession(recipientChatOnly, {
      events: sampleCatalog,
    })
    assert.deepEqual(
      memOutcome.uj1.map((x) => x.eventSlug),
      ['indie-chill-night', 'standup-friday'],
    )
    assert.ok(!memOutcome.uj1.some((x) => x.eventSlug === 'too-expensive-gala'))

    // 2. Hybrid LLM ranking rejects hallucinated/over-budget slugs and uses custom LLM reason
    await pool.query(
      `INSERT INTO workshop_profiles (recipient, preferred_keywords, max_budget_vnd) VALUES ($1, '["Nhạc sống & Concert"]', 400000)`,
      [recipientLlmCap],
    )
    const llmModel = new MockLanguageModelV3({
      doGenerate: [
        {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                picks: [
                  { slug: 'hallucinated-slug', reason: 'Sự kiện không tồn tại trong candidates.' },
                  { slug: 'too-expensive-gala', reason: 'Quá ví nên đã bị backend lọc trước rồi.' },
                  {
                    slug: 'indie-chill-night',
                    reason: 'Nhạc acoustic indie đúng gu thư giãn cuối tuần và vừa ví.',
                  },
                ],
              }),
            },
          ],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 20 }, outputTokens: { total: 40 } },
        },
      ],
    })
    const proactiveWithLlm = createWorkshopProactive({
      pool,
      pretix: {
        configured: true,
        async listEvents() {
          return { events: sampleCatalog }
        },
      },
      notifications: stubNotifications,
      rankModel: llmModel,
    })
    const llmOutcome = await proactiveWithLlm.evaluateSession(recipientLlmCap, {
      events: sampleCatalog,
    })
    assert.deepEqual(
      llmOutcome.uj1.map((x) => x.eventSlug),
      ['indie-chill-night'],
    )
    assert.ok(
      published.some(
        (n) =>
          n.sessionId === recipientLlmCap &&
          n.body.includes('Nhạc acoustic indie đúng gu thư giãn cuối tuần'),
      ),
    )

    // 3. Throwing LLM falls back cleanly to rule matcher capped at 3
    await pool.query(
      `INSERT INTO workshop_profiles (recipient, preferred_keywords, max_budget_vnd) VALUES ($1, '["Nhạc sống & Concert"]', 400000)`,
      [recipientFallback],
    )
    const throwingModel = new MockLanguageModelV3({
      doGenerate: async () => {
        throw new Error('Simulated LLM outage')
      },
    })
    const proactiveFallback = createWorkshopProactive({
      pool,
      pretix: {
        configured: true,
        async listEvents() {
          return { events: sampleCatalog }
        },
      },
      notifications: stubNotifications,
      rankModel: throwingModel,
    })
    const fbOutcome = await proactiveFallback.evaluateSession(recipientFallback, {
      events: sampleCatalog,
    })
    assert.equal(fbOutcome.uj1.length, 3)
  })
})
