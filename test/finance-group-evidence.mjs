import assert from 'node:assert/strict'
import { studioScenario } from '../src/backend/modules/wallet/studio-scenarios.mjs'
import {
  documentedCandidate,
  historyRepaymentEvidence,
} from '../src/backend/modules/wallet/studio-documents.mjs'
import { reconcileRepayment } from '../src/backend/modules/repayments/reconcile.mjs'
import { repaymentMessage } from '../src/backend/modules/repayments/notice.mjs'
const sample = studioScenario('group-confirmed', '2026-11-30')
const doc = sample.documents[0],
  outgoing = sample.entries.find((row) => row.id === doc.advanceId)
const now = Date.parse('2026-11-30T12:00:00+07:00')
assert.equal(
  documentedCandidate(doc, outgoing, now),
  null,
  'A preset roster is not a user-confirmed repayment target',
)
const verified = documentedCandidate({ ...doc, confirmedByUser: true }, outgoing, now)
assert.ok(verified)
const legacy = historyRepaymentEvidence({ ...verified.evidence, documents: [doc] })
const historyOnly = reconcileRepayment(legacy, sample.entries, now)
assert.equal(historyOnly.unassigned.length, 1)
assert.equal(historyOnly.receivedVnd, 200000)
assert.equal(historyOnly.remainingVnd, null)
assert.equal(legacy.kind, 'memo')
assert.equal(legacy.expectedVnd, null)
assert.deepEqual(legacy.participants, [])
assert.deepEqual(
  historyRepaymentEvidence(verified.evidence).participants,
  verified.evidence.participants,
)
const reconciled = reconcileRepayment(verified.evidence, sample.entries, now)
assert.equal(reconciled.receivedVnd, 200000)
assert.equal(reconciled.needsReview.length, 1)
const message = repaymentMessage({ status: 'pending', ...verified.evidence, ...reconciled }).message
assert.match(message, /chưa.*ghép|chưa.*đối soát/)
assert.match(message, /chưa.*xác nhận|chưa.*xác minh|chờ xác nhận/)
assert.doesNotMatch(message, /An chưa trả|An còn nợ|còn 200.000 ₫ theo phần/)
console.log(
  'PASS no preset roster authority; confirmed shares use actual reconciliation; ambiguous incoming stays unresolved',
)
