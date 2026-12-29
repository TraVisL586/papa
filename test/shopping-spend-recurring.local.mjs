import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { evaluateSpend } from '../src/backend/modules/shopping/spend-check.mjs'
import { checkWalletBudget } from '../src/backend/modules/agent/tools/check-wallet-budget.mjs'
import { createShoppingChat } from '../dist/backend/modules/agent/subagents/shopping/shopping-agent.js'

const now = new Date('2026-11-30T05:00:00Z')
const cart = { revision: 3, catalogItems: [{ price: 264_000, quantity: 1 }] }
const wallet = {
  balanceVnd: 2_000_000,
  bills: [
    {
      id: 'electricity',
      label: 'Tiền điện',
      amountVnd: 600_000,
      dueDate: '2026-12-03',
      paid: false,
    },
  ],
  transactions: ['09', '10', '11'].flatMap((month) => [
    {
      id: `rent-${month}`,
      label: 'Chủ nhà',
      amountVnd: -1_000_000,
      occurredAt: `2026-${month}-01T05:00:00Z`,
      status: 'posted',
    },
    {
      id: `music-${month}`,
      label: 'Dịch vụ nhạc',
      amountVnd: -149_000,
      occurredAt: `2026-${month}-02T05:00:00Z`,
      status: 'posted',
    },
  ]),
}

test('cart spend check keeps known bills and shows the recurring shortfall before checkout', () => {
  const result = evaluateSpend(cart, wallet, { now, includeRecurring: true })
  assert.deepEqual(
    result.bills.dueBills.map((row) => row.id),
    ['electricity'],
  )
  assert.equal(result.bills.historyProjection?.status, 'short')
  assert.equal(result.bills.historyProjection.firstShortfallVnd, 13_000)
  assert.equal(result.bills.historyProjection.firstShortfallDate, '2026-12-03')
  assert.deepEqual(
    result.bills.historyProjection.timeline.map((row) => row.source),
    ['history', 'history', 'bill'],
  )
})

test('shopping wallet cross-check carries estimated risk for the same amount', async () => {
  const result = await checkWalletBudget({
    wallet,
    itemCostVnd: 264_000,
    now,
    includeRecurring: true,
  })
  assert.equal(result.historyProjection?.firstShortfallVnd, 13_000)
  assert.equal(result.historyProjection.firstShortfallDate, '2026-12-03')
  assert.equal(result.verdict, 'estimated_shortfall')
  assert.equal(result.affordable, false)
  const capped = await checkWalletBudget({
    wallet,
    itemCostVnd: 264_000,
    budgetCapVnd: 200_000,
    now,
    includeRecurring: true,
  })
  assert.equal(capped.verdict, 'over_budget')
  assert.equal(capped.shortfallVnd, 64_000)
  assert.equal(capped.historyProjection.firstShortfallVnd, 13_000)
})

test('ShoppingAgent receives the recurring shortfall from get_cart for a confirmed cart', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }
  const stream = (unified, ...parts) => ({
    stream: new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part)
        controller.enqueue({ type: 'finish', finishReason: { unified }, usage })
        controller.close()
      },
    }),
  })
  let toolResult
  const shopping = createShoppingChat(app, {
    models: {
      shopping: new MockLanguageModelV3({
        doStream: async ({ prompt }) => {
          const output = prompt.findLast((message) => message.role === 'tool')
          if (!output)
            return stream('tool-calls', {
              type: 'tool-call',
              toolName: 'get_cart',
              toolCallId: 'spend',
              input: JSON.stringify({ includeSpend: true }),
            })
          toolResult = output.content[0].output.value
          return stream(
            'stop',
            { type: 'text-start', id: 'reply' },
            {
              type: 'text-delta',
              id: 'reply',
              delta: 'Ví có thể thiếu 13.000 ₫ vào 03/12 theo ước tính khoản lặp.',
            },
            { type: 'text-end', id: 'reply' },
          )
        },
      }),
    },
  })
  const result = await shopping.run(
    'Kiểm chi giỏ này giúp mình, mua xong còn đủ tiền trả hóa đơn sắp tới không?',
    {
      cart: cart.catalogItems,
      readCartSpend: async () => evaluateSpend(cart, wallet, { now, includeRecurring: true }),
    },
    () => {},
  )
  assert.equal(toolResult?.spend.bills.historyProjection.firstShortfallVnd, 13_000)
  assert.match(result.reply, /13\.000.*03\/12/)
})
