import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import { APICallError, Output } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { createShoppingChat } from '../dist/backend/modules/agent/subagents/shopping/shopping-agent.js'
import { registerLearnedPreferences } from '../dist/backend/modules/appointments/learned-preferences.mjs'
import { answerWorkshop } from '../dist/backend/modules/agent/subagents/workshop/adapter.js'
import { draftCalendarChange } from '../dist/backend/modules/agent/subagents/personal/calendar-model.mjs'
import {
  extractTaskMemory,
  redactPiiForMemory,
  shouldExtractTaskMemory,
  validateTaskMemoryCandidate,
} from '../dist/backend/modules/agent/adaptive/task-memory.js'
import { registerTaskMemoryReview } from '../dist/backend/modules/agent/adaptive/task-memory-queue.js'
import {
  buildCompactionInput,
  compactConversationHistory,
  sanitizeSummaryOutput,
  sanitizeTextForCompaction,
} from '../dist/backend/modules/agent/context/compact-context.mjs'
import {
  buildHomeContext,
  loadPersonalProfile,
  summarizePreviousTurn,
} from '../dist/backend/modules/agent/context/home-context.mjs'
import {
  buildFinanceBudgetBarWidget,
  checkWalletBudget,
  computeAvailableWalletVnd,
  evaluateBudgetFromWallet,
} from '../dist/backend/modules/agent/tools/check-wallet-budget.mjs'
import { checkCalendarFit } from '../dist/backend/modules/agent/tools/check-calendar-fit.mjs'
import { memoCandidate } from '../dist/backend/modules/repayments/demo.mjs'
import { canonicalAbbySearchQuery, searchProducts } from '../dist/backend/modules/shopping/abby.mjs'
import { createRecipeProposal } from '../dist/backend/modules/shopping/recipe-plan.mjs'
import { answerCalendar } from '../dist/backend/modules/agent/subagents/personal/home-calendar.mjs'
import { runAgentModel } from '../dist/backend/modules/agent/harness/runtime.mjs'
import { GenerativeWidgetSchema } from '../dist/shared/generative-ui.js'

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
const toolStream = (toolName, args) =>
  streamOf(
    { type: 'tool-call', toolName, toolCallId: randomUUID(), input: JSON.stringify(args) },
    finish('tool-calls'),
  )

test('Multi-domain headings (Cach 3) appear only when outcomes > 1, not on single-domain turns', async () => {
  const walletOwnerMap = new Map()
  const multiModel = new MockLanguageModelV3({
    doGenerate: [
      {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'multi-1',
            toolName: 'delegate_task',
            input: JSON.stringify({
              tasks: [
                { domain: 'personal', goal: 'Xem lịch ngày mai' },
                { domain: 'finance', goal: 'Kiểm tra ví thử giúp mình' },
              ],
            }),
          },
        ],
        finishReason: { unified: 'tool-calls' },
        usage,
      },
      {
        content: [{ type: 'text', text: 'Đã tổng hợp xong.' }],
        finishReason: { unified: 'stop' },
        usage,
      },
      {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'single-1',
            toolName: 'delegate_task',
            input: JSON.stringify({
              tasks: [{ domain: 'finance', goal: 'Xem số dư ví' }],
            }),
          },
        ],
        finishReason: { unified: 'tool-calls' },
        usage,
      },
      { content: [{ type: 'text', text: 'Xong.' }], finishReason: { unified: 'stop' }, usage },
    ],
  })

  const app = Fastify()
  const guest = createGuests()
  const pool = {
    async query(sql, params = []) {
      if (sql.includes('to_regclass')) return { rows: [{ present: true }] }
      if (sql.includes('wallet_demo_sessions')) {
        const balance = walletOwnerMap.get(params[0]) ?? 500_000
        return {
          rows: [{ balance_vnd: balance, revision: 1, recorded_at: new Date().toISOString() }],
        }
      }
      if (sql.includes('wallet_demo_bills')) return { rows: [] }
      if (sql.includes('wallet_demo_transactions')) return { rows: [] }
      if (sql.includes('appointment_calendar_connections')) return { rowCount: 0 }
      if (sql.includes('INSERT INTO agent_chat_turns')) return { rows: [{ createdAt: new Date() }] }
      return { rows: [] }
    },
    async connect() {
      return { query: this.query.bind(this), release() {} }
    },
  }
  registerHomeChat(
    app,
    guest,
    pool,
    {
      async loadCalendar() {
        return { source: 'sample', status: 'sample', epoch: null, events: [] }
      },
    },
    { homeModel: multiModel },
  )

  try {
    const multi = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message: 'Xem lịch ngày mai và kiểm tra ví giúp mình' },
    })
    assert.equal(multi.statusCode, 200, multi.body)
    const multiRes = multi.json().response
    assert.equal(multiRes.route, 'general')
    assert.match(multiRes.answer, /^\*\*Lịch cá nhân\*\*\n/)
    assert.match(multiRes.answer, /\n\n\*\*Tài chính\*\*\n/)
    assert.equal(multiRes.tasks.length, 2)

    const cookie = multi.headers['set-cookie'].split(';')[0]
    const single = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), message: 'Hãy xem số dư ví mô phỏng giúp mình nhé' },
    })
    assert.equal(single.statusCode, 200, single.body)
    const singleRes = single.json().response
    assert.equal(singleRes.route, 'finance')
    assert.doesNotMatch(singleRes.answer, /\*\*Tài chính\*\*/)
  } finally {
    await app.close()
  }
})

test('Home Decision routes greeting and domains, asks for clarification and receives recent context', async () => {
  const decisionInputs = []
  const decisionQueue = ['greeting', 'finance', 'clarify', 'capabilities', 'shopping']
  const storedTurns = []
  const mockPool = {
    async query(sql, params = []) {
      if (sql.includes('to_regclass')) return { rows: [{ present: true }] }
      if (sql.includes('personal_profiles')) return { rows: [{ display_name: 'Thảo Vy' }] }
      if (sql.includes('FROM agent_chat_turns') && sql.trim().startsWith('SELECT id, message')) {
        return {
          rows: storedTurns
            .filter((t) => t.recipient === params[0] && t.conversation_id === params[1])
            .slice(-(params[2] ?? 64))
            .reverse(),
        }
      }
      if (sql.includes('INSERT INTO agent_chat_turns')) {
        const createdAt = new Date()
        storedTurns.push({
          recipient: params[0],
          conversation_id: params[1],
          id: params[2],
          message: params[3],
          response: params[4],
          createdAt,
        })
        return { rows: [{ createdAt }] }
      }
      return { rows: [] }
    },
    async connect() {
      return { query: this.query.bind(this), release() {} }
    },
  }

  let streamCall = 0
  const homeModel = new MockLanguageModelV3({
    doStream: async () => {
      streamCall++
      if (streamCall === 1) {
        return streamOf(
          { type: 'text-start', id: 'c1' },
          { type: 'text-delta', id: 'c1', delta: 'Bạn muốn hỏi ' },
          { type: 'text-delta', id: 'c1', delta: 'về lịch, ví hay giỏ hàng?' },
          { type: 'text-end', id: 'c1' },
          finish('stop'),
        )
      }
      if (streamCall === 2) {
        throw new Error('Transient stream drop')
      }
      return streamOf(
        { type: 'text-start', id: 'c2' },
        { type: 'text-delta', id: 'c2', delta: 'Chào Thảo Vy, mình nghe đây!' },
        { type: 'text-end', id: 'c2' },
        finish('stop'),
      )
    },
    doGenerate: async () => ({
      content: [{ type: 'text', text: 'Đã xử lý.' }],
      finishReason: { unified: 'stop' },
      usage,
    }),
  })

  const app = Fastify()
  const guest = createGuests()
  registerShopping(app, guest, {}, undefined, {
    chat: {
      run: async () => ({
        reply: 'Đã tìm được set brownie tại Abby.',
        toolRounds: 0,
        products: [],
      }),
    },
  })
  registerHomeChat(app, guest, mockPool, null, {
    homeModel,
    homeDecision: async (input) => {
      decisionInputs.push(input)
      return decisionQueue.shift() ?? 'conversation'
    },
  })

  try {
    // 1. Greeting personalizes with displayName from personal_profiles
    const greet = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message: 'Xin chào' },
    })
    assert.equal(greet.statusCode, 200)
    assert.equal(greet.json().response.source, 'decision')
    assert.match(greet.json().response.answer, /Thảo Vy/)
    const cookie = greet.headers['set-cookie'].split(';')[0]

    // 2. A semantic Finance decision forwards the request to that domain.
    const beforeCalls = decisionInputs.length
    const directFin = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), message: 'Kiểm tra ví giúp mình' },
    })
    assert.equal(directFin.statusCode, 200)
    assert.equal(directFin.json().response.route, 'finance')
    assert.equal(decisionInputs.length, beforeCalls + 1)

    // 3. Ambiguous follow-up invokes homeDecision (choice: 'clarify'), streams dynamic clarify response
    const clarificationConversation = randomUUID()
    const clarifyTurn = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie, accept: 'application/x-ndjson' },
      payload: {
        id: randomUUID(),
        conversationId: clarificationConversation,
        message: 'Cái đó sao rồi? Liên hệ user@example.com.',
      },
    })
    assert.equal(clarifyTurn.statusCode, 200)
    const clarifyEvents = clarifyTurn.body.trim().split('\n').map(JSON.parse)
    assert.equal(
      clarifyEvents.at(-1).payload.response.answer,
      'Bạn muốn hỏi về lịch, ví hay giỏ hàng?',
    )

    // 4. Next turn after clarify passes clarification field & tests capabilities fallback when homeModel errors
    const capTurn = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: {
        id: randomUUID(),
        conversationId: clarificationConversation,
        message: 'PAPA giúp được gì?',
      },
    })
    assert.equal(capTurn.statusCode, 200)
    assert.equal(decisionInputs.at(-1).clarification, 'Cái đó sao rồi? Liên hệ [email].')
    assert.match(capTurn.json().response.answer, /giúp bạn tìm hàng và lên giỏ Abby/)

    // 5. An explicit Shopping decision uses the Shopping handler.
    const shopDirect = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), message: 'Tìm set brownie ở Abby' },
    })
    assert.equal(shopDirect.statusCode, 200)
    assert.equal(shopDirect.json().response.route, 'shopping')
  } finally {
    await app.close()
  }

  // Verify recentTopic and previousTurn on a separate conversation history.
  const decisionPayloads = []
  const app2 = Fastify()
  const guest2 = createGuests()
  const convId = randomUUID()
  const safetyShopping = {
    run: async (message) => ({
      reply: `Bạn muốn tìm ${message} ở chi nhánh Abby nào?`,
      toolRounds: 0,
      products: [],
    }),
  }
  registerShopping(app2, guest2, {}, undefined, { chat: safetyShopping })
  registerHomeChat(
    app2,
    guest2,
    null,
    {
      async loadCalendar() {
        return { source: 'sample', status: 'sample', epoch: null, events: [] }
      },
    },
    {
      homeModel: new MockLanguageModelV3({
        doStream: async () =>
          streamOf(
            { type: 'text-start', id: 'g1' },
            { type: 'text-delta', id: 'g1', delta: 'Mình luôn sẵn sàng hỗ trợ.' },
            { type: 'text-end', id: 'g1' },
            finish('stop'),
          ),
      }),
      homeDecision: async (payload) => {
        decisionPayloads.push(payload)
        if (payload.message === 'Hôm nay thời tiết thế nào nhỉ') return 'conversation'
        if (payload.message === 'Tìm bột ca cao ở Abby' || payload.recentTopic === 'shopping')
          return 'shopping'
        return 'clarify'
      },
    },
  )

  try {
    // Turn A: general conversation turn
    const turnA = await app2.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        id: randomUUID(),
        conversationId: convId,
        message: 'Hôm nay thời tiết thế nào nhỉ',
      },
    })
    const cookie2 = turnA.headers['set-cookie'].split(';')[0]
    assert.equal(turnA.json().response.route, 'general')

    // Turn B: ambiguous message goes to decision -> receives general { user, answer } and previousTurn
    await app2.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie: cookie2 },
      payload: {
        id: randomUUID(),
        conversationId: convId,
        message: 'Hỏi thêm chút nữa được không',
      },
    })
    assert.equal(decisionPayloads.at(-1).previousTurn.route, 'general')
    assert.ok(
      decisionPayloads
        .at(-1)
        .topics.some(
          (t) =>
            t.topic === 'general' &&
            t.user === 'Hôm nay thời tiết thế nào nhỉ' &&
            t.answer === 'Mình luôn sẵn sàng hỗ trợ.',
        ),
    )

    // Turn C: the Decision routes a Shopping request.
    const turnC = await app2.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie: cookie2 },
      payload: { id: randomUUID(), conversationId: convId, message: 'Tìm bột ca cao ở Abby' },
    })
    assert.equal(turnC.json().response.route, 'shopping')

    // Turn D: the semantic Decision handles a short acknowledgement using recentTopic.
    const turnD = await app2.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie: cookie2 },
      payload: { id: randomUUID(), conversationId: convId, message: 'ừ' },
    })
    assert.equal(turnD.json().response.route, 'shopping')
    assert.equal(decisionPayloads.at(-1).recentTopic, 'shopping')
    assert.equal(decisionPayloads.at(-1).previousTurn.route, 'shopping')
    assert.match(decisionPayloads.at(-1).previousTurn.assistantPrompt, /\?$/)
  } finally {
    await app2.close()
  }
})

