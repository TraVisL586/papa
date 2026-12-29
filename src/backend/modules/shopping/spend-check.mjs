import { forecastCashflow } from '../wallet/forecast.mjs'
import { financeClock } from '../wallet/history-analysis.mjs'

const vietnamDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const isAmount = (value) => Number.isSafeInteger(value) && value >= 0

function merchandiseTotal(items) {
  if (!items.every((item) => isAmount(item.price) && isAmount(item.quantity))) return null
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  return isAmount(total) ? total : null
}

function compare(limit, cost, provisional = false) {
  if (limit === null || cost === null) return { status: 'unknown', shortfallVnd: null }
  const shortfallVnd = Math.max(0, cost - limit)
  if (!isAmount(shortfallVnd)) return { status: 'unknown', shortfallVnd: null }
  if (shortfallVnd > 0) return { status: 'short', shortfallVnd }
  return { status: provisional ? 'provisional' : 'enough', shortfallVnd: provisional ? null : 0 }
}

function readBills(bills, balance, total, { today, through, estimated }) {
  const unpaid = bills.filter((bill) => !bill.paid)
  const missingDueDate = unpaid
    .filter((bill) => !bill.dueDate)
    .map(({ id, label }) => ({ id, label }))
  const due = unpaid
    .filter((bill) => bill.dueDate && bill.dueDate >= today && bill.dueDate <= through)
    .sort((first, second) => first.dueDate.localeCompare(second.dueDate))
  let remaining = balance === null || total === null ? null : balance - total
  const dueBills = due.map((bill) => {
    const result = compare(remaining, bill.amountVnd, estimated || missingDueDate.length > 0)
    remaining = remaining === null || bill.amountVnd === null ? null : remaining - bill.amountVnd
    if (remaining !== null && !Number.isSafeInteger(remaining)) remaining = null
    return { ...bill, ...result }
  })
  return { today, through, dueBills, missingDueDate }
}

export function evaluateSpend(
  view,
  wallet,
  { feeVnd = null, now = new Date(), includeRecurring = false } = {},
) {
  if (wallet) now = financeClock(wallet, now)
  const today = vietnamDate.format(now)
  const end = new Date(today + 'T00:00:00Z')
  end.setUTCDate(end.getUTCDate() + 7)
  const through = end.toISOString().slice(0, 10)
  const items = [...(view.plan?.items ?? []), ...(view.catalogItems ?? [])]
  const priceSourceUnavailable = Boolean(view.sourceUnavailable)
  const merchandiseVnd = priceSourceUnavailable ? null : merchandiseTotal(items)
  const total = merchandiseVnd === null ? null : merchandiseVnd + (feeVnd ?? 0)
  const totalVnd = isAmount(total) ? total : null
  const budgetVnd = view.state?.budget ?? null
  const balanceVnd = wallet?.balanceVnd ?? null
  const estimated = totalVnd !== null && feeVnd === null
  const historyProjection =
    includeRecurring && wallet && totalVnd !== null
      ? (forecastCashflow(wallet, { amountVnd: totalVnd }, now).history?.estimatedForecast ?? null)
      : null
  return {
    cartRevision: view.revision,
    walletRevision: wallet?.revision ?? null,
    merchandiseVnd,
    priceSourceUnavailable,
    budgetVnd,
    feeVnd,
    balanceVnd,
    totalVnd,
    estimated,
    budget: compare(budgetVnd, totalVnd, estimated),
    balance: compare(balanceVnd, totalVnd, estimated),
    bills: {
      available: wallet != null,
      ...readBills(wallet?.bills ?? [], balanceVnd, totalVnd, { today, through, estimated }),
      historyProjection,
    },
  }
}

export function spendAlert(result) {
  const budgetShortVnd = result.budget.shortfallVnd || null
  const balanceShortVnd = result.balance.shortfallVnd || null
  const bills =
    result.totalVnd > 0 && !balanceShortVnd
      ? result.bills.dueBills
          .filter((bill) => bill.status === 'short')
          .map(({ id, label, dueDate, shortfallVnd }) => ({ id, label, dueDate, shortfallVnd }))
      : []
  if (!budgetShortVnd && !balanceShortVnd && !bills.length) return null
  return { budgetShortVnd, balanceShortVnd, bills, estimated: result.estimated }
}
