import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { studioScenario } from '../dist/backend/modules/wallet/studio-scenarios.mjs'
import { forecastCashflow } from '../dist/backend/modules/wallet/forecast.mjs'
import { budgetWidget } from '../dist/backend/modules/wallet/widgets.mjs'
import { createFinanceTurnDecision } from '../dist/backend/modules/agent/subagents/finance/turn-decision.mjs'

const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }
const text = (value) => ({
  content: [{ type: 'text', text: value }],
  finishReason: { unified: 'stop' },
  usage,
})
const call = (toolName, input) => ({
  content: [
    { type: 'tool-call', toolName, toolCallId: randomUUID(), input: JSON.stringify(input) },
  ],
  finishReason: { unified: 'tool-calls' },
  usage,
})
const delegate = (domain, goal, completeTurn = true) =>
  call('delegate_task', { tasks: [{ domain, goal }], completeTurn })
const promptBody = (prompt) =>
  JSON.parse(prompt.findLast((item) => item.role === 'user').content[0].text)
const wallet = (revision = 1, balanceVnd = 500_000) => ({
  revision,
  balanceVnd,
  source: 'simulated',
  pendingIncomingVnd: 0,
  transactions: [],
  bills: [
    {
      id: 'electricity',
      label: 'Tiền điện',
      dueDate: '2026-11-30',
      amountVnd: 900_000,
      paid: false,
    },
  ],
})
const financeReaders = (read) => ({
  wallet: read,
  cases: async () => [],
  case: async () => null,
  now: () => new Date('2026-11-30T04:00:00Z'),
})
const sample = studioScenario('all-finance-ucs', '2026-11-30')
const recurringWallet = {
  ...wallet(1, 700_000),
  financeStudio: { anchorDate: sample.anchorDate },
  transactions: sample.entries,
  bills: Object.entries(sample.bills).map(([id, bill]) => ({ id, label: id, ...bill })),
}

test('budget card reports estimated shortfall while preserving the known bills balance', () => {
  const card = budgetWidget(
    recurringWallet,
    forecastCashflow(recurringWallet, { amountVnd: 189_000 }),
  ).data
  assert.equal(card.itemCostVnd, 189_000)
  assert.equal(card.remainingAfterBillsVnd, 511_000)
  assert.equal(card.verdict, 'estimated_shortfall')
  assert.equal(card.historyProjection.firstShortfallDate, '2026-12-01')
  assert.ok(card.historyProjection.firstShortfallVnd > 0)
})

const spendingCases = [
  [
    'Nếu chi 200.000 ₫ thì ví có đủ tiền cho các khoản sắp tới không?',
    'check_wallet_budget',
    { itemCostVnd: 200_000 },
    200_000,
  ],
  [
    'Nếu chi 200.000 ₫ với trần 150.000 ₫ thì sao?',
    'check_wallet_budget',
    { itemCostVnd: 200_000, budgetCapVnd: 150_000 },
    200_000,
  ],
  [
    'Mua thêm một món hai trăm nghìn thì tiền nhà kỳ tới có bị hụt?',
    'simulate_purchase_impact',
    { amountVnd: 200_000 },
    200_000,
  ],
  ['Giữ nguyên ví, đừng giả lập chi 200.000 ₫. Xem dự báo hiện tại thôi.', null, null, 0],
]
for (const [message, toolName, input, amountVnd] of spendingCases) {
  test(`Home budget card keeps the selected forecast for ${message}`, async (t) => {
    const app = Fastify()
    t.after(() => app.close())
    const financeModel = new MockLanguageModelV3({
      doGenerate: [
        ...(toolName ? [call(toolName, input)] : []),
        call('forecast_cashflow', { days: 7 }),
        text('Ví có thể thiếu tiền.'),
      ],
    })
    registerHomeChat(app, createGuests(), null, null, {
      homeDecision: () => 'finance',
      financeModel,
      ...(toolName === null && {
        financeDecision: async () => ({ intents: ['refresh_forecast'] }),
      }),
      financeReaders: () => financeReaders(async () => recurringWallet),
    })
    const result = await send(app, message)
    const card = result.widgets.find((widget) => widget.type === 'finance.budget_bar').data
    assert.equal(card.itemCostVnd, amountVnd)
    assert.equal(card.budgetCapVnd, input?.budgetCapVnd ?? null)
    assert.equal(
      card.verdict,
      input?.budgetCapVnd === undefined ? 'estimated_shortfall' : 'over_budget',
    )
    assert.equal(result.finance.forecast.amountVnd, amountVnd)
  })
}
async function send(app, message, cookie, conversationId) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers: cookie ? { cookie } : {},
    payload: { id: randomUUID(), message, ...(conversationId && { conversationId }) },
  })
  assert.equal(response.statusCode, 200, response.body)
  return {
    ...response.json().response,
    cookie: response.headers['set-cookie']?.split(';')[0] ?? cookie,
  }
}

