import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import {
  advanceMonthDate,
  computeExpenseSummary,
  currentMonthKey,
  emitBudgetThresholdIfNeeded,
  emitDueBillSignals,
  logExpenseEntry,
} from './service.ts'

const CreateExpenseSchema = z
  .object({
    amountVnd: z.number().int().positive().safe(),
    kind: z.enum(['expense', 'income']).default('expense'),
    category: z.string().trim().min(1).max(60),
    note: z.string().trim().max(240).default(''),
    occurredAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict()

const CreateBillSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    amountVnd: z.number().int().positive().safe(),
    category: z.string().trim().min(1).max(60).default('bills'),
    dueDay: z.number().int().min(1).max(31),
    nextDueDate: z.string().date(),
  })
  .strict()

const UpdateBillSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    amountVnd: z.number().int().positive().safe().optional(),
    dueDay: z.number().int().min(1).max(31).optional(),
    nextDueDate: z.string().date().optional(),
    active: z.boolean().optional(),
    version: z.number().int().positive(),
  })
  .strict()

const MarkPaidSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict()

const UpsertBudgetSchema = z
  .object({
    monthKey: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
    category: z.string().trim().min(1).max(60).default('__total__'),
    limitVnd: z.number().int().positive().safe(),
  })
  .strict()

const idParamSchema = z.object({ id: z.string().uuid() })

