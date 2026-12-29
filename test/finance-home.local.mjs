import { delegateModel } from './helpers/delegate-model.mjs'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { randomUUID } from 'node:crypto'
import { registerHomeChat as register } from '../dist/backend/modules/agent/home-chat.mjs'
const registerHomeChat = (app, guest, pool, appointments, options = {}) =>
  register(app, guest, pool, appointments, { homeModel: delegateModel(), ...options })
import { createGuests } from '../dist/backend/platform/guest.mjs'

const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const call = (toolName, input) => ({
  content: [
    { type: 'tool-call', toolName, toolCallId: randomUUID(), input: JSON.stringify(input) },
  ],
  finishReason: { unified: 'tool-calls' },
  usage,
})
const answer = (text) => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop' },
  usage,
})
let revision = 1
const app = Fastify()
const guest = createGuests()
registerHomeChat(app, guest, null, null, {
  financeModel: new MockLanguageModelV3({
    doGenerate: [
      call('simulate_purchase_impact', { amountVnd: 200000 }),
      answer('Nếu chi 200.000 ₫, bạn thiếu 50.000 ₫ cho hóa đơn đã biết. Đây là dữ liệu mô phỏng.'),
    ],
  }),
  financeReaders: (owner) => ({
    wallet: async () => ({
      revision,
      balanceVnd: 500000,
      pendingIncomingVnd: 200000,
      source: 'simulated',
      transactions: [],
      bills: [
        {
          id: 'electricity',
          label: 'Tiền điện',
          amountVnd: 350000,
          dueDate: '2026-11-30',
          paid: false,
        },
      ],
    }),
    cases: async () => [],
    case: async () => null,
    now: () => new Date('2026-11-28T10:00:00+07:00'),
  }),
})
try {
  const result = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: { id: randomUUID(), message: 'Ví này chi thêm 200.000 có đủ hóa đơn không?' },
  })
  assert.equal(result.statusCode, 200)
  assert.match(result.json().response.answer, /50.000/)
  assert.equal(result.json().response.finance.forecast.shortfallVnd, 50000)
  assert.equal(result.json().response.finance.forecast.pendingIncomingVnd, 200000)
  assert.equal(result.json().response.financeBasis.walletRevision, 1)
  console.log(
    'PASS Home Finance tool computes shortfall, keeps pending separate and returns versioned evidence',
  )
} finally {
  await app.close()
}

