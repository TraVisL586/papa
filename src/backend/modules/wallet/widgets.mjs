import { GenerativeWidgetSchema } from '../../../shared/generative-ui.ts'
import { vietnamDay } from './studio-scenarios.mjs'

function recentPostings(wallet, through) {
  const start = new Date(through + 'T00:00:00Z')
  start.setUTCDate(start.getUTCDate() - 29)
  const fromDate = start.toISOString().slice(0, 10)
  const rows = []
  for (const row of wallet.transactions ?? []) {
    if (row.status !== 'posted' || !Number.isSafeInteger(row.amountVnd) || !row.occurredAt) continue
    const occurredAt = new Date(row.occurredAt)
    if (!Number.isFinite(+occurredAt)) continue
    const day = vietnamDay(occurredAt)
    if (day < fromDate || day > through) continue
    rows.push(row)
  }
  return { fromDate, rows }
}

export function walletOverviewWidget(wallet, through) {
  const { fromDate, rows } = recentPostings(wallet, through)
  const postedCount = rows.length
  let income = 0n
  let expense = 0n
  for (const row of rows) {
    if (row.amountVnd > 0) income += BigInt(row.amountVnd)
    else expense -= BigInt(row.amountVnd)
  }
  const vnd = (value) => (Number.isSafeInteger(Number(value)) ? Number(value) : null)
  const parsed = GenerativeWidgetSchema.safeParse({
    id: 'finance:overview',
    type: 'finance.wallet_overview',
    domain: 'finance',
    source: 'simulated',
    version: wallet.revision ?? 0,
    title: 'Ví và thu chi 30 ngày',
    data: {
      balanceVnd: wallet.balanceVnd ?? null,
      pendingIncomingVnd: wallet.pendingIncomingVnd ?? 0,
      fromDate,
      through,
      postedCount,
      incomeVnd: postedCount ? vnd(income) : null,
      expenseVnd: postedCount ? vnd(expense) : null,
      netVnd: postedCount ? vnd(income - expense) : null,
    },
  })
  return parsed.success ? parsed.data : null
}

export function spendingBreakdownWidget(wallet, through) {
  const { fromDate, rows } = recentPostings(wallet, through)
  const groups = new Map()
  let total = 0n
  for (const row of rows) {
    if (row.amountVnd >= 0) continue
    const label = (row.senderId?.trim() || row.label?.trim() || 'Chưa có nhãn').slice(0, 160)
    const key = label.normalize('NFC').toLocaleLowerCase('vi')
    const group = groups.get(key) ?? { label, amount: 0n, count: 0 }
    const amount = -BigInt(row.amountVnd)
    group.amount += amount
    group.count++
    total += amount
    groups.set(key, group)
  }
  if (!Number.isSafeInteger(Number(total))) return null
  const ranked = [...groups.values()].sort((a, b) =>
    a.amount === b.amount ? a.label.localeCompare(b.label, 'vi') : a.amount > b.amount ? -1 : 1,
  )
  const parsed = GenerativeWidgetSchema.safeParse({
    id: 'finance:spending',
    type: 'finance.spending_breakdown',
    domain: 'finance',
    source: 'simulated',
    version: wallet.revision ?? 0,
    title: 'Các khoản chi lớn trong 30 ngày',
    data: {
      fromDate,
      through,
      groupCount: groups.size,
      totalVnd: Number(total),
      groups: ranked
        .slice(0, 5)
        .map(({ label, amount, count }) => ({ label, amountVnd: Number(amount), count })),
    },
    hitlActions: [
      {
        id: 'finance-spending-wallet',
        kind: 'navigate',
        label: 'Xem lịch sử ví',
        variant: 'secondary',
        href: '/tai-chinh',
        external: false,
      },
    ],
  })
  return parsed.success ? parsed.data : null
}

