import assert from 'node:assert/strict'
import {
  shouldAskRepayment,
  historyAssessmentKey,
} from '../src/backend/modules/repayments/follow-up-policy.mjs'
const current = {
  status: 'pending',
  kind: 'memo',
  advance: { amountVnd: 300000 },
  receivedVnd: 0,
  remainingVnd: null,
}
assert.equal(shouldAskRepayment(current), true)
assert.equal(
  shouldAskRepayment({ ...current, receivedVnd: 300000 }),
  false,
  'unknown target, full advance already returned: stay silent without asserting debt settled',
)
assert.equal(shouldAskRepayment({ ...current, receivedVnd: 100000 }), true)
assert.equal(shouldAskRepayment({ ...current, kind: 'group', remainingVnd: 0 }), false)
assert.equal(shouldAskRepayment({ ...current, status: 'settled' }), false)
const debit = { id: 'a', label: 'Tiệm A', memo: 'ứng hộ', amountVnd: -300000, reference: 'A' }
const state = { modelName: 'fixture', recentReturns: [] }
const key = historyAssessmentKey(debit, state)
assert.equal(
  historyAssessmentKey(debit, {
    ...state,
    day: 'tomorrow',
    recentReturns: [{ id: 'unrelated', amountVnd: 500000, reference: 'B', label: 'Lương' }],
  }),
  key,
  'unrelated income/day must not reclassify old expenses',
)
assert.notEqual(
  historyAssessmentKey(debit, {
    ...state,
    recentReturns: [{ id: 'return', amountVnd: 300000, reference: 'A' }],
  }),
  key,
  'related evidence can change classification',
)
assert.notEqual(historyAssessmentKey({ ...debit, memo: 'mua cho bản thân' }, state), key)
assert.equal(
  historyAssessmentKey(debit, {
    ...state,
    recentReturns: [{ id: 'other', amountVnd: 300000, reference: 'B', label: 'Tiệm A' }],
  }),
  key,
  'conflicting references stay unrelated even with the same name',
)
console.log('PASS follow-up eligibility and stable per-transaction assessment context')
