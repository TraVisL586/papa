import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import pg from 'pg'
import { PgBoss } from 'pg-boss'
import webPush from 'web-push'
import { MockLanguageModelV3 } from 'ai/test'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { accountPolicyVersion } from '../dist/backend/platform/auth/privacy.js'
import {
  backgroundRunFailures,
  recordRun,
  updateRun,
} from '../dist/backend/platform/jobs/repository.js'
import {
  adaptivePreferencesPath,
  adaptiveRunKey,
  encodeAdaptiveReason,
} from '../dist/backend/modules/agent/adaptive/ops-trace.js'

const database = process.env.AUTH_OPS_TEST_DATABASE_URL
const origin = 'https://papa.example'
const policy = { version: accountPolicyVersion, terms: true, privacy: true }
const subscription = (suffix) => ({
  endpoint: 'https://fcm.googleapis.com/fcm/send/' + suffix,
  keys: { p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) },
})

async function until(read, predicate, attempts = 65) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read()
    if (predicate(value)) return value
    await delay(200)
  }
  assert.fail('Worker did not reach the expected state')
}

test(
  'email sessions share account data and durable Ops only within the verified owner',
  { skip: !database },
  async (t) => {
    process.env.DATABASE_URL = database
    process.env.PAPA_STOCK_DEMO = '1'
    process.env.HOST = '127.0.0.1'
    process.env.PAPA_AI = '0'
    const vapid = webPush.generateVAPIDKeys()
    process.env.VAPID_PUBLIC_KEY = vapid.publicKey
    process.env.VAPID_PRIVATE_KEY = vapid.privateKey
    const pushed = []
    const pushAttempts = []
    t.mock.method(webPush, 'sendNotification', async (target, payload) => {
      const message = { endpoint: target.endpoint, ...JSON.parse(payload) }
      const prev = pushAttempts.filter(
        (item) => item.endpoint === message.endpoint && item.tag === message.tag,
      ).length
      pushAttempts.push(message)
      if (target.endpoint === subscription('retry').endpoint && prev === 0) {
        throw Object.assign(new Error('Temporary test failure'), { statusCode: 503 })
      }
      if (target.endpoint === subscription('expired').endpoint) {
        throw Object.assign(new Error('Expired test subscription'), { statusCode: 410 })
      }
      if (target.endpoint === subscription('rejected').endpoint) {
        throw Object.assign(new Error('Rejected test subscription'), { statusCode: 403 })
      }
      pushed.push(message)
    })
    t.mock.method(globalThis, 'fetch', async (input) => {
      const url = new URL(input)
      assert.equal(url.hostname, 'abby.vn')
      assert.equal(url.pathname, '/wp-json/wc/store/v1/products')
      return Response.json(
        (url.searchParams.get('include') ?? '561181').split(',').map((id) => ({
          id: Number(id),
          sku: id === '561181' ? 'B12191' : 'B' + id,
          name: 'Set brownie mini',
          permalink: 'https://abby.vn/s/fixture',
          prices: { price: '50000', currency_code: 'VND', currency_minor_unit: 0 },
          is_in_stock: true,
        })),
      )
    })
    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    const start = () =>
      buildApp({ homeDecision: () => 'personal', auth: { enabled: true, origin } })
    let app = start()
    t.after(async () => {
      await app.close()
      await pool.end()
    })
    const request = (url, payload, headers = {}) =>
      app.inject(
        payload === undefined
          ? { url, headers }
          : { method: 'POST', url, payload, headers: { origin, ...headers } },
      )
    const sessionHeaders = (response) => ({ cookie: response.headers['set-cookie'].split(';')[0] })
    const register = (username, password, returnTo) =>
      request('/api/auth/register', { username, password, returnTo }, { origin })
    const login = (username, password, returnTo) =>
      request('/api/auth/login', { username, password, returnTo }, { origin })

    const primary = 'user_' + randomUUID().slice(0, 8)
    const secret = 'longer-ops-pass-1234'
    assert.equal((await request('/api/chat')).statusCode, 401)
    assert.equal((await request('/api/ops/jobs')).statusCode, 401)
    assert.equal((await request('/api/health')).statusCode, 200)
    assert.equal(
      (
        await request(
          '/api/auth/register',
          { username: primary, password: secret },
          { origin: 'https://different.example' },
        )
      ).statusCode,
      403,
    )
    assert.equal((await register('ab', secret)).statusCode, 400)
    assert.equal((await register(primary, '123')).statusCode, 400)
    assert.equal((await request('/dang-nhap', undefined, { accept: 'text/html' })).statusCode, 200)

    const signedIn = await register(primary.toUpperCase(), secret, '/hoat-dong-nen')
    assert.equal(signedIn.statusCode, 201)
    assert.equal(signedIn.json().account.username, primary)
    assert.equal(signedIn.json().returnTo, '/hoat-dong-nen')
    assert.match(
      signedIn.headers['set-cookie'],
      /__Host-papa-session=.*HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+; Secure/,
    )
    assert.equal((await register(primary, 'other-long-password')).statusCode, 409)
    assert.equal((await login(primary, 'wrong-pass')).statusCode, 401)
    assert.equal((await login('unknown_user', secret)).statusCode, 401)

    const first = sessionHeaders(signedIn)
    const signedInAgain = await login(primary, secret, '//different.example')
    assert.equal(signedInAgain.statusCode, 200)
    const second = sessionHeaders(signedInAgain)
    assert.notEqual(first.cookie, second.cookie)
    assert.deepEqual(signedInAgain.json(), { account: signedIn.json().account, returnTo: '/' })
    const strangerRes = await register('stranger_' + randomUUID().slice(0, 8), secret)
    assert.equal(strangerRes.statusCode, 201)
    const stranger = sessionHeaders(strangerRes)
    assert.equal((await request('/api/auth/policy', policy, first)).statusCode, 204)
    assert.equal((await request('/api/auth/policy', policy, stranger)).statusCode, 204)

    const profile = { name: 'Long thử nghiệm', phone: '' }
    assert.equal((await request('/api/appointments/profile', profile, first)).statusCode, 200)
    assert.deepEqual(
      (await request('/api/appointments/profile', undefined, second)).json().profile,
      profile,
    )
    assert.equal(
      (await request('/api/appointments/profile', undefined, stranger)).json().profile.name,
      '',
    )
    const calendar = (
      await request('/api/appointments/calendar?source=sample', undefined, first)
    ).json()
    const caseId = calendar.events
      .find((event) => event.status === 'in-person')
      .casePath.split('/')
      .at(-1)
    const caseUrl = '/api/appointments/cases/' + caseId
    assert.equal((await request(caseUrl, undefined, stranger)).statusCode, 404)
    assert.equal((await request(caseUrl, undefined, second)).statusCode, 200)
    const conversationId = randomUUID()
    const send = (message, focusId) =>
      request('/api/chat', { id: randomUUID(), conversationId, message, focusId }, second)
    const travel = (await send('Họp lúc mấy giờ?', caseId)).json().response
    assert.equal(travel.route, 'personal')
    assert.deepEqual(
      travel.actions.filter((item) => item.kind === 'appointment').map((item) => item.id),
      [caseId],
    )
    assert.equal(travel.widgets?.[0]?.type, 'personal.event_detail')
    const overview = (await send('Hôm nay mình có lịch gì?')).json().response
    assert.equal(overview.route, 'personal')
    assert.equal(overview.widgets?.[0]?.type, 'personal.schedule_overview')
    const meeting = (await send('Buổi họp nhóm cần chuẩn bị gì và link họp ở đâu?')).json().response
    assert.equal(meeting.route, 'personal')
    assert.ok(meeting.actions.some((item) => item.facts?.some((fact) => fact.label === 'Ghi chú')))
    assert.ok(
      (await request('/api/chat?conversationId=' + conversationId, undefined, first)).json().turns
        .length,
    )
    assert.equal(
      (await request('/api/chat?conversationId=' + conversationId, undefined, stranger)).json()
        .turns.length,
      0,
    )

    assert.equal(
      (await request('/api/inbox/subscriptions', subscription('first'), first)).statusCode,
      204,
    )
    assert.equal(
      (await request('/api/inbox/subscriptions', subscription('second'), second)).statusCode,
      204,
    )
    for (const suffix of ['retry', 'expired', 'rejected']) {
      assert.equal(
        (await request('/api/inbox/subscriptions', subscription(suffix), second)).statusCode,
        204,
      )
    }
    assert.equal((await request('/api/auth/logout', {}, first)).statusCode, 204)
    assert.equal((await request('/api/chat', undefined, first)).statusCode, 401)
    assert.equal((await request('/api/chat', undefined, second)).statusCode, 200)

    const stock = (quantity) =>
      request('/api/shopping/test-stock', [{ branch: 'Thủ Đức', id: 561181, quantity }], second)
    assert.equal((await stock(3)).statusCode, 204)
    const cart = await request(
      '/api/shopping',
      {
        message: '2 mẻ brownie mini, nhà có trứng, ghé Thủ Đức',
        mode: 'form',
        revision: 0,
        requestId: randomUUID(),
      },
      second,
    )
    assert.equal(cart.statusCode, 200)
    const watch = await request('/api/shopping/watch', { revision: cart.json().revision }, second)
    assert.equal(watch.statusCode, 200, watch.body)
    const watchId = watch.json().id
    const runs = async () => {
      const result = await request('/api/ops/jobs', undefined, second)
      assert.equal(result.statusCode, 200)
      return result.json().jobs.filter((job) => job.resourceId === watchId)
    }
    assert.ok((await runs()).some((job) => job.state === 'queued' && job.watchActive))
    await app.close()
    app = start()
    await app.ready()
    assert.equal((await stock(3)).statusCode, 204)
    await until(runs, (jobs) =>
      jobs.some((job) => job.state === 'completed' && job.delivery === 'silent' && job.watchActive),
    )
    assert.equal((await stock(1)).statusCode, 204)
    const notified = await until(runs, (jobs) => jobs.some((job) => job.delivery === 'notified'))
    const notice = notified.find((job) => job.delivery === 'notified')
    assert.equal(notice.noticePath, '/hop-thu?tin=' + notice.noticeId)
    const inbox = await request('/api/inbox?tin=' + notice.noticeId, undefined, second)
    assert.equal(inbox.json().items[0].id, notice.noticeId)
    assert.equal(inbox.json().items[0].path, '/gio-theo-doi/' + watchId)
    assert.equal(
      (await request('/api/inbox?tin=' + notice.noticeId, undefined, stranger)).json().items.length,
      0,
    )
    assert.equal((await request('/api/ops/jobs', undefined, stranger)).json().jobs.length, 0)
    await until(
      () => pushed,
      (rows) => rows.some((row) => row.tag === notice.noticeId),
    )
    assert.deepEqual(
      pushed.filter((row) => row.tag === notice.noticeId).map((row) => row.endpoint),
      [subscription('second').endpoint],
    )
    await until(
      () => pushed,
      (rows) =>
        rows.some(
          (row) => row.tag === notice.noticeId && row.endpoint === subscription('retry').endpoint,
        ),
      130,
    )
    const deliveryAttempts = (suffix) =>
      pushAttempts.filter(
        (row) => row.tag === notice.noticeId && row.endpoint === subscription(suffix).endpoint,
      ).length
    assert.equal(deliveryAttempts('first'), 0)
    assert.equal(deliveryAttempts('second'), 1)
    assert.equal(deliveryAttempts('retry'), 2)
    assert.equal(deliveryAttempts('expired'), 1)
    assert.equal(deliveryAttempts('rejected'), 1)
    const { rows } = await pool.query('SELECT 1 FROM push_subscriptions WHERE endpoint = $1', [
      subscription('expired').endpoint,
    ])
    assert.equal(rows.length, 0)
    assert.equal(
      (await request('/api/shopping/watches/' + watchId + '/stop', {}, second)).statusCode,
      204,
    )
    assert.ok((await runs()).every((job) => !job.watchActive))
    assert.equal(
      (await request('/api/inbox', undefined, second))
        .json()
        .items.filter((item) => item.path === '/gio-theo-doi/' + watchId).length,
      1,
    )

    const fixtureBoss = new PgBoss({ connectionString: database, createSchema: false })
    await fixtureBoss.start()
    t.after(() => fixtureBoss.stop())
    const fixtureQueue = 'auth-ops-terminal-test'
    await fixtureBoss.createQueue(fixtureQueue)
    const resourceId = randomUUID()
    const failedJob = await fixtureBoss.send(
      fixtureQueue,
      {},
      {
        retryLimit: 1,
        retryDelay: 1,
        deadLetter: backgroundRunFailures,
      },
    )
    assert.ok(failedJob)
    const ownerId = signedIn.json().account.id
    await recordRun(pool, {
      ownerId,
      kind: 'adaptive-review',
      key: failedJob,
      resourceId,
      scheduledAt: new Date(),
      queue: fixtureQueue,
      jobId: failedJob,
    })
    let failedAttempts = 0
    await fixtureBoss.work(fixtureQueue, { pollingIntervalSeconds: 1 }, async () => {
      failedAttempts += 1
      throw new Error('Terminal worker test failure')
    })
    const storedState = async () =>
      (
        await pool.query('SELECT state FROM app_background_runs WHERE queue_job_id = $1', [
          failedJob,
        ])
      ).rows[0]?.state
    await until(storedState, (state) => state === 'failed')
    assert.equal(failedAttempts, 2)
    await fixtureBoss.deleteJob(fixtureQueue, failedJob)
    assert.equal(await fixtureBoss.getJobById(fixtureQueue, failedJob), null)
    const durableFailure = (await request('/api/ops/jobs', undefined, second))
      .json()
      .jobs.find((job) => job.resourceId === resourceId)
    assert.equal(durableFailure.state, 'failed')
    assert.equal(durableFailure.reason, 'worker-failed')
    assert.equal(durableFailure.delivery, 'none')
    assert.equal(durableFailure.preferencesPath, adaptivePreferencesPath)
    assert.equal(durableFailure.adaptive?.outcome, 'failed')
    assert.ok(
      (await request('/api/ops/jobs', undefined, stranger))
        .json()
        .jobs.every((job) => job.resourceId !== resourceId),
    )

    const updatedResId = randomUUID()
    const updatedKey = adaptiveRunKey('shopping', 'memory', randomUUID())
    await recordRun(pool, {
      ownerId,
      kind: 'adaptive-review',
      key: updatedKey,
      resourceId: updatedResId,
      scheduledAt: new Date(),
    })
    await updateRun(
      pool,
      { ownerId, kind: 'adaptive-review', key: updatedKey },
      {
        state: 'completed',
        reason: encodeAdaptiveReason('learned', ['shopping']),
      },
    )
    const noChangeResId = randomUUID()
    const noChangeKey = adaptiveRunKey('finance', 'review', randomUUID())
    await recordRun(pool, {
      ownerId,
      kind: 'adaptive-review',
      key: noChangeKey,
      resourceId: noChangeResId,
      scheduledAt: new Date(),
    })
    await updateRun(
      pool,
      { ownerId, kind: 'adaptive-review', key: noChangeKey },
      {
        state: 'completed',
        reason: encodeAdaptiveReason('no-change', ['finance']),
      },
    )
    const failedPersonalResId = randomUUID()
    const failedPersonalKey = adaptiveRunKey('personal', 'memory', randomUUID())
    await recordRun(pool, {
      ownerId,
      kind: 'adaptive-review',
      key: failedPersonalKey,
      resourceId: failedPersonalResId,
      scheduledAt: new Date(),
    })
    await updateRun(
      pool,
      { ownerId, kind: 'adaptive-review', key: failedPersonalKey },
      {
        state: 'failed',
        reason: encodeAdaptiveReason('failed', ['personal']),
      },
    )
    const workshopResId = randomUUID()
    const workshopKey = adaptiveRunKey('workshop', 'memory', randomUUID())
    await recordRun(pool, {
      ownerId,
      kind: 'adaptive-review',
      key: workshopKey,
      resourceId: workshopResId,
      scheduledAt: new Date(),
    })
    await updateRun(
      pool,
      { ownerId, kind: 'adaptive-review', key: workshopKey },
      {
        state: 'completed',
        reason: encodeAdaptiveReason('updated', ['workshop']),
      },
    )

    const opsResponse = await request('/api/ops/jobs', undefined, second)
    assert.equal(opsResponse.statusCode, 200)
    assert.equal(opsResponse.headers['cache-control'], 'no-store')
    const opsJobs = opsResponse.json().jobs
    const updatedJob = opsJobs.find((job) => job.resourceId === updatedResId)
    assert.equal(updatedJob.adaptive.flow, 'shopping')
    assert.equal(updatedJob.adaptive.outcome, 'updated')
    assert.equal(updatedJob.adaptive.title, 'Shopping · Đã cập nhật sở thích')
    assert.equal(updatedJob.preferencesPath, adaptivePreferencesPath)
    assert.equal(Object.hasOwn(updatedJob, 'runKey'), false)
    assert.equal(Object.hasOwn(updatedJob, 'queueName'), false)
    assert.equal(Object.hasOwn(updatedJob, 'queueJobId'), false)
    const financeNoChangeJob = opsJobs.find((job) => job.resourceId === noChangeResId)
    assert.equal(financeNoChangeJob.delivery, 'silent')
    assert.equal(financeNoChangeJob.adaptive.flow, 'finance')
    assert.equal(financeNoChangeJob.adaptive.outcome, 'no-change')
    assert.equal(financeNoChangeJob.adaptive.title, 'Finance · Đã xem, chưa có gì mới')
    const personalFailedJob = opsJobs.find((job) => job.resourceId === failedPersonalResId)
    assert.equal(personalFailedJob.state, 'failed')
    assert.equal(personalFailedJob.adaptive.flow, 'personal')
    assert.equal(personalFailedJob.adaptive.outcome, 'failed')
    assert.equal(personalFailedJob.adaptive.title, 'Cá nhân · Chạy lỗi')
    const workshopUpdatedJob = opsJobs.find((job) => job.resourceId === workshopResId)
    assert.equal(workshopUpdatedJob.adaptive.flow, 'workshop')
    assert.equal(workshopUpdatedJob.adaptive.outcome, 'updated')
    assert.equal(workshopUpdatedJob.adaptive.title, 'Sự kiện · Đã cập nhật sở thích')

    const strangerOps = (await request('/api/ops/jobs', undefined, stranger)).json().jobs
    for (const hiddenId of [updatedResId, noChangeResId, failedPersonalResId, workshopResId]) {
      assert.ok(strangerOps.every((job) => job.resourceId !== hiddenId))
    }
  },
)

