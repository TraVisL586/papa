import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { randomUUID } from 'node:crypto'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { buildHomeContext } from '../dist/backend/modules/agent/context/home-context.mjs'
const history = [
  {
    message: 'Mình muốn bớt chi để để dành mỗi tháng',
    response: {
      route: 'finance',
      answer: 'Có thể giảm khoản ăn ngoài sau khi kiểm nguồn.',
      tasks: [{ domain: 'finance' }],
    },
  },
]
const topics = buildHomeContext(history).topics
assert.equal(topics[0].user, history[0].message)
assert.equal(
  topics[0].answer,
  undefined,
  'Home must not receive stale private-domain source answers',
)
const content = (items, stop = 'stop') => ({
  content: items,
  finishReason: { unified: stop },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
})
for (const [message, domain] of [
  ['tôi có nên tiết kiệm hơn k', 'finance'],
  ['Dạo này mình tiêu vậy có ổn không?', 'finance'],
  ['Tiết kiệm là gì?', null],
  ['Chỉ viết lại câu “tôi có nên tiết kiệm hơn không”, không xem tài chính.', null],
]) {
  let reads = 0,
    homeCalls = 0
  const app = Fastify()
  const home = new MockLanguageModelV3({
    doGenerate: async (options) => {
      homeCalls++
      if (!domain)
        return content([{ type: 'text', text: 'Giải thích chung, chưa đọc nguồn cá nhân.' }])
      if (options.prompt.some((item) => item.role === 'tool'))
        return content([{ type: 'text', text: 'Đã nhận dữ liệu.' }])
      return content(
        [
          {
            type: 'tool-call',
            toolCallId: randomUUID(),
            toolName: 'delegate_task',
            input: JSON.stringify({ tasks: [{ domain, goal: message }] }),
          },
        ],
        'tool-calls',
      )
    },
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeModel: home,
    financeReaders: () => ({
      wallet: async () => {
        reads++
        return {
          revision: 1,
          balanceVnd: 700000,
          pendingIncomingVnd: 0,
          bills: [],
          transactions: [],
          source: 'simulated',
        }
      },
      cases: async () => [],
      case: async () => null,
    }),
  })
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message },
    })
    assert.equal(response.statusCode, 200, response.body)
    assert.ok(
      homeCalls > 0,
      'Every natural language request reaches Home model, including former direct-route keywords',
    )
    if (domain) {
      assert.ok(reads > 0)
      assert.equal(response.json().response.route, 'finance')
      assert.equal(response.json().response.financeBasis.walletRevision, 1)
    } else assert.equal(reads, 0, 'General/quoted requests must not force private wallet reads')
  } finally {
    await app.close()
  }
}
console.log(
  'PASS Home owns intent, semantic instructions apply, Finance reads versioned source, general does not read wallet, cross-domain user context retained (models injected)',
)

// Preserve useful user intent while removing stale source data from mixed/private answers.
const mixed = buildHomeContext([
  {
    message: 'Kiểm lịch và tiền của mình',
    response: {
      route: 'general',
      answer: 'PRIVATE_SOURCE_700000',
      tasks: [{ domain: 'finance' }, { domain: 'personal' }],
    },
  },
]).topics
assert.equal(mixed[0].user, 'Kiểm lịch và tiền của mình')
assert.equal(mixed[0].answer, undefined)
const general = buildHomeContext([
  {
    message: 'Định nghĩa tiết kiệm',
    response: { route: 'general', answer: 'Giữ một phần thu nhập cho mục tiêu sau.' },
  },
]).topics
assert.ok(general[0].answer)

// Regression: after a private source changes/revokes access, Home no-tool cannot copy old source text.
{
  const app = Fastify()
  let currentWallet = {
    revision: 1,
    balanceVnd: 700000,
    pendingIncomingVnd: 0,
    bills: [],
    transactions: [],
    source: 'simulated',
  }
  let turn = 0
  const home = new MockLanguageModelV3({
    doGenerate: async (options) => {
      const user = options.prompt
        .findLast((message) => message.role === 'user')
        .content.find((part) => part.type === 'text').text
      const prompt = JSON.parse(user)
      if (options.prompt.some((message) => message.role === 'tool'))
        return content([{ type: 'text', text: 'Đã đọc.' }])
      if (++turn === 1)
        return content(
          [
            {
              type: 'tool-call',
              toolCallId: randomUUID(),
              toolName: 'delegate_task',
              input: JSON.stringify({
                tasks: [{ domain: 'finance', goal: 'Đọc ví phiên này' }],
                completeTurn: true,
              }),
            },
          ],
          'tool-calls',
        )
      assert.equal(
        prompt.topics.at(-1).answer,
        undefined,
        'Revoked/stale Finance answer must not be given to Home',
      )
      assert.equal(
        prompt.topics.at(-1).user,
        'Ví của tôi hiện có bao nhiêu?',
        'User intent still available',
      )
      return content([
        { type: 'text', text: 'Cần đọc lại nguồn hiện tại trước khi trả lời số dư.' },
      ])
    },
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeModel: home,
    financeReaders: () => ({
      wallet: async () => currentWallet,
      cases: async () => [],
      case: async () => null,
    }),
  })
  try {
    const first = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message: 'Ví của tôi hiện có bao nhiêu?' },
    })
    assert.equal(first.statusCode, 200)
    assert.match(first.json().response.answer, /700[.,]000/)
    currentWallet = null
    const second = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie: first.headers['set-cookie'].split(';')[0] },
      payload: { id: randomUUID(), message: 'Giờ vẫn vậy chứ?' },
    })
    assert.equal(second.statusCode, 200)
    assert.doesNotMatch(second.json().response.answer, /700[.,]000/)
    console.log(
      'PASS revoked Finance source text is not supplied to Home no-tool continuation; user goal preserved',
    )
  } finally {
    await app.close()
  }
}

