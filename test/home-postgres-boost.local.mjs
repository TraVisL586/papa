import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import Fastify from 'fastify'
import pg from 'pg'
import { MockLanguageModelV3 } from 'ai/test'
import { runMigrations } from '../migrations/migrate.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { registerNotifications } from '../dist/backend/modules/notifications/routes.mjs'
import { registerTaskMemoryReview } from '../dist/backend/modules/agent/adaptive/task-memory-queue.js'
import { registerLearnedPreferences } from '../dist/backend/modules/appointments/learned-preferences.mjs'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { registerWallet } from '../dist/backend/modules/wallet/routes.mjs'
import { registerRepayments } from '../dist/backend/modules/repayments/routes.mjs'
import { loadPersonalProfile } from '../dist/backend/modules/agent/context/home-context.mjs'
import { GenerativeWidgetSchema } from '../dist/shared/generative-ui.js'

const baseUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const finish = (unified) => ({ type: 'finish', finishReason: { unified }, usage })
const streamOf = (...parts) => ({
  stream: new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  }),
})

function withDatabaseName(connectionString, databaseName) {
  const url = new URL(connectionString)
  url.pathname = '/' + databaseName
  return url.toString()
}

async function withTempDatabase(action) {
  const dbName = 'papa_home_pg_' + randomUUID().replaceAll('-', '').slice(0, 12)
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${dbName}"`)
  const dbUrl = withDatabaseName(baseUrl, dbName)
  try {
    return await action(dbUrl)
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {})
    await admin.end()
  }
}

