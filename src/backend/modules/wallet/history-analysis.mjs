import { createHash } from 'node:crypto'
import { vietnamDay } from './studio-scenarios.mjs'

const plain = (value) =>
  String(value ?? '')
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd')
    .replace(/\s+/g, ' ')
    .trim()
const date = (day) => new Date(day + 'T12:00:00Z')
const gap = (a, b) => Math.round((date(a) - date(b)) / 86400000)
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const safe = (value) => (Number.isSafeInteger(value) ? value : null)
function next(day, frequency, dayOfMonth, endOfMonth = false) {
  const d = date(day)
  if (frequency === 'monthly') {
    const last = dayOfMonth ?? d.getUTCDate()
    d.setUTCDate(1)
    d.setUTCMonth(d.getUTCMonth() + 1)
    const days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
    d.setUTCDate(endOfMonth ? days : Math.min(last, days))
  } else d.setUTCDate(d.getUTCDate() + (frequency === 'weekly' ? 7 : 14))
  return d.toISOString().slice(0, 10)
}
export function financeClock(wallet, now = new Date()) {
  return wallet.financeStudio?.anchorDate
    ? new Date(wallet.financeStudio.anchorDate + 'T12:00:00+07:00')
    : now
}

/** Evidence-driven heuristic, inspired by Actual's schedule discovery; no calibrated probability. */
export function analyzeHistory(wallet, now, known) {
  const today = vietnamDay(now)
  const posted = (wallet.transactions ?? []).filter(
    (row) => row.status === 'posted' && vietnamDay(new Date(row.occurredAt)) <= today,
  )
  const groups = new Map()
  for (const row of posted) {
    const name = plain(row.senderId || row.label)
    if (!name) continue
    const key = name + '|' + Math.sign(row.amountVnd)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const all = []
  for (const [group, records] of groups) {
    const rows = records.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))
    if (rows.length < 3) continue
    const last = rows.slice(-6),
      dates = last.map((row) => vietnamDay(new Date(row.occurredAt)))
    const intervals = dates.slice(1).map((day, i) => gap(day, dates[i]))
    const frequency = intervals.every((n) => n >= 26 && n <= 33)
      ? 'monthly'
      : intervals.every((n) => n >= 5 && n <= 9)
        ? 'weekly'
        : intervals.every((n) => n >= 12 && n <= 16)
          ? 'biweekly'
          : null
    if (!frequency) continue
    const amounts = last.map((row) => Math.abs(row.amountVnd)),
      usual = median(amounts.slice(0, -1))
    // Variable bills may vary; unrelated, wildly different purchases are not a useful stream.
    if (amounts.some((n) => n < usual / 2 || n > usual * 2)) continue
    const dayOfMonth = median(dates.map((day) => date(day).getUTCDate()))
    const endOfMonth = dates.every((day) => {
      const d = date(day)
      return (
        d.getUTCDate() ===
        new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
      )
    })
    const tail = last.at(-1),
      nextDate = next(dates.at(-1), frequency, dayOfMonth, endOfMonth)
    const descriptions = plain([tail.label, tail.memo, tail.senderId].filter(Boolean).join(' '))
    const billId = /\b(?:tien dien(?! thoai)|evn)\b/.test(descriptions)
      ? 'electricity'
      : /\btien nuoc\b/.test(descriptions)
        ? 'water'
        : null
    const key = createHash('sha256')
      .update(group + '|' + frequency)
      .digest('hex')
      .slice(0, 24)
    all.push({
      key,
      counterparty: tail.senderId || tail.label,
      frequency,
      amountVnd: tail.amountVnd,
      previousAmountVnd: Math.sign(tail.amountVnd) * usual,
      changeVnd: Math.abs(tail.amountVnd) - usual,
      nextDate,
      dayOfMonth,
      endOfMonth,
      billId,
      evidenceIds: last.map((row) => row.id),
      occurrences: rows.length,
      state: wallet.financeStudio?.decisions?.[key] ?? 'estimated',
      active: nextDate >= today,
      explanation: `${last.length} giao dịch có nhịp tương tự; ngày và số tiền tương lai là ước tính.`,
    })
  }
  all.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      a.nextDate.localeCompare(b.nextDate) ||
      a.key.localeCompare(b.key),
  )
  const candidates = all.slice(0, 30)
  const events = known.timeline.map((bill) => ({
    id: bill.id,
    date: bill.dueDate < today ? today : bill.dueDate,
    label: bill.label,
    amountVnd: bill.amountVnd === null ? null : -bill.amountVnd,
    source: 'bill',
    evidenceIds: [],
  }))
  for (const item of all.filter((item) => item.active && item.state !== 'dismissed')) {
    let day = item.nextDate
    for (
      let occurrence = 0;
      day <= known.through && occurrence < 6;
      occurrence++, day = next(day, item.frequency, item.dayOfMonth, item.endOfMonth)
    ) {
      // Explicit bill is authoritative, even when its provider name differs from the UI label.
      // Check paid bills too: their occurrence is already included in the current wallet balance.
      if (
        item.amountVnd < 0 &&
        (wallet.bills ?? []).some(
          (bill) =>
            Number.isSafeInteger(bill.amountVnd) &&
            bill.amountVnd >= 0 &&
            bill.dueDate &&
            Math.abs(gap(bill.dueDate, day)) <= 2 &&
            (bill.id === item.billId || plain(bill.label) === plain(item.counterparty)),
        )
      )
        continue
      events.push({
        id: item.key + ':' + day,
        date: day,
        label: item.counterparty,
        amountVnd: item.amountVnd,
        source: 'history',
        evidenceIds: item.evidenceIds,
        state: item.state,
      })
    }
  }
  events.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.amountVnd ?? 0) - (b.amountVnd ?? 0) ||
      a.id.localeCompare(b.id),
  )
  let balance =
    known.balanceVnd === null
      ? null
      : safe(known.balanceVnd - known.amountVnd + (known.pendingCreditVnd ?? 0))
  let lowest = balance,
    firstShortfallDate = balance !== null && balance < 0 ? today : null
  let firstShortfallVnd = firstShortfallDate ? -balance : null
  let peakShortfallDate = firstShortfallDate
  const daily = new Map()
  for (const event of events) {
    const total = daily.has(event.date) ? daily.get(event.date) : 0
    daily.set(
      event.date,
      total === null || event.amountVnd === null ? null : safe(total + event.amountVnd),
    )
  }
  const balances = new Map()
  for (const [day, amount] of daily) {
    balance = balance === null || amount === null ? null : safe(balance + amount)
    if (balance !== null && balance < 0 && !firstShortfallDate) {
      firstShortfallDate = day
      firstShortfallVnd = -balance
    }
    if (lowest !== null && balance !== null && balance < lowest && balance < 0)
      peakShortfallDate = day
    lowest = lowest === null || balance === null ? null : Math.min(lowest, balance)
    balances.set(day, balance)
  }
  const timeline = events.map((event) => ({
    ...event,
    projectedBalanceVnd: balances.get(event.date),
  }))
  const estimatedForecast = all.some((item) => item.active && item.state !== 'dismissed')
    ? {
        status:
          lowest === null || known.missingFacts.length
            ? 'incomplete'
            : lowest < 0
              ? 'short'
              : 'enough',
        through: known.through,
        projectedBalanceVnd: balance,
        lowestBalanceVnd: lowest,
        shortfallVnd: lowest === null ? null : Math.max(0, -lowest),
        firstShortfallDate,
        firstShortfallVnd,
        peakShortfallDate: lowest === null ? null : peakShortfallDate,
        timeline: timeline.slice(0, 120),
        totalEvents: timeline.length,
        truncated: timeline.length > 120,
      }
    : null
  const recent = posted.filter(
    (row) => row.amountVnd < 0 && /an uong|sinh hoat/.test(plain(row.memo || row.label)),
  )
  const last14 = recent.filter((row) => gap(today, vietnamDay(new Date(row.occurredAt))) < 14)
  const previous28 = recent.filter((row) => {
    const age = gap(today, vietnamDay(new Date(row.occurredAt)))
    return age >= 14 && age < 42
  })
  const average = (rows, days) =>
    safe(Math.round(rows.reduce((sum, row) => sum - row.amountVnd, 0) / days))
  const recentDailyVnd = average(last14, 14),
    baselineDailyVnd = average(previous28, 28)
  const spendingChange =
    last14.length >= 5 &&
    previous28.length >= 10 &&
    recentDailyVnd !== null &&
    baselineDailyVnd > 0 &&
    recentDailyVnd >= baselineDailyVnd * 1.3
      ? {
          recentDailyVnd,
          baselineDailyVnd,
          evidenceIds: [...last14, ...previous28].map((row) => row.id),
          recentDays: 14,
          baselineDays: 28,
        }
      : null
  return {
    asOf: today,
    source: 'simulated',
    candidates,
    totalCandidates: all.length,
    truncated: all.length > 30,
    estimatedForecast,
    spendingChange,
    observedTransactions: posted.length,
  }
}
