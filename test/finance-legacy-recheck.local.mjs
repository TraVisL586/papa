import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'
import { readRepaymentAgentContext } from '../dist/backend/modules/repayments/routes.mjs'
import { financeReaders } from '../dist/backend/modules/agent/subagents/finance/wallet-context.mjs'
const fixture = await openFinanceFixture({
  historyDecision: async (state) =>
    state.candidates.map((row) => ({
      id: row.id,
      choice: row.memo === 'Ứng trước bữa ăn cả nhóm' ? 'review_receivable' : 'ordinary_expense',
      confidence: 0.9,
    })),
})
try {
  const start = await fetch(fixture.base + '/api/wallet'),
    cookie = start.headers.get('set-cookie').split(';')[0]
  const owner = cookie.split('=')[1].split('.')[0]
  async function api(path, body) {
    const r = await fetch(fixture.base + path, {
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    assert.equal(r.status, 200, await r.clone().text())
    return r.json()
  }
  const source = await api('/api/finance/studio')
  const ordinary = {
    id: 'studio:ordinary:old',
    label: 'Ăn uống và sinh hoạt',
    memo: 'Chi tiêu sinh hoạt',
    amountVnd: -25000,
    occurredAt: '2026-10-30T08:00:00+07:00',
    status: 'posted',
    reference: null,
  }
  const advance = {
    ...ordinary,
    id: 'studio:meal:450',
    label: 'Quán ăn',
    memo: 'Ứng trước bữa ăn cả nhóm',
    amountVnd: -450000,
    reference: 'MEAL-450',
    occurredAt: '2026-11-24T08:00:00+07:00',
  }
  const entries = [
    ordinary,
    advance,
    ...['a', 'b'].map((id, i) => ({
      ...advance,
      id: 'studio:return:' + id,
      label: 'Bạn ' + id,
      memo: 'Trả lại bữa ăn',
      amountVnd: 150000,
      occurredAt: '2026-11-2' + (5 + i) + 'T08:00:00+07:00',
    })),
  ]
  const payload = {
    revision: source.revision,
    entries,
    documents: [],
    bills: source.bills,
    decisions: {},
    scenarioId: null,
    anchorDate: '2026-11-29',
    openingBalanceVnd: 1000000,
    requestId: randomUUID(),
  }
  await api('/api/finance/studio', payload)
  const legacyId = randomUUID(),
    noticeId = randomUUID()
  await fixture.pool.query(
    `INSERT INTO finance_repayment_cases(id,recipient,advance_id,evidence,review_at)
 VALUES($1,$2,$3,$4,'2026-11-02')`,
    [
      legacyId,
      owner,
      ordinary.id,
      {
        kind: 'memo',
        advance: { ...ordinary, amountVnd: 25000 },
        participants: [],
        expectedVnd: null,
        dueAt: null,
      },
    ],
  )
  await fixture.pool.query(
    `INSERT INTO actionable_inbox(id,recipient,case_kind,case_id,title,body,path,dedupe_key)
 VALUES($1,$2,'repayment',$3,'Tin sai cũ','Bạn đã nhận đủ tiền chuyển lại chưa?',$4,'old-fixture')`,
    [noticeId, owner, legacyId, '/tai-chinh/doi-soat/' + legacyId],
  )
  let old = (await api('/api/inbox')).items.find((item) => item.id === noticeId)
  assert.equal(
    old.presentation.hidden,
    true,
    'legacy false notice is held even before model returns',
  )
  // Invalidate cached assessment as an old-policy persisted wallet would have.
  await fixture.pool.query(
    `UPDATE wallet_demo_sessions SET finance_studio=finance_studio-'historyAssessments' WHERE recipient=$1`,
    [owner],
  )
  const latest = await api('/api/finance/studio')
  await api('/api/finance/studio', {
    ...payload,
    revision: latest.revision,
    requestId: randomUUID(),
  })
  let record
  for (let i = 0; i < 80; i++) {
    record = await api('/api/repayments/' + legacyId)
    if (record.detection.state === 'rejected') break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.equal(
    record.detection.state,
    'rejected',
    'old case must be reclassified despite existing advance_id',
  )
  const context = await readRepaymentAgentContext(fixture.pool, owner, legacyId)
  assert.deepEqual(context.facts.reconciliation.value.availableDecisions, [])
  const wrongDecision = await fetch(fixture.base + '/api/repayments/' + legacyId + '/decision', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ revision: record.revision, action: 'missing' }),
  })
  assert.equal(
    wrongDecision.status,
    409,
    'old link cannot turn rejected expense into an active collection',
  )
  old = (await api('/api/inbox')).items.find((item) => item.id === noticeId)
  assert.equal(old.body, 'Bạn đã nhận đủ tiền chuyển lại chưa?', 'audit kept immutable')
  assert.equal(old.presentation.hidden, true)
  let meal
  for (let i = 0; i < 60; i++) {
    meal = (await api('/api/inbox')).items.find(
      (item) => item.caseId !== legacyId && item.presentation?.status === 'open',
    )
    if (meal) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.ok(meal)
  assert.match(meal.body, /450[.,]000/)
  assert.match(meal.body, /2 khoản/)
  assert.match(meal.body, /300[.,]000/)
  assert.doesNotMatch(meal.body, /còn 150/)
  const cases = await financeReaders(fixture.pool, owner).cases()
  assert.ok(
    !cases.some((item) => item.id === legacyId),
    'Home agent must not redisplay rejected expense',
  )
  assert.equal((await api('/api/inbox/push-status')).registered, false)
  console.log(
    'PASS existing false expense held and revalidated, audit retained; one 450k meal links two 150k returns and asks about full reimbursement',
  )
} finally {
  await fixture.close()
}