test('summarizePreviousTurn redacts PII and strips non-question private calendar details', () => {
  const personalTurn = {
    message: 'Email của tôi là user@example.com và SĐT 0901234567, mai mấy giờ đi họp?',
    response: {
      route: 'personal',
      answer: 'Họp với sếp lúc 09:00 tại phòng VIP. Bạn muốn kiểm tra thêm điểm xuất phát không?',
    },
  }
  const summary = summarizePreviousTurn(personalTurn)
  assert.doesNotMatch(summary.user, /user@example\.com|0901234567/)
  assert.match(summary.user, /\[email\]/)
  assert.match(summary.user, /\[sdt\]/)
  assert.equal(summary.assistantPrompt, 'Bạn muốn kiểm tra thêm điểm xuất phát không?')
})

test('Home topics redact sensitive history and cap excerpts before reuse in prompts', () => {
  const message = 'Email user@example.com, gọi 0901234567. ' + 'Nội dung dài. '.repeat(40)
  const [{ user, answer }, finance] = buildHomeContext([
    { message, response: { route: 'general', answer: 'Mình đã thấy email user@example.com.' } },
    {
      message,
      response: { route: 'finance', finance: { cases: [{}] }, answer: 'Chi tiết hồ sơ riêng' },
    },
  ]).topics
  assert.equal(user.length, 220)
  assert.match(user, /^Email \[email\], gọi \[sdt\]\./)
  assert.equal(answer, 'Mình đã thấy email [email].')
  assert.equal(finance.user, user)
  assert.equal(finance.financeThread, 'repayment')
  assert.equal(finance.answer, undefined)
})

test('Compact context sanitizes PII/balances/stock and activates strictly after >16 turns, clearing on resetContext', async () => {
  assert.equal(
    sanitizeTextForCompaction(
      'Gọi 0912345678 hoặc mail abc@test.vn mở https://secret.example/123 mã 1234567890',
    ),
    'Gọi [sdt] hoặc mail [email] mở [link] mã [ma-so]',
  )
  const sanitized = sanitizeSummaryOutput(
    'Số dư ví thử là 500.000 ₫\nTồn kho 5 gói ở Thủ Đức\nĐi từ Quận 1\nEmail user@example.com\nLàm 2 mẻ brownie\nGhé Abby buổi chiều\nƯu tiên xe buýt\nDòng thứ 6 bị cắt',
  )
  assert.doesNotMatch(sanitized, /500\.000|Tồn kho 5 gói|Thủ Đức|user@example\.com|Dòng thứ 6/i)
  assert.match(sanitized, /Quận 1/)
  assert.match(sanitized, /\[email\]/)
  assert.match(sanitized, /Làm 2 mẻ brownie/)

  const builtInput = buildCompactionInput([
    {
      message: 'Xem lịch riêng của 0909888777',
      response: { route: 'personal', answer: 'Cuộc họp mật 09:30 với Giám đốc' },
    },
    {
      message: 'Làm 2 mẻ tiramisu',
      response: { route: 'shopping', shopping: { recipe: { name: 'Tiramisu 2 mẻ' } } },
    },
    {
      message: 'Gợi ý workshop cuối tuần',
      response: {
        route: 'workshop',
        widgets: [
          { type: 'workshop.event_suggestions', data: { events: [{ name: 'Workshop Gốm' }] } },
        ],
      },
    },
  ])
  assert.equal(builtInput[0].answer, undefined)
  assert.doesNotMatch(JSON.stringify(builtInput), /Cuộc họp mật|0909888777/)
  assert.equal(builtInput[1].shoppingTopic, 'Tiramisu 2 mẻ')
  assert.deepEqual(builtInput[2].workshopTopics, ['Workshop Gốm'])

  // buildHomeContext enforces >16 threshold
  const makeTurn = (i) => ({
    id: randomUUID(),
    message: `Lượt ${i}`,
    createdAt: new Date().toISOString(),
    response: { route: 'general', answer: `Đáp ${i}` },
  })
  const sixteen = Array.from({ length: 16 }, (_, i) => makeTurn(i + 1))
  assert.equal(
    buildHomeContext(sixteen, undefined, false, 'Tóm tắt phiên').conversationSummary,
    undefined,
  )
  const seventeen = Array.from({ length: 17 }, (_, i) => makeTurn(i + 1))
  const ctx17 = buildHomeContext(seventeen, undefined, false, 'Tóm tắt phiên')
  assert.equal(ctx17.conversationSummary, 'Tóm tắt phiên')
  assert.equal(ctx17.topics.length, 16)

  // Integration with registerHomeChat: turn 1..16 -> 0 compaction calls, turn 17 -> compacts once, turn 18 receives conversationSummary & doesn't recompute older same slice, turn 19 resetContext -> clears
  let compactionCalls = 0
  let resolveCompaction
  const firstCompactionDone = new Promise((r) => {
    resolveCompaction = r
  })
  const compactionModel = new MockLanguageModelV3({
    doGenerate: async () => {
      compactionCalls++
      resolveCompaction?.()
      return {
        content: [
          {
            type: 'text',
            text: '- Mục tiêu: chuẩn bị brownie và hỏi cuối tuần\n- Ràng buộc: đi từ Quận 1, làm 2 mẻ',
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }
    },
  })
  const seenDecisionSummaries = []
  const app = Fastify()
  const guest = createGuests()
  const convId = randomUUID()
  registerHomeChat(app, guest, null, null, {
    compactionModel,
    homeModel: new MockLanguageModelV3({
      doStream: async () =>
        streamOf(
          { type: 'text-start', id: 's' },
          { type: 'text-delta', id: 's', delta: 'Ghi nhận nhé.' },
          { type: 'text-end', id: 's' },
          finish('stop'),
        ),
    }),
    homeDecision: async (input) => {
      seenDecisionSummaries.push(input.conversationSummary)
      return 'conversation'
    },
  })

  try {
    let cookie
    for (let i = 1; i <= 16; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/chat',
        headers: cookie ? { cookie } : undefined,
        payload: {
          id: randomUUID(),
          conversationId: convId,
          message: `Tin nhắn đời sống số ${i} nhé`,
        },
      })
      assert.equal(res.statusCode, 200)
      cookie ??= res.headers['set-cookie'].split(';')[0]
    }
    assert.equal(compactionCalls, 0)
    assert.ok(seenDecisionSummaries.every((s) => s === undefined))

    // Turn 17 triggers background compaction of turn 1
    const turn17 = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), conversationId: convId, message: 'Tin nhắn đời sống số 17 nhé' },
    })
    assert.equal(turn17.statusCode, 200)
    await firstCompactionDone
    // Allow writeSummary microtask to flush
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(compactionCalls, 1)

    // Turn 18 reads persisted conversationSummary in homeDecision
    const turn18 = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), conversationId: convId, message: 'Tin nhắn đời sống số 18 nhé' },
    })
    assert.equal(turn18.statusCode, 200)
    assert.match(seenDecisionSummaries.at(-1) ?? '', /Quận 1/)

    // Turn 19 resets context -> summary cleared on subsequent turn
    const turn19 = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: {
        id: randomUUID(),
        conversationId: convId,
        message: 'Bắt đầu lại chủ đề mới',
        resetContext: true,
      },
    })
    assert.equal(turn19.statusCode, 200)
    assert.equal(seenDecisionSummaries.at(-1), undefined)

    const turn20 = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: {
        id: randomUUID(),
        conversationId: convId,
        message: 'Hỏi tiếp sau khi làm mới nhé',
      },
    })
    assert.equal(turn20.statusCode, 200)
    assert.equal(seenDecisionSummaries.at(-1), undefined)
  } finally {
    await app.close()
  }
})

