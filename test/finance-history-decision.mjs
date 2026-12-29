import assert from 'node:assert/strict'
import {
  createFinanceHistoryDecision,
  validateFinanceJudgments,
} from '../src/backend/modules/agent/subagents/finance/history-decision.mjs'

const state = {
  candidates: [{ id: 'source-1', memo: 'Quẹt hộ cả bàn' }],
  recentReturns: [],
  knownBills: [],
  asOf: '2026-11-28',
}
const signal = AbortSignal.timeout(1000)
await assert.rejects(createFinanceHistoryDecision({ env: {} })(state, signal), /unconfigured/)
await assert.rejects(
  createFinanceHistoryDecision({
    env: { GEMINI_DECISION_API_KEY: 'fixture' },
    fetcher: async () => new Response('', { status: 503 }),
  })(state, signal),
  /provider_error/,
)
await assert.rejects(
  createFinanceHistoryDecision({
    env: { GEMINI_DECISION_API_KEY: 'fixture' },
    fetcher: async () =>
      Response.json({
        answers: { transaction_0: { choice: 'not_a_valid_choice', confidence: 0.9 } },
      }),
  })(state, signal),
)
assert.throws(() =>
  validateFinanceJudgments(
    [{ id: 'other-owner', choice: 'review_receivable', confidence: 0.9 }],
    state.candidates,
  ),
)
const decision = createFinanceHistoryDecision({
  env: { GEMINI_DECISION_API_KEY: 'fixture' },
  fetcher: async (_, options) => {
    const body = JSON.parse(options.body)
    assert.equal(JSON.parse(body.input).candidates[0].memo, state.candidates[0].memo)
    assert.ok(JSON.parse(body.input).skill)
    return Response.json({
      answers: { transaction_0: { choice: 'insufficient_context', confidence: 0.8 } },
    })
  },
})
assert.deepEqual(validateFinanceJudgments(await decision(state, signal), state.candidates), [
  { id: 'source-1', choice: 'insufficient_context', confidence: 0.8 },
])
console.log(
  'PASS missing key/provider failure/invalid label are errors, unknown context stays unknown, source IDs preserved',
)
for (const [basis, expected] of [
  ['personal_spend', 'ordinary_expense'],
  ['unclear', 'insufficient_context'],
  [undefined, 'insufficient_context'],
  ['repayable_advance', 'review_receivable'],
]) {
  const decide = createFinanceHistoryDecision({
    env: { GEMINI_DECISION_API_KEY: 'fixture' },
    fetcher: async () =>
      Response.json({
        answers: {
          transaction_0: { choice: 'review_receivable', confidence: 0.99 },
          ...(basis ? { basis_0: { choice: basis } } : {}),
        },
      }),
  })
  const answer = await decide(state, signal)
  assert.equal(
    answer[0].choice,
    expected,
    'confidence cannot override the source-purpose assessment',
  )
}
console.log('PASS false-positive review label cannot bypass personal/unclear/missing source basis')
