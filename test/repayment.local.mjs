import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { openFinanceFixture } from './helpers/finance-server.mjs'

const fixture = process.env.FINANCE_TEST_ISOLATED === '1' ? await openFinanceFixture() : undefined
const base = fixture?.base ?? process.env.FINANCE_TEST_URL ?? 'http://127.0.0.1:3089'
const hour = 60 * 60 * 1000

async function openSession() {
  const response = await fetch(base + '/api/inbox')
  assert.equal(response.status, 200)
  assert.ok((await response.json()).available, 'Start the finance demo with PostgreSQL')
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  return async (path, body, status = 200) => {
    const response = await fetch(base + '/api' + path, {
      headers: { cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
    const raw = await response.text()
    assert.equal(response.status, status, path + ': ' + raw)
    return raw ? JSON.parse(raw) : null
  }
}

try {
  const first = await openSession()
  const other = await openSession()
  const notices = async (guest, record) =>
    (await guest('/inbox')).items.filter((item) => item.path === record.path)
  async function waitForNotices(guest, record, count) {
    for (let retry = 0; retry < 24; retry++) {
      const items = await notices(guest, record)
      if (items.length >= count) {
        assert.equal(items.length, count)
        return items
      }
      await wait(250)
    }
    assert.fail('Worker did not deliver ' + count + ' notice(s) for ' + record.path)
  }
  const endpoint = (record) => '/repayments/' + record.id
  const tick = (guest, elapsedHours) => guest('/repayments/demo/review', { elapsedHours })
  async function waitForHistoryAssessment(guest, id) {
    for (let retry = 0; retry < 60; retry++) {
      if ((await guest('/wallet')).financeStudio?.historyAssessments?.[id]) return
      await wait(250)
    }
    assert.fail('History Decision did not finish for ' + id)
  }
  const group = await first('/repayments/demo', { scenario: 'group' })
  const path = endpoint(group)
  assert.equal((await first('/repayments/demo', { scenario: 'group' })).id, group.id)
  await first('/repayments/demo', { scenario: 'memo' }, 409)
  assert.equal((await first(path)).status, group.status)
  assert.equal(group.advance.amountVnd, 600000)
  assert.equal(group.expectedVnd, 400000)
  assert.deepEqual(
    group.participants.map((person) => person.expectedVnd),
    [200000, 200000],
  )
  assert.equal(group.receivedVnd, 200000)
  assert.equal(group.remainingVnd, 200000)
  assert.equal(group.matched.length, 1)
  assert.equal(group.needsReview.length, 1)
  assert.match(group.needsReview[0].reason, /tham chiếu/i)
  assert.equal((await first('/wallet')).balanceVnd, 500000)
  assert.ok(
    (await first('/wallet')).transactions.some(
      (transaction) => transaction.id === group.needsReview[0].id,
    ),
  )
  await tick(first, 71)
  await wait(1250)
  assert.equal((await notices(first, group)).length, 0)
  await tick(first, 72)
  await waitForNotices(first, group, 1)
  await tick(first, 72)
  await wait(1250)
  assert.equal((await notices(first, group)).length, 1)
  assert.equal((await notices(other, group)).length, 0)
  assert.equal((await other('/wallet')).transactions.length, 0)
  await other(path, undefined, 404)
  await other(path + '/decision', { action: 'settled', revision: group.revision }, 404)
  await other(path + '/ask', { question: 'Sao khoản 200.000 ₫ này chưa được tính?' }, 404)

  const current = await first(path)
  const missing = await first(path + '/decision', { action: 'missing', revision: current.revision })
  assert.ok(missing.draft)
  await first(path + '/decision', { action: 'settled', revision: current.revision }, 409)
  const later = await first(path + '/decision', { action: 'later', revision: missing.revision })
  assert.ok(
    Date.parse(later.reminderAt ?? later.reviewAt) >
      Date.parse(missing.reminderAt ?? missing.reviewAt),
  )
  const reminderHour = Math.ceil(
    (Date.parse(later.reminderAt ?? later.reviewAt) - Date.parse(group.advance.occurredAt)) / hour,
  )
  await tick(first, reminderHour)
  await waitForNotices(first, group, 2)
  const afterReminder = await first(path)
  await first(path + '/decision', { action: 'settled', revision: afterReminder.revision })
  await tick(first, reminderHour + 24)
  await wait(1250)
  assert.equal((await notices(first, group)).length, 2)

  const paidSession = await openSession()
  const paid = await paidSession('/repayments/demo', {
    scenario: 'group-paid',
    expectedVnd: 300001,
  })
  await tick(paidSession, 72)
  await wait(1250)
  assert.equal((await paidSession(endpoint(paid))).receivedVnd, 300001)
  assert.equal((await notices(paidSession, paid)).length, 0)

  const lateSession = await openSession()
  const lateCase = await lateSession('/repayments/demo', { scenario: 'group' })
  await tick(lateSession, 72)
  const [lateNotice] = await waitForNotices(lateSession, lateCase, 1)
  const openedFromNotice = await lateSession(endpoint(lateCase))
  assert.equal(openedFromNotice.remainingVnd, 200000)
  await lateSession('/wallet/demo/transactions', {
    id: 'late-payment',
    amountVnd: 200000,
    label: 'An chuyển lại',
    status: 'posted',
    senderId: 'an',
    reference: lateCase.advance.reference,
    occurredAt: new Date().toISOString(),
  })
  await lateSession(
    endpoint(lateCase) + '/ask',
    {
      question: 'Vì sao khoản này chưa được tính?',
      caseVersion: openedFromNotice.revision,
      transactionId: openedFromNotice.needsReview[0].id,
    },
    409,
  )
  const reopened = await lateSession(endpoint(lateCase))
  assert.notEqual(reopened.revision, openedFromNotice.revision)
  assert.equal(reopened.remainingVnd, 0)
  await tick(lateSession, 72)
  await wait(1250)
  const closedNotices = await notices(lateSession, lateCase)
  assert.deepEqual(
    closedNotices.map((notice) => notice.id),
    [lateNotice.id],
  )
  assert.equal(closedNotices[0].presentation.status, 'closed')

  const pendingSession = await openSession()
  const pending = await pendingSession('/repayments/demo', { scenario: 'group' })
  const incoming = {
    id: 'test-pending-to-posted',
    amountVnd: 200000,
    label: 'An chuyển lại',
    status: 'pending',
    senderId: 'an',
    reference: pending.advance.reference,
    occurredAt: pending.advance.occurredAt,
  }
  const pendingWallet = await pendingSession('/wallet/demo/transactions', incoming)
  assert.equal(pendingWallet.wallet.pendingIncomingVnd, 200000)
  assert.equal(pendingWallet.wallet.balanceVnd, 500000)
  assert.equal((await pendingSession(endpoint(pending))).receivedVnd, 200000)
  assert.equal((await pendingSession(endpoint(pending))).pending.length, 1)
  const postedWallet = await pendingSession('/wallet/demo/transactions', {
    ...incoming,
    status: 'posted',
  })
  assert.equal(postedWallet.wallet.balanceVnd, 700000)
  assert.equal(postedWallet.wallet.pendingIncomingVnd, 0)
  assert.equal((await pendingSession(endpoint(pending))).receivedVnd, 400000)
  await pendingSession(
    endpoint(pending) + '/decision',
    { action: 'missing', revision: pending.revision },
    409,
  )
  const replay = await pendingSession('/wallet/demo/transactions', {
    ...incoming,
    status: 'posted',
  })
  assert.equal(replay.wallet.revision, postedWallet.wallet.revision)
  assert.equal(replay.wallet.balanceVnd, postedWallet.wallet.balanceVnd)
  await tick(pendingSession, 72)
  await wait(1250)
  assert.equal((await notices(pendingSession, pending)).length, 0)

  const memoSession = await openSession()
  await memoSession('/wallet/demo/transactions', {
    id: 'memo-advance',
    label: 'Chuyển khoản',
    amountVnd: -200000,
    status: 'posted',
    memo: 'ứng cọc trả trước đồ',
    occurredAt: new Date(Date.now() - 60_000).toISOString(),
  })
  await waitForHistoryAssessment(memoSession, 'memo-advance')
  const memo = await tick(memoSession, 0)
  assert.equal(memo.expectedVnd, null)
  assert.equal(memo.remainingVnd, null)
  await tick(memoSession, 71)
  await wait(1250)
  assert.equal((await notices(memoSession, memo)).length, 0)
  await tick(memoSession, 72)
  const [memoNotice] = await waitForNotices(memoSession, memo, 1)
  assert.match(memoNotice.body, /khoản ứng trước 200[.,]000/i)
  assert.doesNotMatch(memoNotice.body, /quá hạn|(?:còn thiếu|cần thu)\s+\d/i)

  const ambiguousSession = await openSession()
  const sharedReference = 'THAM-CHIEU-TRUNG'
  const outgoing = {
    label: 'Ứng cọc',
    amountVnd: -200000,
    status: 'posted',
    memo: 'ứng cọc',
    reference: sharedReference,
    occurredAt: new Date(Date.now() - 60_000).toISOString(),
  }
  await ambiguousSession('/wallet/demo/transactions', { ...outgoing, id: 'advance-first' })
  await waitForHistoryAssessment(ambiguousSession, 'advance-first')
  const firstCandidate = await tick(ambiguousSession, 0)
  await ambiguousSession('/wallet/demo/transactions', { ...outgoing, id: 'advance-second' })
  await ambiguousSession('/wallet/demo/transactions', {
    ...outgoing,
    id: 'incoming-shared-ref',
    label: 'Chuyển lại',
    amountVnd: 200000,
    memo: null,
  })
  await waitForHistoryAssessment(ambiguousSession, 'advance-second')
  const duplicateReference = await ambiguousSession(endpoint(firstCandidate))
  assert.equal(duplicateReference.receivedVnd, 0)
  assert.equal(duplicateReference.needsReview.length, 1)
  assert.match(duplicateReference.needsReview[0].reason, /nhiều/i)

  if (process.env.FINANCE_TEST_LIVE_AI === '1') {
    const live = await openSession()
    const open = await live('/repayments/demo', { scenario: 'group' })
    const result = await live(endpoint(open) + '/ask', {
      question: 'Sao khoản 200.000 ₫ này chưa được tính?',
    })
    assert.ok(result.answer)
    assert.match(result.answer, /tham chiếu|mã/i)
    assert.match(result.answer, /đã (?:ghi|vào|về)|ghi sổ/i)
    assert.doesNotMatch(result.answer, /(?:hãy|vui lòng|bạn có thể) [^.]*ghép thủ công/i)
    console.log('PASS Gemini đọc hồ sơ qua MCP')
    console.log(result.answer)
  }

  console.log(
    'PASS đối soát · ghép theo mã · khoản chờ ghi sổ · lặp sự kiện · worker · Hộp thư · cách ly phiên · quyết định cũ · memo',
  )
} finally {
  await fixture?.close()
}