test('Compact context slices by lastTurnId across the 64-turn sliding window without re-compacting all 48 olderTurns', async () => {
  const makeTurn = (i) => ({
    id: `turn-${i}`,
    message: `Tin nhắn số ${i}`,
    createdAt: new Date(Date.UTC(2026, 10, 29, 0, i)).toISOString(),
    response: { route: 'general', answer: `Trả lời ${i}` },
  })

  // 1. Unit test: sliding window capped at 48 olderTurns (T2..T49) with existingSummary.coveredCount === 48 and lastTurnId === turn-48
  const slidingTurns = Array.from({ length: 48 }, (_, idx) => makeTurn(idx + 2))
  const seenPrompts = []
  const unitModel = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) => {
      const userMsg = prompt.findLast((m) => m.role === 'user')?.content?.[0]?.text ?? '{}'
      seenPrompts.push(JSON.parse(userMsg))
      return {
        content: [
          {
            type: 'text',
            text: '- Mục tiêu: tiếp tục phiên dài\n- Ràng buộc: cập nhật theo lượt mới',
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }
    },
  })

  const delta1 = await compactConversationHistory({
    model: unitModel,
    olderTurns: slidingTurns,
    existingSummary: {
      summary: 'Tóm tắt tới lượt 48',
      coveredCount: 48,
      lastTurnId: 'turn-48',
    },
  })
  assert.match(delta1, /cập nhật theo lượt mới/)
  assert.equal(seenPrompts.length, 1)
  assert.equal(seenPrompts[0].previousSummary, 'Tóm tắt tới lượt 48')
  assert.equal(seenPrompts[0].olderTurns.length, 1)
  assert.equal(seenPrompts[0].olderTurns[0].user, 'Tin nhắn số 49')

  // Multi-turn jump inside sliding window (lastTurnId === turn-46 -> compacts turns 47, 48, 49)
  await compactConversationHistory({
    model: unitModel,
    olderTurns: slidingTurns,
    existingSummary: {
      summary: 'Tóm tắt tới lượt 46',
      coveredCount: 48,
      lastTurnId: 'turn-46',
    },
  })
  assert.equal(seenPrompts.length, 2)
  assert.deepEqual(
    seenPrompts[1].olderTurns.map((t) => t.user),
    ['Tin nhắn số 47', 'Tin nhắn số 48', 'Tin nhắn số 49'],
  )

  // Already up-to-date (lastTurnId === turn-49 === olderTurns.at(-1).id) -> returns existing summary with 0 model calls
  const upToDate = await compactConversationHistory({
    model: unitModel,
    olderTurns: slidingTurns,
    existingSummary: {
      summary: 'Tóm tắt tới lượt 49',
      coveredCount: 48,
      lastTurnId: 'turn-49',
    },
  })
  assert.equal(upToDate, 'Tóm tắt tới lượt 49')
  assert.equal(seenPrompts.length, 2)

  // Pruned lastTurnId no longer in olderTurns -> must NOT skip coveredCount turns; re-compacts all 48 turns on top of previousSummary
  await compactConversationHistory({
    model: unitModel,
    olderTurns: slidingTurns,
    existingSummary: {
      summary: 'Tóm tắt rất cũ',
      coveredCount: 10,
      lastTurnId: 'turn-0-pruned',
    },
  })
  assert.equal(seenPrompts.length, 3)
  assert.equal(seenPrompts[2].olderTurns.length, 48)
  assert.equal(seenPrompts[2].olderTurns[0].user, 'Tin nhắn số 2')

  // Legacy fallback when lastTurnId is null -> uses coveredCount
  await compactConversationHistory({
    model: unitModel,
    olderTurns: [makeTurn(1), makeTurn(2), makeTurn(3), makeTurn(4)],
    existingSummary: {
      summary: 'Tóm tắt legacy',
      coveredCount: 2,
      lastTurnId: null,
    },
  })
  assert.equal(seenPrompts.length, 4)
  assert.deepEqual(
    seenPrompts[3].olderTurns.map((t) => t.user),
    ['Tin nhắn số 3', 'Tin nhắn số 4'],
  )

  // Empty existing summary with matching tail lastTurnId must re-compact rather than silently return ''
  const recompactedEmpty = await compactConversationHistory({
    model: unitModel,
    olderTurns: slidingTurns,
    existingSummary: {
      summary: '   ',
      coveredCount: 48,
      lastTurnId: 'turn-49',
    },
  })
  assert.match(recompactedEmpty, /cập nhật theo lượt mới/)
  assert.equal(seenPrompts.length, 5)

  // Vietnamese accented security keywords must be redacted before compaction
  assert.equal(
    sanitizeTextForCompaction('Mật khẩu là secret123 và Mã OTP: 654321 và Số tài khoản 12345678'),
    '[bao-mat] và [bao-mat] và [bao-mat]',
  )

  // 2. End-to-end registerHomeChat integration rolling past historyLimit = 64 (turns 1..67)
  const appPrompts = []
  let resolveNextCompaction
  const compactionModel = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) => {
      const payload = JSON.parse(
        prompt.findLast((m) => m.role === 'user')?.content?.[0]?.text ?? '{}',
      )
      appPrompts.push(payload)
      const latestMsg = payload.olderTurns.at(-1)?.user ?? 'unknown'
      resolveNextCompaction?.()
      return {
        content: [{ type: 'text', text: `- Đã nén tới: ${latestMsg}` }],
        finishReason: { unified: 'stop' },
        usage,
      }
    },
  })
  const seenDecisionSummaries = []
  const app = Fastify()
  const guest = createGuests()
  const convId = randomUUID()
  registerHomeChat(app, guest, null, null, {
    compactionModel,
    homeModel: new MockLanguageModelV3({
      doStream: async () =>
        streamOf(
          { type: 'text-start', id: 'roll' },
          { type: 'text-delta', id: 'roll', delta: 'Đã ghi nhận.' },
          { type: 'text-end', id: 'roll' },
          finish('stop'),
        ),
    }),
    homeDecision: async (input) => {
      seenDecisionSummaries.push(input.conversationSummary)
      return 'conversation'
    },
  })

  try {
    let cookie
    for (let i = 1; i <= 66; i++) {
      const waitCompaction =
        i > 16
          ? new Promise((r) => {
              resolveNextCompaction = r
            })
          : null
      const res = await app.inject({
        method: 'POST',
        url: '/api/chat',
        headers: cookie ? { cookie } : undefined,
        payload: { id: randomUUID(), conversationId: convId, message: `Lượt trượt ${i}` },
      })
      assert.equal(res.statusCode, 200)
      cookie ??= res.headers['set-cookie'].split(';')[0]
      if (waitCompaction) {
        await waitCompaction
        await new Promise((r) => setImmediate(r))
      }
    }

    // Turn 64 compacted turn 48 (48 olderTurns total); Turn 65 & 66 pruned T1/T2 while keeping olderTurns.length = 48
    assert.equal(appPrompts.length, 50)
    const turn65Compact = appPrompts.at(-2)
    const turn66Compact = appPrompts.at(-1)
    assert.equal(turn65Compact.olderTurns.length, 1)
    assert.equal(turn65Compact.olderTurns[0].user, 'Lượt trượt 49')
    assert.match(turn65Compact.previousSummary ?? '', /Lượt trượt 48/)
    assert.equal(turn66Compact.olderTurns.length, 1)
    assert.equal(turn66Compact.olderTurns[0].user, 'Lượt trượt 50')
    assert.match(turn66Compact.previousSummary ?? '', /Lượt trượt 49/)

    const turn67 = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), conversationId: convId, message: 'Kiểm tra summary lượt 67' },
    })
    assert.equal(turn67.statusCode, 200)
    assert.match(seenDecisionSummaries.at(-1) ?? '', /Lượt trượt 50/)
  } finally {
    await app.close()
  }

  // 3. Concurrency & resetContext race guard: slow Turn 17 compaction must not resurrect summary after Turn 18 resetContext,
  //    and rapid burst turns serialize cleanly without out-of-order summary regression.
  let gate17Started
  const turn17Started = new Promise((r) => {
    gate17Started = r
  })
  let releaseGate17
  const turn17Gate = new Promise((r) => {
    releaseGate17 = r
  })
  const racePayloads = []
  const raceSeenSummaries = []
  const raceApp = Fastify()
  const raceGuest = createGuests()
  const raceConv = randomUUID()
  registerHomeChat(raceApp, raceGuest, null, null, {
    compactionModel: new MockLanguageModelV3({
      doGenerate: async ({ prompt }) => {
        const payload = JSON.parse(
          prompt.findLast((m) => m.role === 'user')?.content?.[0]?.text ?? '{}',
        )
        racePayloads.push(payload)
        if (racePayloads.length === 1) {
          gate17Started?.()
          await turn17Gate
          return {
            content: [{ type: 'text', text: '- TÓM TẮT TRƯỚC RESET CẦN BỊ HỦY' }],
            finishReason: { unified: 'stop' },
            usage,
          }
        }
        return {
          content: [
            { type: 'text', text: `- Nén nối tiếp tới: ${payload.olderTurns.at(-1)?.user}` },
          ],
          finishReason: { unified: 'stop' },
          usage,
        }
      },
    }),
    homeModel: new MockLanguageModelV3({
      doStream: async () =>
        streamOf(
          { type: 'text-start', id: 'rc' },
          { type: 'text-delta', id: 'rc', delta: 'Ok.' },
          { type: 'text-end', id: 'rc' },
          finish('stop'),
        ),
    }),
    homeDecision: async (input) => {
      raceSeenSummaries.push(input.conversationSummary)
      return 'conversation'
    },
  })

  try {
    let raceCookie
    for (let i = 1; i <= 17; i++) {
      const res = await raceApp.inject({
        method: 'POST',
        url: '/api/chat',
        headers: raceCookie ? { cookie: raceCookie } : undefined,
        payload: { id: randomUUID(), conversationId: raceConv, message: `Trước reset ${i}` },
      })
      assert.equal(res.statusCode, 200)
      raceCookie ??= res.headers['set-cookie'].split(';')[0]
    }
    await turn17Started
    // Reset arrives while Turn 17 compaction LLM call is still pending
    const resetTurn = await raceApp.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie: raceCookie },
      payload: {
        id: randomUUID(),
        conversationId: raceConv,
        message: 'Làm mới phiên',
        resetContext: true,
      },
    })
    assert.equal(resetTurn.statusCode, 200)
    releaseGate17()
    await new Promise((r) => setTimeout(r, 20))

    // Next 16 turns after reset (total post-reset = 17) must NOT inherit the aborted pre-reset summary
    for (let i = 1; i <= 17; i++) {
      const res = await raceApp.inject({
        method: 'POST',
        url: '/api/chat',
        headers: { cookie: raceCookie },
        payload: { id: randomUUID(), conversationId: raceConv, message: `Sau reset ${i}` },
      })
      assert.equal(res.statusCode, 200)
    }
    // Wait for serialized background compactions of post-reset burst to finish
    await new Promise((r) => setTimeout(r, 30))
    assert.ok(raceSeenSummaries.every((s) => !s?.includes('TÓM TẮT TRƯỚC RESET')))
    assert.ok(
      !racePayloads.slice(1).some((p) => p.previousSummary?.includes('TÓM TẮT TRƯỚC RESET')),
    )
  } finally {
    releaseGate17?.()
    await raceApp.close()
  }
})

