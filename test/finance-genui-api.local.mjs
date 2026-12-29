import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'
const fixture = await openFinanceFixture()
try {
  const start = await fetch(fixture.base + '/api/wallet'),
    cookie = start.headers.get('set-cookie').split(';')[0]
  async function api(path, body, status = 200) {
    const r = await fetch(fixture.base + path, {
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    assert.equal(r.status, status, await r.clone().text())
    return r.json()
  }
  const initial = await api('/api/finance/studio')
  const sample = await api('/api/finance/studio/scenarios/invoice-missing?anchorDate=2026-11-29')
  sample.entries = sample.entries.filter(
    (row) => !['Chi tiêu sinh hoạt', 'Tiền thuê nhà', 'Lương'].includes(row.memo),
  )
  await api('/api/finance/studio', {
    ...sample,
    revision: initial.revision,
    requestId: randomUUID(),
  })
  let notice
  for (let n = 0; n < 60; n++) {
    notice = (await api('/api/inbox')).items.find((item) => item.caseKind === 'repayment')
    if (notice) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.ok(notice)
  const url = '/api/repayments/' + notice.caseId
  const { widget } = await api(url + '/widget')
  assert.equal(widget.data.kind, 'invoice')
  assert.ok(widget.data.documents[0].invoiceId)
  assert.ok(widget.data.documents[0].statementId)
  assert.equal(widget.data.documents[0].eligible, true)
  const action = widget.hitlActions.find((action) => action.id === 'repayment-settled')
  await api(action.request.endpoint, action.request.body)
  await api(action.request.endpoint, action.request.body, 409)
  assert.equal((await api(url + '/widget')).widget.hitlActions[0].disabled, true)
  assert.equal(
    (await api('/api/wallet/widget')).widget.data.walletRevision,
    (await api('/api/wallet')).revision,
  )
  const stranger = await fetch(fixture.base + url + '/widget')
  assert.equal(stranger.status, 404, 'another session cannot hydrate a private card')
  const combined = await api('/api/finance/studio/scenarios/all-finance-ucs?anchorDate=2026-11-30')
  const current = await api('/api/finance/studio')
  await api('/api/finance/studio', {
    ...combined,
    revision: current.revision,
    requestId: randomUUID(),
    replace: true,
    monitoringEnabled: false,
  })
  const { data } = (await api('/api/wallet/widget?amountVnd=189000')).widget
  assert.equal(data.itemCostVnd, 189000)
  assert.equal(data.remainingAfterBillsVnd, 511000)
  assert.equal(data.verdict, 'estimated_shortfall')
  assert.equal(data.historyProjection.firstShortfallDate, '2026-12-01')
  console.log(
    'PASS API widget hydrates invoice evidence, exact action/version, duplicate conflict, closed guard, wallet version and owner isolation',
  )
} finally {
  await fixture.close()
}