test('Home validates a recognized purchase even if the answer model only reads the wallet', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const financeModel = new MockLanguageModelV3({
    doGenerate: [call('get_finance_snapshot', {}), text('Ví đủ cho khoản chi.')],
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeModel,
    financeDecision: async () => ({
      intents: ['purchase_check'],
      purchase: { kind: 'amount', amountVnd: 200_000, budgetCapVnd: 150_000 },
    }),
    financeReaders: () => financeReaders(async () => recurringWallet),
  })
  const result = await send(app, 'Chi 200.000 ₫ với trần 150.000 ₫ thì sao?')
  const card = result.widgets.find((widget) => widget.type === 'finance.budget_bar').data
  assert.equal(card.itemCostVnd, 200_000)
  assert.equal(card.verdict, 'over_budget')
  assert.equal(card.historyProjection.status, 'short')
  assert.match(result.answer, /vượt trần.*50\.000/)
})

test('Home resolves a purchase through the semantic decision and structured model output', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const financeDecision = createFinanceTurnDecision({
    env: { GEMINI_DECISION_API_KEY: 'fixture' },
    fetcher: async (_url, options) => {
      assert.ok(JSON.parse(options.body).questions.primary.criteria.purchase_check)
      return Response.json({ answers: { primary: { choice: 'purchase_check', confidence: 1 } } })
    },
  })
  const financeModel = new MockLanguageModelV3({
    doGenerate: async ({ prompt, responseFormat }) => {
      assert.equal(responseFormat.type, 'json')
      assert.match(
        prompt.findLast((item) => item.role === 'user').content[0].text,
        /hai trăm nghìn/,
      )
      return text(JSON.stringify({ kind: 'amount', amountVnd: 200_000, budgetCapVnd: null }))
    },
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeDecision,
    financeModel,
    financeReaders: () => financeReaders(async () => recurringWallet),
  })
  const res = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { accept: 'application/x-ndjson' },
    payload: {
      id: randomUUID(),
      message: 'Mua thêm món hai trăm nghìn thì cuối tháng còn đủ tiền không?',
    },
  })
  assert.equal(res.statusCode, 200, res.body)
  const events = res.body
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const earlyCards = events.filter(
    (event) => event.type === 'widget' && event.widget.type === 'finance.budget_bar',
  )
  assert.ok(earlyCards.every((event) => event.widget.data.itemCostVnd === 200_000))
  const final = events.at(-1)
  const response = (final.payload ?? final).response
  const card = response.widgets?.find((widget) => widget.type === 'finance.budget_bar')
  assert.equal(card?.data.itemCostVnd, 200_000, response.answer)
  assert.equal(card.data.verdict, 'estimated_shortfall')
})

test('Home withholds the budget card and safety conclusions when checking a purchase fails', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeDecision: async () => ({
      intents: ['purchase_check'],
      purchase: { kind: 'amount', amountVnd: 200_000 },
    }),
    financeReaders: () =>
      financeReaders(async () => {
        throw new Error('Wallet fixture unavailable')
      }),
  })
  const res = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { accept: 'application/x-ndjson' },
    payload: { id: randomUUID(), message: 'Chi 200.000 ₫ được không?' },
  })
  assert.equal(res.statusCode, 200)
  assert.match(res.body, /chưa kiểm được khoản chi/i)
  assert.doesNotMatch(res.body, /finance\.budget_bar|ví đủ/i)
})

test('Home still checks a purchase when the optional decision service is unavailable', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const financeModel = new MockLanguageModelV3({
    doGenerate: async ({ prompt, responseFormat }) => {
      if (responseFormat?.type !== 'json') return text('Mình đã đọc ví.')
      const { message } = promptBody(prompt)
      const baseline = message === 'Xem dự báo hiện tại, bỏ qua khoản 200.000 ₫.'
      return text(
        JSON.stringify({
          kind: baseline ? 'other' : 'amount',
          amountVnd: baseline ? null : 200_000,
          budgetCapVnd: null,
        }),
      )
    },
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeModel,
    financeDecision: async ({ message }) => {
      if (message === 'Chi 200.000 ₫ được không?')
        throw new DOMException('Decision timed out', 'TimeoutError')
    },
    financeReaders: () => financeReaders(async () => recurringWallet),
  })
  for (const message of ['Chi thêm hai trăm nghìn thì có ổn không?', 'Chi 200.000 ₫ được không?']) {
    const result = await send(app, message)
    const card = result.widgets?.find((widget) => widget.type === 'finance.budget_bar')
    assert.equal(card?.data.itemCostVnd, 200_000)
    assert.equal(card.data.verdict, 'estimated_shortfall')
    assert.match(result.answer, /có thể bắt đầu thiếu/)
  }
  const baseline = await send(app, 'Xem dự báo hiện tại, bỏ qua khoản 200.000 ₫.')
  assert.equal(
    baseline.widgets?.find((widget) => widget.type === 'finance.budget_bar')?.data.itemCostVnd,
    0,
  )
})

