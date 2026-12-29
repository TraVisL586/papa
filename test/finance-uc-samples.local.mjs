import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'

const fixture = await openFinanceFixture()
try {
  const opened = await fetch(fixture.base + '/api/wallet')
  const cookie = opened.headers.get('set-cookie').split(';')[0]
  async function api(path, body) {
    const response = await fetch(fixture.base + path, {
      headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const source = await api('/api/finance/studio')
  const bundle = await api('/api/finance/studio/scenarios/all-finance-ucs?anchorDate=2026-11-28')
  assert.ok(bundle.entries.length < 1000)
  assert.equal(new Set(bundle.entries.map((row) => row.id)).size, bundle.entries.length)
  assert.ok(
    ['rental', 'invoice', 'group'].every((kind) =>
      bundle.documents.some((doc) => doc.kind === kind),
    ),
  )
  assert.ok(bundle.entries.some((row) => row.status === 'pending'))
  assert.ok(
    source.scenarios.some((row) => row.id === 'rental-overdue'),
    'deposit UC must be selectable in Load sample',
  )
  const sample = await api('/api/finance/studio/scenarios/rental-overdue?anchorDate=2026-11-28')
  assert.equal(sample.documents[0].kind, 'rental')
  assert.ok(sample.documents[0].returnedAt)
  await api('/api/finance/studio', {
    ...sample,
    revision: source.revision,
    requestId: randomUUID(),
  })
  let notice
  for (let i = 0; i < 100; i++) {
    notice = (await api('/api/inbox')).items.find((row) => row.title.includes('cọc'))
    if (notice) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.ok(
    notice,
    'receipt + returned confirmation + actual due date must produce a deposit notice',
  )
  const record = await api('/api/repayments/' + notice.path.split('/').at(-1))
  assert.equal(record.kind, 'rental')
  assert.equal(record.expectedVnd, 500000)
  assert.equal(record.remainingVnd, 500000)
  assert.equal(record.documents.length, 1)
  console.log('PASS load deposit sample → actual source documents → prepared owned notice')
  async function session() {
    const opened = await fetch(fixture.base + '/api/wallet')
    const cookie = opened.headers.get('set-cookie').split(';')[0]
    return async (path, body, expected = 200) => {
      const response = await fetch(fixture.base + path, {
        headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
      })
      assert.equal(response.status, expected, await response.clone().text())
      return response.json()
    }
  }
  const invoice = await session()
  const initial = await invoice('/api/finance/studio')
  const invoiceSample = await invoice(
    '/api/finance/studio/scenarios/invoice-missing?anchorDate=2026-11-28',
  )
  await invoice('/api/finance/studio', {
    ...invoiceSample,
    revision: initial.revision,
    requestId: randomUUID(),
  })
  let invoiceNotice
  for (let i = 0; i < 100; i++) {
    invoiceNotice = (await invoice('/api/inbox')).items.find((row) => row.title.includes('Hóa đơn'))
    if (invoiceNotice) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.ok(invoiceNotice)
  const invoicePath = '/api/repayments/' + invoiceNotice.path.split('/').at(-1)
  const invoiceCase = await invoice(invoicePath)
  const prepared = await invoice(invoicePath + '/decision', {
    action: 'missing',
    revision: invoiceCase.revision,
  })
  assert.match(prepared.draft, /186.000|186,000/)
  assert.match(prepared.draft, /Đà Nẵng/)
  assert.match(prepared.draft, /chưa gửi|chưa.*nộp thay/)
  await invoice(invoicePath + '/decision', { action: 'settled', revision: prepared.revision })
  await invoice(invoicePath + '/decision', { action: 'later', revision: prepared.revision }, 409)
  assert.equal((await invoice(invoicePath)).status, 'settled')
  console.log(
    'PASS invoice + permitted work + statement → one notice → draft → user submitted stops reminders',
  )
  const silent = [
    'rental-not-due',
    'rental-paid',
    'rental-fee',
    'invoice-submitted',
    'invoice-reimbursed',
    'invoice-unknown',
    'invoice-ineligible',
    'invoice-not-due',
    'group-paid-history',
  ]
  const sessions = await Promise.all(
    silent.map(async (id) => {
      const call = await session()
      const view = await call('/api/finance/studio')
      const sample = await call('/api/finance/studio/scenarios/' + id + '?anchorDate=2026-11-28')
      for (const doc of sample.documents) if (doc.kind === 'group') doc.confirmedByUser = true // simulate explicit confirmation in setup
      await call('/api/finance/studio', {
        ...sample,
        revision: view.revision,
        requestId: randomUUID(),
      })
      return { id, call }
    }),
  )
  await new Promise((resolve) => setTimeout(resolve, 3200))
  for (const { id, call } of sessions)
    assert.equal((await call('/api/inbox')).items.length, 0, id + ' must stay silent')
  console.log(
    'PASS nine negative samples stay silent: not due, paid, fee, submitted, reimbursed, no statement, no entitlement, group paid',
  )
  const notDue = sessions.find((row) => row.id === 'rental-not-due').call
  const beforeDue = await notDue('/api/finance/studio')
  await notDue('/api/finance/studio', {
    revision: beforeDue.revision,
    requestId: randomUUID(),
    anchorDate: '2026-11-30',
    scenarioId: beforeDue.scenarioId,
    openingBalanceVnd: beforeDue.openingBalanceVnd,
    entries: beforeDue.entries,
    documents: beforeDue.documents,
    bills: beforeDue.bills,
    decisions: beforeDue.decisions,
  })
  let matured
  for (let i = 0; i < 100; i++) {
    matured = (await notDue('/api/inbox')).items.find((row) => row.title.includes('cọc'))
    if (matured) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.ok(matured, 'moving source date past documented deadline must trigger review')
  const stranger = await session()
  await stranger(invoicePath, undefined, 404)
  console.log(
    'PASS documented due date matures from source clock; case remains isolated from another session',
  )
  // A sample ID is never authoritative: changing evidence changes behavior.
  const unknown = await session()
  const empty = await unknown('/api/finance/studio')
  const incomplete = await unknown(
    '/api/finance/studio/scenarios/rental-overdue?anchorDate=2026-11-28',
  )
  incomplete.documents[0].returnedAt = null
  await unknown('/api/finance/studio', {
    ...incomplete,
    revision: empty.revision,
    requestId: randomUUID(),
  })
  await new Promise((resolve) => setTimeout(resolve, 1200))
  assert.equal((await unknown('/api/inbox')).items.length, 0)
  const latest = await api('/api/finance/studio')
  await api('/api/finance/studio', {
    revision: latest.revision,
    requestId: randomUUID(),
    scenarioId: latest.scenarioId,
    anchorDate: latest.anchorDate,
    openingBalanceVnd: latest.openingBalanceVnd,
    entries: latest.entries,
    bills: latest.bills,
    decisions: latest.decisions,
    documents: latest.documents,
  })
  assert.equal((await api('/api/inbox')).items.filter((row) => row.path === notice.path).length, 1)
  console.log(
    'PASS missing returned confirmation suppresses notice; identical document reapply stays idempotent',
  )
  const group = await session()
  const original = await group('/api/finance/studio')
  const confirmed = await group(
    '/api/finance/studio/scenarios/group-confirmed?anchorDate=2026-11-28',
  )
  confirmed.documents[0].confirmedByUser = true // explicit user confirmation; preset alone is insufficient
  // Keep the specific group rows to isolate this UC from unrelated synthetic expenses in the history.
  confirmed.entries = confirmed.entries.filter(
    (row) =>
      row.memo !== 'Chi tiêu sinh hoạt' && row.memo !== 'Lương' && row.memo !== 'Tiền thuê nhà',
  )
  await group('/api/finance/studio', {
    ...confirmed,
    revision: original.revision,
    requestId: randomUUID(),
  })
  let groupNotice
  for (let i = 0; i < 100; i++) {
    groupNotice = (await group('/api/inbox')).items.find((row) => row.title.includes('nhóm'))
    if (groupNotice) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.ok(groupNotice)
  const groupCase = await group('/api/repayments/' + groupNotice.path.split('/').at(-1))
  assert.equal(groupCase.expectedVnd, 400000)
  assert.equal(groupCase.receivedVnd, 200000)
  assert.equal(groupCase.remainingVnd, 200000)
  assert.equal(groupCase.needsReview.length, 1)
  console.log(
    'PASS confirmed group shares identify remaining 200k and leave equal-amount unreferenced transfer for review',
  )
  const soon = await session()
  const soonSource = await soon('/api/finance/studio')
  const soonSample = await soon(
    '/api/finance/studio/scenarios/invoice-due-soon?anchorDate=2026-11-28',
  )
  await soon('/api/finance/studio', {
    ...soonSample,
    revision: soonSource.revision,
    requestId: randomUUID(),
  })
  let dueSoon
  for (let i = 0; i < 100; i++) {
    dueSoon = (await soon('/api/inbox')).items.find((row) => row.title.includes('Hóa đơn'))
    if (dueSoon) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.ok(dueSoon, '24h before documented submission deadline must alert even before work ends')
  console.log('PASS approaching submission deadline alerts before work completes')
  for (const closeFirst of [false, true]) {
    const late = await session()
    const initial = await late('/api/finance/studio')
    const sample = await late('/api/finance/studio/scenarios/rental-overdue?anchorDate=2026-11-28')
    await late('/api/finance/studio', {
      ...sample,
      documents: [],
      revision: initial.revision,
      requestId: randomUUID(),
    })
    let initialNotice
    for (let i = 0; i < 100; i++) {
      initialNotice = (await late('/api/inbox')).items[0]
      if (initialNotice) break
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    assert.ok(initialNotice)
    const path = '/api/repayments/' + initialNotice.path.split('/').at(-1)
    const memo = await late(path)
    assert.equal(memo.kind, 'memo')
    if (closeFirst) await late(path + '/decision', { action: 'settled', revision: memo.revision })
    const view = await late('/api/finance/studio')
    await late('/api/finance/studio', {
      ...sample,
      revision: view.revision,
      requestId: randomUUID(),
    })
    let updated
    for (let i = 0; i < 100; i++) {
      updated = await late(path)
      if (closeFirst || updated.kind === 'rental') break
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    if (closeFirst) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      assert.equal((await late(path)).status, 'settled')
      assert.equal((await late('/api/inbox')).items.length, 1)
    } else {
      assert.equal(updated.id, memo.id)
      assert.equal(updated.kind, 'rental')
      assert.equal(updated.expectedVnd, 500000)
      assert.notEqual(updated.revision, memo.revision)
      await late(path + '/decision', { action: 'missing', revision: memo.revision }, 409)
    }
  }
  console.log(
    'PASS evidence arriving later enriches an open memo case, invalidates old decisions and never reopens settled cases',
  )
  const all = await session()
  const allSource = await all('/api/finance/studio')
  const groupAdvance = bundle.entries.find(
    (row) =>
      row.memo === 'Ứng tiền ăn nhóm' && !bundle.documents.some((doc) => doc.advanceId === row.id),
  )
  assert.ok(groupAdvance)
  const activated = await all('/api/finance/studio', {
    ...bundle,
    revision: allSource.revision,
    requestId: randomUUID(),
    monitoringEnabled: true,
  })
  assert.equal(activated.monitoringEnabled, true)
  const expectedKinds = ['group', 'rental', 'invoice']
  const notified = new Map()
  for (let i = 0; i < 100 && !expectedKinds.every((kind) => notified.has(kind)); i++) {
    const { items } = await all('/api/inbox')
    for (const item of items.filter((row) => row.path.startsWith('/tai-chinh/doi-soat/'))) {
      const record = await all('/api/repayments/' + item.path.split('/').at(-1))
      if (record.advance.id === groupAdvance.id) notified.set('group', item.id)
      else if (record.kind !== 'group') notified.set(record.kind, item.id)
    }
    if (!expectedKinds.every((kind) => notified.has(kind)))
      await new Promise((resolve) => setTimeout(resolve, 200))
  }
  for (const kind of expectedKinds) {
    assert.ok(notified.has(kind), `The combined setup must deliver a ${kind} notice`)
    const { rowCount } = await fixture.pool.query(
      `SELECT 1 FROM app_background_runs
      WHERE kind = 'repayment-review' AND state = 'completed' AND notice_id = $1`,
      [notified.get(kind)],
    )
    assert.equal(rowCount, 1, `The completed ${kind} run must point to its notice`)
  }
  console.log('PASS combined setup → group, deposit and invoice notices linked to completed jobs')
} finally {
  await fixture.close()
}
