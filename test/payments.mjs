import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import Stripe from 'stripe'
import { recordTestPayment as writeWalletPayment } from '../src/backend/modules/wallet/payments.mjs'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'

const baseUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
assert.ok(baseUrl, 'MIGRATION_DATABASE_URL or DATABASE_URL is required to run payment tests.')

const webhookSecret = 'whsec_test_' + randomUUID().replaceAll('-', '')
const realStripe = new Stripe('sk_test_' + '0'.repeat(24))

function withDatabaseName(connectionString, databaseName) {
  const url = new URL(connectionString)
  url.pathname = '/' + databaseName
  return url.toString()
}

async function withTempDatabase(action) {
  const dbName = 'papa_pay_test_' + randomUUID().replaceAll('-', '').slice(0, 12)
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${dbName}"`)
  const dbUrl = withDatabaseName(baseUrl, dbName)
  const pool = new pg.Pool({ connectionString: dbUrl })
  try {
    return await action(dbUrl, pool)
  } finally {
    await pool.end().catch(() => {})
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {})
    await admin.end()
  }
}

async function setupShoppingTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS shopping_conversations (
    recipient uuid PRIMARY KEY, conversation jsonb NOT NULL
  )`)
}

function cookieHeader(response) {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  return first.split(';')[0]
}

function restoreEnv(name, previousValue) {
  if (previousValue === undefined) delete process.env[name]
  else process.env[name] = previousValue
}

async function signAndSendWebhook(app, event) {
  const payload = JSON.stringify(event)
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: webhookSecret,
  })
  return app.inject({
    method: 'POST',
    url: '/api/payments/stripe/webhook',
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'stripe-signature': signature,
    },
    payload,
  })
}

function makeCompletedEvent(checkout, overrides = {}, eventOverrides = {}) {
  const nowSec = Math.floor(Date.now() / 1000)
  return {
    id: 'evt_test_' + randomUUID().replaceAll('-', ''),
    object: 'event',
    api_version: '2026-02-25.clover',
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
        amount_total: checkout.amountVnd,
        payment_status: 'paid',
        status: 'complete',
        client_reference_id: checkout.paymentId,
        metadata: {
          paymentId: checkout.paymentId,
          sessionId: checkout.sessionId,
          caseKind: checkout.caseKind,
          caseId: checkout.caseId,
        },
        ...overrides,
      },
    },
    ...eventOverrides,
  }
}

await withTempDatabase(async (_dbUrl, pool) => {
  await runMigrations({ connectionString: _dbUrl, logger: () => {} })
  await setupShoppingTable(pool)

  const createdSessions = []
  const expiredSessions = []
  const remoteStatuses = new Map()
  const checkoutByKey = new Map()
  let loseNextCheckoutResponse = false
  const stripeMock = {
    checkout: {
      sessions: {
        create: async (params, options) => {
          assert.ok(options?.idempotencyKey)
          const previous = checkoutByKey.get(options.idempotencyKey)
          if (previous) {
            assert.deepEqual(
              params,
              previous.params,
              'Stripe retries must reuse the original Checkout parameters',
            )
            return previous.session
          }
          const id = 'cs_test_' + randomUUID().replaceAll('-', '')
          createdSessions.push({ id, params })
          remoteStatuses.set(id, { id, status: 'open', payment_status: 'unpaid' })
          const created = { id, livemode: false, url: `https://checkout.stripe.com/c/pay/${id}` }
          checkoutByKey.set(options.idempotencyKey, { params, session: created })
          if (loseNextCheckoutResponse) {
            loseNextCheckoutResponse = false
            throw new Error('Simulated lost Stripe response')
          }
          return created
        },
        retrieve: async (id) =>
          remoteStatuses.get(id) ?? { id, status: 'open', payment_status: 'unpaid' },
        expire: async (id) => {
          expiredSessions.push(id)
          remoteStatuses.set(id, { id, status: 'expired', payment_status: 'unpaid' })
          return { id, status: 'expired' }
        },
      },
    },
    webhooks: realStripe.webhooks,
  }

  let walletCalls = []
  let failNextWalletCall = false
  const recordTestPayment = async (input) => {
    walletCalls.push(input)
    if (failNextWalletCall) {
      failNextWalletCall = false
      const transient = new Error('ETIMEDOUT simulated database timeout')
      transient.code = 'ETIMEDOUT'
      throw transient
    }
    return writeWalletPayment(pool, input)
  }

  const prevDatabaseUrl = process.env.DATABASE_URL
  const prevPublicUrl = process.env.APP_PUBLIC_URL
  const prevFinanceJudgeDemo = process.env.PAPA_DEMO_MODE
  process.env.DATABASE_URL = _dbUrl
  process.env.APP_PUBLIC_URL = 'https://papa.example.test/'
  process.env.PAPA_DEMO_MODE = '1'

  const app = buildApp({
    pool,
    payments: {
      stripe: stripeMock,
      webhookSecret,
      readOffers: async (ids) => ids.map((id) => ({ id, price: id === 1 ? 70_000 : 25_000 })),
      recordTestPayment,
    },
  })

  try {
    await app.ready()

    // Session A sets wallet balance = 500.000 VND
    const openA = await app.inject({ method: 'GET', url: '/api/wallet' })
    assert.equal(openA.statusCode, 200)
    const cookieA = cookieHeader(openA)
    const initialWallet = openA.json()
    const walletSet = await app.inject({
      method: 'POST',
      url: '/api/wallet/demo',
      headers: { cookie: cookieA, 'content-type': 'application/json' },
      payload: {
        revision: initialWallet.revision,
        balanceVnd: 500_000,
        bills: {
          electricity: { amountVnd: null, dueDate: null, paid: false },
          water: { amountVnd: null, dueDate: null, paid: false },
        },
      },
    })
    assert.equal(walletSet.statusCode, 200)
    assert.equal(walletSet.json().balanceVnd, 500_000)
    const readStudio = (cookie) => app.inject({ url: '/api/finance/studio', headers: { cookie } })
    const beforeStudio = await readStudio(cookieA)
    assert.equal(beforeStudio.statusCode, 200, beforeStudio.body)
    assert.equal(beforeStudio.json().balanceVnd, 500_000)

    const openB = await app.inject({ method: 'GET', url: '/api/wallet' })
    const cookieB = cookieHeader(openB)

    // 1. Create sample checkout (120.000 VND zero-decimal, ignores spoofed Host/Origin)
    const checkoutRes = await app.inject({
      method: 'POST',
      url: '/api/payments/checkout',
      headers: {
        cookie: cookieA,
        host: 'evil.attacker.test',
        origin: 'https://evil.attacker.test',
        'content-type': 'application/json',
      },
      payload: { mode: 'sample' },
    })
    assert.equal(checkoutRes.statusCode, 201)
    const checkout1 = checkoutRes.json()
    assert.equal(checkout1.amountVnd, 120_000)
    assert.equal(checkout1.currency, 'VND')
    assert.equal(checkout1.caseKind, 'shopping')
    assert.equal(checkout1.caseId, 'sample-abby-120k')
    assert.equal(checkout1.source, 'sandbox')

    const sentStripeParams = createdSessions[0].params
    assert.equal(sentStripeParams.mode, 'payment')
    assert.equal(sentStripeParams.line_items[0].price_data.currency, 'vnd')
    assert.equal(sentStripeParams.line_items[0].price_data.unit_amount, 120_000)
    assert.equal(sentStripeParams.client_reference_id, checkout1.paymentId)
    assert.equal(sentStripeParams.metadata.paymentId, checkout1.paymentId)
    assert.equal(sentStripeParams.metadata.caseKind, 'shopping')
    assert.equal(sentStripeParams.metadata.caseId, 'sample-abby-120k')
    assert.equal(
      sentStripeParams.success_url,
      `https://papa.example.test/thanh-toan/${checkout1.paymentId}?result=success`,
    )
    assert.equal(
      sentStripeParams.cancel_url,
      `https://papa.example.test/thanh-toan/${checkout1.paymentId}?result=cancelled`,
    )
    const sessionIdA = sentStripeParams.metadata.sessionId
    checkout1.sessionId = sessionIdA

    // Shopping cart checkout mode + revision conflict check
    await pool.query(
      `INSERT INTO shopping_conversations (recipient, conversation) VALUES ($1, $2)`,
      [
        sessionIdA,
        JSON.stringify({
          view: {
            revision: 3,
            sourceUnavailable: false,
            plan: {
              dish: 'Brownie mini',
              items: [{ id: 1, sku: 'B12191', name: 'Bột cacao', price: 70_000, quantity: 1 }],
            },
            catalogItems: [{ id: 2, sku: 'B5217', name: 'Bơ nhạt', price: 25_000, quantity: 2 }],
          },
        }),
      ],
    )
    const checkSpend = (revision, cookie = cookieA) =>
      app.inject({
        method: 'POST',
        url: '/api/shopping/spend-check',
        headers: { cookie },
        payload: { revision },
      })
    const beforeSpend = await checkSpend(3)
    assert.equal(beforeSpend.statusCode, 200, beforeSpend.body)
    assert.equal(beforeSpend.json().merchandiseVnd, 120_000)
    assert.equal(beforeSpend.json().balanceVnd, 500_000)
    assert.equal((await checkSpend(3, cookieB)).statusCode, 409)
    const staleCartRes = await app.inject({
      method: 'POST',
      url: '/api/payments/checkout',
      headers: { cookie: cookieA, 'content-type': 'application/json' },
      payload: { mode: 'shopping', revision: 2, expectedAmountVnd: 120_000 },
    })
    assert.equal(staleCartRes.statusCode, 409)

    loseNextCheckoutResponse = true
    const lost = await app.inject({
      method: 'POST',
      url: '/api/payments/checkout',
      headers: { cookie: cookieA },
      payload: { mode: 'shopping', revision: 3, expectedAmountVnd: 120_000 },
    })
    assert.equal(lost.statusCode, 502, lost.body)

    const cartCheckoutRes = await app.inject({
      method: 'POST',
      url: '/api/payments/checkout',
      headers: { cookie: cookieA, 'content-type': 'application/json' },
      payload: { mode: 'shopping', revision: 3, expectedAmountVnd: 120_000 },
    })
    assert.equal(cartCheckoutRes.statusCode, 201)
    assert.equal(cartCheckoutRes.json().amountVnd, 120_000)
    assert.equal(cartCheckoutRes.json().caseId, 'shopping-rev-3')
    const repeat = await app.inject({
      method: 'POST',
      url: '/api/payments/checkout',
      headers: { cookie: cookieA },
      payload: { mode: 'shopping', revision: 3, expectedAmountVnd: 120_000 },
    })
    assert.equal(repeat.statusCode, 201)
    assert.equal(repeat.json().paymentId, cartCheckoutRes.json().paymentId)
    assert.equal(createdSessions.length, 2)
    assert.equal(createdSessions[1].params.metadata.paymentId, cartCheckoutRes.json().paymentId)
    await pool.query(
      "UPDATE shopping_conversations SET conversation = jsonb_set(conversation, '{view,revision}', '4') WHERE recipient = $1",
      [sessionIdA],
    )
    await pool.query(
      "UPDATE shopping_conversations SET conversation = jsonb_set(conversation, '{view,catalogItems}', $2::jsonb) WHERE recipient = $1",
      [sessionIdA, JSON.stringify([{ price: 600_000, quantity: 1 }])],
    )
    const insufficient = await app.inject({
      method: 'POST',
      url: '/api/payments/checkout',
      headers: { cookie: cookieA },
      payload: { mode: 'shopping', revision: 4, expectedAmountVnd: 670_000 },
    })
    assert.equal(insufficient.statusCode, 409, insufficient.body)
    assert.equal(insufficient.json().code, 'insufficient_balance')

    const shoppingLines = createdSessions[1].params.line_items
    assert.deepEqual(
      shoppingLines.map(({ quantity, price_data }) => [
        price_data.product_data.name,
        quantity,
        price_data.unit_amount,
      ]),
      [
        ['Bột cacao', 1, 70_000],
        ['Bơ nhạt', 2, 25_000],
      ],
    )
    assert.equal(
      shoppingLines.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0),
      120_000,
    )

    const actualCartCheckout = { ...cartCheckoutRes.json(), sessionId: sessionIdA }
    // 2. success_url read must NOT debit wallet; valid webhook debits 500.000 -> 380.000 exactly once
    const beforeWebhook = await app.inject({
      method: 'GET',
      url: `/api/payments/${actualCartCheckout.paymentId}`,
      headers: { cookie: cookieA },
    })
    assert.equal(beforeWebhook.statusCode, 200)
    assert.equal(beforeWebhook.json().status, 'pending')
    assert.equal(beforeWebhook.json().paidAt, null)
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      500_000,
    )
    assert.equal(walletCalls.length, 0)

    const event1 = makeCompletedEvent(actualCartCheckout)
    const webhook1 = await signAndSendWebhook(app, event1)
    assert.equal(webhook1.statusCode, 200)
    assert.equal(webhook1.json().status, 'paid')
    assert.equal(webhook1.json().applied, true)
    assert.ok(webhook1.json().transactionId)
    assert.equal(walletCalls.length, 1)

    const walletAfter1 = (
      await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })
    ).json()
    assert.equal(walletAfter1.balanceVnd, 380_000)
    const cartAfterPayment = (
      await app.inject({ method: 'GET', url: '/api/shopping', headers: { cookie: cookieA } })
    ).json()
    assert.equal(
      cartAfterPayment.plan,
      null,
      'The checked-out recipe items must leave the active cart',
    )
    assert.deepEqual(
      cartAfterPayment.catalogItems,
      [{ price: 600_000, quantity: 1 }],
      'A new line added while Checkout was open stays in the cart',
    )
    const afterSpend = await checkSpend(cartAfterPayment.revision)
    assert.equal(afterSpend.statusCode, 200, afterSpend.body)
    assert.equal(afterSpend.json().walletRevision, walletAfter1.revision)
    assert.equal(afterSpend.json().balanceVnd, 380_000)
    assert.equal(afterSpend.json().balance.shortfallVnd, 220_000)
    const recorded = walletAfter1.transactions.find(
      (entry) => entry.id === webhook1.json().transactionId,
    )
    assert.equal(recorded?.amountVnd, -120_000)
    assert.equal(recorded?.status, 'posted')
    assert.equal(
      recorded?.memo,
      actualCartCheckout.description,
      'The posted Stripe row is searchable by the checked-out cart',
    )
    const afterStudio = await readStudio(cookieA)
    assert.equal(afterStudio.statusCode, 200, afterStudio.body)
    assert.equal(afterStudio.json().revision, walletAfter1.revision)
    assert.equal(afterStudio.json().balanceVnd, 380_000)
    assert.deepEqual(
      afterStudio.json().external.find((entry) => entry.id === recorded.id),
      recorded,
    )
    assert.equal((await readStudio(cookieB)).json().external.length, 0)

    const statusAfter1 = (
      await app.inject({
        method: 'GET',
        url: `/api/payments/${actualCartCheckout.paymentId}`,
        headers: { cookie: cookieA },
      })
    ).json()
    assert.equal(statusAfter1.status, 'paid')
    assert.equal(statusAfter1.walletApplied, true)
    assert.equal(statusAfter1.walletTransactionId, webhook1.json().transactionId)
    assert.ok(statusAfter1.paidAt)

    // 3. Replay same webhook (even with different event wrapper timestamp) -> applied: false, wallet stays 380.000
    const replayEvent = makeCompletedEvent(actualCartCheckout, {}, { created: event1.created + 60 })
    const replayRes = await signAndSendWebhook(app, replayEvent)
    assert.equal(replayRes.statusCode, 200)
    assert.equal(replayRes.json().applied, false)
    assert.equal(replayRes.json().transactionId, webhook1.json().transactionId)
    assert.equal(walletCalls.length, 2)
    assert.equal(walletCalls[1].paymentId, actualCartCheckout.paymentId)
    assert.equal(walletCalls[1].paidAt, walletCalls[0].paidAt)
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      380_000,
    )
    assert.equal(
      (await readStudio(cookieA)).json().external.filter((entry) => entry.id === recorded.id)
        .length,
      1,
    )

    const statusAfterReplay = (
      await app.inject({
        method: 'GET',
        url: `/api/payments/${actualCartCheckout.paymentId}`,
        headers: { cookie: cookieA },
      })
    ).json()
    assert.equal(statusAfterReplay.walletApplied, true)

    // 7. Another browser session gets 404 on GET and POST cancel
    const outsiderGet = await app.inject({
      method: 'GET',
      url: `/api/payments/${actualCartCheckout.paymentId}`,
      headers: { cookie: cookieB },
    })
    assert.equal(outsiderGet.statusCode, 404)

    const outsiderCancel = await app.inject({
      method: 'POST',
      url: `/api/payments/${actualCartCheckout.paymentId}/cancel`,
      headers: { cookie: cookieB, 'content-type': 'application/json' },
      payload: {},
    })
    assert.equal(outsiderCancel.statusCode, 404)

    // 4. Cancel and checkout.session.expired keep wallet unchanged
    const cancelTarget = (
      await app.inject({
        method: 'POST',
        url: '/api/payments/checkout',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { mode: 'sample' },
      })
    ).json()
    cancelTarget.sessionId = sessionIdA

    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/payments/${cancelTarget.paymentId}/cancel`,
      headers: { cookie: cookieA, 'content-type': 'application/json' },
      payload: {},
    })
    assert.equal(cancelRes.statusCode, 200)
    assert.equal(cancelRes.json().status, 'cancelled')
    assert.ok(expiredSessions.includes(cancelTarget.stripeCheckoutSessionId))

    const completedAfterCancel = await signAndSendWebhook(app, makeCompletedEvent(cancelTarget))
    assert.equal(completedAfterCancel.statusCode, 200)
    assert.equal(completedAfterCancel.json().status, 'cancelled')
    assert.equal(walletCalls.length, 2)

    const expireTarget = (
      await app.inject({
        method: 'POST',
        url: '/api/payments/checkout',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { mode: 'sample' },
      })
    ).json()
    const expiredWebhook = await signAndSendWebhook(app, {
      id: 'evt_exp_' + randomUUID().replaceAll('-', ''),
      object: 'event',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: 'checkout.session.expired',
      data: { object: { id: expireTarget.stripeCheckoutSessionId, object: 'checkout.session' } },
    })
    assert.equal(expiredWebhook.statusCode, 200)
    assert.equal(expiredWebhook.json().status, 'expired')
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: `/api/payments/${expireTarget.paymentId}`,
          headers: { cookie: cookieA },
        })
      ).json().status,
      'expired',
    )
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      380_000,
    )

    // 5. Invalid signature and payload mismatches reject without calling recordTestPayment
    const badSigRes = await app.inject({
      method: 'POST',
      url: '/api/payments/stripe/webhook',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=bad' },
      payload: JSON.stringify(event1),
    })
    assert.equal(badSigRes.statusCode, 400)

    const mismatchCases = [
      { label: 'amount', overrides: { amount_total: 12_000_000 }, reason: 'amount_mismatch' },
      { label: 'currency', overrides: { currency: 'usd' }, reason: 'currency_mismatch' },
      {
        label: 'sessionId',
        overrides: {
          metadata: {
            paymentId: '',
            sessionId: randomUUID(),
            caseKind: 'shopping',
            caseId: 'sample-abby-120k',
          },
        },
        reason: 'session_owner_mismatch',
      },
      {
        label: 'caseId',
        overrides: {
          metadata: {
            paymentId: '',
            sessionId: sessionIdA,
            caseKind: 'shopping',
            caseId: 'wrong-case',
          },
        },
        reason: 'case_mismatch',
      },
      { label: 'unpaid', overrides: { payment_status: 'unpaid' }, reason: 'payment_not_paid' },
      { label: 'livemode', overrides: { livemode: true }, reason: 'invalid_test_mode_session' },
    ]
    for (const item of mismatchCases) {
      const target = (
        await app.inject({
          method: 'POST',
          url: '/api/payments/checkout',
          headers: { cookie: cookieA, 'content-type': 'application/json' },
          payload: { mode: 'sample' },
        })
      ).json()
      target.sessionId = sessionIdA
      const overrides = structuredClone(item.overrides)
      if (overrides.metadata) overrides.metadata.paymentId = target.paymentId
      const res = await signAndSendWebhook(app, makeCompletedEvent(target, overrides))
      assert.equal(res.statusCode, 200, `mismatch case ${item.label}`)
      assert.equal(res.json().status, 'mismatch', `mismatch case ${item.label}`)
      assert.equal(res.json().reason, item.reason, `mismatch case ${item.label}`)
      const stored = (
        await app.inject({
          method: 'GET',
          url: `/api/payments/${target.paymentId}`,
          headers: { cookie: cookieA },
        })
      ).json()
      assert.equal(stored.status, 'mismatch')
    }
    assert.equal(walletCalls.length, 2)
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      380_000,
    )

    // 6. Transient wallet failure returns 503; retry succeeds and debits 380.000 -> 260.000 once
    const retryTarget = (
      await app.inject({
        method: 'POST',
        url: '/api/payments/checkout',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { mode: 'sample' },
      })
    ).json()
    retryTarget.sessionId = sessionIdA

    failNextWalletCall = true
    const retryEvent = makeCompletedEvent(retryTarget)
    const transientRes = await signAndSendWebhook(app, retryEvent)
    assert.equal(transientRes.statusCode, 503)
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      380_000,
    )

    const retryOkRes = await signAndSendWebhook(app, retryEvent)
    assert.equal(retryOkRes.statusCode, 200)
    assert.equal(retryOkRes.json().status, 'paid')
    assert.equal(retryOkRes.json().applied, true)
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      260_000,
    )

    const revisedCart = (revision) =>
      pool.query('UPDATE shopping_conversations SET conversation = $2 WHERE recipient = $1', [
        sessionIdA,
        JSON.stringify({
          view: {
            revision,
            plan: {
              items: [{ id: 1, name: 'Bột cacao bản ' + revision, price: 70_000, quantity: 1 }],
            },
          },
        }),
      ])
    const startRevised = (revision) =>
      app.inject({
        method: 'POST',
        url: '/api/payments/checkout',
        headers: { cookie: cookieA },
        payload: { mode: 'shopping', revision, expectedAmountVnd: 70_000 },
      })
    await revisedCart(5)
    loseNextCheckoutResponse = true
    assert.equal((await startRevised(5)).statusCode, 502)
    await revisedCart(6)
    const blockedByPending = await startRevised(6)
    assert.equal(blockedByPending.statusCode, 409)
    assert.equal(blockedByPending.json().code, 'another_cart_checkout_pending')
    const priorId = blockedByPending.json().path.split('/').at(-1)
    const recoveredCancel = await app.inject({
      method: 'POST',
      url: '/api/payments/' + priorId + '/cancel',
      headers: { cookie: cookieA },
    })
    assert.equal(recoveredCancel.statusCode, 200, recoveredCancel.body)
    assert.equal(recoveredCancel.json().status, 'cancelled')
    const unchangedCheckout = await startRevised(6)
    assert.equal(unchangedCheckout.statusCode, 201)

    // 7b. Reconcile Stripe session when webhook is delayed/missed (via GET, POST /reconcile, and cancel-when-paid)
    const missedWebhookTarget = (
      await app.inject({
        method: 'POST',
        url: '/api/payments/checkout',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { mode: 'sample' },
      })
    ).json()
    missedWebhookTarget.sessionId = sessionIdA
    remoteStatuses.set(
      missedWebhookTarget.stripeCheckoutSessionId,
      makeCompletedEvent(missedWebhookTarget).data.object,
    )

    const walletCountBeforeReconcile = walletCalls.length
    const reconciledOnGet = await app.inject({
      method: 'GET',
      url: `/api/payments/${missedWebhookTarget.paymentId}`,
      headers: { cookie: cookieA },
    })
    assert.equal(reconciledOnGet.statusCode, 200)
    assert.equal(reconciledOnGet.json().status, 'paid')
    assert.equal(reconciledOnGet.json().walletApplied, true)
    assert.equal(walletCalls.length, walletCountBeforeReconcile + 1)
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      140_000,
    )

    // Late webhook arrival after reconcile must stay idempotent and not debit wallet a second time
    const lateWebhookRes = await signAndSendWebhook(app, makeCompletedEvent(missedWebhookTarget))
    assert.equal(lateWebhookRes.statusCode, 200)
    assert.equal(lateWebhookRes.json().status, 'paid')
    assert.equal(lateWebhookRes.json().applied, false)
    assert.equal(lateWebhookRes.json().transactionId, reconciledOnGet.json().walletTransactionId)
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      140_000,
    )

    // Explicit POST /reconcile handles expired remote session & cancel-when-already-paid safely
    const expiredRemoteTarget = (
      await app.inject({
        method: 'POST',
        url: '/api/payments/checkout',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { mode: 'sample' },
      })
    ).json()
    remoteStatuses.set(expiredRemoteTarget.stripeCheckoutSessionId, {
      id: expiredRemoteTarget.stripeCheckoutSessionId,
      status: 'expired',
      payment_status: 'unpaid',
    })
    const reconcileExpiredRes = await app.inject({
      method: 'POST',
      url: `/api/payments/${expiredRemoteTarget.paymentId}/reconcile`,
      headers: { cookie: cookieA, 'content-type': 'application/json' },
      payload: {},
    })
    assert.equal(reconcileExpiredRes.statusCode, 200)
    assert.equal(reconcileExpiredRes.json().status, 'expired')

    const paidBeforeCancelTarget = (
      await app.inject({
        method: 'POST',
        url: '/api/payments/checkout',
        headers: { cookie: cookieA, 'content-type': 'application/json' },
        payload: { mode: 'sample' },
      })
    ).json()
    paidBeforeCancelTarget.sessionId = sessionIdA
    remoteStatuses.set(
      paidBeforeCancelTarget.stripeCheckoutSessionId,
      makeCompletedEvent(paidBeforeCancelTarget).data.object,
    )
    const cancelWhenPaidRes = await app.inject({
      method: 'POST',
      url: `/api/payments/${paidBeforeCancelTarget.paymentId}/cancel`,
      headers: { cookie: cookieA, 'content-type': 'application/json' },
      payload: {},
    })
    assert.equal(cancelWhenPaidRes.statusCode, 200)
    assert.equal(cancelWhenPaidRes.json().status, 'paid')
    assert.equal(cancelWhenPaidRes.json().walletApplied, true)
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/wallet', headers: { cookie: cookieA } })).json()
        .balanceVnd,
      20_000,
    )

    const currentWallet = (
      await app.inject({ url: '/api/wallet', headers: { cookie: cookieA } })
    ).json()
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/wallet/demo',
          headers: { cookie: cookieA },
          payload: {
            revision: currentWallet.revision,
            balanceVnd: 500_000,
            bills: {
              electricity: { amountVnd: null, dueDate: null, paid: false },
              water: { amountVnd: null, dueDate: null, paid: false },
            },
          },
        })
      ).statusCode,
      200,
    )
    const unchangedEvent = makeCompletedEvent({
      ...unchangedCheckout.json(),
      sessionId: sessionIdA,
    })
    assert.equal((await signAndSendWebhook(app, unchangedEvent)).json().status, 'paid')
    const readCart = async () =>
      (await app.inject({ url: '/api/shopping', headers: { cookie: cookieA } })).json()
    const emptied = await readCart()
    assert.equal(emptied.revision, 7)
    assert.equal(emptied.plan, null)
    assert.deepEqual(emptied.catalogItems, [])
    assert.equal((await startRevised(6)).statusCode, 409)

    // Simulate a paid cart from before the fix, then open Shopping directly.
    await revisedCart(6)
    assert.equal((await readCart()).plan, null)
    const addedLater = [{ id: 1, sku: 'B12191', price: 70_000, quantity: 1 }]
    await pool.query(
      `UPDATE shopping_conversations SET conversation = jsonb_set(conversation, '{view,catalogItems}', $2)
      WHERE recipient = $1`,
      [sessionIdA, JSON.stringify(addedLater)],
    )
    assert.equal((await signAndSendWebhook(app, unchangedEvent)).json().applied, false)
    assert.deepEqual((await readCart()).catalogItems, addedLater)
    assert.equal(
      (await app.inject({ url: '/api/wallet', headers: { cookie: cookieA } })).json().balanceVnd,
      430_000,
    )

    console.log(
      'PASS payments · checkout VND zero-decimal · webhook verification · idempotent replay · cancel/expire · mismatch rejection · retry · reconcile · session 404',
    )
  } finally {
    await app.close()
    restoreEnv('DATABASE_URL', prevDatabaseUrl)
    restoreEnv('APP_PUBLIC_URL', prevPublicUrl)
    restoreEnv('PAPA_DEMO_MODE', prevFinanceJudgeDemo)
  }

  // 8. Missing Stripe key and unlinked TH05 graceful fallback
  process.env.DATABASE_URL = ''
  const unconfiguredApp = buildApp({
    pool,
    payments: { stripeSecretKey: '', webhookSecret: '', recordTestPayment: null },
  })
  const fallbackApp = buildApp({
    pool,
    payments: {
      stripe: stripeMock,
      webhookSecret,
      publicUrl: 'https://papa.example.test',
      recordTestPayment: null,
    },
  })
  const sandboxCliApp = buildApp({
    pool,
    payments: { stripeSecretKey: 'rkcs_test_fixture', webhookSecret },
  })
  const liveKeyApp = buildApp({
    pool,
    payments: { stripeSecretKey: 'rkcs_live_fixture', webhookSecret },
  })
  try {
    await unconfiguredApp.ready()
    assert.equal(
      (await unconfiguredApp.inject({ method: 'GET', url: '/api/health' })).statusCode,
      200,
    )
    assert.equal(
      (await unconfiguredApp.inject({ method: 'GET', url: '/api/wallet' })).statusCode,
      200,
    )
    const readOnlyStudio = await unconfiguredApp.inject('/api/finance/studio')
    assert.equal(readOnlyStudio.statusCode, 200)
    assert.equal(readOnlyStudio.json().available, false)
    const editWithoutDemo = await unconfiguredApp.inject({
      method: 'POST',
      url: '/api/finance/studio',
      payload: {},
    })
    assert.equal(editWithoutDemo.statusCode, 404)
    assert.equal(
      (
        await unconfiguredApp.inject({
          method: 'POST',
          url: '/api/payments/checkout',
          headers: { 'content-type': 'application/json' },
          payload: { mode: 'sample' },
        })
      ).statusCode,
      503,
    )
    assert.equal(
      (await unconfiguredApp.inject({ method: 'GET', url: '/api/payments/config' })).json()
        .available,
      false,
    )
    assert.equal(
      (await sandboxCliApp.inject('/api/payments/config')).json().shoppingAvailable,
      true,
    )
    assert.equal((await liveKeyApp.inject('/api/payments/config')).json().shoppingAvailable, false)

    await fallbackApp.ready()
    const openSession = await fallbackApp.inject({ method: 'GET', url: '/api/payments/config' })
    const cookie = cookieHeader(openSession)
    const createdRes = await fallbackApp.inject({
      method: 'POST',
      url: '/api/payments/checkout',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { mode: 'sample' },
    })
    assert.equal(createdRes.statusCode, 201)
    const created = createdRes.json()
    const sessionId = createdSessions.at(-1).params.metadata.sessionId
    const webhookRes = await signAndSendWebhook(
      fallbackApp,
      makeCompletedEvent({ ...created, sessionId }),
    )
    assert.equal(webhookRes.statusCode, 200)
    assert.equal(webhookRes.json().status, 'paid')
    assert.equal(webhookRes.json().applied, null)
    assert.equal(webhookRes.json().reason, 'wallet_handler_unavailable')
    console.log('PASS payments · graceful 503 without Stripe key · safe fallback before TH05')
  } finally {
    await unconfiguredApp.close()
    await fallbackApp.close()
    await sandboxCliApp.close()
    await liveKeyApp.close()
    restoreEnv('DATABASE_URL', prevDatabaseUrl)
  }
})
