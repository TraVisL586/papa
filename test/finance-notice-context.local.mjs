import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'

const fixture = await openFinanceFixture()
try {
  const response = await fetch(fixture.base + '/api/wallet')
  const cookie = response.headers.get('set-cookie').split(';')[0]
  async function api(path, body) {
    const response = await fetch(fixture.base + path, {
      headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const source = await api('/api/finance/studio')
  const sample = await api('/api/finance/studio/scenarios/group-confirmed?anchorDate=2026-11-29')
  sample.documents[0].confirmedByUser = true
  sample.entries = sample.entries.filter(
    (row) => !['Chi tiêu sinh hoạt', 'Tiền thuê nhà', 'Lương'].includes(row.memo),
  )
  await api('/api/finance/studio', {
    ...sample,
    revision: source.revision,
    requestId: randomUUID(),
  })
  let notice
  for (let n = 0; n < 60; n++) {
    notice = (await api('/api/inbox')).items.find((item) => item.title.includes('nhóm'))
    if (notice) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.ok(notice, 'Worker must produce a notice')
  assert.match(
    notice.body,
    /bữa ăn/i,
    'Assistant should name the actual transaction instead of generic technical policy',
  )
  assert.match(notice.body, /200[.,]000/)
  assert.match(notice.body, /\?/, 'Assistant should ask a useful follow-up')
  assert.doesNotMatch(notice.body, /mốc rà|Rà sau 72 giờ|theo mục tiêu thu/)
  assert.equal(notice.caseKind, 'repayment')
  assert.equal(notice.presentation.status, 'open')
  assert.match(notice.presentation.subject, /bữa ăn/i)
  const recordPath = '/api/repayments/' + notice.path.split('/').at(-1)
  const record = await api(recordPath)
  await api(recordPath + '/decision', { action: 'settled', revision: record.revision })
  const after = (await api('/api/inbox')).items.find((item) => item.id === notice.id)
  assert.equal(after.body, notice.body, 'delivered text must remain immutable')
  assert.equal(after.presentation.status, 'closed', 'current context reflects user decision')
  assert.doesNotMatch(
    after.presentation.message,
    /\?/,
    'closed cases must not continue asking for money',
  )
  const other = await fetch(fixture.base + '/api/inbox')
  assert.equal(
    (await other.json()).items.length,
    0,
    'another session must not get the presentation',
  )
  console.log('PASS worker notice names the source, reconciled money and one user-facing question')
} finally {
  await fixture.close()
}
