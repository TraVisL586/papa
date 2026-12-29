import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
const base = process.env.FINANCE_TEST_URL || 'http://127.0.0.1:3089'
const start = await fetch(base + '/api/wallet')
const cookie = start.headers.get('set-cookie').split(';')[0]
async function api(path, body, status = 200) {
  const response = await fetch(base + path, {
    headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  })
  assert.equal(response.status, status, await response.clone().text())
  return response.json()
}
const initial = await api('/api/finance/studio')
assert.equal(initial.available, true)
const draft = await api('/api/finance/studio/scenarios/before-salary?anchorDate=2026-11-28')
assert.ok(draft.entries.length >= 180)
const command = { ...draft, revision: initial.revision, requestId: randomUUID() }
const saved = await api('/api/finance/studio', command)
assert.equal(saved.balanceVnd, 700000, 'history and closing snapshot must not be counted twice')
assert.equal((await api('/api/finance/studio', command)).revision, saved.revision)
console.log(
  'PASS Studio public API: scenario draft → atomic import → replay does not count history twice',
)
const rent = saved.analysis.candidates.find((item) => item.counterparty === 'Chủ nhà')
assert.ok(rent.evidenceIds.length >= 3)
assert.equal(rent.nextDate, '2026-11-29')
assert.equal(saved.analysis.estimatedForecast.shortfallVnd, 300000)
assert.equal(
  saved.analysis.estimatedForecast.projectedBalanceVnd,
  5700000,
  'later salary must not hide the earlier shortfall',
)
let watch = await api('/api/finance/watch')
watch = await api('/api/finance/watch', { revision: watch.revision, enabled: true, days: 7 })
let notice
for (let i = 0; i < 25; i++) {
  notice = (await api('/api/inbox')).items.find(
    (item) => item.path === '/tai-chinh/dong-tien/' + watch.id,
  )
  if (notice) break
  await new Promise((resolve) => setTimeout(resolve, 300))
}
assert.ok(notice, 'worker must prepare an estimated shortfall notice from history')
assert.match(notice.body, /lịch sử/)
console.log('PASS inferred rent/salary evidence → earliest shortfall → prepared history notice')
const editable = (view) => ({
  revision: view.revision,
  requestId: randomUUID(),
  anchorDate: view.anchorDate,
  scenarioId: view.scenarioId,
  openingBalanceVnd: view.openingBalanceVnd,
  entries: view.entries,
  bills: view.bills,
  decisions: view.decisions,
})
const dismissed = await api('/api/finance/studio', {
  ...editable(saved),
  decisions: { [rent.key]: 'dismissed' },
})
assert.equal(dismissed.analysis.estimatedForecast.shortfallVnd, 0)
await api('/api/finance/studio', { ...editable(saved), openingBalanceVnd: 500000 }, 409)
const invalid = { ...editable(dismissed), entries: [{ ...dismissed.entries[0], amountVnd: 0 }] }
await api('/api/finance/studio', invalid, 400)
assert.equal((await api('/api/finance/studio')).revision, dismissed.revision)
const other = await fetch(base + '/api/finance/studio')
assert.equal((await other.json()).entries.length, 0)

const priceDraft = await api(
  '/api/finance/studio/scenarios/subscription-rise?anchorDate=2026-11-28',
)
const price = await api('/api/finance/studio', {
  ...priceDraft,
  revision: dismissed.revision,
  requestId: randomUUID(),
})
assert.equal(
  price.analysis.candidates.find((item) => item.counterparty === 'Dịch vụ nhạc Mẫu').changeVnd,
  50000,
)
const driftDraft = await api('/api/finance/studio/scenarios/spending-rise?anchorDate=2026-11-28')
const drift = await api('/api/finance/studio', {
  ...driftDraft,
  revision: price.revision,
  requestId: randomUUID(),
})
assert.ok(
  drift.analysis.spendingChange.recentDailyVnd > drift.analysis.spendingChange.baselineDailyVnd * 2,
)
assert.ok(!drift.analysis.candidates.some((item) => item.counterparty === 'Ăn uống và sinh hoạt'))
const sparseDraft = await api('/api/finance/studio/scenarios/insufficient?anchorDate=2026-11-28')
const sparse = await api('/api/finance/studio', {
  ...sparseDraft,
  revision: drift.revision,
  requestId: randomUUID(),
})
assert.equal(sparse.analysis.candidates.length, 0)
assert.equal(sparse.analysis.estimatedForecast, null)
console.log(
  'PASS Studio: dismiss, conflict/invalid rollback, owner isolation, subscription increase, spending drift, insufficient evidence',
)
const pendDraft = await api('/api/finance/studio/scenarios/pending?anchorDate=2026-11-28')
const pend = await api('/api/finance/studio', {
  ...pendDraft,
  revision: sparse.revision,
  requestId: randomUUID(),
})
assert.equal(pend.balanceVnd, 200000)
const pendingRow = pend.entries.find((row) => row.status === 'pending')
const postPending = await api('/api/wallet/demo/transactions', { ...pendingRow, status: 'posted' })
assert.equal(postPending.wallet.balanceVnd, 700000)
assert.equal(
  (await api('/api/wallet/demo/transactions', { ...pendingRow, status: 'posted' })).wallet
    .balanceVnd,
  700000,
)
const external = {
  id: 'manual:' + randomUUID(),
  label: 'Khoản ngoài Studio',
  amountVnd: -5000,
  occurredAt: '2026-11-27T08:00:00+07:00',
  status: 'posted',
}
await api('/api/wallet/demo/transactions', external)
const withExternal = await api('/api/finance/studio')
const changed = await api('/api/finance/studio', {
  ...editable(withExternal),
  openingBalanceVnd: withExternal.openingBalanceVnd + 100000,
})
assert.equal(changed.balanceVnd, 795000)
assert.equal(changed.external.find((row) => row.id === external.id).amountVnd, -5000)
await api(
  '/api/finance/studio',
  { ...editable(changed), entries: [{ ...changed.entries[0], id: 'stripe:protected' }] },
  400,
)
assert.equal(
  (await api('/api/wallet')).transactions.find((row) => row.id === external.id).amountVnd,
  -5000,
)
console.log(
  'PASS pending→posted one time; bulk editing preserves external entries and cannot rewrite Stripe IDs',
)
const makeRows = (name, amount, dates, memo) =>
  dates.map((date, i) => ({
    id: `studio:regression:${randomUUID()}`,
    label: name,
    senderId: name,
    amountVnd: amount,
    occurredAt: date + 'T08:00:00+07:00',
    status: 'posted',
    memo,
    reference: null,
  }))
