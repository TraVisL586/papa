import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { createFinanceTurnDecision } from '../dist/backend/modules/agent/subagents/finance/turn-decision.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { forecastCashflow } from '../dist/backend/modules/wallet/forecast.mjs'
import { cashflowMessage } from '../dist/backend/modules/wallet/notice.mjs'
import { GenerativeWidgetSchema } from '../dist/shared/generative-ui.js'

const now = new Date('2026-11-30T05:00:00Z')
const recurring = [
  ...['09', '10', '11'].map((month) => ({
    label: 'Chủ nhà',
    date: `2026-${month}-01`,
    amountVnd: -1_000_000,
  })),
  ...['09', '10', '11'].map((month) => ({
    label: 'Dịch vụ nhạc Mẫu',
    date: `2026-${month}-02`,
    amountVnd: -149_000,
  })),
].map(({ date, ...entry }, index) => ({
  ...entry,
  id: 'entry-' + index,
  occurredAt: date + 'T05:00:00Z',
  status: 'posted',
}))
const wallet = {
  revision: 1,
  balanceVnd: 700_000,
  pendingIncomingVnd: 500_000,
  source: 'simulated',
  bills: [],
  transactions: recurring,
}

test('separates first and largest daily shortfalls and keeps older cards valid', () => {
  const forecast = forecastCashflow(wallet, {}, now)
  const projection = forecast.history.estimatedForecast
  assert.deepEqual(
    [projection.firstShortfallVnd, projection.firstShortfallDate],
    [300_000, '2026-12-01'],
  )
  assert.deepEqual([projection.shortfallVnd, projection.peakShortfallDate], [449_000, '2026-12-02'])
  assert.match(cashflowMessage(forecast).message, /300\.000.*01\/12\/2026/)
  assert.doesNotMatch(cashflowMessage(forecast).message, /449\.000/)
  assert.equal(
    forecastCashflow(wallet, { pendingCreditVnd: 500_000 }, now).history.estimatedForecast.status,
    'enough',
  )
  const known = forecastCashflow(
    {
      ...wallet,
      transactions: [],
      bills: [
        { id: 'a', dueDate: '2026-12-01', amountVnd: 800_000 },
        { id: 'b', dueDate: '2026-12-01', amountVnd: 50_000 },
        { id: 'c', dueDate: '2026-12-02', amountVnd: 100_000 },
        { id: 'd', dueDate: '2026-12-03', amountVnd: 0 },
      ],
    },
    {},
    now,
  )
  assert.deepEqual([known.firstShortfallVnd, known.firstShortfallDate], [150_000, '2026-12-01'])
  assert.deepEqual([known.shortfallVnd, known.peakShortfallDate], [250_000, '2026-12-02'])
})

test('Decision sends prior visible context, supports two intents and limits references to supplied turns', async () => {
  const recent = [
    {
      id: 'turn_0',
      message: 'Xem ví',
      answer: 'Dự kiến thiếu 449.000 ₫',
      forecast: { first: { amountVnd: 300000 } },
    },
  ]
  let reference = 'turn_0'
  const decision = createFinanceTurnDecision({
    env: { GEMINI_DECISION_API_KEY: 'test-only' },
    fetcher: async (_url, options) => {
      const payload = JSON.parse(options.body)
      assert.deepEqual(JSON.parse(payload.input).recent, recent)
      assert.deepEqual(Object.keys(payload.questions.reference.criteria), [
        'none',
        'unclear',
        'turn_0',
      ])
      const selected = (choice) => ({ choice, confidence: 1 })
      return Response.json({
        answers: {
          primary: selected('explain_forecast'),
          secondary: selected('advice'),
          reference: selected(reference),
        },
      })
    },
  })
  const choose = () =>
    decision(
      { message: 'Sao thiếu và nên làm gì?', goal: 'Giải thích và tư vấn', recent },
      new AbortController().signal,
    )
  assert.deepEqual(await choose(), { intents: ['explain_forecast', 'advice'], reference: 'turn_0' })
  reference = 'unclear'
  assert.deepEqual(await choose(), { intents: ['clarify'] })
})

