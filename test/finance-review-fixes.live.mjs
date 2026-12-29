import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'
const fixture = process.env.FINANCE_TEST_ISOLATED === '1' ? await openFinanceFixture() : undefined
const base = fixture?.base ?? process.env.FINANCE_TEST_URL ?? 'http://127.0.0.1:3089'
try {
  const opened = await fetch(base + '/api/wallet')
  const cookie = opened.headers.get('set-cookie').split(';')[0]
  async function api(path, body, status = 200) {
    const response = await fetch(base + path, {
      headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    })
    assert.equal(response.status, status, await response.clone().text())
    return response.json()
  }
  const entry = {
    id: 'studio:review:' + randomUUID(),
    label: 'Khoản ứng',
    amountVnd: -200000,
    occurredAt: new Date(Date.now() - 86400000).toISOString(),
    status: 'posted',
    memo: 'ứng cọc',
    reference: null,
    senderId: null,
  }
  await api('/api/wallet/demo/transactions', entry)
  for (let i = 0; i < 40; i++) {
    const current = await api('/api/wallet')
    if (current.financeStudio?.historyAssessments?.[entry.id]) break
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  const view = await api('/api/finance/studio')
  const command = {
    revision: view.revision,
    requestId: randomUUID(),
    anchorDate: view.anchorDate,
    scenarioId: view.scenarioId,
    openingBalanceVnd: view.openingBalanceVnd,
    bills: view.bills,
    entries: [],
    decisions: view.decisions,
  }
  await api('/api/finance/studio', command, 409)
  assert.ok((await api('/api/wallet')).transactions.some((row) => row.id === entry.id))
  const changed = {
    ...command,
    requestId: randomUUID(),
    entries: [{ ...entry, amountVnd: -100000 }],
  }
  await api('/api/finance/studio', changed, 409)
  const unchanged = await api('/api/finance/studio', {
    ...command,
    requestId: randomUUID(),
    entries: [entry],
  })
  assert.equal(unchanged.entries[0].amountVnd, -200000)
  console.log(
    'PASS protected repayment evidence cannot be deleted or edited; unchanged evidence may be retained',
  )
  const group = await api('/api/repayments/demo', {
    scenario: 'group',
    elapsedHours: 0,
    reset: false,
  })
  const incoming = {
    id: 'studio:received:' + randomUUID(),
    label: 'An trả lại',
    amountVnd: 200000,
    occurredAt: new Date().toISOString(),
    status: 'posted',
    memo: 'Tiền ăn',
    reference: group.advance.reference,
    senderId: 'an',
  }
  await api('/api/wallet/demo/transactions', incoming)
  const current = await api('/api/finance/studio')
  const baseCommand = {
    ...command,
    revision: current.revision,
    requestId: randomUUID(),
    openingBalanceVnd: current.openingBalanceVnd,
    entries: current.entries,
    bills: current.bills,
  }
  await api(
    '/api/finance/studio',
    { ...baseCommand, entries: current.entries.filter((row) => row.id !== incoming.id) },
    409,
  )
  const remaining = (await api('/api/repayments/' + group.id)).remainingVnd
  assert.equal(remaining, 0)
  console.log('PASS Studio also protects received transfers matched to a repayment case')
} finally {
  await fixture?.close()
}
