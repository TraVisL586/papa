import assert from 'node:assert/strict'
import { repaymentMessage } from '../src/backend/modules/repayments/notice.mjs'
import { cashflowMessage } from '../src/backend/modules/wallet/notice.mjs'

const base = {
  kind: 'group',
  status: 'pending',
  advance: { label: 'Bữa ăn nhóm', amountVnd: 600000, occurredAt: '2026-11-25T08:00:00+07:00' },
  receivedVnd: 200000,
  expectedVnd: 400000,
  remainingVnd: 200000,
  documents: [],
}
const group = repaymentMessage(base)
assert.match(group.message, /Bữa ăn nhóm/)
assert.match(group.message, /200.000/)
assert.match(group.message, /tài khoản khác chưa\?/)
assert.doesNotMatch(group.message, /theo mục tiêu thu|Rà sau|mốc rà/)
const memo = repaymentMessage({
  ...base,
  kind: 'memo',
  remainingVnd: null,
  expectedVnd: null,
  receivedVnd: 0,
})
assert.doesNotMatch(memo.message, /còn 200|thiếu 200|quá hạn|Minh|An/)
assert.match(memo.message, /đủ căn cứ để ghép/)
const closed = repaymentMessage({ ...base, status: 'settled' })
assert.equal(closed.status, 'closed')
assert.doesNotMatch(closed.message, /\?/)
assert.match(closed.message, /đã xác nhận nhận đủ/)
const archived = repaymentMessage({ ...base, status: 'archived' })
assert.doesNotMatch(archived.message, /đã xác nhận nhận đủ/)
const rental = repaymentMessage({
  ...base,
  kind: 'rental',
  advance: { ...base.advance, label: 'Tiệm máy ảnh', amountVnd: 500000 },
  dueAt: '2026-11-27T08:00:00+07:00',
  remainingVnd: 500000,
  receivedVnd: 0,
})
assert.match(rental.message, /Tiệm máy ảnh/)
assert.match(rental.message, /27[/-]11/)
assert.match(rental.message, /chưa thấy khoản hoàn khớp/)
const invoice = repaymentMessage({
  ...base,
  kind: 'invoice',
  advance: { ...base.advance, amountVnd: 186000 },
  documents: [{ workLabel: 'Công tác Đà Nẵng' }],
})
assert.match(invoice.message, /186.000.*Công tác Đà Nẵng/)
assert.match(invoice.message, /bản kê ghi là chưa nộp/)
assert.doesNotMatch(invoice.message, /đã nộp thay|nợ quá hạn/)
assert.equal(invoice.actionLabel, 'Xem hóa đơn')
assert.match(
  repaymentMessage({ ...base, kind: 'invoice', status: 'settled' }).message,
  /xác nhận nộp/,
)
assert.match(repaymentMessage({ ...base, kind: 'invoice', remainingVnd: 0 }).message, /hoàn đủ/)
const forecast = {
  status: 'enough',
  history: {
    estimatedForecast: {
      status: 'short',
      shortfallVnd: 449000,
      peakShortfallDate: '2026-12-01',
      firstShortfallVnd: 300000,
      firstShortfallDate: '2026-11-30',
    },
  },
}
assert.match(cashflowMessage(forecast).message, /lịch sử.*300.000.*30\/11\/2026/)
assert.equal(cashflowMessage({ status: 'enough' }).status, 'closed')
assert.match(cashflowMessage({ status: 'incomplete' }).message, /chưa có đủ/)
assert.doesNotMatch(cashflowMessage(forecast, false).message, /300.000/)
for (const record of [group, memo, closed, archived, rental, invoice])
  assert.ok(record.message.length + 12 < 600)
console.log(
  'PASS grounded assistant questions, unknown terms, closed/archived distinctions, invoice and current cashflow',
)