test('Home passes the prior forecast to Finance Decision and fallback follows the current question', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  let current = wallet
  let next = { intents: ['refresh_forecast'] }
  let providerFailure = 503
  let decisionFailure = false
  let latestInput
  let modelCalls = 0
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeDecision: async (input) => {
      latestInput = input
      if (decisionFailure) throw new DOMException('Decision timeout', 'TimeoutError')
      return next
    },
    financeReaders: () => ({
      wallet: async () => current,
      cases: async () => [],
      case: async () => null,
      now: () => now,
    }),
    financeModel: new MockLanguageModelV3({
      doGenerate: ({ prompt }) => {
        modelCalls++
        if (providerFailure === 503)
          throw Object.assign(new Error('Provider unavailable'), { statusCode: 503 })
        if (providerFailure === 'timeout') throw new DOMException('Model timeout', 'TimeoutError')
        const context = JSON.parse(prompt.findLast((item) => item.role === 'user').content[0].text)
        assert.equal(context.decision.intents[0], 'advice')
        assert.ok(context.recent.at(-1).answer)
        assert.match(context.decisionEvidence, /hoãn|giảm/)
        return {
          content: [{ type: 'text', text: 'Bạn có thể rà các khoản chi linh hoạt.' }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        }
      },
    }),
  })
  const conversationId = randomUUID()
  let cookie
  async function query(message, conversation = conversationId) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: cookie ? { cookie } : {},
      payload: { id: randomUUID(), conversationId: conversation, message },
    })
    assert.equal(response.statusCode, 200, response.body)
    cookie ??= response.headers['set-cookie'].split(';')[0]
    return response.json().response
  }
  const first = await query('Bạn nghĩ tôi có nên sống tiết kiệm không?')
  const card = first.widgets[0]
  assert.equal(card.data.historyProjection.firstShortfallVnd, 300_000)
  const legacy = structuredClone(card)
  delete legacy.data.historyProjection.firstShortfallVnd
  delete legacy.data.historyProjection.peakShortfallDate
  assert.ok(GenerativeWidgetSchema.safeParse(legacy).success)

  next = { intents: ['explain_forecast'], reference: 'turn_0' }
  const explanation = await query('ủa tại sao thiếu')
  assert.equal(latestInput.recent[0].answer, first.answer)
  assert.equal(latestInput.recent[0].displayedProjection.shortfallVnd, 449_000)
  assert.match(
    explanation.answer,
    /Chủ nhà.*300\.000.*01\/12.*449\.000.*02\/12.*Dịch vụ nhạc.*500\.000/,
  )

  next = { intents: ['advice'], reference: 'turn_0' }
  providerFailure = 'timeout'
  const advice = await query('Vậy nên làm gì trước?')
  assert.match(advice.answer, /Bắt đầu.*Chủ nhà.*hoãn/)
  assert.notEqual(advice.answer, explanation.answer)

  next = { intents: ['pending_scenario'] }
  const hypothetical = await query('Nếu toàn bộ tiền chờ về kịp thì sao?')
  assert.match(hypothetical.answer, /500\.000.*không hụt/)
  assert.equal(hypothetical.finance.pendingIncomingVnd, 500_000)
  assert.equal(hypothetical.finance.balanceVnd, 700_000)

  current = { ...wallet, revision: 2, balanceVnd: 1_500_000 }
  next = { intents: ['explain_forecast'], reference: 'turn_0' }
  const previous = await query('449.000 trước đó từ đâu ra?')
  assert.match(previous.answer, /vừa xem.*449\.000.*hiện tại.*chưa có dấu hiệu thiếu/)
  assert.equal(previous.financeBasis.walletRevision, 2)

  providerFailure = null
  next = { intents: ['advice'] }
  assert.match((await query('Mình nên cân nhắc gì?')).answer, /rà các khoản chi/)
  const modelCallsBeforeClarification = modelCalls
  next = { intents: ['clarify'] }
  assert.match(
    (await query('Cái đó tính sao?', randomUUID())).answer,
    /Bạn muốn mình xem khoản nào/,
  )
  assert.deepEqual(latestInput.recent, [])
  assert.equal(modelCalls, modelCallsBeforeClarification)

  decisionFailure = true
  providerFailure = 503
  const degraded = await query('Còn khoản đó?', randomUUID())
  assert.match(degraded.answer, /chưa xác định được yêu cầu/)
  assert.equal(degraded.widgets?.length ?? 0, 0)
  assert.doesNotMatch(degraded.answer, /Bắt đầu|hoãn/)
})
