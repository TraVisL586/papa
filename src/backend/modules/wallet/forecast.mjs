import { z } from 'zod'
import { analyzeHistory, financeClock } from './history-analysis.mjs'

const amount = z.number().int().safe().nonnegative().default(0)
const input = z.object({
  days: z.number().int().min(1).max(30).default(7),
  amountVnd: amount,
  pendingCreditVnd: amount,
})
const day = (now) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now)
const safe = (value) => (Number.isSafeInteger(value) ? value : null)

/** Actual-inspired schedules: planned obligations never become posted transactions. */
export function forecastCashflow(wallet, options = {}, now = new Date()) {
  const { days, amountVnd, pendingCreditVnd } = input.parse(options)
  now = financeClock(wallet, now)
  const today = day(now)
  const end = new Date(today + 'T00:00:00Z')
  end.setUTCDate(end.getUTCDate() + days)
  const through = end.toISOString().slice(0, 10)
  const balanceVnd = wallet?.balanceVnd ?? null
  const bills = (wallet?.bills ?? []).filter((bill) => !bill.paid)
  const missing = bills
    .filter((bill) => !bill.dueDate || (bill.dueDate <= through && bill.amountVnd === null))
    .map((bill) => ({ id: bill.id, label: bill.label }))
  let projected = balanceVnd === null ? null : safe(balanceVnd - amountVnd + pendingCreditVnd)
  let firstShortfallDate = projected !== null && projected < 0 ? today : null
  let firstShortfallVnd = firstShortfallDate ? -projected : null
  let peakShortfallDate = firstShortfallDate
  let peakShortfallVnd = firstShortfallVnd ?? 0
  const timeline = bills
    .filter((bill) => bill.dueDate && bill.dueDate <= through)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id))
    .map((bill) => {
      projected =
        projected === null || bill.amountVnd === null ? null : safe(projected - bill.amountVnd)
      return { ...bill, overdue: bill.dueDate < today, projectedBalanceVnd: projected }
    })
  for (const [index, bill] of timeline.entries()) {
    const at = bill.dueDate < today ? today : bill.dueDate
    if (timeline[index + 1]?.dueDate <= at) continue
    if (bill.projectedBalanceVnd === null || bill.projectedBalanceVnd >= 0) continue
    if (!firstShortfallDate || (firstShortfallDate === at && at === today)) {
      firstShortfallDate = at
      firstShortfallVnd = -bill.projectedBalanceVnd
    }
    if (-bill.projectedBalanceVnd > peakShortfallVnd) {
      peakShortfallVnd = -bill.projectedBalanceVnd
      peakShortfallDate = at
    }
  }
  const knownShortfallVnd = projected === null ? null : Math.max(0, -projected)
  const result = {
    source: wallet?.source ?? 'simulated',
    currency: 'VND',
    today,
    through,
    days,
    balanceVnd,
    amountVnd,
    pendingCreditVnd,
    pendingIncomingVnd: wallet?.pendingIncomingVnd ?? 0,
    pendingIncluded: false,
    walletRevision: wallet?.revision ?? null,
    timeline,
    missingFacts: missing,
    projectedBalanceVnd: projected,
    shortfallVnd: knownShortfallVnd,
    firstShortfallDate,
    firstShortfallVnd,
    peakShortfallDate: projected === null ? null : peakShortfallDate,
    status:
      projected === null || missing.length
        ? 'incomplete'
        : knownShortfallVnd > 0
          ? 'short'
          : 'enough',
    maximumPurchaseVnd:
      balanceVnd === null || missing.length || projected === null
        ? null
        : Math.max(0, projected + amountVnd),
  }
  if (wallet?.transactions?.length) result.history = analyzeHistory(wallet, now, result)
  return result
}
