import assert from 'node:assert/strict'
import { budgetWidget } from '../src/backend/modules/wallet/widgets.mjs'
import { repaymentWidget } from '../src/backend/modules/repayments/widgets.mjs'
import { forecastCashflow } from '../src/backend/modules/wallet/forecast.mjs'
import { GenerativeWidgetSchema, HitlActionSchema } from '../src/shared/generative-ui.ts'
const id = 'b667257f-e751-472b-b9bb-47f278fb19e7'
const record = {
  id,
  revision: 42,
  kind: 'invoice',
  status: 'pending',
  advance: { label: 'Taxi', amountVnd: 186000, occurredAt: '2026-11-25T08:00:00+07:00' },
  expectedVnd: 186000,
  receivedVnd: 0,
  remainingVnd: 186000,
  participants: [],
  matched: [],
  needsReview: [],
  pending: [],
  documents: [],
}
const card = repaymentWidget(record)
assert.ok(card, 'invoice must hydrate')
assert.equal(card.hitlActions[0].request.body.revision, 42)
assert.deepEqual(Object.keys(card.hitlActions[0].request.body).sort(), ['action', 'revision'])
assert.equal(repaymentWidget({ ...record, status: 'settled' }).hitlActions[0].disabled, true)
assert.equal(
  repaymentWidget({ ...record, remainingVnd: 0 }).hitlActions[0].disabled,
  false,
  'full reconciliation still allows the user to close a pending case',
)
assert.equal(repaymentWidget({ ...record, remainingVnd: 0 }).hitlActions[1].disabled, true)
assert.equal(
  repaymentWidget({ ...record, detection: { state: 'rejected' } }).hitlActions[0].disabled,
  true,
)
const invoice = repaymentWidget({
  ...record,
  documents: [
    {
      label: 'Taxi công tác',
      kind: 'invoice',
      invoiceId: 'INV-1',
      statementId: 'ST-1',
      submissionStatus: 'not_submitted',
      eligible: true,
      dueAt: '2026-11-30T08:00:00+07:00',
    },
  ],
})
assert.equal(invoice.data.documents[0].invoiceId, 'INV-1')
assert.equal(invoice.data.documents[0].statementId, 'ST-1')
assert.equal(invoice.data.documents[0].eligible, true)
const group = repaymentWidget({
  ...record,
  kind: 'group',
  advance: { ...record.advance, amountVnd: 600000 },
  expectedVnd: 400000,
  participants: [
    { label: 'Minh', expectedVnd: 200000, receivedVnd: 200000 },
    { label: 'An', expectedVnd: 200000, receivedVnd: 0 },
  ],
})
assert.equal(group.data.ownShareVnd, 200000)
assert.equal(group.data.participants[1].remainingVnd, 200000)
for (const balance of [null, 0, -10000, 500000]) {
  const wallet = {
    revision: 3,
    balanceVnd: balance,
    bills: [],
    transactions: [],
    balanceRecordedAt: new Date('2026-11-29T08:00:00+07:00'),
  }
  const widget = budgetWidget(wallet, forecastCashflow(wallet, {}, new Date('2026-11-29')))
  assert.ok(widget, 'wallet zero/unknown/negative must hydrate')
  assert.equal(widget.data.balanceVnd, balance)
  assert.equal(
    widget.data.verdict,
    balance === null ? 'unknown' : balance < 0 ? 'insufficient_balance' : 'safe',
  )
  assert.ok(GenerativeWidgetSchema.safeParse(widget).success)
}
assert.equal(
  HitlActionSchema.safeParse({
    id: 'locked',
    kind: 'navigate',
    label: 'Xem ví',
    variant: 'secondary',
    href: '/tai-chinh',
    disabled: true,
    disabledReason: 'Thiếu nguồn',
  }).success,
  false,
)
console.log(
  'PASS Finance GenUI: invoice, source revision, strict decision body, closed/rejected guards, negative/zero/unknown wallet',
)