test('Task-scoped conversational memory pre-filters moods/PII, validates quotes/branches, versions, merges profile, and exposes GET/DELETE learned-preferences', async () => {
  // 1. Pre-filter checks
  assert.equal(
    shouldExtractTaskMemory({ message: 'Hôm nay mình hơi mệt và buồn quá', route: 'general' }),
    false,
  )
  assert.equal(shouldExtractTaskMemory({ message: 'Ok xem đi', route: 'shopping' }), false)
  assert.equal(
    shouldExtractTaskMemory({ message: 'Tìm workshop làm bánh ở đâu?', route: 'workshop' }),
    false,
  )
  assert.equal(
    shouldExtractTaskMemory({ message: 'Xin chào', route: 'general', source: 'fast-path' }),
    false,
  )
  assert.equal(
    shouldExtractTaskMemory({
      message: 'Mình bị dị ứng đậu phộng nên cần tránh lạc',
      route: 'general',
    }),
    true,
  )
  assert.equal(
    shouldExtractTaskMemory({
      message: 'Mình hay đi xe buýt xuất phát từ Quận 1',
      route: 'personal',
    }),
    true,
  )
  assert.equal(
    shouldExtractTaskMemory({
      message: 'Mình hay rảnh sáng thứ 7 đi workshop gốm tầm 300k',
      route: 'workshop',
    }),
    true,
  )

  // 2. PII redaction & candidate validator
  assert.equal(
    redactPiiForMemory('Email a@b.com sdt 0901234567 cccd 079099001122 mat khau abc123'),
    'Email [email] sdt [sdt] [bao-mat] [bao-mat]',
  )
  assert.equal(
    redactPiiForMemory(
      'Mật khẩu là secret123 và Mã OTP: 654321 và Số tài khoản 12345678, dị ứng lạc',
    ),
    '[bao-mat] và [bao-mat] và [bao-mat], dị ứng lạc',
  )
  assert.equal(
    validateTaskMemoryCandidate(
      { field: 'shopping.allergy_diet', value: 'Dị ứng đậu phộng', quote: 'quote không có thật' },
      'Mình bị dị ứng đậu phộng',
    ),
    null,
  )
  assert.equal(
    validateTaskMemoryCandidate(
      { field: 'personal.origin', value: 'SĐT 0901234567 Quận 1', quote: 'ở Quận 1' },
      'Mình ở Quận 1',
    ),
    null,
  )
  assert.equal(
    validateTaskMemoryCandidate(
      { field: 'workshop.interests', value: 'Hôm nay mệt quá', quote: 'hôm nay mệt' },
      'Hôm nay mệt quá nên thích gốm',
    ),
    null,
  )
  assert.deepEqual(
    validateTaskMemoryCandidate(
      { field: 'shopping.branch', value: 'Chi nhánh Quận 7', quote: 'hay ghé Abby Quận 7' },
      'Mình hay ghé Abby Quận 7 mua đồ làm bánh',
    ),
    { field: 'shopping.branch', value: 'Phan Huy Thực', quote: 'hay ghé Abby Quận 7' },
  )

  // 3. LLM extraction filters out invalid candidates while preserving valid whitelist candidates
  const extractModel = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) => {
      const parsed = JSON.parse(prompt.findLast((m) => m.role === 'user').content[0].text)
      assert.doesNotMatch(parsed.userMessage, /0901234567|test@mail\.vn/)
      return {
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
                { field: 'shopping.branch', value: 'Quận 7', quote: 'hay mua ở Abby Quận 7' },
                {
                  field: 'personal.transport',
                  value: '0901234567',
                  quote: 'hay mua ở Abby Quận 7',
                },
                { field: 'workshop.budget', value: 'Dưới 300k', quote: 'không hề xuất hiện' },
              ],
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }
    },
  })
  const extracted = await extractTaskMemory({
    model: extractModel,
    message:
      'Gọi 0901234567 hoặc test@mail.vn nha, mình bị dị ứng đậu phộng và hay mua ở Abby Quận 7',
    route: 'general',
  })
  assert.deepEqual(extracted, [
    { field: 'shopping.allergy_diet', value: 'Dị ứng đậu phộng', quote: 'dị ứng đậu phộng' },
    { field: 'shopping.branch', value: 'Phan Huy Thực', quote: 'hay mua ở Abby Quận 7' },
  ])

  // 4. End-to-end persistence + versioning + loadPersonalProfile + /api/appointments/learned-preferences GET & DELETE
  const app = Fastify()
  const guest = createGuests()
  let resolveSaved
  const savedDone = new Promise((r) => {
    resolveSaved = r
  })
  const queueModel = new MockLanguageModelV3({
    doGenerate: async () => {
      setTimeout(() => resolveSaved?.(), 10)
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              items: [
                {
                  field: 'shopping.allergy_diet',
                  value: 'Dị ứng đậu phộng',
                  quote: 'mình bị dị ứng đậu phộng',
                },
                { field: 'personal.transport', value: 'Xe buýt', quote: 'thường đi xe buýt' },
                { field: 'workshop.schedule', value: 'Sáng thứ 7', quote: 'rảnh sáng thứ 7' },
              ],
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }
    },
  })
  const taskMemory = registerTaskMemoryReview(app, null, undefined, queueModel)
  const learnedRepo = registerLearnedPreferences(app, guest, null)
  // Wire Home + learned-preferences sharing the exact same in-memory repo via direct processJob or shared repo check:
  registerHomeChat(app, guest, null, null, {
    taskMemory,
    homeModel: new MockLanguageModelV3({
      doStream: async () =>
        streamOf(
          { type: 'text-start', id: 'm' },
          { type: 'text-delta', id: 'm', delta: 'Mình ghi nhớ sở thích của bạn rồi nhé.' },
          { type: 'text-end', id: 'm' },
          finish('stop'),
        ),
    }),
    homeDecision: async () => 'conversation',
  })

  try {
    const turn = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        id: randomUUID(),
        message:
          'Nói chuyện chút nha, mình bị dị ứng đậu phộng, thường đi xe buýt và chỉ rảnh sáng thứ 7 thôi',
      },
    })
    assert.equal(turn.statusCode, 200)
    await savedDone
    await new Promise((r) => setTimeout(r, 15))
    const cookie = turn.headers['set-cookie'].split(';')[0]
    const ownerId = cookie.split('=')[1].split('.')[0]

    // Verify taskMemory.repository recorded all 3 fields with version 1 and quote evidence
    const listedFromQueueRepo = await taskMemory.repository.listLearnedPreferences(ownerId)
    assert.equal(listedFromQueueRepo.length, 3)
    assert.deepEqual(listedFromQueueRepo.map((i) => [i.field, i.value, i.version]).sort(), [
      ['personal.transport', 'Xe buýt', 1],
      ['shopping.allergy_diet', 'Dị ứng đậu phộng', 1],
      ['workshop.schedule', 'Sáng thứ 7', 1],
    ])
    // Duplicate write does not increment version; changed value increments to v2
    const dup = await taskMemory.repository.writeTaskMemory({
      ownerId,
      field: 'personal.transport',
      value: 'xe buýt',
      evidence: { turnId: randomUUID(), conversationId: randomUUID(), quote: 'xe buýt' },
    })
    assert.deepEqual(dup, { saved: false, version: 1 })
    const bumped = await taskMemory.repository.writeTaskMemory({
      ownerId,
      field: 'personal.transport',
      value: 'Metro',
      evidence: { turnId: randomUUID(), conversationId: randomUUID(), quote: 'đi metro' },
    })
    assert.deepEqual(bumped, { saved: true, version: 2 })

    // HTTP GET & DELETE via learnedRepo (/api/appointments/learned-preferences)
    await learnedRepo.writeTaskMemory({
      ownerId,
      field: 'shopping.taste',
      value: 'Ít ngọt',
      evidence: { turnId: randomUUID(), conversationId: randomUUID(), quote: 'mình thích ít ngọt' },
    })
    const getRes = await app.inject({
      url: '/api/appointments/learned-preferences',
      headers: { cookie },
    })
    assert.equal(getRes.statusCode, 200)
    assert.equal(getRes.json().items.length, 1)
    assert.equal(getRes.json().items[0].field, 'shopping.taste')

    const badDel = await app.inject({
      method: 'DELETE',
      url: '/api/appointments/learned-preferences?field=invalid.secret',
      headers: { cookie },
    })
    assert.equal(badDel.statusCode, 400)

    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/appointments/learned-preferences?field=shopping.taste',
      headers: { cookie },
    })
    assert.equal(delRes.statusCode, 200)
    assert.equal(delRes.json().items.length, 0)
  } finally {
    await app.close()
  }

  // Verify loadPersonalProfile merges all 9 agent_conversational_memories fields without exposing PII
  const mergedProfile = await loadPersonalProfile(
    {
      async query(sql) {
        if (sql.includes('agent_conversational_memories')) {
          return {
            rows: [
              {
                field: 'shopping.allergy_diet',
                value: 'Dị ứng đậu phộng, không sữa bò',
                deleted_at: null,
              },
              { field: 'shopping.taste', value: 'Ít ngọt', deleted_at: null },
              { field: 'shopping.equipment', value: 'Lò nướng', deleted_at: null },
              { field: 'shopping.branch', value: 'Phan Huy Thực', deleted_at: null },
              { field: 'personal.transport', value: 'Xe buýt', deleted_at: null },
              { field: 'personal.origin', value: 'Quận 1', deleted_at: null },
              { field: 'workshop.interests', value: 'Làm gốm', deleted_at: null },
              { field: 'workshop.schedule', value: 'Sáng thứ 7', deleted_at: null },
              { field: 'workshop.budget', value: '300k', deleted_at: null },
              { field: 'shopping.taste', value: 'Đã bị xóa', deleted_at: new Date().toISOString() },
            ],
          }
        }
        return { rows: [] }
      },
    },
    'owner-mem',
  )
  assert.deepEqual(mergedProfile, {
    shoppingAllergies: ['Dị ứng đậu phộng', 'không sữa bò'],
    shoppingTastes: ['Ít ngọt'],
    shoppingEquipment: ['Lò nướng'],
    preferredAbbyBranch: 'Phan Huy Thực',
    preferredTransport: 'Xe buýt',
    preferredOrigin: 'Quận 1',
    workshopInterests: ['Làm gốm'],
    workshopSchedule: 'Sáng thứ 7',
    workshopMaxBudgetVnd: 300_000,
  })
})

test('Shared personal tools, wallet budget and validated widget, and memoCandidate phrases', async () => {
  const now = Date.parse('2026-12-01T08:00:00+07:00')

  // memoCandidate supports "trả giùm" and "thanh toán hộ" (both accented and unaccented)
  assert.ok(
    memoCandidate(
      {
        id: 'tx-1',
        label: 'Chuyển khoản',
        amountVnd: -150_000,
        occurredAt: '2026-11-30T10:00:00Z',
        status: 'posted',
        memo: 'Trả giùm Minh tiền bánh',
        reference: null,
      },
      now,
    ),
  )
  assert.ok(
    memoCandidate(
      {
        id: 'tx-2',
        label: 'Chuyển khoản',
        amountVnd: -200_000,
        occurredAt: '2026-11-30T10:00:00Z',
        status: 'posted',
        memo: 'Thanh toán hộ nhóm bữa tối',
        reference: null,
      },
      now,
    ),
  )
  assert.equal(
    memoCandidate(
      {
        id: 'tx-3',
        label: 'Nhận tiền',
        amountVnd: 150_000,
        occurredAt: '2026-11-30T10:00:00Z',
        status: 'posted',
        memo: 'Trả giùm Minh',
        reference: null,
      },
      now,
    ),
    null,
  )

  // Wallet & budget bar widget contracts
  const missingWallet = await checkWalletBudget({ wallet: null, itemCostVnd: 100_000 })
  assert.equal(missingWallet.available, false)
  assert.equal(missingWallet.verdict, 'unknown')
  assert.equal(missingWallet.affordable, null)

  const sampleWallet = {
    balanceVnd: 500_000,
    revision: 3,
    recordedAt: '2026-12-01T07:00:00+07:00',
    bills: [
      {
        id: 'electricity',
        label: 'Tiền điện',
        amountVnd: 320_000,
        dueDate: '2026-12-03',
        paid: false,
      },
      { id: 'internet', label: 'Internet', amountVnd: 200_000, dueDate: '2026-12-25', paid: false },
      { id: 'water', label: 'Tiền nước', amountVnd: 90_000, dueDate: null, paid: false },
    ],
    transactions: [{ id: 'pending-1', amountVnd: 100_000, status: 'pending' }],
  }
  const avail = computeAvailableWalletVnd(sampleWallet, new Date(now))
  assert.equal(avail.bills7dVnd, 320_000)
  assert.equal(avail.availableVnd, 180_000)

  const billRisk = evaluateBudgetFromWallet({
    wallet: sampleWallet,
    itemCostVnd: 250_000,
    now: new Date(now),
  })
  assert.equal(billRisk.verdict, 'bill_risk')
  assert.equal(billRisk.shortfallVnd, 70_000)

  const zeroCost = await checkWalletBudget({
    wallet: sampleWallet,
    itemCostVnd: 0,
    now: new Date(now),
  })
  assert.equal(zeroCost.affordable, true)

  const widget = buildFinanceBudgetBarWidget({
    subjectKind: 'shopping_cart',
    subjectLabel: 'Giỏ Brownie',
    itemCostVnd: 250_000,
    wallet: { ...sampleWallet, balanceRecordedAt: new Date(now) },
    now: new Date(now),
  })
  assert.equal(GenerativeWidgetSchema.safeParse(widget).success, true)
  assert.equal(widget.data.balanceRecordedAt, new Date(now).toISOString())

  // checkCalendarFit edge cases: no pool -> unknown; upcoming tight appointment -> tight_transfer; overlap -> overlap
  assert.equal((await checkCalendarFit()).available, false)
  const apptPool = {
    async query(sql) {
      if (sql.includes('appointment_cases')) {
        return {
          rows: [
            {
              id: randomUUID(),
              version: 1,
              source: 'google',
              event: {
                title: 'Họp Nhà Văn hóa Thanh Niên',
                startAt: new Date(now + 40 * 60_000).toISOString(),
                endAt: new Date(now + 100 * 60_000).toISOString(),
                location: 'Nhà Văn hóa Thanh Niên, Quận 1',
              },
              plan: {
                kind: 'travel',
                etaMinutes: 25,
                bufferMinutes: 10,
                leaveAt: new Date(now + 5 * 60_000).toISOString(),
                rainProbability: 60,
              },
            },
          ],
        }
      }
      return { rows: [] }
    },
  }
  const detourTight = await checkCalendarFit({
    pool: apptPool,
    recipient: 'u1',
    detourMinutes: 25,
    now: new Date(now),
  })
  assert.equal(detourTight.status, 'tight_transfer')
  assert.equal(detourTight.rainProbability, 60)

  const overlapCheck = await checkCalendarFit({
    pool: apptPool,
    recipient: 'u1',
    event: {
      startsAt: new Date(now + 60 * 60_000).toISOString(),
      endsAt: new Date(now + 150 * 60_000).toISOString(),
    },
    now: new Date(now),
  })
  assert.equal(overlapCheck.status, 'overlap')

  const wallet = {
    source: 'simulated',
    revision: 2,
    balanceVnd: 500_000,
    pendingIncomingVnd: 50_000,
    bills: [
      {
        id: 'power',
        label: 'Tiền điện',
        amountVnd: 350_000,
        dueDate: new Date(now + 86_400_000).toISOString().slice(0, 10),
        paid: false,
      },
    ],
  }
  const budget = await checkWalletBudget({ wallet, itemCostVnd: 220_000, now: new Date(now) })
  assert.equal(budget.verdict, 'bill_risk')
  assert.equal(budget.shortfallVnd, 70_000)
  const mergedBudgetWidget = buildFinanceBudgetBarWidget({
    subjectKind: 'shopping_cart',
    subjectLabel: 'Giỏ Brownie',
    itemCostVnd: 220_000,
    wallet,
    now: new Date(now),
  })
  assert.equal(GenerativeWidgetSchema.safeParse(mergedBudgetWidget).success, true)
})

