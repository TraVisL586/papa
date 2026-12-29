import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openFinanceFixture } from './helpers/finance-server.mjs'
const fixture = process.env.FINANCE_TEST_ISOLATED === '1' ? await openFinanceFixture() : undefined
const base = fixture?.base ?? process.env.FINANCE_TEST_URL ?? 'http://127.0.0.1:3089'
try {
  const opened = await fetch(base + '/api/wallet')
  const cookie = opened.headers.get('set-cookie').split(';')[0]
  async function api(path, body) {
    const response = await fetch(base + path, {
      headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const source = await api('/api/finance/studio')
  const transfer = {
    id: 'studio:intake:' + randomUUID(),
    label: 'Khoản chuyển trước',
    senderId: null,
    amountVnd: -300000,
    occurredAt: '2026-11-24T08:00:00+07:00',
    status: 'posted',
    memo: 'Mình quẹt thẻ cho cả bàn, các bạn hẹn gửi lại phần của mình',
    reference: 'TRA-TRUOC-TEST',
  }
  const draft = {
    revision: source.revision,
    requestId: randomUUID(),
    scenarioId: null,
    anchorDate: '2026-11-28',
    openingBalanceVnd: 1000000,
    entries: [
      transfer,
      {
        ...transfer,
        id: 'studio:return:' + randomUUID(),
        label: 'Tiền chuyển lại',
        amountVnd: 100000,
        occurredAt: '2026-11-26T08:00:00+07:00',
        memo: 'Chuyển lại',
        senderId: 'doi-tac',
      },
      {
        ...transfer,
        id: 'studio:ordinary:' + randomUUID(),
        memo: 'Trả trước 3 tháng internet cho riêng nhà tôi, không ai cần trả lại',
        reference: null,
      },
    ],
    bills: source.bills,
    decisions: {},
  }
  await api('/api/finance/studio', draft)
  let notice
  for (let i = 0; i < 100; i++) {
    notice = (await api('/api/inbox')).items.find((item) =>
      item.path?.startsWith('/tai-chinh/doi-soat/'),
    )
    if (notice) break
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  assert.ok(
    notice,
    'imported transaction history must trigger repayment review without a demo preset',
  )
  assert.match(notice.body, /đã nhận|chuyển lại/)
  const record = await api('/api/repayments/' + notice.path.split('/').at(-1))
  assert.equal(record.advance.id, transfer.id)
  assert.equal(record.expectedVnd, null)
  assert.equal(record.dueAt, null)
  assert.equal(record.remainingVnd, null)
  assert.equal(record.receivedVnd, 100000)
  assert.deepEqual(record.participants, [])
  assert.equal(
    (await api('/api/inbox')).items.filter((item) => item.path === notice.path).length,
    1,
  )
  const assessed = await api('/api/wallet')
  assert.equal(
    assessed.financeStudio.historyAssessments[draft.entries[2].id].choice,
    'ordinary_expense',
  )
  console.log(
    'PASS history import → detection → prepared reconciliation → proactive question, without invented target/deadline/participants',
  )
  const latest = await api('/api/finance/studio')
  await api('/api/finance/studio', { ...draft, revision: latest.revision, requestId: randomUUID() })
  await new Promise((resolve) => setTimeout(resolve, 1200))
  assert.equal(
    (await api('/api/inbox')).items.filter((item) => item.path === notice.path).length,
    1,
  )
  await api('/api/repayments/' + record.id + '/decision', {
    revision: record.revision,
    action: 'settled',
  })
  const after = await api('/api/finance/studio')
  await api('/api/finance/studio', {
    ...draft,
    revision: after.revision,
    requestId: randomUUID(),
    anchorDate: '2026-12-01',
  })
  await new Promise((resolve) => setTimeout(resolve, 1200))
  assert.equal(
    (await api('/api/inbox')).items.filter((item) => item.path === notice.path).length,
    1,
  )
  console.log(
    'PASS repeated import stays silent, confirmed received in full stops future reminders',
  )

  const startOther = await fetch(base + '/api/wallet')
  const otherCookie = startOther.headers.get('set-cookie').split(';')[0]
  async function other(path, body) {
    const response = await fetch(base + path, {
      headers: { cookie: otherCookie, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const blank = await other('/api/finance/studio')
  const notYet = {
    ...draft,
    requestId: randomUUID(),
    revision: blank.revision,
    entries: [
      {
        ...transfer,
        id: 'studio:not-yet:' + randomUUID(),
        occurredAt: '2026-11-25T13:00:00+07:00',
      },
    ],
  }
  await other('/api/finance/studio', notYet)
  await new Promise((resolve) => setTimeout(resolve, 1300))
  assert.equal((await other('/api/inbox')).items.length, 0, '71 source hours must remain silent')
  const still = await other('/api/finance/studio')
  await other('/api/finance/studio', {
    ...notYet,
    revision: still.revision,
    requestId: randomUUID(),
    anchorDate: '2026-11-29',
  })
  let due
  for (let i = 0; i < 100; i++) {
    due = (await other('/api/inbox')).items.find((item) =>
      item.path?.startsWith('/tai-chinh/doi-soat/'),
    )
    if (due) break
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  assert.ok(due, 'moving source date past the milestone should trigger background review')
  assert.ok(!(await api('/api/inbox')).items.some((item) => item.path === due.path))
  console.log(
    'PASS before milestone silent → source date passes milestone → one owned proactive notice',
  )
} finally {
  await fixture?.close()
}
