import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'
import { readRepayment } from '../dist/backend/modules/repayments/routes.mjs'
import { repaymentMessage } from '../dist/backend/modules/repayments/notice.mjs'
const fixture = await openFinanceFixture()
try {
  const start = await fetch(fixture.base + '/api/wallet'),
    cookie = start.headers.get('set-cookie').split(';')[0]
  const api = async (path, body) => {
    const r = await fetch(fixture.base + path, {
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    assert.equal(r.status, 200, await r.clone().text())
    return r.json()
  }
  const source = await api('/api/finance/studio'),
    sample = await api('/api/finance/studio/scenarios/rental-overdue?anchorDate=2026-11-30')
  await api('/api/finance/studio', {
    ...sample,
    revision: source.revision,
    requestId: randomUUID(),
  })
  let notice
  for (let i = 0; i < 100; i++) {
    notice = (await api('/api/inbox')).items.find((row) => row.caseKind === 'repayment')
    if (notice) break
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.ok(notice)
  const originalId = notice.caseId
  const {
    rows: [original],
  } = await fixture.pool.query('SELECT * FROM finance_repayment_cases WHERE id=$1', [originalId])
  const ids = [originalId]
  for (let i = 0; i < 19; i++) {
    const id = randomUUID()
    ids.push(id)
    await fixture.pool.query(
      `INSERT INTO finance_repayment_cases(id,recipient,advance_id,reference,evidence,review_at,reviewed_milestone)
    VALUES($1,$2,$3,$4,$5,now(),now())`,
      [id, original.recipient, 'studio:perf:' + id, original.reference, original.evidence],
    )
    await fixture.pool.query(
      `INSERT INTO actionable_inbox(id,recipient,title,body,path,case_kind,case_id,dedupe_key)
    VALUES($1,$2,'Perf fixture','Original immutable text',$3,'repayment',$4,$5)`,
      [randomUUID(), original.recipient, '/tai-chinh/doi-soat/' + id, id, 'perf:' + id],
    )
  }
  const startSequential = performance.now(),
    expected = {}
  for (const id of ids)
    expected[id] = repaymentMessage(await readRepayment(fixture.pool, original.recipient, id))
  const sequentialMs = performance.now() - startSequential
  const startBatch = performance.now(),
    inbox = await api('/api/inbox'),
    batchMs = performance.now() - startBatch
  assert.equal(inbox.items.length, 20)
  for (const item of inbox.items)
    assert.deepEqual(
      item.presentation,
      expected[item.caseId],
      'Batch preserves source/policy presentation',
    )
  const target = await api('/api/repayments/' + originalId)
  await api('/api/repayments/' + originalId + '/decision', {
    revision: target.revision,
    action: 'settled',
  })
  assert.equal(
    (await api('/api/inbox')).items.find((row) => row.caseId === originalId).presentation.status,
    'closed',
    'Refresh cannot cache an open case after settlement',
  )
  assert.equal((await (await fetch(fixture.base + '/api/inbox')).json()).items.length, 0)
  console.log(
    JSON.stringify({
      result:
        'PASS 20 presentations match single-case reads, settled source refreshes, owner isolated',
      sequentialMs: Math.round(sequentialMs),
      batchMs: Math.round(batchMs),
    }),
  )
} finally {
  await fixture.close()
}