export function registerExpensesModule(
  app: FastifyInstance,
  options: {
    pool: Pool | null | undefined
    boss?: PgBoss | null
    resolveOwnerId: (request: FastifyRequest, reply: FastifyReply) => string
  },
) {
  const { pool, boss, resolveOwnerId } = options

  app.get('/api/expenses/summary', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const rawMonth = (request.query as { month?: string } | undefined)?.month
    const monthKey =
      rawMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth) ? rawMonth : currentMonthKey()
    return computeExpenseSummary(pool, ownerId, monthKey)
  })

  app.get('/api/expenses', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { entries: [] }
    const ownerId = resolveOwnerId(request, reply)
    const rawLimit = Number((request.query as { limit?: string } | undefined)?.limit ?? 50)
    const limit = Number.isInteger(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 50
    const { rows } = await pool.query<{
      id: string
      amount_vnd: string
      kind: string
      category: string
      note: string
      occurred_at: Date
      source: string
      created_at: Date
    }>(
      `SELECT id, amount_vnd::text, kind, category, note, occurred_at, source, created_at
       FROM expense_entries
       WHERE owner_id = $1
       ORDER BY occurred_at DESC
       LIMIT $2`,
      [ownerId, limit],
    )
    return {
      entries: rows.map((r) => ({
        id: r.id,
        amountVnd: Number(r.amount_vnd),
        kind: r.kind,
        category: r.category,
        note: r.note,
        occurredAt: r.occurred_at.toISOString(),
        source: r.source,
        createdAt: r.created_at.toISOString(),
      })),
    }
  })

  app.post('/api/expenses', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const parsed = CreateExpenseSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ code: 'invalid-expense', error: 'Khoản thu/chi không hợp lệ.' })
    }
    const result = await logExpenseEntry(pool, ownerId, parsed.data, { boss })
    const summary = await computeExpenseSummary(pool, ownerId)
    return reply.code(201).send({ ...result, summary })
  })

  app.delete('/api/expenses/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })
    const { rowCount } = await pool.query(
      'DELETE FROM expense_entries WHERE id = $1::uuid AND owner_id = $2',
      [params.data.id, ownerId],
    )
    if (!rowCount) return reply.code(404).send({ code: 'not-found' })
    return { ok: true }
  })

  app.get('/api/expenses/bills', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { bills: [] }
    const ownerId = resolveOwnerId(request, reply)
    const { rows } = await pool.query<{
      id: string
      label: string
      amount_vnd: string
      category: string
      due_day: number
      next_due_date: Date | string
      active: boolean
      last_paid_at: Date | null
      version: number
    }>(
      `SELECT id, label, amount_vnd::text, category, due_day, next_due_date, active, last_paid_at, version
       FROM recurring_bills
       WHERE owner_id = $1
       ORDER BY active DESC, next_due_date ASC`,
      [ownerId],
    )
    return {
      bills: rows.map((b) => ({
        id: b.id,
        label: b.label,
        amountVnd: Number(b.amount_vnd),
        category: b.category,
        dueDay: b.due_day,
        nextDueDate:
          b.next_due_date instanceof Date
            ? b.next_due_date.toISOString().slice(0, 10)
            : String(b.next_due_date).slice(0, 10),
        active: b.active,
        lastPaidAt: b.last_paid_at ? b.last_paid_at.toISOString() : null,
        version: b.version,
      })),
    }
  })

  app.post('/api/expenses/bills', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const parsed = CreateBillSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ code: 'invalid-bill', error: 'Hóa đơn định kỳ không hợp lệ.' })
    }
    const created = await transaction(pool, async (client: PoolClient) => {
      const {
        rows: [bill],
      } = await client.query<{
        id: string
        label: string
        amount_vnd: string
        category: string
        due_day: number
        next_due_date: Date | string
        active: boolean
        version: number
      }>(
        `INSERT INTO recurring_bills (owner_id, label, amount_vnd, category, due_day, next_due_date)
         VALUES ($1, $2, $3::bigint, $4, $5, $6::date)
         RETURNING id, label, amount_vnd::text, category, due_day, next_due_date, active, version`,
        [
          ownerId,
          parsed.data.label,
          parsed.data.amountVnd,
          parsed.data.category,
          parsed.data.dueDay,
          parsed.data.nextDueDate,
        ],
      )
      await emitDueBillSignals(client, ownerId, { boss })
      return {
        id: bill.id,
        label: bill.label,
        amountVnd: Number(bill.amount_vnd),
        category: bill.category,
        dueDay: bill.due_day,
        nextDueDate:
          bill.next_due_date instanceof Date
            ? bill.next_due_date.toISOString().slice(0, 10)
            : String(bill.next_due_date).slice(0, 10),
        active: bill.active,
        version: bill.version,
      }
    })
    return reply.code(201).send({ bill: created })
  })

  app.patch('/api/expenses/bills/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    const body = UpdateBillSchema.safeParse(request.body)
    if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-request' })

    const {
      rows: [existing],
    } = await pool.query<{
      id: string
      label: string
      amount_vnd: string
      due_day: number
      next_due_date: Date | string
      active: boolean
      version: number
    }>('SELECT * FROM recurring_bills WHERE id = $1::uuid AND owner_id = $2', [
      params.data.id,
      ownerId,
    ])
    if (!existing) return reply.code(404).send({ code: 'not-found' })
    if (existing.version !== body.data.version) {
      return reply
        .code(409)
        .send({ code: 'version-conflict', error: 'Hóa đơn đã được cập nhật trước đó.' })
    }

    const nextDate =
      body.data.nextDueDate ??
      (existing.next_due_date instanceof Date
        ? existing.next_due_date.toISOString().slice(0, 10)
        : String(existing.next_due_date).slice(0, 10))
    const updated = await transaction(pool, async (client: PoolClient) => {
      const {
        rows: [row],
      } = await client.query<{
        id: string
        label: string
        amount_vnd: string
        category: string
        due_day: number
        next_due_date: Date | string
        active: boolean
        version: number
      }>(
        `UPDATE recurring_bills
         SET label = $3, amount_vnd = $4::bigint, due_day = $5, next_due_date = $6::date,
             active = $7, version = version + 1, updated_at = now()
         WHERE id = $1::uuid AND owner_id = $2 AND version = $8
         RETURNING id, label, amount_vnd::text, category, due_day, next_due_date, active, version`,
        [
          existing.id,
          ownerId,
          body.data.label ?? existing.label,
          body.data.amountVnd ?? Number(existing.amount_vnd),
          body.data.dueDay ?? existing.due_day,
          nextDate,
          body.data.active ?? existing.active,
          body.data.version,
        ],
      )
      if (!row) return null
      if (row.active) {
        await emitDueBillSignals(client, ownerId, { boss })
      }
      return row
    })
    if (!updated) return reply.code(409).send({ code: 'version-conflict' })
    return {
      bill: {
        id: updated.id,
        label: updated.label,
        amountVnd: Number(updated.amount_vnd),
        category: updated.category,
        dueDay: updated.due_day,
        nextDueDate:
          updated.next_due_date instanceof Date
            ? updated.next_due_date.toISOString().slice(0, 10)
            : String(updated.next_due_date).slice(0, 10),
        active: updated.active,
        version: updated.version,
      },
    }
  })

  app.post('/api/expenses/bills/:id/mark-paid', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    const body = MarkPaidSchema.safeParse(request.body)
    if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-request' })

    const outcome = await transaction(pool, async (client: PoolClient) => {
      const {
        rows: [bill],
      } = await client.query<{
        id: string
        label: string
        amount_vnd: string
        category: string
        due_day: number
        next_due_date: Date | string
        version: number
      }>('SELECT * FROM recurring_bills WHERE id = $1::uuid AND owner_id = $2 FOR UPDATE', [
        params.data.id,
        ownerId,
      ])
      if (!bill) return { status: 404 as const }
      if (bill.version !== body.data.version) return { status: 409 as const }

      const currentDue =
        bill.next_due_date instanceof Date
          ? bill.next_due_date.toISOString().slice(0, 10)
          : String(bill.next_due_date).slice(0, 10)
      const nextDue = advanceMonthDate(currentDue, bill.due_day)

      await client.query(
        `INSERT INTO expense_entries (owner_id, amount_vnd, kind, category, note, source)
         VALUES ($1, $2::bigint, 'expense', $3, $4, 'recurring_bill')`,
        [ownerId, bill.amount_vnd, bill.category, `Thanh toán định kỳ: ${bill.label}`],
      )
      await emitBudgetThresholdIfNeeded(client, ownerId, currentMonthKey(), { boss })
      const {
        rows: [updated],
      } = await client.query<{
        id: string
        label: string
        amount_vnd: string
        next_due_date: Date | string
        version: number
      }>(
        `UPDATE recurring_bills
         SET next_due_date = $3::date, last_paid_at = now(), version = version + 1, updated_at = now()
         WHERE id = $1::uuid AND owner_id = $2
         RETURNING id, label, amount_vnd::text, next_due_date, version`,
        [bill.id, ownerId, nextDue],
      )
      return {
        status: 200 as const,
        bill: {
          id: updated.id,
          label: updated.label,
          amountVnd: Number(updated.amount_vnd),
          nextDueDate:
            updated.next_due_date instanceof Date
              ? updated.next_due_date.toISOString().slice(0, 10)
              : String(updated.next_due_date).slice(0, 10),
          version: updated.version,
        },
      }
    })
    if (outcome.status === 404) return reply.code(404).send({ code: 'not-found' })
    if (outcome.status === 409) return reply.code(409).send({ code: 'version-conflict' })
    return { bill: outcome.bill, summary: await computeExpenseSummary(pool, ownerId) }
  })

  app.delete('/api/expenses/bills/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })
    const { rowCount } = await pool.query(
      'DELETE FROM recurring_bills WHERE id = $1::uuid AND owner_id = $2',
      [params.data.id, ownerId],
    )
    if (!rowCount) return reply.code(404).send({ code: 'not-found' })
    return { ok: true }
  })

  app.get('/api/expenses/budgets', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { budgets: [] }
    const ownerId = resolveOwnerId(request, reply)
    const monthKey = currentMonthKey()
    const { rows } = await pool.query<{ category: string; limit_vnd: string; month_key: string }>(
      'SELECT month_key, category, limit_vnd::text FROM monthly_budgets WHERE owner_id = $1 AND month_key = $2',
      [ownerId, monthKey],
    )
    return {
      budgets: rows.map((r) => ({
        monthKey: r.month_key,
        category: r.category,
        limitVnd: Number(r.limit_vnd),
      })),
    }
  })

  app.put('/api/expenses/budgets', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const parsed = UpsertBudgetSchema.safeParse(request.body)
    if (!parsed.success) return reply.code(400).send({ code: 'invalid-budget' })
    const monthKey = parsed.data.monthKey ?? currentMonthKey()
    await pool.query(
      `INSERT INTO monthly_budgets (owner_id, month_key, category, limit_vnd, updated_at)
       VALUES ($1, $2, $3, $4::bigint, now())
       ON CONFLICT (owner_id, month_key, category) DO UPDATE SET
         limit_vnd = EXCLUDED.limit_vnd, updated_at = now()`,
      [ownerId, monthKey, parsed.data.category, parsed.data.limitVnd],
    )
    return { ok: true, summary: await computeExpenseSummary(pool, ownerId, monthKey) }
  })
}