export function budgetWidget(wallet, forecast, budgetCapVnd = null, { overview = false } = {}) {
  const missing = forecast.status === 'incomplete'
  const history = forecast.history?.estimatedForecast
  const remaining = wallet.balanceVnd == null ? null : wallet.balanceVnd - forecast.amountVnd
  const data = {
    subjectKind: 'general_spend',
    subjectLabel: forecast.amountVnd
      ? 'Ảnh hưởng của khoản chi dự kiến'
      : 'Ví và các khoản sắp tới',
    currency: 'VND',
    walletRevision: wallet.revision ?? null,
    balanceVnd: wallet.balanceVnd ?? null,
    pendingIncomingVnd: wallet.pendingIncomingVnd ?? 0,
    itemCostVnd: forecast.amountVnd,
    feeVnd: null,
    estimated: true,
    budgetCapVnd,
    remainingAfterSpendVnd: Number.isSafeInteger(remaining) ? remaining : null,
    dueBillsWindowDays: forecast.days,
    dueBillsTotalVnd: forecast.timeline.some((row) => row.amountVnd == null)
      ? null
      : forecast.timeline.reduce((sum, row) => sum + row.amountVnd, 0),
    dueBills: forecast.timeline.slice(0, 10).map((row) => ({
      id: row.id,
      label: row.label,
      amountVnd: row.amountVnd,
      dueDate: row.dueDate,
      status:
        row.projectedBalanceVnd == null
          ? 'unknown'
          : row.projectedBalanceVnd < 0
            ? 'short'
            : 'enough',
      shortfallVnd: row.projectedBalanceVnd == null ? null : Math.max(0, -row.projectedBalanceVnd),
    })),
    remainingAfterBillsVnd: forecast.projectedBalanceVnd,
    verdict:
      remaining < 0
        ? 'insufficient_balance'
        : forecast.status === 'short'
          ? 'bill_risk'
          : budgetCapVnd !== null && forecast.amountVnd > budgetCapVnd
            ? 'over_budget'
            : history?.status === 'short'
              ? 'estimated_shortfall'
              : missing || history?.status === 'incomplete'
                ? 'unknown'
                : 'safe',
    shortfallVnd: forecast.shortfallVnd,
    balanceRecordedAt:
      wallet.balanceRecordedAt instanceof Date
        ? wallet.balanceRecordedAt.toISOString()
        : (wallet.balanceRecordedAt ?? null),
    through: forecast.through,
    ...(overview && {
      overview: {
        status: forecast.status,
        firstShortfallDate: missing ? null : forecast.firstShortfallDate,
        firstShortfallVnd: missing ? null : forecast.firstShortfallVnd,
      },
    }),
    missingFacts: forecast.missingFacts.map((row) => row.label),
    historyProjection: history
      ? {
          estimated: true,
          asOf: forecast.history.asOf,
          through: history.through,
          status: history.status,
          shortfallVnd: history.shortfallVnd,
          firstShortfallDate: history.firstShortfallDate,
          firstShortfallVnd: history.firstShortfallVnd,
          peakShortfallDate: history.peakShortfallDate,
          evidenceIds: [...new Set(history.timeline.flatMap((row) => row.evidenceIds ?? []))].slice(
            0,
            120,
          ),
        }
      : null,
  }
  const parsed = GenerativeWidgetSchema.safeParse({
    id: overview ? 'finance:cashflow' : 'finance:budget',
    type: 'finance.budget_bar',
    domain: 'finance',
    source: 'simulated',
    version: wallet.revision ?? 0,
    title: overview ? 'Dòng tiền ' + forecast.days + ' ngày tới' : 'Trước khi chi',
    data,
    hitlActions: [
      {
        id: 'finance-open-wallet',
        kind: 'navigate',
        label: 'Xem ví và lịch sử',
        variant: 'secondary',
        href: '/tai-chinh',
        external: false,
      },
    ],
  })
  return parsed.success ? parsed.data : null
}