const makeWallet = (revision = 1, balanceVnd = 500000) => ({
  revision,
  balanceVnd,
  pendingIncomingVnd: 0,
  source: 'simulated',
  transactions: [],
  bills: [],
})
const apiPayload = (message) => ({ id: randomUUID(), message })
{
  const app = Fastify()
  let invoked = false,
    calls = 0
  const transactions = ['2026-08-29', '2026-09-29', '2026-10-29'].map((day, i) => ({
    id: 'rent-' + i,
    label: 'Chủ nhà',
    senderId: 'Chủ nhà',
    memo: 'Thuê nhà',
    amountVnd: -1000000,
    status: 'posted',
    occurredAt: day + 'T08:00:00+07:00',
  }))
  registerHomeChat(app, createGuests(), null, null, {
    financeModel: new MockLanguageModelV3({
      doGenerate: async (options) => {
        if (++calls === 1) return call('analyze_spending_history', {})
        assert.match(JSON.stringify(options.prompt), /rent-0/)
        invoked = true
        return answer('Theo ba khoản tiền nhà, ước tính thiếu 300.000 ₫ nếu khoản này tiếp tục.')
      },
    }),
    financeReaders: () => ({
      wallet: async () => ({
        ...makeWallet(1, 700000),
        transactions,
        financeStudio: { anchorDate: '2026-11-28' },
      }),
      cases: async () => [],
      case: async () => null,
      now: () => new Date('2027-03-01T00:00:00Z'),
    }),
  })
  try {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Phân tích chi tiêu từ lịch sử ví thử'),
    })
    assert.equal(result.statusCode, 200)
    assert.equal(invoked, true)
    assert.equal(
      result.json().response.finance.forecast.history.estimatedForecast.shortfallVnd,
      300000,
    )
    assert.equal(result.json().response.finance.forecast.history.asOf, '2026-11-28')
    console.log('PASS Home Finance history tool reads evidence and respects the source clock')
  } finally {
    await app.close()
  }
}
{
  const app = Fastify()
  // app.inject has no listening socket; keep Node alive while its unref'ed abort timer fires.
  const keepAlive = setInterval(() => {}, 1000)
  registerHomeChat(app, createGuests(), null, null, {
    financeModel: new MockLanguageModelV3({
      doGenerate: async ({ abortSignal }) =>
        new Promise((resolve, reject) => {
          if (abortSignal.aborted) reject(abortSignal.reason)
          else
            abortSignal.addEventListener('abort', () => reject(abortSignal.reason), { once: true })
        }),
    }),
    financeReaders: () => ({
      wallet: async () => makeWallet(),
      cases: async () => [],
      case: async () => null,
    }),
  })
  try {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Ví còn bao nhiêu?'),
    })
    assert.equal(
      result.statusCode,
      200,
      'a slow model must leave time to publish the computed finance fallback',
    )
    assert.equal(result.json().response.finance.balanceVnd, 500000)
    assert.match(result.json().response.answer, /mô phỏng/)
    console.log(
      'PASS slow model stops before Home deadline and publishes computed Finance fallback',
    )
  } finally {
    clearInterval(keepAlive)
    await app.close()
  }
}
{
  const app = Fastify()
  let checked = false
  let calls = 0
  registerHomeChat(app, createGuests(), null, null, {
    financeModel: new MockLanguageModelV3({
      doGenerate: async (options) => {
        if (++calls === 1)
          return call('search_transactions', {
            query: 'cọc',
            fromDate: '2026-11-28',
            toDate: '2026-11-28',
            status: 'posted',
          })
        const prompt = JSON.stringify(options.prompt)
        assert.match(prompt, /IN_PERIOD/)
        assert.doesNotMatch(prompt, /OUT_PERIOD|PENDING_ROW/)
        checked = true
        return answer('Có một khoản cọc đã ghi sổ trong ngày yêu cầu.')
      },
    }),
    financeReaders: () => ({
      wallet: async () => ({
        ...makeWallet(),
        transactions: [
          { id: 'IN_PERIOD', memo: 'cọc', status: 'posted', occurredAt: '2026-11-27T18:00:00Z' },
          { id: 'OUT_PERIOD', memo: 'cọc', status: 'posted', occurredAt: '2026-11-28T18:00:00Z' },
          { id: 'PENDING_ROW', memo: 'cọc', status: 'pending', occurredAt: '2026-11-28T01:00:00Z' },
        ],
      }),
      cases: async () => [],
      case: async () => null,
    }),
  })
  try {
    await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Tìm giao dịch cọc trong ví thử ngày 28/11'),
    })
    assert.equal(checked, true, 'date/status filtering must be checked by the model continuation')
  } finally {
    await app.close()
  }
}
for (const [name, wallet, status, shortfall] of [
  ['zero is known', makeWallet(1, 0), 'enough', 0],
  ['unknown balance', makeWallet(1, null), 'incomplete', null],
  [
    'overdue unpaid bill',
    {
      ...makeWallet(1, 100000),
      bills: [{ id: 'old', label: 'Điện', dueDate: '2026-11-01', amountVnd: 350000, paid: false }],
    },
    'short',
    250000,
  ],
  [
    'future missing amount outside horizon',
    {
      ...makeWallet(),
      bills: [{ id: 'later', label: 'Điện', dueDate: '2027-01-01', amountVnd: null, paid: false }],
    },
    'enough',
    0,
  ],
  [
    'unknown due date',
    {
      ...makeWallet(),
      bills: [{ id: 'unknown', label: 'Điện', dueDate: null, amountVnd: 350000, paid: false }],
    },
    'incomplete',
    0,
  ],
]) {
  const app = Fastify()
  registerHomeChat(app, createGuests(), null, null, {
    financeReaders: () => ({
      wallet: async () => wallet,
      cases: async () => [],
      case: async () => null,
      now: () => new Date('2026-11-28T10:00:00+07:00'),
    }),
  })
  try {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Xem số dư và hóa đơn'),
    })
    assert.equal(result.json().response.finance.forecast.status, status, name)
    assert.equal(result.json().response.finance.forecast.shortfallVnd, shortfall, name)
  } finally {
    await app.close()
  }
}
console.log(
  'PASS forecast edge cases through Home: zero/unknown, overdue bills, missing dates, out-of-period obligations',
)
{
  let reads = 0
  const app = Fastify()
  app.get('/api/workshop/events', async () => ({
    available: true,
    events: [{ name: 'Workshop còn giữ được' }],
  }))
  registerHomeChat(app, createGuests(), null, null, {
    homeModel: new MockLanguageModelV3({
      doGenerate: [
        call('delegate_task', {
          tasks: [
            { domain: 'workshop', goal: 'Xem workshop' },
            { domain: 'finance', goal: 'Xem ví' },
          ],
        }),
        answer('Đã kiểm tra.'),
      ],
    }),
    financeReaders: () => ({
      wallet: async () => {
        if (++reads > 1) throw new Error('source disconnected')
        return makeWallet()
      },
      cases: async () => [],
      case: async () => null,
    }),
  })
  try {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Xem workshop và số dư ví'),
    })
    assert.equal(result.statusCode, 200)
    assert.match(result.json().response.answer, /Workshop còn giữ được/)
    assert.match(result.json().response.answer, /chưa đọc lại được/)
    assert.equal(result.json().response.finance, undefined)
  } finally {
    await app.close()
  }
}
{
  let cartRevision = 1
  const app = Fastify()
  let calls = 0
  registerHomeChat(app, createGuests(), null, null, {
    financeModel: new MockLanguageModelV3({
      doGenerate: async () => {
        if (++calls === 1) return call('simulate_purchase_impact', { useCurrentCart: true })
        cartRevision++
        return answer('DỰ BÁO GIỎ CŨ')
      },
    }),
    financeReaders: () => ({
      wallet: async () => makeWallet(),
      cart: async () => ({ revision: cartRevision, amountVnd: 200000 }),
      cases: async () => [],
      case: async () => null,
    }),
  })
  try {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Ví thử có đủ cho giỏ hiện tại không?'),
    })
    assert.equal(result.statusCode, 200)
    assert.doesNotMatch(result.body, /DỰ BÁO GIỎ CŨ/)
    assert.equal(result.json().response.finance, undefined)
  } finally {
    await app.close()
  }
}
{
  let reads = 0
  const app = Fastify()
  registerHomeChat(app, createGuests(), null, null, {
    financeReaders: () => ({
      wallet: async () => {
        if (++reads > 1) throw new Error('source disconnected')
        return makeWallet()
      },
      cases: async () => [],
      case: async () => null,
    }),
  })
  try {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Ví còn bao nhiêu?'),
    })
    assert.equal(result.statusCode, 200)
    assert.equal(result.json().response.finance, undefined)
    assert.match(result.json().response.answer, /chưa đọc lại được/)
  } finally {
    await app.close()
  }
}
{
  let current = 1
  const app = Fastify()
  registerHomeChat(app, createGuests(), null, null, {
    financeModel: new MockLanguageModelV3({
      doGenerate: async () => {
        current++
        return answer('SỐ DƯ CŨ KHÔNG ĐƯỢC HIỆN')
      },
    }),
    financeReaders: () => ({
      wallet: async () => makeWallet(current),
      cases: async () => [],
      case: async () => null,
    }),
  })
  try {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Ví còn bao nhiêu?'),
    })
    assert.equal(result.statusCode, 200)
    assert.match(result.json().response.answer, /vừa thay đổi/)
    assert.doesNotMatch(result.body, /SỐ DƯ CŨ/)
    assert.equal(result.json().response.finance, undefined)
    console.log(
      'PASS stale wallet evidence cannot be published or saved as a current Finance answer',
    )
  } finally {
    await app.close()
  }
}
{
  const ownerData = new Map()
  const caseId = randomUUID()
  let calls = 0
  const app = Fastify()
  registerHomeChat(app, createGuests(), null, null, {
    financeModel: new MockLanguageModelV3({
      doGenerate: async (options) => {
        calls++
        if (calls === 1) return call('list_finance_cases', {})
        if (calls === 3) assert.match(JSON.stringify(options.prompt), new RegExp(caseId))
        return answer('Khoản về thiếu tham chiếu cần xác nhận; mình chưa tự ghép.')
      },
    }),
    financeReaders: (owner) => {
      if (!ownerData.has(owner)) ownerData.set(owner, ownerData.size ? 120000 : 500000)
      const record = {
        id: caseId,
        revision: 2,
        source: 'simulated',
        kind: 'group',
        receivedVnd: 200000,
        remainingVnd: 200000,
        needsReview: [{ id: 'unknown-ref', amountVnd: 200000 }],
        matched: [],
        pending: [],
        participants: [],
      }
      return {
        wallet: async () => makeWallet(1, ownerData.get(owner)),
        cases: async () => (ownerData.get(owner) === 500000 ? [record] : []),
        case: async (id) => (id === caseId && ownerData.get(owner) === 500000 ? record : null),
      }
    },
  })
  try {
    const first = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Xem hồ sơ hoàn cọc'),
    })
    const cookie = first.headers['set-cookie'].split(';')[0]
    assert.equal(first.json().response.finance.cases[0].id, caseId)
    const second = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: apiPayload('Khoản đó vì sao chưa được tính?'),
    })
    assert.equal(second.json().response.route, 'finance')
    assert.equal(second.json().response.financeBasis.cases[0].id, caseId)
    const differentConversation = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { ...apiPayload('Ví còn bao nhiêu?'), conversationId: randomUUID() },
    })
    assert.deepEqual(differentConversation.json().response.financeBasis.cases, [])
    const other = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: apiPayload('Ví còn bao nhiêu?'),
    })
    assert.equal(other.json().response.finance.balanceVnd, 120000)
    assert.deepEqual(other.json().response.finance.cases, [])
    console.log(
      'PASS Finance follow-up restores owned case, conversations and other owners stay isolated',
    )
  } finally {
    await app.close()
  }
}
