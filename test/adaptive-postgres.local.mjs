import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { runMigrations } from '../migrations/migrate.mjs'
import { registerAdaptiveReview } from '../dist/backend/modules/agent/adaptive/review-queue.js'
import { registerTaskMemoryReview } from '../dist/backend/modules/agent/adaptive/task-memory-queue.js'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { registerPersonalProfile } from '../dist/backend/modules/appointments/profile.mjs'
import { registerNotifications } from '../dist/backend/modules/notifications/routes.mjs'
import { registerOps } from '../dist/backend/modules/ops/routes.js'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { accountPolicyVersion } from '../dist/backend/platform/auth/privacy.js'
import { createAuth } from '../dist/backend/platform/auth/routes.js'
import { adaptivePreferencesPath } from '../dist/backend/modules/agent/adaptive/ops-trace.js'

const database = process.env.ADAPTIVE_TEST_DATABASE_URL

test(
  'confirmed Shopping choices are reviewed in pg-boss and recalled only for their verified account',
  { skip: !database },
  async () => {
    process.env.DATABASE_URL = database
    process.env.PAPA_STOCK_DEMO = '1'
    process.env.HOST = '127.0.0.1'
    await runMigrations({ connectionString: database, logger() {} })

    const fetchOriginal = globalThis.fetch
    globalThis.fetch = async (input) => {
      const url = new URL(input)
      assert.equal(url.hostname, 'abby.vn')
      assert.equal(url.pathname, '/wp-json/wc/store/v1/products')
      return Response.json(
        url.searchParams
          .get('include')
          .split(',')
          .map((id) => ({
            id: Number(id),
            sku: 'B' + id,
            name: 'Hàng thử ' + id,
            permalink: 'https://abby.vn/s/test',
            prices: { price: '50000', currency_minor_unit: 0 },
            is_in_stock: true,
          })),
      )
    }
    const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }
    const tool = (toolName, input) => ({
      content: [
        { type: 'tool-call', toolName, toolCallId: randomUUID(), input: JSON.stringify(input) },
      ],
      finishReason: { unified: 'tool-calls' },
      usage,
    })
    const model = new MockLanguageModelV3({
      doGenerate: async ({ prompt }) => {
        const call = prompt.findLast((message) => message.role === 'tool')?.content[0]
        if (!call) {
          const { observations } = JSON.parse(
            prompt.findLast((message) => message.role === 'user').content[0].text,
          )
          return tool('memory', { evidenceIds: observations.map((item) => item.id) })
        }
        if (call.toolName === 'memory')
          return tool('skill_manage', { action: 'read', id: 'shopping' })
        if (call.output?.value?.version === 0)
          return tool('skill_manage', {
            action: 'write',
            id: 'shopping',
            expectedVersion: 0,
            instructions: 'Hỏi chi nhánh khi khách chưa chọn.',
          })
        return {
          content: [{ type: 'text', text: 'Đã xem.' }],
          finishReason: { unified: 'stop' },
          usage,
        }
      },
    })
    const app = Fastify()
    const auth = createAuth({ enabled: true, origin: 'http://localhost' })
    auth.register(app, () => services.pool)
    const guest = auth.owner
    const services = registerNotifications(app, guest, auth.session)
    registerOps(app, guest, services)
    const { lifecycle, repository } = registerAdaptiveReview(
      app,
      services.pool,
      services.boss,
      model,
      true,
    )
    registerPersonalProfile(app, guest, services.pool, repository.shoppingPreference)
    let latestContext
    let latestRecipe
    registerHomeChat(app, guest, services.pool, null, {
      adaptive: lifecycle,
      homeDecision: ({ message }) => (message.includes('Abby') ? 'shopping' : 'general'),
    })
    registerShopping(app, guest, {}, services, {
      adaptive: repository,
      chat: {
        async run(message, context) {
          latestContext = context.adaptive
          latestRecipe = context.currentRecipe
          return {
            reply: 'Đã xem giỏ Abby.',
            recipe: { name: message },
            toolRounds: 1,
            products: [{ id: 88, name: 'Brownie', sku: 'B888' }],
          }
        },
      },
    })
    const post = (url, payload, headers) =>
      app.inject({
        method: 'POST',
        url,
        payload,
        headers: { origin: 'http://localhost', ...headers },
      })
    const cookie = (response) => ({ cookie: response.headers['set-cookie'].split(';')[0] })
    async function registerUser(username) {
      const res = await post('/api/auth/register', { username, password: 'test-password-15' })
      assert.equal(res.statusCode, 201, res.body)
      const headers = cookie(res)
      const policy = await post(
        '/api/auth/policy',
        { version: accountPolicyVersion, terms: true, privacy: true },
        headers,
      )
      assert.equal(policy.statusCode, 204, policy.body)
      const memory = await post('/api/auth/memory', { enabled: true }, headers)
      assert.equal(memory.statusCode, 204, memory.body)
      return { headers, owner: res.json().account.id }
    }
    async function loginUser(username) {
      const res = await post('/api/auth/login', { username, password: 'test-password-15' })
      assert.equal(res.statusCode, 200, res.body)
      return { headers: cookie(res), owner: res.json().account.id }
    }

    try {
      await services.pool.query('DELETE FROM app_auth_attempts')
      const username = 'adaptive_' + randomUUID().slice(0, 8)
      const { headers, owner } = await registerUser(username)
      const secondDevice = (await loginUser(username)).headers
      const stranger = (await registerUser('stranger_' + randomUUID().slice(0, 8))).headers
      const initial = await post(
        '/api/shopping',
        {
          message: 'Làm 2 mẻ brownie',
          revision: 0,
          mode: 'form',
          requestId: randomUUID(),
        },
        headers,
      )
      assert.equal(initial.statusCode, 200, initial.body)
      const first = await post(
        '/api/shopping/branch',
        { revision: initial.json().revision, branch: 'Thủ Đức' },
        headers,
      )
      assert.equal(first.statusCode, 200, first.body)
      const retry = await post(
        '/api/shopping/branch',
        { revision: initial.json().revision, branch: 'Thủ Đức' },
        headers,
      )
      assert.equal(retry.statusCode, 409)
      const choice = await post(
        '/api/shopping/branch',
        { revision: first.json().revision, branch: 'Thủ Đức' },
        headers,
      )
      assert.equal(choice.statusCode, 200, choice.body)
      const reset = await post('/api/shopping/reset', { revision: choice.json().revision }, headers)
      assert.equal(reset.statusCode, 200, reset.body)
      const payload = {
        id: randomUUID(),
        message: 'Kiểm tra giỏ Abby',
        conversationId: randomUUID(),
      }
      const firstTurn = await post('/api/chat', payload, headers)
      assert.equal(firstTurn.statusCode, 200, firstTurn.body)
      assert.deepEqual((await post('/api/chat', payload, headers)).json(), firstTurn.json())

      let learned
      for (let attempt = 0; attempt < 50; attempt++) {
        learned = await repository.shoppingContext(owner)
        if (learned.preferredBranch && learned.privateSkill) break
        await delay(200)
      }
      assert.equal(learned.preferredBranch, 'Thủ Đức')
      assert.equal(learned.privateSkill, 'Hỏi chi nhánh khi khách chưa chọn.')
      const learnedEndpoint = '/api/appointments/learned-preferences'
      assert.deepEqual((await app.inject({ url: learnedEndpoint, headers: secondDevice })).json(), {
        available: true,
        shoppingBranch: 'Thủ Đức',
      })
      assert.deepEqual((await app.inject({ url: learnedEndpoint, headers: stranger })).json(), {
        available: true,
        shoppingBranch: null,
      })
      assert.equal((await app.inject({ url: learnedEndpoint })).statusCode, 401)
      const summaryEndpoint = learnedEndpoint + '?include=summary'
      const summary = await app.inject({ url: summaryEndpoint, headers: secondDevice })
      assert.equal(summary.headers['cache-control'], 'no-store')
      assert.deepEqual(summary.json(), {
        available: true,
        shoppingBranch: 'Thủ Đức',
        summary: {
          confirmedChoices: 2,
          preferenceVersion: 1,
          shoppingSkillVersion: 1,
        },
      })
      assert.deepEqual((await app.inject({ url: summaryEndpoint, headers: stranger })).json(), {
        available: true,
        shoppingBranch: null,
        summary: { confirmedChoices: 0, preferenceVersion: null, shoppingSkillVersion: null },
      })
      assert.equal((await app.inject({ url: summaryEndpoint })).statusCode, 401)
      assert.equal((await repository.readPreference(owner)).evidenceIds.length, 2)
      const {
        rows: [review],
      } = await services.pool.query(
        `SELECT count(*)::int AS count FROM app_background_runs
      WHERE owner_id = $1 AND resource_id = $2 AND kind = 'adaptive-review'`,
        [owner, payload.conversationId],
      )
      assert.equal(review.count, 1)

      let opsRun
      for (let attempt = 0; attempt < 50; attempt++) {
        const opsRes = await app.inject({ url: '/api/ops/jobs', headers: secondDevice })
        assert.equal(opsRes.statusCode, 200)
        opsRun = opsRes
          .json()
          .jobs.find(
            (job) => job.kind === 'adaptive-review' && job.resourceId === payload.conversationId,
          )
        if (opsRun?.state === 'completed') break
        await delay(100)
      }
      assert.equal(opsRun.state, 'completed')
      assert.equal(opsRun.delivery, 'silent')
      assert.equal(opsRun.preferencesPath, adaptivePreferencesPath)
      assert.equal(opsRun.adaptive.flow, 'shopping')
      assert.equal(opsRun.adaptive.activity, 'review')
      assert.equal(opsRun.adaptive.outcome, 'updated')
      assert.equal(opsRun.adaptive.title, 'Shopping · Đã cập nhật sở thích')
      const opsBodyLower = (
        await app.inject({ url: '/api/ops/jobs', headers: secondDevice })
      ).body.toLowerCase()
      assert.equal(opsBodyLower.includes('thủ đức'), false)
      assert.equal(opsBodyLower.includes('kiểm tra giỏ abby'), false)
      assert.ok(
        (await app.inject({ url: '/api/ops/jobs', headers: stranger }))
          .json()
          .jobs.every((job) => job.resourceId !== payload.conversationId),
      )

      const secondId = randomUUID()
      const secondTurn = await post(
        '/api/chat',
        { ...payload, conversationId: secondId, message: 'Tìm set brownie ở Abby' },
        secondDevice,
      )
      assert.equal(secondTurn.statusCode, 200, secondTurn.body)
      assert.equal(latestContext.preferredBranch, 'Thủ Đức')
      assert.equal(latestRecipe, null)
      assert.deepEqual(
        (await app.inject({ url: '/api/chat?conversationId=' + secondId, headers })).json().turns,
        [secondTurn.json()],
      )
      const firstHistory = (
        await app.inject({ url: '/api/chat?conversationId=' + payload.conversationId, headers })
      ).json()
      assert.deepEqual(firstHistory.turns, [firstTurn.json()])
      assert.deepEqual(
        new Set(firstHistory.conversations.map((row) => row.id)),
        new Set([payload.conversationId, secondId]),
      )

      assert.deepEqual(
        (
          await app.inject({ url: '/api/chat?conversationId=' + secondId, headers: stranger })
        ).json().conversations,
        [],
      )
      const currentShop = (await app.inject({ url: '/api/shopping', headers })).json()
      const formTurn = await post(
        '/api/shopping',
        {
          message: 'Làm 2 mẻ brownie',
          revision: currentShop.revision,
          mode: 'form',
          requestId: randomUUID(),
        },
        headers,
      )
      assert.equal(formTurn.statusCode, 200, formTurn.body)
      const explicitBranch = await post(
        '/api/shopping/branch',
        { revision: formTurn.json().revision, branch: 'Văn Quán' },
        headers,
      )
      assert.equal(explicitBranch.statusCode, 200, explicitBranch.body)
      const explicit = await post(
        '/api/chat',
        { ...payload, id: randomUUID(), message: 'Tìm Abby ở Văn Quán' },
        headers,
      )
      assert.equal(explicit.statusCode, 200)
      assert.equal(latestContext.preferredBranch, undefined)
      assert.equal(latestRecipe.name, payload.message)
      assert.equal(
        (await post('/api/chat', { ...payload, id: randomUUID() }, stranger)).statusCode,
        200,
      )
      assert.deepEqual(latestContext, { preferredBranch: undefined, privateSkill: undefined })
      assert.equal(
        (
          await repository.skills.write({
            ownerId: owner,
            id: 'shopping',
            expectedVersion: 0,
            turnId: randomUUID(),
            instructions: 'Thay đổi cũ',
          })
        ).saved,
        false,
      )
      assert.equal(
        (
          await repository.skills.write({
            ownerId: owner,
            id: 'shopping',
            expectedVersion: 1,
            turnId: randomUUID(),
            instructions: 'Điều chỉnh lần hai',
          })
        ).saved,
        true,
      )
      assert.equal(
        (await repository.restoreSkill(owner, 'shopping', 1, 2, randomUUID())).saved,
        true,
      )
      assert.deepEqual(await repository.skills.read(owner, 'shopping'), {
        version: 3,
        instructions: learned.privateSkill,
      })
    } finally {
      await app.close()
      globalThis.fetch = fetchOriginal
    }
  },
)