test(
  'Real Postgres + pg-boss verification for task memory, learned-preferences, compact context & upgraded finance',
  { skip: !baseUrl },
  async () => {
    await withTempDatabase(async (dbUrl) => {
      await runMigrations({ connectionString: dbUrl, logger() {} })
      const prevDatabaseUrl = process.env.DATABASE_URL
      const prevHost = process.env.HOST
      const prevFinanceDemo = process.env.PAPA_FINANCE_DEMO
      process.env.DATABASE_URL = dbUrl
      process.env.HOST = '127.0.0.1'
      process.env.PAPA_FINANCE_DEMO = '1'

      const app = Fastify()
      const guest = createGuests()
      const services = registerNotifications(app, guest)
      assert.ok(services?.pool && services?.boss)

      const taskMemModel = new MockLanguageModelV3({
        doGenerate: async () => ({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                items: [
                  {
                    field: 'shopping.allergy_diet',
                    value: 'Dị ứng đậu phộng',
                    quote: 'dị ứng đậu phộng',
                  },
                  { field: 'personal.transport', value: 'Xe buýt', quote: 'thường đi xe buýt' },
                  { field: 'personal.origin', value: 'Quận 1', quote: 'từ Quận 1' },
                  { field: 'workshop.budget', value: 'Dưới 300k', quote: 'tầm 300k' },
                ],
              }),
            },
          ],
          finishReason: { unified: 'stop' },
          usage,
        }),
      })
      let compactCalls = 0
      const compactPayloads = []
      const compactionModel = new MockLanguageModelV3({
        doGenerate: async ({ prompt }) => {
          compactCalls++
          const payload = JSON.parse(
            prompt.findLast((m) => m.role === 'user')?.content?.[0]?.text ?? '{}',
          )
          compactPayloads.push(payload)
          const latestMsg = payload.olderTurns?.at(-1)?.user ?? ''
          return {
            content: [
              {
                type: 'text',
                text: `- Mục tiêu: trao đổi kế hoạch cuối tuần\n- Ràng buộc: ưu tiên gọn nhẹ · tới: ${latestMsg}`,
              },
            ],
            finishReason: { unified: 'stop' },
            usage,
          }
        },
      })
      const decisionSeenSummaries = []
      const taskMemory = registerTaskMemoryReview(app, services.pool, services.boss, taskMemModel)
      registerLearnedPreferences(app, guest, services.pool)
      const onWalletTx = registerRepayments(app, guest, services)
      registerWallet(app, guest, services.pool, onWalletTx)
      registerHomeChat(app, guest, services.pool, null, {
        taskMemory,
        compactionModel,
        boss: services.boss,
        homeModel: new MockLanguageModelV3({
          doStream: async () =>
            streamOf(
              { type: 'text-start', id: 'p1' },
              { type: 'text-delta', id: 'p1', delta: 'Mình đã ghi nhận chia sẻ của bạn.' },
              { type: 'text-end', id: 'p1' },
              finish('stop'),
            ),
        }),
        homeDecision: async (input) => {
          decisionSeenSummaries.push(input.conversationSummary)
          return input.message === 'Kiểm tra ví giúp mình và đối soát khoản trả giùm thế nào?'
            ? 'finance'
            : 'conversation'
        },
        financeDecision: async () => ({ intents: ['balance', 'repayment'] }),
      })

      try {
        await app.ready()

        // 1. User A shares durable task preferences -> pg-boss persists to Postgres agent_conversational_memories
        const turnA = await app.inject({
          method: 'POST',
          url: '/api/chat',
          payload: {
            id: randomUUID(),
            message:
              'Tâm sự chút nè, mình bị dị ứng đậu phộng, thường đi xe buýt từ Quận 1 và hay rảnh sáng thứ 7 tầm 300k',
          },
        })
        assert.equal(turnA.statusCode, 200, turnA.body)
        const cookieA = turnA.headers['set-cookie'].split(';')[0]
        const ownerA = cookieA.split('=')[1].split('.')[0]

        for (let i = 0; i < 40; i++) {
          const res = await services.pool.query(
            'SELECT count(*)::int AS c FROM agent_conversational_memories WHERE owner_id = $1',
            [ownerA],
          )
          if (res.rows[0].c >= 4) break
          await delay(100)
        }
        const memRows = await services.pool.query(
          'SELECT field, version, value, evidence, deleted_at FROM agent_conversational_memories WHERE owner_id = $1 ORDER BY field',
          [ownerA],
        )
        assert.equal(memRows.rowCount, 4)
        assert.ok(
          memRows.rows.every(
            (r) =>
              r.version === 1 && r.deleted_at === null && typeof r.evidence?.quote === 'string',
          ),
        )

        // 2. HTTP GET & owner isolation + soft delete
        const listA = await app.inject({
          url: '/api/appointments/learned-preferences',
          headers: { cookie: cookieA },
        })
        assert.equal(listA.statusCode, 200)
        assert.equal(listA.json().items.length, 4)

        const userB = await app.inject({ url: '/api/appointments/learned-preferences' })
        assert.equal(userB.statusCode, 200)
        assert.equal(userB.json().items.length, 0)
        const cookieB = userB.headers['set-cookie'].split(';')[0]
        await app.inject({
          method: 'DELETE',
          url: '/api/appointments/learned-preferences?field=shopping.allergy_diet',
          headers: { cookie: cookieB },
        })

        const profileBefore = await loadPersonalProfile(services.pool, ownerA)
        assert.deepEqual(profileBefore?.shoppingAllergies, ['Dị ứng đậu phộng'])
        assert.equal(profileBefore?.preferredTransport, 'Xe buýt')
        assert.equal(profileBefore?.preferredOrigin, 'Quận 1')
        assert.equal(profileBefore?.workshopMaxBudgetVnd, 300_000)

        const delRes = await app.inject({
          method: 'DELETE',
          url: '/api/appointments/learned-preferences?field=personal.transport',
          headers: { cookie: cookieA },
        })
        assert.equal(delRes.statusCode, 200)
        assert.equal(delRes.json().items.length, 3)

        const deletedRow = await services.pool.query(
          "SELECT deleted_at FROM agent_conversational_memories WHERE owner_id = $1 AND field = 'personal.transport'",
          [ownerA],
        )
        assert.ok(deletedRow.rows[0]?.deleted_at instanceof Date)
        const profileAfter = await loadPersonalProfile(services.pool, ownerA)
        assert.equal(profileAfter?.preferredTransport, undefined)

        // 3. Real Postgres wallet + repayment demo answered directly by Home finance route
        const walletInit = await app.inject({
          method: 'POST',
          url: '/api/wallet/demo',
          headers: { cookie: cookieA },
          payload: {
            revision: 0,
            balanceVnd: 800_000,
            bills: {
              electricity: {
                amountVnd: 250_000,
                dueDate: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10),
                paid: false,
              },
              water: { amountVnd: null, dueDate: null, paid: false },
            },
          },
        })
        assert.equal(walletInit.statusCode, 200, walletInit.body)
        const repayDemo = await app.inject({
          method: 'POST',
          url: '/api/repayments/demo',
          headers: { cookie: cookieA },
          payload: { scenario: 'group', elapsedHours: 4 },
        })
        assert.equal(repayDemo.statusCode, 200, repayDemo.body)

        const finChat = await app.inject({
          method: 'POST',
          url: '/api/chat',
          headers: { cookie: cookieA },
          payload: {
            id: randomUUID(),
            message: 'Kiểm tra ví giúp mình và đối soát khoản trả giùm thế nào?',
          },
        })
        assert.equal(finChat.statusCode, 200, finChat.body)
        const finRes = finChat.json().response
        assert.equal(finRes.route, 'finance')
        assert.match(finRes.answer, /600\.000 ₫/)
        assert.match(finRes.answer, /Hồ sơ mô phỏng đã ghi nhận 200\.000 ₫/)
        assert.match(finRes.answer, /Còn 200\.000 ₫/)
        assert.equal(finRes.finance?.balanceVnd, 600_000)
        assert.equal(finRes.finance?.cases?.[0]?.advance?.label, 'Ứng tiền bữa ăn nhóm')
        assert.equal(finRes.finance?.cases?.[0]?.remainingVnd, 200_000)
        const budgetBar = finRes.widgets?.find((w) => w.type === 'finance.budget_bar')
        const repayCard = finRes.widgets?.find((w) => w.type === 'finance.repayment_card')
        assert.ok(budgetBar, 'Expected finance.budget_bar widget')
        assert.ok(repayCard, 'Expected finance.repayment_card widget')
        assert.equal(GenerativeWidgetSchema.safeParse(budgetBar).success, true)
        assert.equal(GenerativeWidgetSchema.safeParse(repayCard).success, true)
        assert.ok(finRes.actions.some((a) => a.kind === 'open-finance-case'))

        // 4. Compact Context (>16 turns) in Postgres + pg-boss -> Turn 18 loads summary -> Turn 19 resetContext deletes summary
        const convId = randomUUID()
        for (let i = 1; i <= 17; i++) {
          const res = await app.inject({
            method: 'POST',
            url: '/api/chat',
            headers: { cookie: cookieA },
            payload: {
              id: randomUUID(),
              conversationId: convId,
              message: `Trao đổi đời sống lần ${i} với PAPA`,
            },
          })
          assert.equal(res.statusCode, 200)
        }
        for (let i = 0; i < 40; i++) {
          const sumRow = await services.pool.query(
            'SELECT summary, covered_count FROM agent_conversation_summaries WHERE recipient = $1 AND conversation_id = $2',
            [ownerA, convId],
          )
          if (sumRow.rowCount === 1) break
          await delay(100)
        }
        const savedSummary = await services.pool.query(
          'SELECT summary, covered_count FROM agent_conversation_summaries WHERE recipient = $1 AND conversation_id = $2',
          [ownerA, convId],
        )
        assert.equal(savedSummary.rowCount, 1)
        assert.equal(savedSummary.rows[0].covered_count, 1)
        assert.match(savedSummary.rows[0].summary, /ưu tiên gọn nhẹ/)
        assert.equal(compactCalls, 1)

        const turn18 = await app.inject({
          method: 'POST',
          url: '/api/chat',
          headers: { cookie: cookieA },
          payload: { id: randomUUID(), conversationId: convId, message: 'Hỏi tiếp lượt 18 nha' },
        })
        assert.equal(turn18.statusCode, 200)
        assert.match(decisionSeenSummaries.at(-1) ?? '', /ưu tiên gọn nhẹ/)

        const turn19 = await app.inject({
          method: 'POST',
          url: '/api/chat',
          headers: { cookie: cookieA },
          payload: {
            id: randomUUID(),
            conversationId: convId,
            message: 'Bắt đầu lại phiên mới',
            resetContext: true,
          },
        })
        assert.equal(turn19.statusCode, 200)
        const afterReset = await services.pool.query(
          'SELECT 1 FROM agent_conversation_summaries WHERE recipient = $1 AND conversation_id = $2',
          [ownerA, convId],
        )
        assert.equal(afterReset.rowCount, 0)

        // 4b. Rolling compaction past historyLimit = 64 in real Postgres (OFFSET 64) + pg-boss + 7-day retention boundary
        const waitCompactSync = async (targetConvId, expectedLastTurnId) => {
          for (let i = 0; i < 80; i++) {
            const [sumRes, jobRes] = await Promise.all([
              services.pool.query(
                'SELECT summary, covered_count, last_turn_id FROM agent_conversation_summaries WHERE recipient = $1 AND conversation_id = $2',
                [ownerA, targetConvId],
              ),
              services.pool.query(
                "SELECT count(*)::int AS pending FROM pgboss.job WHERE name = 'papa-agent-compact-context' AND state IN ('created', 'retry', 'active')",
              ),
            ])
            const row = sumRes.rows[0]
            if (row?.last_turn_id === expectedLastTurnId && jobRes.rows[0]?.pending === 0)
              return row
            await delay(100)
          }
          throw new Error(`Timed out waiting for Postgres compaction up to ${expectedLastTurnId}`)
        }

        const rollingConvId = randomUUID()
        const rollingIds = []
        for (let i = 1; i <= 64; i++) {
          const turnId = randomUUID()
          rollingIds.push(turnId)
          const res = await app.inject({
            method: 'POST',
            url: '/api/chat',
            headers: { cookie: cookieA },
            payload: { id: turnId, conversationId: rollingConvId, message: `Lượt pg ${i}` },
          })
          assert.equal(res.statusCode, 200)
        }
        const sumAt64 = await waitCompactSync(rollingConvId, rollingIds[47])
        assert.equal(sumAt64.covered_count, 48)
        const countAt64 = await services.pool.query(
          'SELECT count(*)::int AS c FROM agent_chat_turns WHERE recipient = $1 AND conversation_id = $2',
          [ownerA, rollingConvId],
        )
        assert.equal(countAt64.rows[0].c, 64)

        const callsBefore65 = compactPayloads.length
        const turn65Id = randomUUID()
        rollingIds.push(turn65Id)
        assert.equal(
          (
            await app.inject({
              method: 'POST',
              url: '/api/chat',
              headers: { cookie: cookieA },
              payload: { id: turn65Id, conversationId: rollingConvId, message: 'Lượt pg 65' },
            })
          ).statusCode,
          200,
        )
        const sumAt65 = await waitCompactSync(rollingConvId, rollingIds[48])
        assert.equal(sumAt65.covered_count, 48)
        assert.equal(compactPayloads.length, callsBefore65 + 1)
        assert.equal(compactPayloads.at(-1).olderTurns.length, 1)
        assert.equal(compactPayloads.at(-1).olderTurns[0].user, 'Lượt pg 49')
        assert.match(compactPayloads.at(-1).previousSummary ?? '', /Lượt pg 48/)

        const turn66Id = randomUUID()
        rollingIds.push(turn66Id)
        assert.equal(
          (
            await app.inject({
              method: 'POST',
              url: '/api/chat',
              headers: { cookie: cookieA },
              payload: { id: turn66Id, conversationId: rollingConvId, message: 'Lượt pg 66' },
            })
          ).statusCode,
          200,
        )
        const sumAt66 = await waitCompactSync(rollingConvId, rollingIds[49])
        assert.equal(sumAt66.covered_count, 48)
        assert.equal(compactPayloads.length, callsBefore65 + 2)
        assert.equal(compactPayloads.at(-1).olderTurns.length, 1)
        assert.equal(compactPayloads.at(-1).olderTurns[0].user, 'Lượt pg 50')
        const countAt66 = await services.pool.query(
          'SELECT count(*)::int AS c FROM agent_chat_turns WHERE recipient = $1 AND conversation_id = $2',
          [ownerA, rollingConvId],
        )
        assert.equal(countAt66.rows[0].c, 64)

        assert.equal(
          (
            await app.inject({
              method: 'POST',
              url: '/api/chat',
              headers: { cookie: cookieA },
              payload: {
                id: randomUUID(),
                conversationId: rollingConvId,
                message: 'Kiểm tra summary lượt 67 pg',
              },
            })
          ).statusCode,
          200,
        )
        assert.match(decisionSeenSummaries.at(-1) ?? '', /Lượt pg 50/)

        // 7-day retention expiry: old turns expire while summary row still points to aged-out last_turn_id
        await services.pool.query(
          "UPDATE agent_chat_turns SET created_at = now() - interval '8 days' WHERE recipient = $1 AND conversation_id = $2",
          [ownerA, rollingConvId],
        )
        const freshIds = []
        for (let i = 1; i <= 17; i++) {
          const freshId = randomUUID()
          freshIds.push(freshId)
          assert.equal(
            (
              await app.inject({
                method: 'POST',
                url: '/api/chat',
                headers: { cookie: cookieA },
                payload: {
                  id: freshId,
                  conversationId: rollingConvId,
                  message: `Lượt mới sau 7 ngày ${i}`,
                },
              })
            ).statusCode,
            200,
          )
        }
        const sumAfter7d = await waitCompactSync(rollingConvId, freshIds[0])
        assert.equal(sumAfter7d.covered_count, 1)
        assert.equal(compactPayloads.at(-1).olderTurns.length, 1)
        assert.equal(compactPayloads.at(-1).olderTurns[0].user, 'Lượt mới sau 7 ngày 1')
      } finally {
        await app.close()
      }

      // 5. buildApp() shares repository between taskMemory, learned-preferences & shoppingContext when PAPA_ADAPTIVE_TEST is NOT set
      const { buildApp } = await import('../dist/backend/app.js')
      const built = buildApp({ taskMemoryModel: taskMemModel })
      try {
        await built.ready()
        const init = await built.inject('/api/appointments/learned-preferences')
        assert.equal(init.statusCode, 200)
        assert.equal(init.json().available, true)
      } finally {
        await built.close()
        if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL
        else process.env.DATABASE_URL = prevDatabaseUrl
        if (prevHost === undefined) delete process.env.HOST
        else process.env.HOST = prevHost
        if (prevFinanceDemo === undefined) delete process.env.PAPA_FINANCE_DEMO
        else process.env.PAPA_FINANCE_DEMO = prevFinanceDemo
      }
    })
  },
)