test('Shopping ca cao -> cacao normalization, 429 error propagation without history corruption, resetContext & realCart vs proposal', async () => {
  // 1. Canonical search query & recipe matching for ca cao / sô cô la / va ni
  assert.equal(canonicalAbbySearchQuery('bột ca cao'), 'bột cacao')
  assert.equal(canonicalAbbySearchQuery('sô cô la đen'), 'socola đen')
  assert.equal(canonicalAbbySearchQuery('tinh chất va ni'), 'tinh chất vani')

  const originalFetch = globalThis.fetch
  const fetchQueries = []
  globalThis.fetch = async (input) => {
    const url = new URL(input)
    const search = url.searchParams.get('search')
    fetchQueries.push(search)
    if (search === 'bột ca cao') return Response.json([])
    return Response.json([
      {
        id: 901,
        sku: 'CC901',
        name: 'Bột Cacao Nguyên Chất 250g',
        permalink: 'https://abby.vn/s/bot-cacao-250g',
        prices: { price: '85000', currency_minor_unit: 0, currency_code: 'VND' },
        is_in_stock: true,
        images: [],
      },
    ])
  }
  try {
    const found = await searchProducts('bột ca cao')
    assert.deepEqual(fetchQueries, ['bột ca cao', 'bột cacao'])
    assert.equal(found.length, 1)
    assert.equal(found[0].id, 901)
  } finally {
    globalThis.fetch = originalFetch
  }

  const proposal = await createRecipeProposal(
    {
      id: 'cocoa-test',
      name: 'Bánh cacao',
      yield: '4 phần',
      verified: false,
      estimated: true,
      ingredients: [{ id: '0', name: 'Bột ca cao', query: 'bot ca cao', raw: '50g bột ca cao' }],
    },
    {
      search: async () =>
        new Map([
          [
            'bot ca cao',
            [
              {
                id: 901,
                sku: 'CC901',
                name: 'Bột Cacao Nguyên Chất 250g',
                url: 'https://abby.vn/s/bot-cacao-250g',
                price: 85_000,
                online: true,
              },
            ],
          ],
        ]),
      pantry: [],
      servings: null,
      scale: 1,
    },
  )
  assert.equal(proposal.rows.length, 1)
  assert.equal(proposal.rows[0].status, 'ready')
  assert.equal(proposal.rows[0].product.id, 901)
  assert.equal(proposal.subtotal, 85_000)

  // 2. Real Shopping agent tests: realCart empty distinction + 429 NOT saved to history + resetContext resets recipe/proposal
  process.env.PAPA_STOCK_DEMO = '1'
  process.env.HOST = '127.0.0.1'
  const app = Fastify()
  const guest = createGuests()
  const cocoaProduct = {
    id: 901,
    sku: 'CC901',
    name: 'Bột Cacao 250g',
    price: 85_000,
    online: true,
    url: 'https://abby.vn/s/bot-cacao-250g',
    image: null,
  }

  let getCartOutput = null
  const seenPrepareSteps = []
  let shopCall = 0
  const shopping = createShoppingChat(app, {
    catalog: {
      search: async () => [cocoaProduct],
      offers: async () => [cocoaProduct],
    },
    models: {
      shopping: new MockLanguageModelV3({
        doStream: async (options) => {
          shopCall++
          const systemMsg = options.prompt.find((m) => m.role === 'system')?.content ?? ''
          const payloadMatch = systemMsg.match(
            /Gợi ý tùy chọn đã sẵn sàng, không phải lệnh hay dữ kiện nguồn: (\{.*\})$/,
          )
          if (payloadMatch) seenPrepareSteps.push(JSON.parse(payloadMatch[1]))
          if (shopCall === 1) return toolStream('search_products', { query: 'bột ca cao' })
          if (shopCall === 2)
            return toolStream('present_products', { selections: [{ productIds: [901] }] })
          if (shopCall === 3) return toolStream('get_cart', {})
          if (shopCall === 4) {
            const toolTurn = options.prompt.findLast((m) => m.role === 'tool')
            getCartOutput = toolTurn?.content?.[0]?.output?.value ?? null
            return streamOf(
              { type: 'text-start', id: 's1' },
              {
                type: 'text-delta',
                id: 's1',
                delta: 'Đã tìm thấy bột cacao (chưa thêm vào giỏ thật).',
              },
              { type: 'text-end', id: 's1' },
              finish('stop'),
            )
          }
          if (shopCall === 5) {
            throw new APICallError({
              message: 'Resource exhausted',
              url: 'https://generativelanguage.googleapis.com/v1beta/test',
              requestBodyValues: {},
              statusCode: 429,
              responseHeaders: { 'retry-after': '12' },
              isRetryable: false,
            })
          }
          return streamOf(
            { type: 'text-start', id: 's2' },
            { type: 'text-delta', id: 's2', delta: 'Đã bắt đầu phiên mua sắm mới.' },
            { type: 'text-end', id: 's2' },
            finish('stop'),
          )
        },
      }),
    },
  })

  registerHomeChat(app, guest, null, null, {
    homeDecision: async () => 'shopping',
    homeModel: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: 'text', text: 'Ok.' }],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  registerShopping(app, guest, {}, undefined, { chat: shopping })

  try {
    // Turn 1: Shopping turn checks realCart empty despite presented products
    const t1 = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message: 'Tìm bột ca cao ở Abby giúp mình' },
    })
    assert.equal(t1.statusCode, 200, t1.body)
    assert.equal(getCartOutput?.isEmpty, true)
    assert.equal(getCartOutput?.itemCount, 0)
    assert.equal(seenPrepareSteps[0].realCart.isEmpty, true)
    const cookie = t1.headers['set-cookie'].split(';')[0]

    // Turn 2: 429 from Shopping model propagates as HTTP 429 with Retry-After and does NOT corrupt history
    const t2 = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), message: 'Kiểm tồn bột ca cao ở Thủ Đức giúp mình' },
    })
    assert.equal(t2.statusCode, 429)
    assert.equal(t2.headers['retry-after'], '12')
    assert.equal(
      (await app.inject({ url: '/api/chat', headers: { cookie } })).json().turns.length,
      1,
    )
    assert.equal(
      (await app.inject({ url: '/api/shopping', headers: { cookie } })).json().history.length,
      2,
    )

    // Turn 3: resetContext clears prior Shopping conversation history in Home scope
    const preResetStepCount = seenPrepareSteps.length
    const t3 = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), message: 'Tìm đường bột ở Abby', resetContext: true },
    })
    assert.equal(t3.statusCode, 200)
    assert.equal(t3.json().response.answer, 'Đã bắt đầu phiên mua sắm mới.')
    assert.ok(seenPrepareSteps.length > preResetStepCount)
    assert.equal(seenPrepareSteps.at(-1).evidence.products.length, 0)
  } finally {
    await app.close()
  }
})