test('Home includes the current purchase in the pending-income scenario', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const scenario = {
    ...wallet(),
    pendingIncomingVnd: 150_000,
    bills: [
      {
        id: 'electricity',
        label: 'Tiền điện',
        dueDate: '2026-11-30',
        amountVnd: 600_000,
        paid: false,
      },
    ],
  }
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeDecision: async () => ({
      intents: ['purchase_check', 'pending_scenario'],
      purchase: { kind: 'amount', amountVnd: 200_000 },
    }),
    financeReaders: () => financeReaders(async () => scenario),
  })
  const result = await send(app, 'Nếu mua thêm 200.000 ₫ và tiền đang chờ về hết thì sao?')
  assert.match(result.answer, /Nếu toàn bộ 150\.000 ₫.*thiếu 150\.000 ₫/)
  assert.equal(result.finance.forecast.amountVnd, 200_000)
})

test('Home discards a structured purchase forecast if the cart revision changes', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  let cartReads = 0
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeDecision: async () => ({ intents: ['purchase_check'], purchase: { kind: 'cart' } }),
    financeReaders: () => ({
      ...financeReaders(async () => recurringWallet),
      cart: async () => ({ revision: ++cartReads, amountVnd: 200_000 }),
    }),
  })
  const result = await send(app, 'Ví có đủ để mua giỏ này không?')
  assert.match(result.answer, /vừa thay đổi/)
  assert.equal(result.widgets?.length ?? 0, 0)
})

test('Home asks for a missing purchase amount before reading the wallet', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  let reads = 0
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeDecision: async () => ({ intents: ['purchase_check'], purchase: { kind: 'clarify' } }),
    financeReaders: () =>
      financeReaders(async () => {
        reads++
        return recurringWallet
      }),
  })
  const result = await send(app, 'Tính xem nếu mua món đó thì ví còn đủ không?')
  assert.match(result.answer, /khoản chi bao nhiêu/i)
  assert.equal(result.widgets?.length ?? 0, 0)
  assert.equal(reads, 0)
})

test('Home keeps Finance grounded during a provider timeout and understands the follow-up', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  let modelCalls = 0
  let walletReads = 0
  const decision = ({ topics }) => (topics.length ? 'clarify' : 'finance')
  const homeModel = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) => {
      const { message, topics } = promptBody(prompt)
      assert.equal(topics.at(-1).answer, undefined)
      assert.equal(topics.at(-1).financeThread, 'known-shortfall')
      if (message.startsWith('Viết lại')) return text('Bạn có thể bắt đầu từ đâu?')
      return delegate('finance', message)
    },
  })
  const financeModel = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) => {
      if (++modelCalls === 1) throw new DOMException('Fixture timeout', 'TimeoutError')
      const { recent, snapshot } = promptBody(prompt)
      assert.match(recent.at(-1).answer, /hoãn|ưu tiên/)
      assert.equal(snapshot.balanceVnd, 550_000)
      return text('Hãy ưu tiên tiền điện rồi mới cân nhắc chi thêm.')
    },
  })
  let current = wallet()
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: decision,
    homeModel,
    financeModel,
    financeDecision: async () => ({ intents: ['advice'] }),
    financeReaders: () =>
      financeReaders(async () => {
        walletReads++
        return current
      }),
  })
  const first = await send(app, 'Bạn nghĩ tôi có nên sống tiết kiệm hơn không?')
  assert.match(first.answer, /hoãn|ưu tiên/)
  current = wallet(2, 550_000)
  const followUp = await send(app, 'Vậy bắt đầu từ đâu?', first.cookie)
  assert.equal(followUp.route, 'finance')
  assert.equal(followUp.financeBasis.walletRevision, 2)
  assert.match(followUp.answer, /ưu tiên tiền điện/)
  const readsAfterAdvice = walletReads
  const rewrite = await send(app, 'Viết lại câu “Vậy bắt đầu từ đâu?”', first.cookie)
  assert.equal(rewrite.route, 'general')
  assert.equal(walletReads, readsAfterAdvice)
})