test(
  'Adaptive Ops traces distinguish updated, no-change, and failed across Shopping review and Task Memory with strict privacy',
  { skip: !database },
  async () => {
    process.env.DATABASE_URL = database
    process.env.HOST = '127.0.0.1'
    await runMigrations({ connectionString: database, logger() {} })

    const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }
    const noOpReviewModel = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: 'text', text: 'Không cần thay đổi.' }],
        finishReason: { unified: 'stop' },
        usage,
      }),
    })

    let taskMode = 'learn'
    const taskMemoryModel = new MockLanguageModelV3({
      doGenerate: async () => {
        if (taskMode === 'fail') throw new Error('Task memory model error')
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

    const app = Fastify()
    const auth = createAuth({ enabled: true, origin: 'http://localhost' })
    auth.register(app, () => services.pool)
    const guest = auth.owner
    const services = registerNotifications(app, guest, auth.session)
    registerOps(app, guest, services)
    const { lifecycle } = registerAdaptiveReview(
      app,
      services.pool,
      services.boss,
      noOpReviewModel,
      true,
      { retryLimit: 0 },
    )
    const taskMemory = registerTaskMemoryReview(
      app,
      services.pool,
      services.boss,
      taskMemoryModel,
      { retryLimit: 0 },
    )
    registerHomeChat(app, guest, services.pool, null, {
      adaptive: lifecycle,
      taskMemory,
      homeDecision: ({ message }) => (message.includes('Abby') ? 'shopping' : 'general'),
    })
    registerShopping(app, guest, {}, services, {
      adaptive: taskMemory.repository,
      chat: {
        async run(message) {
          return {
            reply: 'Đã xem giỏ Abby.',
            recipe: { name: message },
            toolRounds: 1,
            products: [{ id: 99, name: 'Cookie', sku: 'B999' }],
          }
        },
      },
    })

    const post = (url, payload, headers) =>
      app.inject({
        method: 'POST',
        url,
        payload,
        headers: { origin: 'http://localhost', ...headers },
      })
    const cookie = (response) => ({ cookie: response.headers['set-cookie'].split(';')[0] })
    async function registerUser(username) {
      const res = await post('/api/auth/register', { username, password: 'test-password-15' })
      assert.equal(res.statusCode, 201, res.body)
      const headers = cookie(res)
      const policy = await post(
        '/api/auth/policy',
        { version: accountPolicyVersion, terms: true, privacy: true },
        headers,
      )
      assert.equal(policy.statusCode, 204, policy.body)
      const memory = await post('/api/auth/memory', { enabled: true }, headers)
      assert.equal(memory.statusCode, 204, memory.body)
      return { headers, owner: res.json().account.id }
    }
    async function waitForRun(headers, resourceId, predicate) {
      for (let attempt = 0; attempt < 60; attempt++) {
        const res = await app.inject({ url: '/api/ops/jobs', headers })
        assert.equal(res.statusCode, 200)
        const match = res
          .json()
          .jobs.find((job) => job.kind === 'adaptive-review' && job.resourceId === resourceId)
        if (match && predicate(match)) return match
        await delay(100)
      }
      assert.fail('Adaptive run did not reach expected state for ' + resourceId)
    }

    try {
      await app.ready()
      await services.pool.query('DELETE FROM app_auth_attempts')
      const ownerA = await registerUser('adaptive_trace_a_' + randomUUID().slice(0, 8))
      const ownerB = await registerUser('adaptive_trace_b_' + randomUUID().slice(0, 8))

      // 1. Shopping reviewer completes with no writes -> no-change
      const reviewConv = randomUUID()
      const reviewTurn = await post(
        '/api/chat',
        {
          id: randomUUID(),
          conversationId: reviewConv,
          message: 'Kiểm tra giỏ Abby',
        },
        ownerA.headers,
      )
      assert.equal(reviewTurn.statusCode, 200, reviewTurn.body)
      const reviewNoChange = await waitForRun(
        ownerA.headers,
        reviewConv,
        (job) => job.state === 'completed',
      )
      assert.equal(reviewNoChange.adaptive.flow, 'shopping')
      assert.equal(reviewNoChange.adaptive.activity, 'review')
      assert.equal(reviewNoChange.adaptive.outcome, 'no-change')
      assert.equal(reviewNoChange.adaptive.title, 'Shopping · Đã xem, chưa có gì mới')

      // 2. Task Memory saves new preference ("mình dị ứng đậu phộng") -> Shopping · Đã cập nhật sở thích
      const learnConv = randomUUID()
      const learnTurn = await post(
        '/api/chat',
        {
          id: randomUUID(),
          conversationId: learnConv,
          message: 'Mình dị ứng đậu phộng nên tránh lạc, ngân sách ví 500000đ',
        },
        ownerA.headers,
      )
      assert.equal(learnTurn.statusCode, 200, learnTurn.body)
      const learnedRun = await waitForRun(
        ownerA.headers,
        learnConv,
        (job) => job.state === 'completed',
      )
      assert.equal(learnedRun.adaptive.flow, 'shopping')
      assert.equal(learnedRun.adaptive.activity, 'memory')
      assert.equal(learnedRun.adaptive.outcome, 'updated')
      assert.equal(learnedRun.adaptive.title, 'Shopping · Đã cập nhật sở thích')
      assert.equal(learnedRun.preferencesPath, adaptivePreferencesPath)

      // 3. Task Memory receives exact duplicate preference -> saved: false -> no-change
      const dupConv = randomUUID()
      const dupTurn = await post(
        '/api/chat',
        {
          id: randomUUID(),
          conversationId: dupConv,
          message: 'Nhắc lại là mình dị ứng đậu phộng nha',
        },
        ownerA.headers,
      )
      assert.equal(dupTurn.statusCode, 200, dupTurn.body)
      const dupRun = await waitForRun(ownerA.headers, dupConv, (job) => job.state === 'completed')
      assert.equal(dupRun.adaptive.flow, 'shopping')
      assert.equal(dupRun.adaptive.outcome, 'no-change')
      assert.equal(dupRun.adaptive.title, 'Shopping · Đã xem, chưa có gì mới')

      // 4. Task Memory fails -> failed
      taskMode = 'fail'
      const failConv = randomUUID()
      const failTurn = await post(
        '/api/chat',
        {
          id: randomUUID(),
          conversationId: failConv,
          message: 'Mình dị ứng đậu phộng và không ăn bơ đậu phộng',
        },
        ownerA.headers,
      )
      assert.equal(failTurn.statusCode, 200, failTurn.body)
      const failedRun = await waitForRun(ownerA.headers, failConv, (job) => job.state === 'failed')
      assert.equal(failedRun.delivery, 'none')
      assert.equal(failedRun.adaptive.flow, 'shopping')
      assert.equal(failedRun.adaptive.outcome, 'failed')
      assert.equal(failedRun.adaptive.title, 'Shopping · Chạy lỗi')

      // 5. Cross-owner isolation
      const ownerBOps = await app.inject({ url: '/api/ops/jobs', headers: ownerB.headers })
      assert.equal(ownerBOps.statusCode, 200)
      assert.equal(ownerBOps.json().jobs.length, 0)

      // 6. Strict zero-leak check across Ops JSON and app_background_runs rows
      const ownerAOpsBody = (
        await app.inject({ url: '/api/ops/jobs', headers: ownerA.headers })
      ).body.toLowerCase()
      const { rows } = await services.pool.query(
        'SELECT * FROM app_background_runs WHERE owner_id = $1',
        [ownerA.owner],
      )
      const dbSerialized = JSON.stringify(rows).toLowerCase()
      for (const forbidden of [
        'đậu phộng',
        'dau phong',
        'dị ứng',
        'di ung',
        '500000',
        'bơ đậu phộng',
      ]) {
        assert.equal(ownerAOpsBody.includes(forbidden), false, `Ops API leaked "${forbidden}"`)
        assert.equal(
          dbSerialized.includes(forbidden),
          false,
          `app_background_runs leaked "${forbidden}"`,
        )
      }
    } finally {
      await app.close()
    }
  },
)