test('Personal calendar preserves non-travel inferred.answer, guards departure times, rethrows 429, and runtime.mjs uses Output.object', async () => {
  // 1. runAgentModel uses Output.object cleanly
  const structured = await runAgentModel({
    stage: 'test.structured',
    timeoutMs: 3000,
    schema: z.object({ ok: z.boolean(), note: z.string() }),
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: 'text', text: JSON.stringify({ ok: true, note: 'hợp lệ' }) }],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
    prompt: 'Kiểm tra Output.object',
  })
  assert.deepEqual(structured, { ok: true, note: 'hợp lệ' })

  // 2. answerCalendar with non-travel inferred answer on sample source preserves inferred.answer instead of static overwrite
  const sampleEvent = {
    id: randomUUID(),
    title: 'Họp kế hoạch quý',
    status: 'in-person',
    source: 'sample',
    startAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
    endAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
    location: 'Quận 1',
    preparation: { notes: 'Mang laptop và bản in slide.' },
  }
  const calendarDeps = {
    async loadCalendar() {
      return { source: 'sample', status: 'sample', epoch: null, events: [sampleEvent] }
    },
    async readChatCases() {
      return []
    },
  }

  const notesReply = await answerCalendar({
    message: 'Cuộc họp có ghi chú gì cần chuẩn bị không?',
    history: [],
    appointments: calendarDeps,
    recipient: 'owner-cal',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              answer: 'Cuộc họp có ghi chú: Mang laptop và bản in slide.',
              fields: ['notes'],
              selected: [1],
              action: 'none',
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  assert.equal(notesReply.answer, 'Cuộc họp có ghi chú: Mang laptop và bản in slide.')

  // 3. Invalid departure/travel schema or offline fallback never invents departure times and returns event_detail widget
  const detailReply = await answerCalendar({
    message: 'Cuộc họp ở đâu và mấy giờ?',
    history: [],
    appointments: calendarDeps,
    recipient: 'owner-cal',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              answer: 'Cuộc họp diễn ra lúc 21:01 tại Quận 1.',
              fields: ['start', 'location'],
              selected: [1],
              action: 'none',
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  assert.doesNotMatch(detailReply.answer, /07:15/)
  assert.equal(detailReply.widgets?.[0]?.type, 'personal.event_detail')
  assert.equal(detailReply.widgets?.[0]?.data.location, 'Quận 1')

  // 4. answerCalendar rethrows 429 so Home propagates HTTP 429 instead of static fallback
  await assert.rejects(
    () =>
      answerCalendar({
        message: 'Xem ghi chú cuộc họp',
        history: [],
        appointments: calendarDeps,
        recipient: 'owner-cal',
        model: new MockLanguageModelV3({
          doGenerate: async () => {
            throw new APICallError({
              message: 'Rate limited',
              url: 'https://generativelanguage.googleapis.com/v1beta/test',
              requestBodyValues: {},
              statusCode: 429,
              responseHeaders: { 'retry-after': '15' },
              isRetryable: false,
            })
          },
        }),
      }),
    (err) => (err?.lastError?.statusCode ?? err?.statusCode) === 429,
  )
})

test('Regression fixes: Workshop and Calendar 429, contextual Shopping follow-up, shared repo and preferences', async () => {
  // 2. WorkshopAgent and draftCalendarChange rethrow 429 instead of silent fallback
  const rateLimitErr = new APICallError({
    message: 'Quota exceeded. Retry in 19s',
    url: 'https://generativelanguage.googleapis.com/v1beta/test',
    requestBodyValues: {},
    statusCode: 429,
    responseHeaders: { 'retry-after': '19' },
    isRetryable: false,
  })
  const wsApp = Fastify()
  wsApp.get('/api/workshop/events', async () => ({ available: true, events: [] }))
  try {
    await assert.rejects(
      () =>
        answerWorkshop(wsApp, undefined, 'Tìm workshop làm bánh', AbortSignal.timeout(3000), {
          model: new MockLanguageModelV3({
            doGenerate: async () => {
              throw rateLimitErr
            },
          }),
        }),
      (err) => (err?.lastError?.statusCode ?? err?.statusCode) === 429,
    )
  } finally {
    await wsApp.close()
  }
  await assert.rejects(
    () =>
      draftCalendarChange(
        'Tạo lịch họp nhóm mai 10h',
        '01/12/2026 08:00',
        undefined,
        AbortSignal.timeout(3000),
        new MockLanguageModelV3({
          doGenerate: async () => {
            throw rateLimitErr
          },
        }),
      ),
    (err) => (err?.lastError?.statusCode ?? err?.statusCode) === 429,
  )

  // 3. Shared repository wires taskMemory <-> learned-preferences <-> shoppingContext/shoppingPreferences in-memory
  const sharedApp = Fastify()
  const sharedGuest = createGuests()
  const sharedTaskMem = registerTaskMemoryReview(
    sharedApp,
    null,
    undefined,
    new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              items: [
                {
                  field: 'shopping.allergy_diet',
                  value: 'Ăn thuần chay',
                  quote: 'mình ăn thuần chay',
                },
                { field: 'shopping.branch', value: 'Thủ Đức', quote: 'hay ghé Abby Thủ Đức' },
              ],
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  )
  registerLearnedPreferences(sharedApp, sharedGuest, null, sharedTaskMem.repository)
  try {
    const sess = await sharedApp.inject('/api/appointments/learned-preferences')
    const cookie = sess.headers['set-cookie'].split(';')[0]
    const owner = cookie.split('=')[1].split('.')[0]
    await sharedTaskMem.processJob({
      ownerId: owner,
      conversationId: randomUUID(),
      turnId: randomUUID(),
      message: 'Mình ăn thuần chay và hay ghé Abby Thủ Đức',
      route: 'general',
    })
    const listed = await sharedApp.inject({
      url: '/api/appointments/learned-preferences',
      headers: { cookie },
    })
    assert.equal(listed.json().items.length, 2)
    assert.deepEqual(await sharedTaskMem.repository.shoppingContext(owner), {
      preferredBranch: 'Thủ Đức',
      privateSkill: undefined,
    })
    assert.deepEqual(await sharedTaskMem.repository.shoppingPreferences(owner), {
      allergies: ['Ăn thuần chay'],
    })
  } finally {
    await sharedApp.close()
  }

  // 4. Task memory expanded cues & one-off turn fact rejection
  assert.equal(
    shouldExtractTaskMemory({
      message: 'Mình ăn thuần chay nên tránh sữa bơ động vật',
      route: 'general',
    }),
    true,
  )
  assert.equal(
    shouldExtractTaskMemory({ message: 'Mình ở Thảo Điền và có máy trộn bột', route: 'shopping' }),
    true,
  )
  assert.equal(
    shouldExtractTaskMemory({ message: 'Mình mê làm gốm tầm 300k cuối tuần', route: 'workshop' }),
    true,
  )
  assert.equal(
    validateTaskMemoryCandidate(
      {
        field: 'shopping.equipment',
        value: 'hôm nay nhà có 2 quả trứng',
        quote: 'hôm nay nhà có 2 quả trứng',
      },
      'hôm nay nhà có 2 quả trứng',
    ),
    null,
  )

  // 5. canonicalAbbySearchQuery handles hyphenated & accented variants; safety net rescues conversation+ack & multi-word ack
  assert.equal(canonicalAbbySearchQuery('sôcôla đen'), 'socola đen')
  assert.equal(canonicalAbbySearchQuery('bột ca-cao và va-ni'), 'bột cacao và vani')

  const safetyApp = Fastify()
  const safetyGuest = createGuests()
  registerShopping(safetyApp, safetyGuest, {}, undefined, {
    chat: {
      run: async (msg) => ({
        reply: `Bạn muốn xem ${msg} ở chi nhánh nào?`,
        toolRounds: 0,
        products: [],
      }),
    },
  })
  registerHomeChat(safetyApp, safetyGuest, null, null, {
    homeModel: new MockLanguageModelV3({
      doStream: async () =>
        streamOf(
          { type: 'text-start', id: 'x' },
          { type: 'text-delta', id: 'x', delta: 'General' },
          { type: 'text-end', id: 'x' },
          finish('stop'),
        ),
    }),
    homeDecision: async ({ message, recentTopic }) =>
      message === 'Tìm bột cacao ở Abby' || recentTopic === 'shopping'
        ? 'shopping'
        : 'conversation',
  })
  try {
    const first = await safetyApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message: 'Tìm bột cacao ở Abby' },
    })
    assert.equal(first.json().response.route, 'shopping')
    const cookie = first.headers['set-cookie'].split(';')[0]
    const follow = await safetyApp.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), message: 'ừ xem đi' },
    })
    assert.equal(follow.json().response.route, 'shopping')
  } finally {
    await safetyApp.close()
  }

  // 6. answerCalendar forwards only non-PII displayName from personalProfile (no preferredOrigin/preferredTransport)
  let seenCalPrompt = null
  const calModel = new MockLanguageModelV3({
    doGenerate: async (opts) => {
      seenCalPrompt = JSON.parse(opts.prompt.findLast((m) => m.role === 'user').content[0].text)
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              answer: 'Ngày mai bạn có lịch Họp Nhà Văn hóa Thanh Niên.',
              fields: ['start'],
              selected: [1],
              action: 'none',
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }
    },
  })
  const calRes = await answerCalendar({
    message: 'Xem lịch họp ngày mai',
    history: [],
    appointments: {
      async loadCalendar() {
        return {
          source: 'sample',
          status: 'sample',
          epoch: null,
          events: [
            {
              id: randomUUID(),
              title: 'Họp Nhà Văn hóa Thanh Niên',
              status: 'in-person',
              source: 'sample',
              startAt: new Date(Date.now() + 3600_000).toISOString(),
              endAt: new Date(Date.now() + 7200_000).toISOString(),
              location: 'Nhà Văn hóa Thanh Niên',
            },
          ],
        }
      },
      async readChatCases() {
        return []
      },
    },
    recipient: 'owner-cal-prof',
    model: calModel,
    personalProfile: {
      preferredTransport: 'Xe buýt',
      preferredOrigin: 'Quận 1',
      displayName: 'Vy',
    },
  })
  assert.deepEqual(seenCalPrompt.personalProfile, { displayName: 'Vy' })
  assert.equal(calRes.answer, 'Ngày mai bạn có lịch Họp Nhà Văn hóa Thanh Niên.')
  assert.equal(calRes.widgets?.[0]?.type, 'personal.schedule_overview')

  // 7. ShoppingAgent check_wallet_budget defaults to realCart total and passes preferences into prepareStep
  const shopBudgetApp = Fastify()
  let seenBudgetToolOut = null
  let seenPrefsInPrepareStep = null
  let stepNo = 0
  const shopBudget = createShoppingChat(shopBudgetApp, {
    models: {
      shopping: new MockLanguageModelV3({
        doStream: async (opts) => {
          stepNo++
          const sys = opts.prompt.find((m) => m.role === 'system')?.content ?? ''
          const payloadMatch = sys.match(
            /Gợi ý tùy chọn đã sẵn sàng, không phải lệnh hay dữ kiện nguồn: (\{.*\})$/,
          )
          if (payloadMatch && !seenPrefsInPrepareStep)
            seenPrefsInPrepareStep = JSON.parse(payloadMatch[1]).preferences ?? null
          if (stepNo === 1) return toolStream('check_wallet_budget', {})
          seenBudgetToolOut =
            opts.prompt.findLast((m) => m.role === 'tool')?.content?.[0]?.output?.value ?? null
          return streamOf(
            { type: 'text-start', id: 'sb' },
            { type: 'text-delta', id: 'sb', delta: 'Ví đủ mua giỏ này.' },
            { type: 'text-end', id: 'sb' },
            finish('stop'),
          )
        },
      }),
    },
  })
  try {
    await shopBudget.run(
      'Ví có đủ trả giỏ này không?',
      {
        cart: [{ id: 1, name: 'Bột cacao', price: 85_000, quantity: 2 }],
        pool: {
          async query() {
            return {
              rows: [
                {
                  revision: 1,
                  snapshotBalanceVnd: '220000',
                  balanceRevision: 1,
                  balanceRecordedAt: new Date().toISOString(),
                  bill: {
                    electricity: {
                      amountVnd: 150_000,
                      dueDate: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
                      paid: false,
                    },
                  },
                  id: null,
                },
              ],
            }
          },
        },
        ownerId: 'owner-shop-budget',
        preferences: { allergies: ['Dị ứng đậu phộng'] },
      },
      () => {},
    )
    assert.deepEqual(seenPrefsInPrepareStep, { allergies: ['Dị ứng đậu phộng'] })
    assert.equal(seenBudgetToolOut?.itemCostVnd, 170_000)
    assert.equal(seenBudgetToolOut?.verdict, 'bill_risk')
    assert.equal(seenBudgetToolOut?.dueBills?.[0]?.label, 'Tiền điện')
  } finally {
    await shopBudgetApp.close()
  }
})

test('checkCalendarFit merges live Google Calendar events, dedupes against appointment_cases, notes allDayDate, and falls back silently', async () => {
  const baseNow = new Date('2026-12-07T01:00:00.000Z') // 08:00 GMT+7
  const syncedId = randomUUID()
  const emptyPool = {
    async query() {
      return { rows: [] }
    },
  }
  const dbPool = {
    async query(sql) {
      if (sql.includes('appointment_cases')) {
        return {
          rows: [
            {
              id: syncedId,
              version: 2,
              source: 'google',
              event: {
                id: 'gcal-synced-1',
                title: 'Họp định kỳ Q1',
                status: 'in-person',
                source: 'google',
                startAt: '2026-12-07T02:00:00.000Z',
                endAt: '2026-12-07T03:00:00.000Z',
                location: 'Quận 1',
                casePath: `/ca-nhan/cuoc-hen/${syncedId}`,
              },
              origin: null,
              destination: null,
              plan: {
                kind: 'travel',
                etaMinutes: 20,
                bufferMinutes: 10,
                leaveAt: '2026-12-07T01:30:00.000Z',
                rainProbability: 15,
              },
            },
          ],
        }
      }
      return { rows: [] }
    },
  }

  // 1. Live Google event passed via loadLiveCalendar detects overlap even if DB is empty
  const liveOverlap = await checkCalendarFit({
    pool: emptyPool,
    recipient: 'u-live',
    now: baseNow,
    event: {
      startsAt: '2026-12-07T02:30:00.000Z',
      endsAt: '2026-12-07T04:00:00.000Z',
      location: 'Quận 3',
    },
    loadLiveCalendar: async () => ({
      source: 'google',
      status: 'connected',
      events: [
        {
          id: 'gcal-fresh-1',
          title: 'Lịch Google mới tạo',
          status: 'in-person',
          source: 'google',
          startAt: '2026-12-07T02:15:00.000Z',
          endAt: '2026-12-07T03:15:00.000Z',
          location: 'Quận 1',
        },
      ],
    }),
  })
  assert.equal(liveOverlap.available, true)
  assert.equal(liveOverlap.status, 'overlap')
  assert.equal(liveOverlap.appointment?.title, 'Lịch Google mới tạo')

  // 2. Live cancelled event overrides stale synced DB row with same id/casePath
  const liveCancelled = await checkCalendarFit({
    pool: dbPool,
    recipient: 'u-live',
    now: baseNow,
    event: {
      startsAt: '2026-12-07T02:30:00.000Z',
      endsAt: '2026-12-07T03:30:00.000Z',
    },
    loadLiveCalendar: async () => ({
      source: 'google',
      status: 'connected',
      events: [
        {
          id: 'gcal-synced-1',
          title: 'Họp định kỳ Q1',
          status: 'cancelled',
          source: 'google',
          startAt: '2026-12-07T02:00:00.000Z',
          endAt: '2026-12-07T03:00:00.000Z',
          location: 'Quận 1',
          casePath: `/ca-nhan/cuoc-hen/${syncedId}`,
        },
      ],
    }),
  })
  assert.equal(liveCancelled.status, 'clear')

  // 3. No-event detour check merges externalEvents & dedupes synced DB row without throwing on loader failure
  const detourLive = await checkCalendarFit({
    pool: dbPool,
    recipient: 'u-live',
    detourMinutes: 25,
    now: baseNow,
    externalEvents: [
      {
        id: 'gcal-sooner-1',
        title: 'Khám răng sáng',
        status: 'in-person',
        source: 'google',
        startAt: '2026-12-07T01:25:00.000Z',
        endAt: '2026-12-07T01:55:00.000Z',
        location: 'Quận 3',
      },
    ],
    loadLiveCalendar: async () => {
      throw new Error('Google Calendar temporarily unreachable')
    },
  })
  assert.equal(detourLive.available, true)
  assert.equal(detourLive.status, 'tight_transfer')
  assert.equal(detourLive.nextAppointment?.title, 'Khám răng sáng')

  // 4. Disconnected sample fallback in loadLiveCalendar does not pollute conflict check, and load failure falls back cleanly to DB
  const dbFallbackOverlap = await checkCalendarFit({
    pool: dbPool,
    recipient: 'u-live',
    now: baseNow,
    event: {
      startsAt: '2026-12-07T02:15:00.000Z',
      endsAt: '2026-12-07T03:15:00.000Z',
    },
    loadLiveCalendar: async () => {
      throw new Error('ECONNRESET')
    },
  })
  assert.equal(dbFallbackOverlap.status, 'overlap')
  assert.equal(dbFallbackOverlap.appointment?.id, syncedId)

  const ignoredDisconnectedSample = await checkCalendarFit({
    pool: emptyPool,
    recipient: 'u-live',
    now: baseNow,
    event: {
      startsAt: '2026-12-07T02:15:00.000Z',
      endsAt: '2026-12-07T03:15:00.000Z',
    },
    loadLiveCalendar: async () => ({
      source: 'sample',
      status: 'disconnected',
      events: [
        {
          id: 'sample-ignored',
          title: 'Lịch mẫu',
          status: 'in-person',
          source: 'sample',
          startAt: '2026-12-07T02:15:00.000Z',
          endAt: '2026-12-07T03:15:00.000Z',
          location: 'Q1',
        },
      ],
    }),
  })
  assert.equal(ignoredDisconnectedSample.status, 'clear')

  // 5. Same-day allDayDate events remain non-blocking while surfaced in allDayEvents
  const allDayResult = await checkCalendarFit({
    pool: emptyPool,
    recipient: 'u-live',
    now: baseNow,
    event: {
      startsAt: '2026-12-07T02:00:00.000Z',
      endsAt: '2026-12-07T04:00:00.000Z',
    },
    externalEvents: [
      {
        id: 'gcal-allday-1',
        title: 'Sinh nhật công ty',
        status: 'not-travel',
        source: 'google',
        startAt: null,
        endAt: null,
        allDayDate: '2026-12-07',
      },
    ],
  })
  assert.equal(allDayResult.status, 'clear')
  assert.equal(allDayResult.allDayEvents?.length, 1)
  assert.equal(allDayResult.allDayEvents?.[0]?.title, 'Sinh nhật công ty')

  // 6. Disconnected calendar with user-saved in-app (`practice: true`) events still detects conflicts
  const practiceLiveOverlap = await checkCalendarFit({
    pool: emptyPool,
    recipient: 'u-live',
    now: baseNow,
    event: {
      startsAt: '2026-12-07T02:15:00.000Z',
      endsAt: '2026-12-07T03:15:00.000Z',
    },
    loadLiveCalendar: async () => ({
      source: 'sample',
      status: 'disconnected',
      events: [
        {
          id: 'practice-saved-1',
          title: 'Đi khám răng',
          status: 'in-person',
          source: 'sample',
          practice: true,
          startAt: '2026-12-07T02:00:00.000Z',
          endAt: '2026-12-07T03:00:00.000Z',
          location: 'Quận 3',
        },
      ],
    }),
  })
  assert.equal(practiceLiveOverlap.status, 'overlap')
  assert.equal(practiceLiveOverlap.appointment?.title, 'Đi khám răng')
})