test('Home never supplies private Finance prose to a downstream Shopping task', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const guest = createGuests()
  let current = wallet(1, 700_000)
  const model = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) => {
      const results = prompt.filter((item) => item.role === 'tool')
      if (!results.length) return delegate('finance', 'Đọc số dư', false)
      current = wallet(2, 123_000)
      assert.doesNotMatch(JSON.stringify(results), /700[.,]000/)
      return delegate('shopping', 'Tìm giỏ theo đề bài')
    },
  })
  const financeModel = new MockLanguageModelV3({
    doGenerate: async () => text('Số dư hiện tại là 700.000 ₫.'),
  })
  registerShopping(app, guest, null, undefined, {
    chat: { run: async () => ({ reply: 'Đây là kết quả Shopping riêng.' }) },
  })
  registerHomeChat(app, guest, null, null, {
    homeModel: model,
    financeModel,
    financeReaders: () => financeReaders(async () => current),
  })
  const result = await send(app, 'Kiểm tra ví và tìm giỏ hàng')
  assert.deepEqual(result.tasks, [
    { domain: 'finance', status: 'stale' },
    { domain: 'shopping', status: 'ok' },
  ])
  assert.doesNotMatch(result.answer, /700[.,]000/)
})

test('Finance commits against the first cart revision used by its tools', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  let cartReads = 0
  const simulate = () => call('simulate_purchase_impact', { useCurrentCart: true })
  const financeModel = new MockLanguageModelV3({
    doGenerate: [simulate(), simulate(), text('Ví đủ cho giỏ 100.000 ₫.')],
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeModel,
    financeReaders: () => ({
      ...financeReaders(async () => wallet()),
      cart: async () =>
        ++cartReads === 1
          ? { revision: 1, amountVnd: 100_000 }
          : { revision: 2, amountVnd: 600_000 },
    }),
  })
  const result = await send(app, 'Ví có đủ cho giỏ này không?')
  assert.match(result.answer, /vừa thay đổi/)
  assert.equal(result.financeBasis, undefined)
})

test('Finance reports empty cart through the Shopping reader used for the same session', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const guest = createGuests()
  const shopping = registerShopping(app, guest)
  const financeModel = new MockLanguageModelV3({
    doGenerate: [
      call('simulate_purchase_impact', { useCurrentCart: true }),
      text('Theo dữ liệu giỏ, ví đủ.'),
    ],
  })
  registerHomeChat(app, guest, null, null, {
    homeDecision: () => 'finance',
    financeModel,
    readShoppingCart: shopping.readShoppingCart,
    financeReaders: (_owner, cart) => ({ ...financeReaders(async () => wallet()), cart }),
  })
  const result = await send(app, 'Kiểm chi giỏ hiện tại')
  assert.match(result.answer, /giỏ.*(chưa|trống|thêm)/i)
  assert.equal(result.financeBasis?.cartRevision, 0)
  assert.equal(result.finance, undefined)
  assert.equal(result.widgets?.length ?? 0, 0)
  const check = await app.inject({
    method: 'POST',
    url: '/api/shopping/spend-check',
    headers: { cookie: result.cookie },
    payload: { revision: 0 },
  })
  assert.equal(check.statusCode, 400)
})

test('Home grounds a repayment question in owned cases before asking the model to answer', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const records = ['group', 'rental', 'invoice'].map((kind) => ({
    id: randomUUID(),
    revision: 1,
    kind,
    status: 'pending',
    advance: { label: kind },
    expectedVnd: 200_000,
    receivedVnd: 0,
    remainingVnd: 200_000,
  }))
  const financeModel = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) => {
      assert.deepEqual(
        promptBody(prompt).caseSummaries?.map((row) => row.id),
        records.map((row) => row.id),
      )
      return text('Mình đọc được hồ sơ ứng nhóm, hoàn cọc và hoàn ứng của bạn.')
    },
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeModel,
    financeDecision: async () => ({ intents: ['repayment'] }),
    financeReaders: () => ({
      ...financeReaders(async () => wallet()),
      cases: async () => records,
      case: async (id) => records.find((record) => record.id === id),
    }),
  })
  const result = await send(app, 'Cho mình xem tình trạng các khoản ứng hộ, cọc và hoàn ứng.')
  assert.deepEqual(
    result.finance?.cases.map((row) => row.id),
    records.map((row) => row.id),
  )
  assert.match(result.answer, /hoàn cọc/)
})

test('Home preserves verified wallet facts when the repayment source fails', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const financeModel = new MockLanguageModelV3({
    doGenerate: async () => {
      throw new Error('Provider unavailable')
    },
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeModel,
    financeDecision: async () => ({ intents: ['repayment', 'balance'] }),
    financeReaders: () => ({
      ...financeReaders(async () => wallet()),
      cases: async () => {
        throw new Error('Case source unavailable')
      },
    }),
  })
  const result = await send(app, 'Kiểm tra khoản hoàn ứng và số dư ví giúp mình.')
  assert.equal(result.finance?.balanceVnd, 500_000)
  assert.match(result.answer, /chưa đọc được hồ sơ đối soát/i)
  assert.match(result.answer, /500\.000/)
})