test(
  'Adaptive task memory worker logs updated, no-change, and failed traces in Ops without leaking chat or wallet data',
  { skip: !database },
  async (t) => {
    process.env.DATABASE_URL = database
    process.env.HOST = '127.0.0.1'
    process.env.PAPA_AI = '0'
    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })

    const usage = { inputTokens: { total: 5 }, outputTokens: { total: 5 } }
    let mode = 'learn'
    const taskMemoryModel = new MockLanguageModelV3({
      doGenerate: async () => {
        if (mode === 'fail') throw new Error('Simulated adaptive extraction failure')
        if (mode === 'empty') {
          return {
            content: [{ type: 'text', text: JSON.stringify({ items: [] }) }],
            finishReason: { unified: 'stop' },
            usage,
          }
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                items: [
                  {
                    field: 'shopping.allergy_diet',
                    value: 'Dị ứng đậu phộng',
                    quote: 'mình dị ứng đậu phộng',
                  },
                ],
              }),
            },
          ],
          finishReason: { unified: 'stop' },
          usage,
        }
      },
    })

    const app = buildApp({ auth: { enabled: true, origin }, taskMemoryModel })
    t.after(async () => {
      await app.close()
      await pool.end()
    })
    await app.ready()

    const request = (url, payload, headers = {}) =>
      app.inject(
        payload === undefined
          ? { url, headers }
          : { method: 'POST', url, payload, headers: { origin, ...headers } },
      )
    const register = async (username) => {
      const res = await request(
        '/api/auth/register',
        { username, password: 'longer-ops-pass-1234' },
        { origin },
      )
      assert.equal(res.statusCode, 201, res.body)
      const headers = { cookie: res.headers['set-cookie'].split(';')[0] }
      assert.equal((await request('/api/auth/policy', policy, headers)).statusCode, 204)
      assert.equal((await request('/api/auth/memory', { enabled: true }, headers)).statusCode, 204)
      return {
        headers,
        ownerId: res.json().account.id,
      }
    }

    const ownerA = await register('adaptive_ops_a_' + randomUUID().slice(0, 8))
    const ownerB = await register('adaptive_ops_b_' + randomUUID().slice(0, 8))

    // 1. Learned / updated preference (Shopping)
    const convLearn = randomUUID()
    const learnTurn = await request(
      '/api/chat',
      {
        id: randomUUID(),
        conversationId: convLearn,
        message: 'Mình dị ứng đậu phộng nên tránh lạc giúp mình, mức chi 500000 nhé',
      },
      ownerA.headers,
    )
    assert.equal(learnTurn.statusCode, 200, learnTurn.body)
    const learnedRun = await until(
      async () =>
        (await request('/api/ops/jobs', undefined, ownerA.headers))
          .json()
          .jobs.find((job) => job.kind === 'adaptive-review' && job.resourceId === convLearn),
      (job) => job?.state === 'completed',
    )
    assert.equal(learnedRun.delivery, 'silent')
    assert.equal(learnedRun.preferencesPath, adaptivePreferencesPath)
    assert.equal(learnedRun.adaptive.flow, 'shopping')
    assert.equal(learnedRun.adaptive.outcome, 'updated')
    assert.equal(learnedRun.adaptive.title, 'Shopping · Đã cập nhật sở thích')

    // 2. Reviewed, no change (duplicate preference / empty result)
    mode = 'empty'
    const convNoChange = randomUUID()
    const noChangeTurn = await request(
      '/api/chat',
      {
        id: randomUUID(),
        conversationId: convNoChange,
        message: 'Mình dị ứng đậu phộng giống lần trước thôi',
      },
      ownerA.headers,
    )
    assert.equal(noChangeTurn.statusCode, 200, noChangeTurn.body)
    const noChangeRun = await until(
      async () =>
        (await request('/api/ops/jobs', undefined, ownerA.headers))
          .json()
          .jobs.find((job) => job.kind === 'adaptive-review' && job.resourceId === convNoChange),
      (job) => job?.state === 'completed',
    )
    assert.equal(noChangeRun.delivery, 'silent')
    assert.equal(noChangeRun.adaptive.flow, 'shopping')
    assert.equal(noChangeRun.adaptive.outcome, 'no-change')
    assert.equal(noChangeRun.adaptive.title, 'Shopping · Đã xem, chưa có gì mới')

    // 3. Failed extraction run
    mode = 'fail'
    const convFail = randomUUID()
    const failTurn = await request(
      '/api/chat',
      {
        id: randomUUID(),
        conversationId: convFail,
        message: 'Mình kiêng đường và dị ứng đậu phộng hoàn toàn',
      },
      ownerA.headers,
    )
    assert.equal(failTurn.statusCode, 200, failTurn.body)
    const failedRun = await until(
      async () =>
        (await request('/api/ops/jobs', undefined, ownerA.headers))
          .json()
          .jobs.find((job) => job.kind === 'adaptive-review' && job.resourceId === convFail),
      (job) => job?.state === 'failed',
      90,
    )
    assert.equal(failedRun.delivery, 'none')
    assert.equal(failedRun.adaptive.flow, 'shopping')
    assert.equal(failedRun.adaptive.outcome, 'failed')
    assert.equal(failedRun.adaptive.title, 'Shopping · Chạy lỗi')

    // 4. Owner B cannot see Owner A's Adaptive runs
    const ownerBOps = await request('/api/ops/jobs', undefined, ownerB.headers)
    assert.equal(ownerBOps.statusCode, 200)
    assert.equal(ownerBOps.json().jobs.length, 0)

    // 5. Privacy: zero raw chat text, extracted values, or wallet amounts in DB or Ops API
    const ownerAOpsBody = (
      await request('/api/ops/jobs', undefined, ownerA.headers)
    ).body.toLowerCase()
    const dbRows = await pool.query('SELECT * FROM app_background_runs WHERE owner_id = $1', [
      ownerA.ownerId,
    ])
    const dbSerialized = JSON.stringify(dbRows.rows).toLowerCase()
    for (const forbidden of [
      'đậu phộng',
      'dau phong',
      'dị ứng',
      'di ung',
      '500000',
      'kiêng đường',
    ]) {
      assert.equal(ownerAOpsBody.includes(forbidden), false, `Ops API leaked "${forbidden}"`)
      assert.equal(
        dbSerialized.includes(forbidden),
        false,
        `app_background_runs leaked "${forbidden}"`,
      )
    }
  },
)
