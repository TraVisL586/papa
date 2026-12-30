import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import { transaction } from '../../platform/transaction.mjs'
import { emitLifeSignal, type DbQueryable } from '../proactive/signal-bus.ts'

export function currentMonthKey(now = new Date()): string {
  const dateStr = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now)
  return dateStr.slice(0, 7)
}

export function currentVietnamDate(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now)
}

export function advanceMonthDate(isoDate: string, dueDay: number): string {
  const [y, m] = isoDate.split('-').map(Number)
  const nextMonth = m === 12 ? 1 : m + 1
  const nextYear = m === 12 ? y + 1 : y
  const maxDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate()
  const day = Math.min(maxDay, Math.max(1, dueDay))
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export type ExpenseSummary = {
  monthKey: string
  incomeVnd: number
  expenseVnd: number
  netVnd: number
  budgetLimitVnd: number | null
  budgetUtilizationPct: number | null
  remainingBudgetVnd: number | null
  upcomingBillsTotalVnd: number
  upcomingBills: Array<{
    id: string
    label: string
    amountVnd: number
    category: string
    dueDay: number
    nextDueDate: string
    version: number
  }>
  categories: Array<{ category: string; amountVnd: number; count: number }>
}

export function formatPgDate(value: Date | string): string {
  if (value instanceof Date) {
    const y = value.getFullYear()
    const m = String(value.getMonth() + 1).padStart(2, '0')
    const d = String(value.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  return String(value).slice(0, 10)
}

export async function computeExpenseSummary(
  db: DbQueryable,
  ownerId: string,
  monthKey = currentMonthKey(),
): Promise<ExpenseSummary> {
  const [year, month] = monthKey.split('-').map(Number)
  const startIso = `${monthKey}-01T00:00:00+07:00`
  const nextYear = month === 12 ? year + 1 : year
  const nextMonth = month === 12 ? 1 : month + 1
  const endIso = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+07:00`

  const { rows: totals } = await db.query<{ kind: string; total: string }>(
    `SELECT kind, COALESCE(SUM(amount_vnd), 0)::text AS total
     FROM expense_entries
     WHERE owner_id = $1 AND occurred_at >= $2::timestamptz AND occurred_at < $3::timestamptz
     GROUP BY kind`,
    [ownerId, startIso, endIso],
  )
  let incomeVnd = 0
  let expenseVnd = 0
  for (const row of totals) {
    if (row.kind === 'income') incomeVnd = Number(row.total)
    else if (row.kind === 'expense') expenseVnd = Number(row.total)
  }

  const { rows: catRows } = await db.query<{ category: string; total: string; cnt: number }>(
    `SELECT category, COALESCE(SUM(amount_vnd), 0)::text AS total, count(*)::int AS cnt
     FROM expense_entries
     WHERE owner_id = $1 AND kind = 'expense'
       AND occurred_at >= $2::timestamptz AND occurred_at < $3::timestamptz
     GROUP BY category
     ORDER BY SUM(amount_vnd) DESC
     LIMIT 8`,
    [ownerId, startIso, endIso],
  )

  const {
    rows: [budgetRow],
  } = await db.query<{ limit_vnd: string }>(
    `SELECT limit_vnd::text FROM monthly_budgets
     WHERE owner_id = $1 AND month_key = $2 AND category = '__total__'`,
    [ownerId, monthKey],
  )
  const budgetLimitVnd = budgetRow ? Number(budgetRow.limit_vnd) : null
  const budgetUtilizationPct =
    budgetLimitVnd && budgetLimitVnd > 0
      ? Math.round((expenseVnd / budgetLimitVnd) * 1000) / 10
      : null
  const remainingBudgetVnd = budgetLimitVnd !== null ? budgetLimitVnd - expenseVnd : null

  const horizon = new Date(`${currentVietnamDate()}T00:00:00Z`)
  horizon.setUTCDate(horizon.getUTCDate() + 14)
  const horizonDate = horizon.toISOString().slice(0, 10)

  const { rows: billRows } = await db.query<{
    id: string
    label: string
    amount_vnd: string
    category: string
    due_day: number
    next_due_date: Date | string
    version: number
  }>(
    `SELECT id, label, amount_vnd::text, category, due_day, next_due_date, version
     FROM recurring_bills
     WHERE owner_id = $1 AND active = true AND next_due_date <= $2::date
     ORDER BY next_due_date ASC
     LIMIT 20`,
    [ownerId, horizonDate],
  )
  const upcomingBills = billRows.map((b) => ({
    id: b.id,
    label: b.label,
    amountVnd: Number(b.amount_vnd),
    category: b.category,
    dueDay: b.due_day,
    nextDueDate: formatPgDate(b.next_due_date),
    version: b.version,
  }))
  const upcomingBillsTotalVnd = upcomingBills.reduce((s, b) => s + b.amountVnd, 0)

  return {
    monthKey,
    incomeVnd,
    expenseVnd,
    netVnd: incomeVnd - expenseVnd,
    budgetLimitVnd,
    budgetUtilizationPct,
    remainingBudgetVnd,
    upcomingBillsTotalVnd,
    upcomingBills,
    categories: catRows.map((r) => ({
      category: r.category,
      amountVnd: Number(r.total),
      count: r.cnt,
    })),
  }
}

export async function emitBudgetThresholdIfNeeded(
  client: PoolClient,
  ownerId: string,
  monthKey = currentMonthKey(),
  opts: { boss?: PgBoss | null } = {},
): Promise<boolean> {
  const summary = await computeExpenseSummary(client, ownerId, monthKey)
  if (summary.budgetUtilizationPct !== null && summary.budgetUtilizationPct >= 80) {
    const level = summary.budgetUtilizationPct >= 100 ? '100' : '80'
    await emitLifeSignal(
      client,
      {
        ownerId,
        domain: 'finance',
        signalType: 'expense.budget_threshold',
        entityId: summary.monthKey,
        severity: level === '100' ? 'urgent' : 'attention',
        dedupeKey: `expense.budget:${summary.monthKey}:${level}`,
        payload: {
          monthKey: summary.monthKey,
          expenseVnd: summary.expenseVnd,
          budgetLimitVnd: summary.budgetLimitVnd,
          utilizationPct: summary.budgetUtilizationPct,
          remainingBudgetVnd: summary.remainingBudgetVnd,
        },
      },
      { boss: opts.boss ?? undefined, skipEnqueue: !opts.boss },
    )
    return true
  }
  return false
}

export async function logExpenseEntry(
  pool: Pool,
  ownerId: string,
  input: {
    amountVnd: number
    kind: 'expense' | 'income'
    category: string
    note?: string
    occurredAt?: string
    source?: string
  },
  opts: { boss?: PgBoss | null } = {},
) {
  return transaction(pool, async (client: PoolClient) => {
    const {
      rows: [entry],
    } = await client.query<{
      id: string
      amount_vnd: string
      kind: 'expense' | 'income'
      category: string
      note: string
      occurred_at: Date
      source: string
      created_at: Date
    }>(
      `INSERT INTO expense_entries (owner_id, amount_vnd, kind, category, note, occurred_at, source)
       VALUES ($1, $2::bigint, $3, $4, $5, COALESCE($6::timestamptz, now()), $7)
       RETURNING id, amount_vnd::text, kind, category, note, occurred_at, source, created_at`,
      [
        ownerId,
        input.amountVnd,
        input.kind,
        input.category,
        input.note ?? '',
        input.occurredAt ?? null,
        input.source ?? 'manual',
      ],
    )

    let budgetSignalEmitted = false
    if (input.kind === 'expense') {
      const occurredMonth = currentMonthKey(entry.occurred_at)
      budgetSignalEmitted = await emitBudgetThresholdIfNeeded(client, ownerId, occurredMonth, opts)
    }

    return {
      entry: {
        id: entry.id,
        amountVnd: Number(entry.amount_vnd),
        kind: entry.kind,
        category: entry.category,
        note: entry.note,
        occurredAt: entry.occurred_at.toISOString(),
        source: entry.source,
        createdAt: entry.created_at.toISOString(),
      },
      budgetSignalEmitted,
    }
  })
}

export async function emitDueBillSignals(
  client: PoolClient,
  ownerId: string,
  opts: { boss?: PgBoss | null } = {},
) {
  const horizon = new Date(`${currentVietnamDate()}T00:00:00Z`)
  horizon.setUTCDate(horizon.getUTCDate() + 3)
  const horizonDate = horizon.toISOString().slice(0, 10)

  const { rows: bills } = await client.query<{
    id: string
    label: string
    amount_vnd: string
    next_due_date: Date | string
  }>(
    `SELECT id, label, amount_vnd::text, next_due_date
     FROM recurring_bills
     WHERE owner_id = $1 AND active = true AND next_due_date <= $2::date`,
    [ownerId, horizonDate],
  )
  for (const bill of bills) {
    const dueDate = formatPgDate(bill.next_due_date)
    await emitLifeSignal(
      client,
      {
        ownerId,
        domain: 'finance',
        signalType: 'bill.due_soon',
        entityId: bill.id,
        severity: 'attention',
        dedupeKey: `bill.due:${bill.id}:${dueDate}`,
        payload: {
          billId: bill.id,
          label: bill.label,
          amountVnd: Number(bill.amount_vnd),
          dueDate,
        },
      },
      { boss: opts.boss ?? undefined, skipEnqueue: !opts.boss },
    )
  }
}
