import assert from 'node:assert/strict'
import { shouldAskRepayment } from '../src/backend/modules/repayments/follow-up-policy.mjs'
import { repaymentMessage } from '../src/backend/modules/repayments/notice.mjs'
const old = {
  status: 'pending',
  kind: 'memo',
  advance: {
    id: 'ordinary',
    label: 'Ăn uống và sinh hoạt',
    memo: 'Chi tiêu sinh hoạt',
    amountVnd: 25000,
    occurredAt: '2026-10-30T08:00:00+07:00',
  },
  receivedVnd: 0,
  remainingVnd: null,
  matched: [],
  needsReview: [],
  detection: { state: 'needs_revalidation' },
}
assert.equal(
  shouldAskRepayment(old),
  false,
  'legacy unvalidated living expense must never ask about repayment',
)
const meal = {
  ...old,
  advance: { ...old.advance, id: 'meal', memo: 'Ứng trước bữa ăn cả nhóm', amountVnd: 450000 },
  detection: { state: 'verified' },
  receivedVnd: 300000,
  matched: [{ id: 'a' }, { id: 'b' }],
}
const text = repaymentMessage(meal).message
assert.match(text, /450[.,]000/)
assert.match(text, /2 khoản/)
assert.match(text, /300[.,]000/)
assert.doesNotMatch(text, /còn 150/, 'unknown personal share must not become an invented debt')
assert.match(text, /đủ/)
console.log(
  'PASS legacy candidates held, one 450k advance summarized with two returns and no invented debt',
)
