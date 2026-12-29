import assert from 'node:assert/strict'

const base = process.env.WALLET_TEST_URL || 'http://127.0.0.1:3077'

async function guest() {
  const opened = await fetch(base + '/api/wallet')
  assert.equal(opened.status, 200, 'Run the wallet migration before this test')
  const cookie = opened.headers.get('set-cookie').split(';')[0]
  return async (
    body,
    status = 200,
    path = body === undefined ? '/api/wallet' : '/api/wallet/demo',
  ) => {
    const url = base + path
    const response = await fetch(url, {
      headers: { cookie, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
    assert.equal(response.status, status)
    return response.json()
  }
}

const first = await guest()
const second = await guest()
const empty = await first()
assert.equal(empty.balanceVnd, null)
const edit = {
  revision: empty.revision,
  balanceVnd: 0,
  bills: {
    electricity: { amountVnd: 0, dueDate: '2026-11-27', paid: true },
    water: { amountVnd: 2000000, dueDate: '2026-11-30', paid: false },
  },
}
const saved = await first(edit)
assert.equal(saved.balanceVnd, 0)
assert.ok(saved.balanceRecordedAt)
assert.equal(saved.bills[0].amountVnd, 0)
assert.equal(saved.bills[0].paid, true)
assert.deepEqual(saved.bills[1], { id: 'water', label: 'Tiền nước', ...edit.bills.water })
assert.equal((await first()).revision, saved.revision)
assert.equal((await second()).balanceVnd, null)
assert.equal((await second()).bills[1].dueDate, null)
assert.equal((await first(edit, 409)).wallet.revision, saved.revision)
await first({ ...edit, revision: 2_147_483_648 }, 400)
await first({ ...edit, revision: saved.revision, balanceVnd: -1 }, 400)
const cleared = await first({ ...edit, revision: saved.revision, balanceVnd: null })
assert.equal(cleared.balanceVnd, null)
assert.equal(cleared.balanceRecordedAt, null)
assert.deepEqual(cleared.sampleTransactions, saved.sampleTransactions)

const balance = await first({ ...edit, revision: cleared.revision, balanceVnd: 500000 })
const ledgerPath = '/api/wallet/demo/transactions'
const occurredAt = new Date(Date.now() - 60_000).toISOString()
const entry = {
  id: 'wallet-test-incoming',
  label: 'Tiền về thử',
  amountVnd: 200000,
  occurredAt,
  status: 'pending',
  reference: 'TEST-200',
}
const pending = await first(entry, 200, ledgerPath)
assert.equal(pending.wallet.balanceVnd, 500000)
assert.equal(pending.wallet.pendingIncomingVnd, 200000)
const posted = await first({ ...entry, status: 'posted' }, 200, ledgerPath)
assert.equal(posted.wallet.balanceVnd, 700000)
assert.equal(posted.wallet.pendingIncomingVnd, 0)
assert.equal(posted.transaction.occurredAt, occurredAt)
const replay = await first(entry, 200, ledgerPath)
assert.equal(replay.transaction.status, 'posted')
assert.equal(replay.wallet.revision, posted.wallet.revision)
assert.equal(replay.wallet.balanceVnd, 700000)
await first({ ...entry, amountVnd: 100000 }, 409, ledgerPath)
await first({ ...entry, id: 'fixture:reserved' }, 400, ledgerPath)
await first(
  {
    ...entry,
    id: 'wallet-future-posted',
    status: 'posted',
    occurredAt: new Date(Date.now() + 60_000).toISOString(),
  },
  400,
  ledgerPath,
)
await first({ ...edit, revision: balance.revision }, 409)
assert.equal((await second()).transactions.length, 0)
const rebased = await first({ ...edit, revision: posted.wallet.revision, balanceVnd: 800000 })
assert.equal(rebased.balanceVnd, 800000)
assert.equal(rebased.transactions.length, 1)
const billOnly = await first({
  ...edit,
  revision: rebased.revision,
  balanceVnd: rebased.balanceVnd,
})
assert.equal(billOnly.balanceRecordedAt, rebased.balanceRecordedAt)
assert.equal(billOnly.balanceVnd, 800000)
await first(
  { ...entry, id: 'wallet-overflow', amountVnd: Number.MAX_SAFE_INTEGER, status: 'posted' },
  400,
  ledgerPath,
)
await first(
  { ...entry, id: 'wallet-pending-max', amountVnd: Number.MAX_SAFE_INTEGER },
  200,
  ledgerPath,
)
await first({ ...entry, id: 'wallet-pending-overflow', amountVnd: 1 }, 400, ledgerPath)
assert.deepEqual((await first()).transactions.map((transaction) => transaction.id).sort(), [
  'wallet-pending-max',
  entry.id,
])
console.log(
  'PASS wallet · bills · zero and unknown · session isolation · revisions · pending, posted and replayed entries',
)
