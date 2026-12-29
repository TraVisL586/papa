import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
const base = process.env.FINANCE_TEST_URL || 'http://127.0.0.1:3089'
const start = await fetch(base + '/api/finance/studio')
const cookie = start.headers.get('set-cookie').split(';')[0]
async function api(path, body, status = 200) {
  const response = await fetch(base + path, {
    headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  })
  assert.equal(response.status, status, await response.clone().text())
  return response.json()
}
const edit = (row) => ({
  revision: row.revision,
  anchorDate: row.anchorDate,
  scenarioId: row.scenarioId,
  openingBalanceVnd: row.openingBalanceVnd,
  entries: row.entries,
  documents: row.documents,
  bills: row.bills,
  decisions: row.decisions,
})
const initial = await api('/api/finance/studio')
assert.equal(initial.balanceVnd, null)
const preview = await api('/api/finance/studio/scenarios/rental-overdue?anchorDate=2026-11-29')
assert.equal(
  (await api('/api/finance/studio')).revision,
  initial.revision,
  'reading a preview must not activate the wallet',
)
assert.equal((await api('/api/finance/watch')).enabled, false)
const command = {
  ...preview,
  requestId: randomUUID(),
  revision: initial.revision,
  replace: true,
  monitoringEnabled: true,
}
const activated = await api('/api/finance/studio', command)
assert.equal(activated.monitoringEnabled, true)
assert.equal((await api('/api/finance/watch')).enabled, true)
assert.equal(
  (await api('/api/finance/studio', command)).revision,
  activated.revision,
  'replay only activates once',
)
let notice
for (let i = 0; i < 50; i++) {
  notice = (await api('/api/inbox')).items.find((row) =>
    row.path?.startsWith('/tai-chinh/doi-soat/'),
  )
  if (notice) break
  await new Promise((resolve) => setTimeout(resolve, 300))
}
assert.ok(notice, 'documented overdue deposit must produce a real worker notice')
const before = await api(notice.path.replace('/tai-chinh/doi-soat/', '/api/repayments/'))
const replacement = await api('/api/finance/studio/scenarios/insufficient?anchorDate=2026-11-29')
const current = await api('/api/finance/studio')
const bad = {
  ...replacement,
  entries: [{ ...replacement.entries[0], amountVnd: 0 }],
  revision: current.revision,
  requestId: randomUUID(),
  replace: true,
  monitoringEnabled: false,
}
await api('/api/finance/studio', bad, 400)
assert.notEqual(
  (await api(notice.path.replace('/tai-chinh/doi-soat/', '/api/repayments/'))).status,
  'archived',
  'invalid replacement must not archive the current case',
)
const nextCommand = {
  ...replacement,
  revision: current.revision,
  requestId: randomUUID(),
  replace: true,
  monitoringEnabled: false,
}
const next = await api('/api/finance/studio', nextCommand)
assert.equal(
  next.entries.length,
  replacement.entries.length,
  'old protected history must not leak into the new scenario',
)
assert.equal(next.monitoringEnabled, false)
assert.equal((await api('/api/finance/watch')).enabled, false)
const archived = await api(notice.path.replace('/tai-chinh/doi-soat/', '/api/repayments/'))
assert.equal(archived.status, 'archived')
assert.equal(
  archived.advance.amountVnd,
  before.advance.amountVnd,
  'old detail preserves original evidence',
)
assert.equal((await api('/api/finance/studio', nextCommand)).revision, next.revision)
await api(
  '/api/finance/studio',
  { ...edit(next), revision: initial.revision, requestId: randomUUID() },
  409,
)
const other = await fetch(base + '/api/finance/studio')
assert.equal((await other.json()).balanceVnd, null, 'other sessions remain unconfigured')
console.log(
  'PASS preview isolation, atomic activation + opt-in, replay, real worker notice, invalid rollback, archived evidence, clean replacement, disabled watch, conflict, session isolation',
)