test('Personal calendar conflict detection on create/update, batch cancel without stale pendingEdit hijack, unmatched lookup guard, and LLM harness', async (t) => {
  const {
    calendarDraftFollowUp,
    calendarDraftWithdrawal,
    calendarWriteIntent,
    isBatchCalendarCancelIntent,
  } = await import('../dist/backend/modules/agent/routing/scope.js')
  const { recentCalendarEdit } =
    await import('../dist/backend/modules/agent/subagents/personal/home-calendar.mjs')
  const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Ho_Chi_Minh',
  })
  const dayAfter = new Date(Date.now() + 2 * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Ho_Chi_Minh',
  })

  // 1. scope.ts recognizes batch cancel commands as 'manage' and NEVER as draft withdrawals
  assert.equal(isBatchCalendarCancelIntent('Hủy tất cả lịch ngày mai'), true)
  assert.equal(isBatchCalendarCancelIntent('Xóa hết lịch chiều nay'), true)
  assert.equal(calendarWriteIntent('Hủy tất cả lịch ngày mai'), 'manage')
  assert.equal(calendarDraftWithdrawal('Hủy tất cả lịch ngày mai'), false)
  assert.equal(calendarDraftFollowUp('Hủy tất cả lịch ngày mai'), false)
  assert.equal(calendarDraftWithdrawal('Thôi đừng tạo nữa'), true)

  // Stale completed cancel/edit proposal must NOT hijack "Hủy tất cả lịch ngày mai"
  const staleHistory = [
    {
      id: randomUUID(),
      message: 'Hủy lịch Đi khám cũ',
      response: {
        route: 'personal',
        calendarEpoch: 'epoch-old',
        answer: 'Bạn xem lại thay đổi bên dưới rồi xác nhận.',
        calendarEdit: {
          caseId: randomUUID(),
          etag: '"old-etag"',
          epoch: 'epoch-old',
          operation: 'cancel',
          incomplete: false,
          request: 'Hủy lịch Đi khám cũ',
        },
      },
    },
  ]
  assert.equal(recentCalendarEdit(staleHistory, 'Hủy tất cả lịch ngày mai'), undefined)

  // 2. Create draft detects overlap against in-app practice event & intra-batch overlap, while clear draft has no conflict key
  const practiceId1 = randomUUID()
  const practiceId2 = randomUUID()
  const practiceEvents = [
    {
      id: 'p-1',
      title: 'Đi khám test',
      location: 'BV 115',
      status: 'in-person',
      source: 'sample',
      practice: true,
      organizedHere: true,
      etag: 'practice-v1',
      startAt: `${tomorrow}T14:00:00+07:00`,
      endAt: `${tomorrow}T15:00:00+07:00`,
      casePath: `/ca-nhan/cuoc-hen/${practiceId1}`,
      caseVersion: 1,
    },
    {
      id: 'p-2',
      title: 'Họp nhóm chiều',
      location: 'Quận 1',
      status: 'in-person',
      source: 'sample',
      practice: true,
      organizedHere: true,
      etag: 'practice-v2',
      startAt: `${tomorrow}T16:30:00+07:00`,
      endAt: `${tomorrow}T17:30:00+07:00`,
      casePath: `/ca-nhan/cuoc-hen/${practiceId2}`,
      caseVersion: 2,
    },
    {
      id: 'demo-static',
      title: 'Lịch mẫu tĩnh',
      location: 'Quận 7',
      status: 'in-person',
      source: 'sample',
      startAt: `${tomorrow}T18:30:00+07:00`,
      endAt: `${tomorrow}T19:00:00+07:00`,
      casePath: `/ca-nhan/cuoc-hen/${randomUUID()}`,
      caseVersion: 1,
    },
  ]
  const practiceAppointments = {
    async loadCalendar() {
      return {
        source: 'sample',
        status: 'disconnected',
        canConnect: true,
        canWrite: false,
        epoch: null,
        events: practiceEvents,
      }
    },
    async readChatCases() {
      return []
    },
  }

  const createOverlapRes = await answerCalendar({
    message: 'Tạo lịch họp team ngày mai từ 14:30 đến 15:30',
    history: [],
    appointments: practiceAppointments,
    recipient: 'owner-conflict',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              intent: 'create',
              events: [
                {
                  title: 'Họp team',
                  start: `${tomorrow}T14:30`,
                  end: `${tomorrow}T15:30`,
                  location: 'Quận 3',
                },
              ],
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  assert.equal(createOverlapRes.actions[0]?.kind, 'create-calendar-event')
  assert.equal(createOverlapRes.actions[0]?.draft?.conflict?.status, 'overlap')
  assert.equal(createOverlapRes.actions[0]?.draft?.conflict?.urgency, 'urgent')
  assert.match(createOverlapRes.actions[0]?.draft?.conflict?.reason ?? '', /Đi khám test/)
  assert.match(createOverlapRes.answer, /Cảnh báo trùng lịch.*Đi khám test/)
  assert.equal(createOverlapRes.widgets?.[0]?.type, 'personal.calendar_diff')
  assert.equal(createOverlapRes.widgets?.[0]?.data.operation, 'create')
  assert.equal(createOverlapRes.widgets?.[0]?.proactive?.urgency, 'urgent')

  const createClearRes = await answerCalendar({
    message: 'Tạo lịch đọc sách ngày kia từ 09:00 đến 10:00',
    history: [],
    appointments: practiceAppointments,
    recipient: 'owner-conflict',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              intent: 'create',
              events: [{ title: 'Đọc sách', start: `${dayAfter}T09:00`, end: `${dayAfter}T10:00` }],
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  assert.equal('conflict' in (createClearRes.actions[0]?.draft ?? {}), false)

  // 3. Update single in-app practice event into overlapping slot surfaces proposal.conflict, widget.proactive, and practice endpoint
  const updateConflictRes = await answerCalendar({
    message: 'Dời lịch “Họp nhóm chiều” sang ngày mai 14:15 đến 15:15',
    history: [],
    appointments: practiceAppointments,
    recipient: 'owner-conflict',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              operation: 'update',
              changes: { start: `${tomorrow}T14:15`, end: `${tomorrow}T15:15` },
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  assert.equal(updateConflictRes.actions[0]?.kind, 'change-calendar-event')
  assert.equal(updateConflictRes.actions[0]?.proposal?.source, 'practice')
  assert.equal(updateConflictRes.actions[0]?.proposal?.conflict?.status, 'overlap')
  assert.match(updateConflictRes.answer, /Cảnh báo trùng lịch.*Đi khám test/)
  assert.equal(
    updateConflictRes.widgets?.[0]?.hitlActions?.[0]?.request?.endpoint,
    '/api/appointments/calendar/practice',
  )
  assert.equal(updateConflictRes.widgets?.[0]?.hitlActions?.[0]?.disabled, false)
  assert.match(updateConflictRes.widgets?.[0]?.proactive?.whyNow ?? '', /Đi khám test/)

  // 4. Batch cancel "Hủy tất cả lịch ngày mai" after stale pendingEdit returns HITL cards for ALL editable practice events & notes readonly
  const batchCancelRes = await answerCalendar({
    message: 'Hủy tất cả lịch ngày mai',
    history: staleHistory,
    appointments: practiceAppointments,
    recipient: 'owner-batch',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              answer: 'Mình tìm thấy các lịch ngày mai.',
              fields: ['start'],
              selected: [1, 2, 3],
              action: 'cancel-calendar',
              editScope: 'batch',
              editOperation: 'cancel',
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  assert.doesNotMatch(batchCancelRes.answer, /Cuộc hẹn vừa thay đổi/)
  assert.equal(batchCancelRes.actions.length, 2)
  assert.deepEqual(
    batchCancelRes.actions.map((a) => a.id),
    [practiceId1, practiceId2],
  )
  assert.ok(
    batchCancelRes.actions.every(
      (a) =>
        a.kind === 'change-calendar-event' &&
        a.proposal?.operation === 'cancel' &&
        a.proposal?.source === 'practice',
    ),
  )
  assert.equal(batchCancelRes.widgets?.length, 2)
  assert.match(batchCancelRes.answer, /Đi khám test.*Họp nhóm chiều/)
  assert.match(batchCancelRes.answer, /chỉ xem/)

  // Text "oke" after batch cancel MUST enforce button-only HITL without writing
  const batchConfirmAck = await answerCalendar({
    message: 'oke',
    history: [
      {
        id: randomUUID(),
        message: 'Hủy tất cả lịch ngày mai',
        response: { route: 'personal', ...batchCancelRes },
      },
    ],
    appointments: practiceAppointments,
    recipient: 'owner-batch',
  })
  assert.deepEqual(batchConfirmAck.actions, [])
  assert.match(batchConfirmAck.answer, /bấm nút xác nhận hủy trên từng thẻ/)

  // 5. Unmatched event lookup ("Mấy giờ mình phải đi Nhà Văn hóa Thanh Niên, trời có mưa không?" when only "Đi khám test" exists)
  const onlyExamAppointments = {
    async loadCalendar() {
      return {
        source: 'sample',
        status: 'disconnected',
        canConnect: true,
        canWrite: false,
        epoch: null,
        events: [practiceEvents[0]],
      }
    },
    async readChatCases() {
      return []
    },
  }

  // 5a. LLM returns unmatchedQuery='Nhà Văn hóa Thanh Niên', selected=[]
  const unmatchedLlm = await answerCalendar({
    message: 'Mấy giờ mình phải đi Nhà Văn hóa Thanh Niên, trời có mưa không?',
    history: [],
    appointments: onlyExamAppointments,
    recipient: 'owner-unmatched',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              answer:
                'Mình không tìm thấy cuộc hẹn nào tại Nhà Văn hóa Thanh Niên trong lịch hiện tại. Hiện bạn chỉ có lịch "Đi khám test".',
              fields: ['departure', 'rain'],
              selected: [],
              action: 'none',
              unmatchedQuery: 'Nhà Văn hóa Thanh Niên',
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  assert.deepEqual(unmatchedLlm.selected, [])
  assert.ok(!unmatchedLlm.actions.some((a) => a.kind === 'appointment'))
  assert.match(unmatchedLlm.answer, /Văn hóa Thanh Niên/)
  assert.doesNotMatch(unmatchedLlm.answer, /xác nhận điểm đi/i)

  // 5b. Harness anti-hallucination guard clears selected=[1] if weak LLM mistakenly selects unrelated "Đi khám test"
  const unmatchedHarnessGuard = await answerCalendar({
    message: 'Mấy giờ mình phải đi Nhà Văn hóa Thanh Niên, trời có mưa không?',
    history: [],
    appointments: onlyExamAppointments,
    recipient: 'owner-unmatched',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              answer: 'Bạn xác nhận điểm đi cho Đi khám test nhé.',
              fields: ['departure', 'rain'],
              selected: [1],
              action: 'open',
            }),
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      }),
    }),
  })
  assert.deepEqual(unmatchedHarnessGuard.selected, [])
  assert.ok(!unmatchedHarnessGuard.actions.some((a) => a.kind === 'appointment'))
  assert.match(unmatchedHarnessGuard.answer, /không tìm thấy.*Văn hóa Thanh Niên/i)
  assert.match(unmatchedHarnessGuard.answer, /Đi khám test/)
  assert.doesNotMatch(unmatchedHarnessGuard.answer, /xác nhận điểm đi/i)

  // 5c. Offline fallback (PAPA_AI=0) also refuses to fall back to unrelated candidates[0]
  const prevAi = process.env.PAPA_AI
  process.env.PAPA_AI = '0'
  t.after(() => {
    if (prevAi === undefined) delete process.env.PAPA_AI
    else process.env.PAPA_AI = prevAi
  })
  const unmatchedOffline = await answerCalendar({
    message: 'Mấy giờ mình phải đi Nhà Văn hóa Thanh Niên, trời có mưa không?',
    history: [],
    appointments: onlyExamAppointments,
    recipient: 'owner-unmatched',
  })
  assert.deepEqual(unmatchedOffline.selected, [])
  assert.ok(!unmatchedOffline.actions.some((a) => a.kind === 'appointment'))
  assert.match(unmatchedOffline.answer, /không tìm thấy.*Văn hóa Thanh Niên/i)

  // 6. Schedule overview handles empty weekend availability cleanly via personal.schedule_overview
  const prevModelAi = process.env.PAPA_AI
  process.env.PAPA_AI = '0'
  t.after(() => {
    if (prevModelAi === undefined) delete process.env.PAPA_AI
    else process.env.PAPA_AI = prevModelAi
  })
  const weekendOverview = await answerCalendar({
    message: 'Cuối tuần mình rảnh lúc nào để đi sự kiện?',
    history: [],
    appointments: onlyExamAppointments,
    recipient: 'owner-weekend-overview',
  })
  assert.equal(weekendOverview.widgets?.[0]?.type, 'personal.schedule_overview')
  assert.equal(weekendOverview.widgets?.[0]?.data.rangeLabel, 'Cuối tuần này')
  assert.ok(weekendOverview.widgets?.[0]?.data.freeSummary)
  assert.equal(weekendOverview.widgets?.[0]?.hitlActions?.[0]?.kind, 'chat_prompt')
})

test('P1 fixes: offline batch cancel scopes strictly by Vietnam weekday/date and clarifies unresolved ranges; negated send never blocks personal calendar queries', async (t) => {
  const { routeAgentChat, targetedUnsupportedAnswer } =
    await import('../dist/backend/modules/agent/routing/scope.js')
  const { decideHome } = await import('../dist/backend/modules/agent/routing/home-decision.mjs')

  // 1. Offline batch cancel date scope (PAPA_AI=0): Friday vs Saturday + DD/MM + unresolved "tuần sau" / invalid date
  const vnDate = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  })
  const todayKey = vnDate.format(Date.now())
  const todayDow = new Date(`${todayKey}T12:00:00+07:00`).getUTCDay()
  let friOffset = (5 - todayDow + 7) % 7
  if (friOffset === 0 && Date.parse(`${todayKey}T21:00:00+07:00`) <= Date.now()) friOffset = 7
  const addVnDays = (days) =>
    vnDate.format(Date.parse(`${todayKey}T12:00:00+07:00`) + days * 86_400_000)
  const fridayKey = addVnDays(friOffset)
  const saturdayKey = addVnDays(friOffset + 1)
  const [, satM, satD] = saturdayKey.split('-')
  const fridayId = randomUUID()
  const saturdayId = randomUUID()

  const weekdayAppointments = {
    async loadCalendar() {
      return {
        source: 'sample',
        status: 'disconnected',
        canConnect: true,
        canWrite: false,
        epoch: null,
        events: [
          {
            id: 'fri-1',
            title: 'Họp tổng kết thứ Sáu',
            location: 'Quận 1',
            status: 'in-person',
            source: 'sample',
            practice: true,
            organizedHere: true,
            etag: 'practice-v1',
            startAt: `${fridayKey}T21:00:00+07:00`,
            endAt: `${fridayKey}T22:00:00+07:00`,
            casePath: `/ca-nhan/cuoc-hen/${fridayId}`,
            caseVersion: 1,
          },
          {
            id: 'sat-1',
            title: 'Cà phê cuối tuần thứ Bảy',
            location: 'Quận 3',
            status: 'in-person',
            source: 'sample',
            practice: true,
            organizedHere: true,
            etag: 'practice-v1',
            startAt: `${saturdayKey}T10:00:00+07:00`,
            endAt: `${saturdayKey}T11:00:00+07:00`,
            casePath: `/ca-nhan/cuoc-hen/${saturdayId}`,
            caseVersion: 1,
          },
        ],
      }
    },
    async readChatCases() {
      return []
    },
  }

  const prevAi = process.env.PAPA_AI
  process.env.PAPA_AI = '0'
  t.after(() => {
    if (prevAi === undefined) delete process.env.PAPA_AI
    else process.env.PAPA_AI = prevAi
  })

  const fridayOnly = await answerCalendar({
    message: 'Hủy tất cả lịch thứ Sáu',
    history: [],
    appointments: weekdayAppointments,
    recipient: 'owner-p1-scope',
  })
  assert.equal(fridayOnly.actions.length, 1)
  assert.equal(fridayOnly.actions[0]?.kind, 'change-calendar-event')
  assert.equal(fridayOnly.actions[0]?.id, fridayId)
  assert.equal(fridayOnly.actions[0]?.proposal?.operation, 'cancel')
  assert.ok(!fridayOnly.actions.some((a) => a.id === saturdayId))

  const satByDate = await answerCalendar({
    message: `Hủy tất cả lịch ngày ${satD}/${satM}`,
    history: [],
    appointments: weekdayAppointments,
    recipient: 'owner-p1-scope',
  })
  assert.equal(satByDate.actions.length, 1)
  assert.equal(satByDate.actions[0]?.id, saturdayId)
  assert.equal(satByDate.actions[0]?.proposal?.operation, 'cancel')

  const nextWeekClarify = await answerCalendar({
    message: 'Hủy tất cả lịch tuần sau',
    history: [],
    appointments: weekdayAppointments,
    recipient: 'owner-p1-scope',
  })
  assert.ok(!nextWeekClarify.actions.some((a) => a.kind === 'change-calendar-event'))
  assert.ok(nextWeekClarify.actions.some((a) => a.kind === 'open-calendar'))
  assert.deepEqual(nextWeekClarify.selected, [])
  assert.match(nextWeekClarify.answer, /tuần sau/i)

  const invalidDateClarify = await answerCalendar({
    message: 'Hủy tất cả lịch ngày 31/02',
    history: [],
    appointments: weekdayAppointments,
    recipient: 'owner-p1-scope',
  })
  assert.ok(!invalidDateClarify.actions.some((a) => a.kind === 'change-calendar-event'))
  assert.deepEqual(invalidDateClarify.selected, [])

  // 2. Negated direct-send phrases do NOT block valid calendar queries while genuine unsupported prompts stay blocked
  assert.equal(
    targetedUnsupportedAnswer('Tôi không muốn nhắn tin cho Lan, chỉ xem lịch ngày mai'),
    undefined,
  )
  assert.equal(
    targetedUnsupportedAnswer('Đừng gửi email cho mọi người, xem lịch ngày mai giúp mình'),
    undefined,
  )
  assert.equal(
    targetedUnsupportedAnswer(
      'Mình không muốn nhắn tin hay gửi email cho Lan, chỉ xem lịch ngày mai',
    ),
    undefined,
  )
  assert.deepEqual(routeAgentChat('Tôi không muốn nhắn tin cho Lan, chỉ xem lịch ngày mai'), {
    kind: 'personal',
  })

  assert.match(
    targetedUnsupportedAnswer('Nhắn giúp mình cho mọi người là mình tới trễ 10 phút') ?? '',
    /10 phút/,
  )
  assert.match(targetedUnsupportedAnswer('Đặt vé máy bay đi Hà Nội giúp mình') ?? '', /vé máy bay/)
  assert.match(
    targetedUnsupportedAnswer('Viết thuật toán Dijkstra bằng Python') ?? '',
    /viết hoặc chạy mã/,
  )

  // 3. decideHome exposes 'unsupported' criterion and returns it cleanly
  const prevKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY
  const prevProvider = process.env.PAPA_AI_PROVIDER
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-decision-key'
  process.env.PAPA_AI_PROVIDER = 'google'
  t.after(() => {
    if (prevKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = prevKey
    if (prevProvider === undefined) delete process.env.PAPA_AI_PROVIDER
    else process.env.PAPA_AI_PROVIDER = prevProvider
  })
  let decisionCriteriaKeys = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body)
    decisionCriteriaKeys = Object.keys(body.questions.home_intent.criteria)
    return Response.json({ answers: { home_intent: { choice: 'unsupported', confidence: 0.94 } } })
  })
  const decided = await decideHome(
    { message: 'Đặt vé máy bay cho mình', topics: [], hasAppointmentFocus: false },
    new AbortController().signal,
  )
  assert.equal(decided, 'unsupported')
  assert.ok(decisionCriteriaKeys.includes('unsupported'))

  // 4. Home follows semantic decisions on negated sends and falls back when AI is unavailable.
  const tomorrowKey = addVnDays(1)
  const tomorrowId = randomUUID()
  const mockCal = {
    async loadCalendar() {
      return {
        source: 'sample',
        status: 'disconnected',
        canConnect: true,
        canWrite: false,
        epoch: null,
        events: [
          {
            id: 'tmr-1',
            title: 'Họp định kỳ sáng mai',
            location: 'Quận 1',
            status: 'in-person',
            source: 'sample',
            practice: true,
            organizedHere: true,
            etag: 'practice-v1',
            startAt: `${tomorrowKey}T09:00:00+07:00`,
            endAt: `${tomorrowKey}T10:00:00+07:00`,
            casePath: `/ca-nhan/cuoc-hen/${tomorrowId}`,
            caseVersion: 1,
          },
        ],
      }
    },
    async readChatCases() {
      return []
    },
  }

  const offlineApp = Fastify()
  registerHomeChat(offlineApp, createGuests(), null, mockCal)
  const decisionApp = Fastify()
  const seenDecisions = []
  registerHomeChat(decisionApp, createGuests(), null, mockCal, {
    homeDecision: async (input) => {
      seenDecisions.push(input.message)
      if (input.message.includes('xem lịch ngày mai')) return 'personal'
      return 'unsupported'
    },
  })
  try {
    const offlineNegated = await offlineApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        id: randomUUID(),
        message: 'Tôi không muốn nhắn tin cho Lan, chỉ xem lịch ngày mai',
      },
    })
    assert.equal(offlineNegated.statusCode, 200)
    assert.equal(offlineNegated.json().response.route, 'general')
    assert.equal(offlineNegated.json().response.source, 'fallback')
    assert.deepEqual(offlineNegated.json().response.actions, [])

    const decisionNegated = await decisionApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        id: randomUUID(),
        message: 'Tôi không muốn nhắn tin cho Lan, chỉ xem lịch ngày mai',
      },
    })
    assert.equal(decisionNegated.statusCode, 200)
    assert.equal(decisionNegated.json().response.route, 'personal')
    assert.equal(
      decisionNegated.json().response.actions.find((a) => a.kind === 'appointment')?.id,
      tomorrowId,
    )

    // Borderline phrase where targetedUnsupportedAnswer matches, but homeDecision runs first and routes to personal
    const decisionOverride = await decisionApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message: 'Gửi tin nhắn cho Lan? Không, xem lịch ngày mai thôi' },
    })
    assert.equal(decisionOverride.statusCode, 200)
    assert.equal(decisionOverride.json().response.route, 'personal')
    assert.ok(seenDecisions.includes('Gửi tin nhắn cho Lan? Không, xem lịch ngày mai thôi'))

    // Genuine unsupported request with homeDecision returning 'unsupported' returns the targeted limitation
    const genuineBlocked = await decisionApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        id: randomUUID(),
        message: 'Nhắn giúp mình cho mọi người là mình tới trễ 10 phút',
      },
    })
    assert.equal(genuineBlocked.statusCode, 200)
    assert.equal(genuineBlocked.json().response.route, 'general')
    assert.equal(genuineBlocked.json().response.source, 'decision')
    assert.match(genuineBlocked.json().response.answer, /chưa hỗ trợ yêu cầu này/)
    assert.deepEqual(genuineBlocked.json().response.actions, [])
  } finally {
    await offlineApp.close()
    await decisionApp.close()
  }
})