const dates = ['2026-08-29', '2026-09-29', '2026-10-29']
const sameDay = [
  ...makeRows('Chủ nhà', -1000000, dates, 'Tiền nhà'),
  ...makeRows('Lương', 6000000, dates, 'Lương'),
]
const latest = await api('/api/finance/studio')
const daily = await api('/api/finance/studio', {
  ...editable(latest),
  decisions: {},
  anchorDate: '2026-11-28',
  entries: sameDay,
  openingBalanceVnd: -14800000,
  bills: draft.bills,
})
assert.equal(daily.balanceVnd, 200000)
assert.equal(
  daily.analysis.estimatedForecast.shortfallVnd,
  0,
  'same-day amounts must be grouped before testing daily low balance',
)
const electricRows = makeRows('EVN HCM', -350000, dates, 'Thanh toán tiền điện')
const dedup = await api('/api/finance/studio', {
  ...editable(daily),
  entries: electricRows,
  openingBalanceVnd: 1550000,
  bills: { ...draft.bills, electricity: { amountVnd: 350000, dueDate: '2026-11-29', paid: false } },
})
assert.equal(dedup.balanceVnd, 500000)
assert.equal(
  dedup.analysis.estimatedForecast.projectedBalanceVnd,
  150000,
  'known electric bill and inferred EVN stream are one occurrence',
)
const paid = await api('/api/finance/studio', {
  ...editable(dedup),
  bills: { ...dedup.bills, electricity: { ...dedup.bills.electricity, paid: true } },
})
assert.equal(
  paid.analysis.estimatedForecast.projectedBalanceVnd,
  500000,
  'paid bill must suppress the same inferred occurrence',
)
const zero = await api('/api/finance/studio', {
  ...editable(paid),
  bills: { ...paid.bills, electricity: { ...paid.bills.electricity, amountVnd: 0 } },
})
assert.equal(zero.analysis.estimatedForecast.projectedBalanceVnd, 500000)
const phone = await api('/api/finance/studio', {
  ...editable(zero),
  entries: makeRows('Viettel', -200000, dates, 'Thanh toán tiền điện thoại'),
  openingBalanceVnd: 700000,
})
assert.equal(
  phone.analysis.estimatedForecast.shortfallVnd,
  100000,
  'telephone must not be mistaken for an electricity occurrence',
)
const day30 = makeRows(
  'Nhà ngày 30',
  -1000000,
  ['2026-09-30', '2026-10-30', '2026-11-30'],
  'Thuê nhà',
)
const fixedDay = await api('/api/finance/studio', {
  ...editable(phone),
  entries: day30,
  anchorDate: '2026-11-30',
  openingBalanceVnd: 3700000,
  bills: draft.bills,
})
assert.equal(fixedDay.analysis.candidates[0].nextDate, '2026-12-30')
const many = Array.from({ length: 31 }, (_, i) =>
  makeRows('Dịch vụ ' + i, -10000, ['2026-08-29', '2026-09-29', '2026-10-29'], 'Định kỳ'),
).flat()
const allCounted = await api('/api/finance/studio', {
  ...editable(fixedDay),
  entries: many,
  anchorDate: '2026-11-28',
  openingBalanceVnd: 1230000,
})
assert.equal(allCounted.balanceVnd, 300000)
assert.equal(allCounted.analysis.totalCandidates, 31)
assert.equal(allCounted.analysis.candidates.length, 30)
assert.equal(
  allCounted.analysis.estimatedForecast.shortfallVnd,
  10000,
  'bounded UI must not truncate the financial calculation',
)
console.log(
  'PASS daily net, authoritative paid/unpaid bills, fixed monthly day, all streams counted despite UI cap',
)
