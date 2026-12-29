import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'
const calls = []
const fixture = await openFinanceFixture({
  historyDecision: async (state) => {
    calls.push(state)
    if (state.candidates.some((row) => row.id === 'studio:root:failure'))
      throw new Error('finance_decision_provider_error_503')
    return state.candidates.map((row) => ({
      id: row.id,
      choice: row.id === 'studio:root:ordinary' ? 'ordinary_expense' : 'review_receivable',
      confidence: 0.9,
    }))
  },
})
try {
  async function session(id, confirmed) {
    const response = await fetch(fixture.base + '/api/wallet'),
      cookie = response.headers.get('set-cookie').split(';')[0]
    const api = async (path, body) => {
      const r = await fetch(fixture.base + path, {
        headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
      assert.equal(r.status, 200, await r.clone().text())
      return r.json()
    }
    const source = await api('/api/finance/studio'),
      sample = await api('/api/finance/studio/scenarios/group-confirmed?anchorDate=2026-11-30')
    const doc = sample.documents[0],
      out = sample.entries.find((row) => row.id === doc.advanceId)
    sample.entries = sample.entries
      .filter(
        (row) =>
          row.id === doc.advanceId ||
          row.reference === doc.reference ||
          row.label === 'Khoản về chưa rõ',
      )
      .map((row) =>
        row.id === out.id
          ? {
              ...row,
              id,
              memo:
                id === 'studio:root:ordinary' ? 'Thanh toán cho bản thân, không ứng hộ' : row.memo,
            }
          : row,
      )
    doc.advanceId = id
    doc.confirmedByUser = confirmed
    await api('/api/finance/studio', {
      ...sample,
      revision: source.revision,
      requestId: randomUUID(),
    })
    return api
  }
  async function waitNotice(api) {
    for (let i = 0; i < 100; i++) {
      const n = (await api('/api/inbox')).items.find((item) => item.caseKind === 'repayment')
      if (n) return n
      await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error('No notice')
  }
  const history = await session('studio:root:history', false),
    notice = await waitNotice(history)
  const record = await history('/api/repayments/' + notice.path.split('/').at(-1))
  assert.equal(record.kind, 'memo')
  assert.equal(record.remainingVnd, null)
  assert.equal(record.expectedVnd, null)
  assert.deepEqual(record.participants, [])
  assert.equal(record.receivedVnd, 200000)
  assert.equal(record.unassigned.length, 1)
  const state = calls.find((state) =>
    state.candidates.some((row) => row.id === 'studio:root:history'),
  )
  assert.ok(state)
  assert.deepEqual(
    state.sourceDocuments,
    [],
    'Unconfirmed preset roster must not be sent as authoritative model context',
  )
  const verified = await session('studio:root:confirmed', true),
    confirmedNotice = await waitNotice(verified)
  const group = await verified('/api/repayments/' + confirmedNotice.path.split('/').at(-1))
  assert.equal(group.kind, 'group')
  assert.equal(group.remainingVnd, 200000)
  assert.equal(group.needsReview.length, 1)
  assert.ok(
    calls.some(
      (state) =>
        state.candidates.some((row) => row.id === 'studio:root:confirmed') &&
        state.sourceDocuments.some((doc) => doc.confirmedByUser === true),
    ),
  )
  assert.match(confirmedNotice.body, /chưa thể kết luận/)
  const ordinary = await session('studio:root:ordinary', true),
    failure = await session('studio:root:failure', true)
  for (
    let i = 0;
    i < 100 &&
    !calls.some((state) => state.candidates.some((row) => row.id === 'studio:root:failure'));
    i++
  )
    await new Promise((r) => setTimeout(r, 100))
  assert.equal((await ordinary('/api/inbox')).items.length, 0)
  assert.equal(
    (await failure('/api/inbox')).items.length,
    0,
    'Provider failure cannot fall through to preset group notice',
  )
  const current = await history('/api/finance/studio')
  const resetId = randomUUID()
  const reset = await history('/api/finance/studio/reset', {
    revision: current.revision,
    requestId: resetId,
  })
  assert.equal(reset.setupRequired, true)
  assert.equal(reset.balanceVnd, null)
  assert.equal(reset.entries.length, 0)
  assert.equal(reset.monitoringEnabled, false)
  const replay = await history('/api/finance/studio/reset', {
    revision: current.revision,
    requestId: resetId,
  })
  assert.equal(replay.revision, reset.revision)
  assert.equal((await history('/api/repayments/' + record.id)).status, 'archived')
  const renewed = await history('/api/finance/studio/scenarios/pending?anchorDate=2026-11-30')
  const reactivated = await history('/api/finance/studio', {
    ...renewed,
    revision: reset.revision,
    requestId: randomUUID(),
    monitoringEnabled: false,
  })
  assert.equal(reactivated.setupRequired, false)
  console.log(
    'PASS reset clears trial setup, archives old evidence, stops monitoring, is replay-safe and allows reactivation',
  )
  console.log(
    'PASS real API/DB/worker with injected Decision: history-first, no hidden roster, explicit confirmation enriches evidence, ambiguity preserved, ordinary/failure stay silent',
  )
} finally {
  await fixture.close()
}
