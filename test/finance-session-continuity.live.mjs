import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const base = process.env.FINANCE_TEST_URL || 'http://127.0.0.1:3089'
const opened = await fetch(base + '/api/wallet')
const own = opened.headers.get('set-cookie').split(';')[0]
assert.ok(own.startsWith('papa_finance_3089='), 'Use the isolated Finance local cookie')
// Browser cookies are shared between ports on the same host. Simulate another app's legacy cookie.
const foreign = 'papa_guest=' + randomUUID() + '.' + 'x'.repeat(43)
const cookie = own + '; ' + foreign
async function api(path, body) {
  const response = await fetch(base + path, {
    headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal(response.headers.get('set-cookie'), null, 'Navigation must not create a new guest')
  return response.json()
}
const source = await api('/api/finance/studio')
const draft = await api('/api/finance/studio/scenarios/before-salary?anchorDate=2026-11-28')
draft.entries = draft.entries
  .filter((row) => row.label === 'Chủ nhà' || row.label === 'Công ty Mẫu')
  .slice(-6)
draft.openingBalanceVnd = 700000 - draft.entries.reduce((sum, row) => sum + row.amountVnd, 0)
const saved = await api('/api/finance/studio', {
  ...draft,
  revision: source.revision,
  requestId: randomUUID(),
})
assert.equal(saved.balanceVnd, 700000)
let watch = await api('/api/finance/watch')
watch = await api('/api/finance/watch', { revision: watch.revision, enabled: true, days: 7 })
let notice
for (let i = 0; i < 30; i++) {
  notice = (await api('/api/inbox')).items.find(
    (item) => item.path === '/tai-chinh/dong-tien/' + watch.id,
  )
  if (notice) break
  await new Promise((resolve) => setTimeout(resolve, 300))
}
assert.ok(notice, 'same owner must receive the history shortfall notice')
const home = await api('/api/chat', {
  id: randomUUID(),
  message: 'Xem số dư ví và hóa đơn sắp tới',
})
assert.equal(home.response.financeBasis.walletRevision, saved.revision)
assert.equal(home.response.finance.balanceVnd, 700000)
assert.equal((await api('/api/wallet')).balanceVnd, 700000)
console.log(
  'PASS Studio → follow cashflow → Inbox → Home share wallet with another local app cookie present',
)
