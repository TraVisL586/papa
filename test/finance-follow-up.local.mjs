import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'
let assessed = 0
const fixture = await openFinanceFixture({
  historyDecision: async (state) =>
    state.candidates.map((row) => {
      assessed++
      return {
        id: row.id,
        choice: row.memo === 'ứng hộ bạn, sẽ chuyển lại' ? 'review_receivable' : 'ordinary_expense',
        confidence: 0.9,
      }
    }),
})
try {
  async function session() {
    const start = await fetch(fixture.base + '/api/wallet'),
      cookie = start.headers.get('set-cookie').split(';')[0]
    return async (path, body) => {
      const response = await fetch(fixture.base + path, {
        headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
      assert.equal(response.status, 200, await response.clone().text())
      return response.json()
    }
  }
  const entry = (id, amount, memo = 'ứng hộ bạn, sẽ chuyển lại', reference = 'A') => ({
    id: 'studio:policy:' + id,
    label: 'Bạn A',
    amountVnd: amount,
    memo,
    reference,
    status: 'posted',
    occurredAt: '2026-11-24T08:00:00+07:00',
  })
  async function seed(api, entries) {
    const source = await api('/api/finance/studio')
    await api('/api/finance/studio', {
      revision: source.revision,
      bills: source.bills,
      decisions: source.decisions,
      entries,
      documents: [],
      scenarioId: null,
      anchorDate: '2026-11-29',
      openingBalanceVnd: 1000000,
      requestId: randomUUID(),
    })
  }
  const full = await session()
  await seed(full, [entry('advance', -300000), entry('return', 300000, 'hoàn tiền')])
  const partial = await session()
  await seed(partial, [entry('advance', -300000), entry('return', 100000, 'hoàn một phần')])
  const ordinary = await session()
  await seed(ordinary, [entry('own', -100000, 'mua cho bản thân')])
  const incoming = await session()
  await seed(incoming, [entry('income', 500000, 'tiền vào')])
  for (let n = 0; n < 60; n++) {
    if ((await partial('/api/inbox')).items.length && assessed >= 3) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.equal(
    (await full('/api/inbox')).items.length,
    0,
    'return of full advance must stay silent even without confirmed target',
  )
  assert.equal(
    (await partial('/api/inbox')).items.length,
    1,
    'overdue reimbursable advance with partial return asks once',
  )
  assert.equal((await ordinary('/api/inbox')).items.length, 0)
  assert.equal(
    (await incoming('/api/inbox')).items.length,
    0,
    'incoming transfer itself never generates a repayment question',
  )
  const old = assessed
  await seed(ordinary, [
    entry('own', -100000, 'mua cho bản thân'),
    entry('salary', 900000, 'lương', 'SALARY'),
  ])
  await new Promise((resolve) => setTimeout(resolve, 3200))
  assert.equal(assessed, old, 'unrelated new credit must not reclassify prior expenses')
  assert.equal((await ordinary('/api/inbox')).items.length, 0)
  console.log(
    'PASS no question for income/ordinary expense/full return; overdue partial asks once; unrelated credit does not restart discovery',
  )
} finally {
  await fixture.close()
}
