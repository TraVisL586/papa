import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { registerRepaymentAgent } from '../src/backend/modules/agent/subagents/finance/repayment.mjs'
const app = Fastify()
const id = 'b667257f-e751-472b-b9bb-47f278fb19e7'
registerRepaymentAgent(app, () => 'owner', {
  model: new MockLanguageModelV3({
    doGenerate: async () => {
      const error = new Error('quota')
      error.statusCode = 429
      throw error
    },
  }),
  readContext: async () => ({
    caseVersion: 1,
    facts: {
      reconciliation: {
        source: 'test',
        value: {
          kind: 'memo',
          status: 'pending',
          advance: { amountVnd: 450000 },
          expectedVnd: null,
          receivedVnd: 300000,
          remainingVnd: null,
          matched: [{ amountVnd: 150000 }, { amountVnd: 150000 }],
          needsReview: [],
          pending: [],
          counts: { matched: 2, needsReview: 0, pending: 0 },
          availableDecisions: ['Đã nhận đủ', 'Còn thiếu', 'Nhắc sau'],
        },
      },
    },
    recentMessages: [],
    missingFacts: ['expectedVnd', 'dueAt'],
  }),
})
process.env.PAPA_AI = '1'
try {
  const result = await app.inject({
    method: 'POST',
    url: `/api/repayments/${id}/ask`,
    payload: { question: 'Vì sao bạn nhắc khoản này?' },
  })
  assert.equal(
    result.statusCode,
    200,
    'provider failure must still answer from already-read case facts',
  )
  assert.equal(result.json().fallback, true)
  assert.match(result.json().answer, /450[.,]000/)
  assert.match(result.json().answer, /300[.,]000/)
  assert.match(result.json().answer, /2 khoản/)
  assert.doesNotMatch(result.json().answer, /còn 150/)
  console.log('PASS provider quota error still returns a grounded case answer')
} finally {
  await app.close()
}

const slow = Fastify()
const keeper = setInterval(() => {}, 1000)
registerRepaymentAgent(slow, () => 'owner', {
  timeoutMs: 60,
  model: new MockLanguageModelV3({
    doGenerate: async ({ abortSignal }) =>
      new Promise((resolve, reject) => {
        if (abortSignal.aborted) reject(abortSignal.reason)
        else abortSignal.addEventListener('abort', () => reject(abortSignal.reason), { once: true })
      }),
  }),
  readContext: async () => ({
    caseVersion: 2,
    facts: {
      reconciliation: {
        value: {
          kind: 'memo',
          advance: { amountVnd: 450000 },
          receivedVnd: 0,
          remainingVnd: null,
          matched: [],
          needsReview: [],
          pending: [],
        },
      },
    },
    recentMessages: [],
    missingFacts: [],
  }),
})
try {
  const begin = performance.now()
  const result = await slow.inject({
    method: 'POST',
    url: `/api/repayments/${id}/ask`,
    payload: { question: 'Tôi nên làm gì?' },
  })
  assert.equal(result.statusCode, 200)
  assert.equal(result.json().fallback, true)
  assert.ok(
    performance.now() - begin < 1500,
    'provider wait must be bounded and leave time for a factual answer',
  )
  console.log('PASS stalled model reaches deadline and returns a factual answer')
} finally {
  clearInterval(keeper)
  await slow.close()
}
