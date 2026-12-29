import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import pg from 'pg'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { runMigrations } from '../migrations/migrate.mjs'
import { registerNotifications } from '../dist/backend/modules/notifications/routes.mjs'
import { registerRepayments } from '../dist/backend/modules/repayments/routes.mjs'
import { registerFinanceAdaptiveReview } from '../dist/backend/modules/agent/adaptive/finance-review-queue.js'
import { createAdaptiveRepository } from '../dist/backend/modules/agent/memory/adaptive-repository.js'
import { financeReaders } from '../dist/backend/modules/agent/subagents/finance/wallet-context.mjs'
import { runFinanceAgent } from '../dist/backend/modules/agent/subagents/finance/finance-agent.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'

test('Finance adaptive queues decisions without starting a worker when disabled', async () => {
  const previousWorker = process.env.PAPA_WORKER
  process.env.PAPA_WORKER = '0'
  const app = Fastify()
  const calls = []
  const boss = {
    async createQueue(name) {
      calls.push(['createQueue', name])
    },
    async work(name) {
      calls.push(['work', name])
    },
    async send(name, data) {
      calls.push(['send', name, data])
    },
  }
  try {
    const enqueue = registerFinanceAdaptiveReview(app, {}, boss)
    await app.ready()
    await enqueue({}, 'owner', 'case', 1)
    assert.deepEqual(calls, [
      ['createQueue', 'papa-finance-adaptive'],
      [
        'send',
        'papa-finance-adaptive',
        { ownerId: 'owner', caseId: 'case', revision: 1, memoryGrant: 'guest' },
      ],
    ])
  } finally {
    if (previousWorker === undefined) delete process.env.PAPA_WORKER
    else process.env.PAPA_WORKER = previousWorker
    await app.close()
  }
})

test(
  'Finance adaptive learns only from committed decisions, isolates domains/owners, recalls and restores versions',
  { skip: !process.env.DATABASE_URL },
  async () => {
    const originalUrl = process.env.DATABASE_URL
    const database = 'finance_adaptive_' + randomUUID().replaceAll('-', '')
    const admin = new pg.Client({ connectionString: originalUrl })
    await admin.connect()
    await admin.query('CREATE DATABASE ' + database)
    const url = new URL(originalUrl)
    url.pathname = '/' + database
    process.env.DATABASE_URL = url.href
    process.env.PAPA_FINANCE_DEMO = '1'
    process.env.PAPA_STOCK_DEMO = '1'
    process.env.HOST = '127.0.0.1'
    const app = Fastify()
    try {
      await runMigrations({ connectionString: url.href, logger() {} })
      const guest = createGuests()
      const services = registerNotifications(app, guest)
      const repository = createAdaptiveRepository(services.pool)
      const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }
      const call = (input) => ({
        content: [
          {
            type: 'tool-call',
            toolName: 'skill_manage',
            toolCallId: randomUUID(),
            input: JSON.stringify(input),
          },
        ],
        finishReason: { unified: 'tool-calls' },
        usage,
      })
      const instructions =
        'Khi người dùng chọn nhắc sau, giải thích ngắn mốc nhắc và cách mở lại hồ sơ.'
      const model = new MockLanguageModelV3({
        doGenerate: [
          call({ action: 'read', id: 'finance' }),
          call({ action: 'write', id: 'finance', expectedVersion: 0, instructions }),
          {
            content: [{ type: 'text', text: 'Đã xem.' }],
            finishReason: { unified: 'stop' },
            usage,
          },
        ],
      })
      const onConfirmedDecision = registerFinanceAdaptiveReview(
        app,
        services.pool,
        services.boss,
        model,
      )
      registerRepayments(app, guest, services, { onConfirmedDecision })
      const first = await app.inject({
        method: 'POST',
        url: '/api/repayments/demo',
        payload: { scenario: 'group' },
      })
      assert.equal(first.statusCode, 200, first.body)
      const cookie = first.headers['set-cookie'].split(';')[0]
      const owner = cookie.split('=')[1].split('.')[0]
      const record = first.json()
      assert.deepEqual(await repository.financeContext(owner), {
        privateSkill: undefined,
        skillVersion: undefined,
      })
      assert.equal(
        (
          await repository.skills.write({
            ownerId: owner,
            id: 'finance',
            expectedVersion: 0,
            instructions,
            turnId: randomUUID(),
          })
        ).saved,
        false,
        'No financial learning without confirmed source',
      )
      const decision = await app.inject({
        method: 'POST',
        url: '/api/repayments/' + record.id + '/decision',
        headers: { cookie },
        payload: { action: 'later', revision: record.revision },
      })
      assert.equal(decision.statusCode, 200, decision.body)
      for (let n = 0; n < 50 && !(await repository.financeContext(owner)).privateSkill; n++)
        await delay(200)
      assert.deepEqual(await repository.financeContext(owner), {
        privateSkill: instructions,
        skillVersion: 1,
      })
      assert.equal(await repository.skills.read(owner, 'shopping'), null)
      const stranger = randomUUID()
      assert.equal(await repository.skills.read(stranger, 'finance'), null)
      const {
        rows: [source],
      } = await services.pool.query(
        'SELECT revision FROM finance_repayment_decisions WHERE case_id=$1',
        [record.id],
      )
      const basis = { caseId: record.id, revision: source.revision }
      assert.equal(
        (
          await repository.skills.write({
            ownerId: stranger,
            id: 'finance',
            expectedVersion: 0,
            instructions,
            turnId: randomUUID(),
            financeBasis: basis,
          })
        ).saved,
        false,
      )
      assert.equal(
        (
          await repository.skills.write({
            ownerId: owner,
            id: 'finance',
            expectedVersion: 0,
            instructions: 'Stale',
            turnId: randomUUID(),
            financeBasis: basis,
          })
        ).saved,
        false,
      )
      const results = await Promise.all(
        ['A', 'B'].map((suffix) =>
          repository.skills.write({
            ownerId: owner,
            id: 'finance',
            expectedVersion: 1,
            instructions: instructions + suffix,
            turnId: randomUUID(),
            financeBasis: basis,
          }),
        ),
      )
      assert.equal(results.filter((row) => row.saved).length, 1)
      assert.equal(
        (await repository.restoreSkill(owner, 'finance', 1, 2, randomUUID())).saved,
        true,
      )
      assert.equal((await repository.financeContext(owner)).skillVersion, 3)
      const readers = financeReaders(services.pool, owner)
      assert.equal((await readers.adaptive()).privateSkill, instructions)
      let recalled = false
      await runFinanceAgent({ goal: 'Xem ví', signal: AbortSignal.timeout(3000) }, readers, {
        model: new MockLanguageModelV3({
          doGenerate: async ({ prompt }) => {
            const data = JSON.parse(prompt.findLast((row) => row.role === 'user').content[0].text)
            assert.equal(data.supportStyle.instructions, instructions)
            recalled = true
            return {
              content: [{ type: 'text', text: 'Ví mô phỏng.' }],
              finishReason: { unified: 'stop' },
              usage,
            }
          },
        }),
      })
      assert.equal(recalled, true)
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: '/api/repayments/' + record.id + '/decision',
            headers: { cookie },
            payload: { action: 'later', revision: record.revision },
          })
        ).statusCode,
        409,
      )
    } finally {
      await app.close()
      process.env.DATABASE_URL = originalUrl
      await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)')
      await admin.end()
    }
  },
)
