import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
const base = process.env.FINANCE_TEST_URL ?? 'http://127.0.0.1:3089'
const initial = await fetch(base + '/api/finance/studio')
const cookie = initial.headers.get('set-cookie').split(';')[0],
  source = await initial.json()
const api = async (path, body) => {
  const response = await fetch(base + path, {
    headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
  const data = await response.json()
  assert.equal(response.status, 200, JSON.stringify({ status: response.status, error: data.error }))
  return data
}
const draft = await api('/api/finance/studio/scenarios/before-salary?anchorDate=2026-11-30')
const wallet = await api('/api/finance/studio', {
  ...draft,
  revision: source.revision,
  requestId: randomUUID(),
  monitoringEnabled: false,
})
const result = await api('/api/chat', {
  id: randomUUID(),
  conversationId: randomUUID(),
  message: 'tôi có nên tiết kiệm hơn k',
})
assert.ok(
  result.response.tasks?.some((task) => task.domain === 'finance' && task.status === 'ok'),
  JSON.stringify({ route: result.response.route, answer: result.response.answer }),
)
assert.equal(result.response.financeBasis.walletRevision, wallet.revision)
assert.equal(result.response.finance.balanceVnd, wallet.balanceVnd)
assert.doesNotMatch(result.response.answer, /tôi là Agent Home/)
console.log(
  JSON.stringify({
    pass: true,
    route: result.response.route,
    walletRead: true,
    revision: result.response.financeBasis.walletRevision,
    answer: result.response.answer,
  }),
)
