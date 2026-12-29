import assert from 'node:assert/strict'
const base = process.env.FINANCE_TEST_URL || 'http://127.0.0.1:3089'
async function session() {
  const response = await fetch(base + '/api/wallet')
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  return async (path, body) => {
    const r = await fetch(base + path, {
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`)
    return r.json()
  }
}
const api = await session()
const other = await session()
const blank = await api('/api/finance/watch')
assert.equal(blank.enabled, false)
const billDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(
  new Date(),
)
let wallet = await api('/api/wallet')
await api('/api/wallet/demo', {
  revision: wallet.revision,
  balanceVnd: 100000,
  bills: {
    electricity: { amountVnd: 350000, dueDate: billDate, paid: false },
    water: { amountVnd: 0, dueDate: billDate, paid: true },
  },
})
let watch = await api('/api/finance/watch', { revision: blank.revision, enabled: true, days: 7 })
for (let i = 0; i < 25; i++) {
  watch = await api('/api/finance/watch')
  if (watch.artifact?.shortfallVnd === 250000) break
  await new Promise((resolve) => setTimeout(resolve, 300))
}
assert.equal(watch.artifact.shortfallVnd, 250000)
const inbox = () => api('/api/inbox')
let notices = (await inbox()).items.filter((row) => row.path === '/tai-chinh/dong-tien/' + watch.id)
assert.equal(notices.length, 1)
const repeated = await api('/api/finance/watch', {
  revision: watch.revision,
  enabled: true,
  days: 7,
})
await new Promise((resolve) => setTimeout(resolve, 1500))
assert.equal(
  (await inbox()).items.filter((row) => row.path === '/tai-chinh/dong-tien/' + watch.id).length,
  1,
)
assert.equal((await other('/api/finance/watch')).artifact, null)
assert.equal(
  (await other('/api/inbox')).items.filter((row) => row.path?.includes(watch.id)).length,
  0,
)
async function setBalance(amount) {
  wallet = await api('/api/wallet')
  await api('/api/wallet/demo', {
    revision: wallet.revision,
    balanceVnd: amount,
    bills: {
      electricity: { amountVnd: 350000, dueDate: billDate, paid: false },
      water: { amountVnd: 0, dueDate: billDate, paid: true },
    },
  })
}
async function untilStatus(status) {
  for (let i = 0; i < 30; i++) {
    const current = await api('/api/finance/watch')
    if (current.artifact?.status === status) return current
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  assert.fail('worker did not reach ' + status)
}
await setBalance(500000)
await untilStatus('enough')
assert.equal(
  (await inbox()).items.filter((row) => row.path === '/tai-chinh/dong-tien/' + watch.id).length,
  1,
)
await setBalance(100000)
await untilStatus('short')
assert.equal(
  (await inbox()).items.filter((row) => row.path === '/tai-chinh/dong-tien/' + watch.id).length,
  2,
  'a new shortfall after recovery deserves a new notice, even when its amount matches the earlier shortfall',
)
await api('/api/finance/watch', { revision: repeated.revision, enabled: false, days: 7 })
assert.equal((await api('/api/finance/watch')).enabled, false)
console.log(
  'PASS durable watch: shortfall, dedupe, owner isolation, recovery silent, new shortfall alerts again, opt-out',
)