{
  const app = Fastify()
  const wallet = {
    revision: 3,
    balanceVnd: 500_000,
    pendingIncomingVnd: 200_000,
    source: 'simulated',
    bills: [
      {
        id: 'electricity',
        label: 'Tiền điện',
        dueDate: '2026-12-03',
        amountVnd: 650_000,
        paid: false,
      },
    ],
    transactions: [
      {
        id: 'income',
        label: 'Tiền vào',
        status: 'posted',
        amountVnd: 900_000,
        occurredAt: '2026-11-01T17:00:00Z',
      },
      {
        id: 'expense',
        label: 'Tiền ra',
        status: 'posted',
        amountVnd: -300_000,
        occurredAt: '2026-12-01T02:00:00Z',
      },
      {
        id: 'outside',
        label: 'Ngoài kỳ',
        status: 'posted',
        amountVnd: 100_000,
        occurredAt: '2026-11-01T16:59:59Z',
      },
      {
        id: 'pending',
        label: 'Chờ về',
        status: 'pending',
        amountVnd: 200_000,
        occurredAt: '2026-12-01T02:00:00Z',
      },
      {
        id: 'future',
        label: 'Ngày mai',
        status: 'posted',
        amountVnd: 100_000,
        occurredAt: '2026-12-01T17:00:00Z',
      },
    ],
  }
  registerHomeChat(app, createGuests(), null, null, {
    homeDecision: () => 'finance',
    financeDecision: ({ message }) => ({
      intents: [
        message === 'Số dư hiện tại là bao nhiêu?'
          ? 'balance'
          : message === 'Các khoản nào mình chi nhiều nhất?'
            ? 'spending_breakdown'
            : 'financial_overview',
      ],
    }),
    financeReaders: () => ({
      wallet: async () => wallet,
      now: () => new Date('2026-12-01T08:00:00Z'),
    }),
  })
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { accept: 'application/x-ndjson' },
      payload: { id: randomUUID(), message: 'Tình hình tài chính của mình thế nào?' },
    })
    assert.equal(response.statusCode, 200, response.body)
    const frames = response.body.trim().split('\n').map(JSON.parse)
    const widgets = frames.at(-1).payload.response.widgets
    assert.deepEqual(
      widgets.map((widget) => widget.id),
      ['finance:overview', 'finance:cashflow'],
    )
    assert.deepEqual(widgets[0].data, {
      balanceVnd: 500_000,
      pendingIncomingVnd: 200_000,
      fromDate: '2026-11-02',
      through: '2026-12-01',
      postedCount: 2,
      incomeVnd: 900_000,
      expenseVnd: 300_000,
      netVnd: 600_000,
    })
    assert.equal(widgets[1].data.dueBillsWindowDays, 7)
    assert.equal(widgets[1].data.remainingAfterBillsVnd, -150_000)
    assert.deepEqual(widgets[1].data.overview, {
      status: 'short',
      firstShortfallDate: '2026-12-03',
      firstShortfallVnd: 150_000,
    })
    assert.deepEqual(
      frames.filter((frame) => frame.type === 'widget').map((frame) => frame.widget),
      widgets,
    )
    const cookie = response.headers['set-cookie'].split(';')[0]
    const spending = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), message: 'Các khoản nào mình chi nhiều nhất?' },
    })
    assert.deepEqual(
      spending.json().response.widgets.map((widget) => widget.id),
      ['finance:spending'],
    )
    assert.deepEqual(spending.json().response.widgets[0].data.groups, [
      { label: 'Tiền ra', amountVnd: 300_000, count: 1 },
    ])
    const narrow = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message: 'Số dư hiện tại là bao nhiêu?' },
    })
    assert.deepEqual(
      narrow.json().response.widgets.map((widget) => widget.id),
      ['finance:budget'],
    )
  } finally {
    await app.close()
  }
}
