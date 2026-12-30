import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { computeExpenseSummary } from '../expenses/service.ts'
import { executeMcpTool } from '../mcp-hub/client.ts'
import { listUpcomingDeadlines } from '../study/service.ts'
import { emitLifeSignal } from './signal-bus.ts'

export const WATCHER_POLL_QUEUE = 'papa-proactive-watchers'

const CreateWatcherSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(320).default(''),
    sourceKind: z.enum(['study_ics', 'expenses', 'calendar', 'mcp_tool']),
    serverId: z.string().uuid().nullable().optional(),
    toolName: z.string().trim().max(120).nullable().optional(),
    toolArgs: z.record(z.unknown()).default({}),
    conditionSpec: z.record(z.unknown()).default({}),
    intervalMinutes: z.number().int().min(5).max(10080).default(60),
    tier: z.enum(['L0', 'L1', 'L2', 'L3']).default('L1'),
    enabled: z.boolean().default(true),
  })
  .strict()

const UpdateWatcherSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(320).optional(),
    intervalMinutes: z.number().int().min(5).max(10080).optional(),
    conditionSpec: z.record(z.unknown()).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()

const idParamSchema = z.object({ id: z.string().uuid() })

export type WatcherRow = {
  id: string
  owner_id: string
  name: string
  description: string
  source_kind: 'study_ics' | 'expenses' | 'calendar' | 'mcp_tool'
  server_id: string | null
  tool_name: string | null
  tool_args: Record<string, unknown>
  condition_spec: Record<string, unknown>
  interval_minutes: number
  action_class: string
  tier: 'L0' | 'L1' | 'L2' | 'L3'
  enabled: boolean
  last_run_at: Date | null
  last_triggered_at: Date | null
  last_hash: string | null
  last_summary: string | null
  run_count: number
  created_at: Date
  updated_at: Date
}

function mapWatcher(row: WatcherRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    sourceKind: row.source_kind,
    serverId: row.server_id,
    toolName: row.tool_name,
    toolArgs: row.tool_args ?? {},
    conditionSpec: row.condition_spec ?? {},
    intervalMinutes: row.interval_minutes,
    actionClass: row.action_class,
    tier: row.tier,
    enabled: row.enabled,
    lastRunAt: row.last_run_at ? row.last_run_at.toISOString() : null,
    lastTriggeredAt: row.last_triggered_at ? row.last_triggered_at.toISOString() : null,
    lastSummary: row.last_summary,
    runCount: row.run_count,
    createdAt: row.created_at.toISOString(),
  }
}

export async function runWatcherById(
  pool: Pool,
  ownerId: string,
  watcherId: string,
  opts: { boss?: PgBoss | null } = {},
) {
  const {
    rows: [watcher],
  } = await pool.query<WatcherRow>(
    'SELECT * FROM proactive_watchers WHERE id = $1::uuid AND owner_id = $2',
    [watcherId, ownerId],
  )
  if (!watcher) return null

  let snapshot: unknown = null
  let summary = ''
  let shouldTrigger = false

  const spec = watcher.condition_spec ?? {}
  if (watcher.source_kind === 'study_ics') {
    const withinHours =
      typeof spec.withinHours === 'number' && spec.withinHours > 0 ? spec.withinHours : 48
    const deadlines = await listUpcomingDeadlines(pool, ownerId, { limit: 20 })
    const soon = deadlines.filter((d) => {
      const hours = (Date.parse(d.dueAt) - Date.now()) / 3_600_000
      return hours > 0 && hours <= withinHours
    })
    snapshot = soon.map((d) => ({ id: d.id, dueAt: d.dueAt }))
    shouldTrigger = soon.length > 0
    summary = shouldTrigger
      ? `${soon.length} deadline sắp đến hạn trong ${withinHours}h (gần nhất: ${soon[0].title}).`
      : `Không có deadline nào trong ${withinHours}h tới.`
  } else if (watcher.source_kind === 'expenses') {
    const thresholdPct =
      typeof spec.budgetThresholdPct === 'number' && spec.budgetThresholdPct > 0
        ? spec.budgetThresholdPct
        : 80
    const exp = await computeExpenseSummary(pool, ownerId)
    snapshot = {
      monthKey: exp.monthKey,
      expenseVnd: exp.expenseVnd,
      pct: exp.budgetUtilizationPct,
      upcomingBills: exp.upcomingBills.length,
    }
    const overBudget = exp.budgetUtilizationPct !== null && exp.budgetUtilizationPct >= thresholdPct
    shouldTrigger = overBudget || exp.upcomingBills.length > 0
    summary = overBudget
      ? `Chi tiêu tháng ${exp.monthKey} đạt ${exp.budgetUtilizationPct}% ngân sách (ngưỡng ${thresholdPct}%).`
      : exp.upcomingBills.length > 0
        ? `Có ${exp.upcomingBills.length} hóa đơn sắp đến hạn trong 14 ngày tới.`
        : `Ngân sách tháng ${exp.monthKey} đang ổn định (${exp.expenseVnd.toLocaleString('vi-VN')}đ).`
  } else if (watcher.source_kind === 'calendar') {
    const {
      rows: [present],
    } = await pool.query<{ ok: boolean }>(
      "SELECT to_regclass('public.appointment_cases') IS NOT NULL AS ok",
    )
    if (present?.ok && /^[0-9a-f-]{36}$/i.test(ownerId)) {
      const { rows } = await pool.query<{ id: string; event: Record<string, unknown> }>(
        'SELECT id, event FROM appointment_cases WHERE recipient = $1::uuid LIMIT 15',
        [ownerId],
      )
      const upcoming = rows.filter((r) => {
        const start = typeof r.event?.startAt === 'string' ? Date.parse(r.event.startAt) : NaN
        const hours = (start - Date.now()) / 3_600_000
        return Number.isFinite(hours) && hours > 0 && hours <= 24
      })
      snapshot = upcoming.map((r) => ({ id: r.id, startAt: r.event.startAt }))
      shouldTrigger = upcoming.length > 0
      summary = shouldTrigger
        ? `Có ${upcoming.length} cuộc hẹn trong 24h tới.`
        : 'Không có cuộc hẹn nào trong 24h tới.'
    } else {
      snapshot = []
      summary = 'Chưa có lịch hẹn nào để theo dõi.'
    }
  } else if (watcher.source_kind === 'mcp_tool' && watcher.server_id && watcher.tool_name) {
    // Only allow L0 read tools to run automatically in background watchers, respecting tool policies.
    const {
      rows: [toolMeta],
    } = await pool.query<{
      hard_locked_l3: boolean
      default_tier: string
      policy_mode: string | null
    }>(
      `SELECT c.hard_locked_l3, c.default_tier, p.mode AS policy_mode
       FROM mcp_tool_cache c
       LEFT JOIN mcp_tool_policies p
         ON p.owner_id = c.owner_id AND p.server_id = c.server_id AND p.tool_name = c.tool_name
       WHERE c.owner_id = $1 AND c.server_id = $2::uuid AND c.tool_name = $3`,
      [ownerId, watcher.server_id, watcher.tool_name],
    )
    if (toolMeta?.policy_mode === 'disabled' || toolMeta?.policy_mode === 'prepare') {
      summary = `Công cụ ${watcher.tool_name} bị chặn tự chạy theo chính sách "${toolMeta.policy_mode}".`
      snapshot = { blocked: true, policyMode: toolMeta.policy_mode }
    } else if (!toolMeta || toolMeta.hard_locked_l3 || toolMeta.default_tier !== 'L0') {
      summary = 'Watcher chỉ được phép tự chạy công cụ MCP mức đọc (L0).'
      snapshot = { blocked: true }
    } else {
      const result = await executeMcpTool(
        pool,
        ownerId,
        watcher.server_id,
        watcher.tool_name,
        watcher.tool_args ?? {},
      )
      snapshot = result
      summary = result.isError
        ? `Công cụ ${watcher.tool_name} báo lỗi khi kiểm tra.`
        : `Đã kiểm tra ${watcher.tool_name} thành công.`
      shouldTrigger = !result.isError
    }
  }

  const nextHash = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex').slice(0, 32)
  const changed = nextHash !== watcher.last_hash
  const fireSignal = shouldTrigger && changed

  const updated = await transaction(pool, async (client: PoolClient) => {
    const {
      rows: [saved],
    } = await client.query<WatcherRow>(
      `UPDATE proactive_watchers
       SET last_run_at = now(),
           last_triggered_at = CASE WHEN $3 THEN now() ELSE last_triggered_at END,
           last_hash = $4,
           last_summary = $5,
           run_count = run_count + 1,
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING *`,
      [watcher.id, ownerId, fireSignal, nextHash, summary],
    )
    if (fireSignal) {
      await emitLifeSignal(
        client,
        {
          ownerId,
          domain:
            watcher.source_kind === 'study_ics'
              ? 'study'
              : watcher.source_kind === 'expenses'
                ? 'finance'
                : watcher.source_kind === 'calendar'
                  ? 'personal'
                  : 'mcp',
          signalType: 'watcher.triggered',
          entityId: watcher.id,
          severity: 'attention',
          dedupeKey: `watcher:${watcher.id}:${nextHash}`,
          payload: {
            watcherId: watcher.id,
            watcherName: watcher.name,
            sourceKind: watcher.source_kind,
            summary,
            tier: watcher.tier,
          },
        },
        { boss: opts.boss ?? undefined, skipEnqueue: !opts.boss },
      )
    }
    return saved
  })

  return { watcher: mapWatcher(updated), changed, triggered: fireSignal, summary }
}

export function registerWatchersModule(
  app: FastifyInstance,
  options: {
    pool: Pool | null | undefined
    boss?: PgBoss | null
    resolveOwnerId: (request: FastifyRequest, reply: FastifyReply) => string
    workerEnabled?: boolean
  },
) {
  const { pool, boss, resolveOwnerId } = options
  const workerEnabled = options.workerEnabled ?? process.env.PAPA_WORKER !== '0'

  if (pool && boss && workerEnabled) {
    app.addHook('onReady', async () => {
      try {
        await boss.createQueue(WATCHER_POLL_QUEUE)
        await boss.work(WATCHER_POLL_QUEUE, { pollingIntervalSeconds: 30 }, async () => {
          const { rows } = await pool.query<{ id: string; owner_id: string }>(
            `SELECT id, owner_id FROM proactive_watchers
             WHERE enabled = true
               AND (last_run_at IS NULL OR last_run_at + make_interval(mins => interval_minutes) <= now())
             ORDER BY last_run_at ASC NULLS FIRST
             LIMIT 10`,
          )
          for (const row of rows) {
            await runWatcherById(pool, row.owner_id, row.id, { boss }).catch(() => {})
          }
        })
        await boss.schedule(WATCHER_POLL_QUEUE, '*/5 * * * *')
      } catch (err) {
        app.log.warn(
          { errorName: err instanceof Error ? err.name : 'Error' },
          'Failed to initialize watcher poll queue',
        )
      }
    })
  }

  app.get('/api/watchers', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { watchers: [] }
    const ownerId = resolveOwnerId(request, reply)
    const { rows } = await pool.query<WatcherRow>(
      'SELECT * FROM proactive_watchers WHERE owner_id = $1 ORDER BY created_at DESC',
      [ownerId],
    )
    return { watchers: rows.map(mapWatcher) }
  })

  app.post('/api/watchers', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const parsed = CreateWatcherSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-watcher', error: 'Cấu hình watcher không hợp lệ.' })
    }
    const input = parsed.data
    if (input.sourceKind === 'mcp_tool') {
      if (!input.serverId || !input.toolName) {
        return reply
          .code(400)
          .send({ code: 'missing-mcp-tool', error: 'Chọn server và công cụ MCP đọc (L0).' })
      }
      const {
        rows: [toolMeta],
      } = await pool.query<{
        hard_locked_l3: boolean
        default_tier: string
        policy_mode: string | null
      }>(
        `SELECT c.hard_locked_l3, c.default_tier, p.mode AS policy_mode
         FROM mcp_tool_cache c
         LEFT JOIN mcp_tool_policies p
           ON p.owner_id = c.owner_id AND p.server_id = c.server_id AND p.tool_name = c.tool_name
         WHERE c.owner_id = $1 AND c.server_id = $2::uuid AND c.tool_name = $3`,
        [ownerId, input.serverId, input.toolName],
      )
      if (toolMeta?.policy_mode === 'disabled' || toolMeta?.policy_mode === 'prepare') {
        return reply.code(400).send({
          code: 'mcp-tool-policy-blocked',
          error: `Công cụ MCP này đang ở chính sách "${toolMeta.policy_mode}" nên không thể gắn vào watcher nền.`,
        })
      }
      if (!toolMeta || toolMeta.hard_locked_l3 || toolMeta.default_tier !== 'L0') {
        return reply.code(400).send({
          code: 'l0-only-watcher',
          error: 'Watcher nền chỉ chấp nhận công cụ MCP chỉ-đọc (L0) để đảm bảo an toàn.',
        })
      }
    }

    const actionClass = 'watcher_alert'
    const {
      rows: [created],
    } = await pool.query<WatcherRow>(
      `INSERT INTO proactive_watchers
         (owner_id, name, description, source_kind, server_id, tool_name, tool_args,
          condition_spec, interval_minutes, action_class, tier, enabled)
       VALUES ($1, $2, $3, $4, $5::uuid, $6, $7::jsonb, $8::jsonb, $9, $10, $11, $12)
       RETURNING *`,
      [
        ownerId,
        input.name,
        input.description,
        input.sourceKind,
        input.serverId ?? null,
        input.toolName ?? null,
        JSON.stringify(input.toolArgs),
        JSON.stringify(input.conditionSpec),
        input.intervalMinutes,
        actionClass,
        input.tier,
        input.enabled,
      ],
    )
    return reply.code(201).send({ watcher: mapWatcher(created) })
  })

  app.patch('/api/watchers/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    const body = UpdateWatcherSchema.safeParse(request.body)
    if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-request' })

    const {
      rows: [existing],
    } = await pool.query<WatcherRow>(
      'SELECT * FROM proactive_watchers WHERE id = $1::uuid AND owner_id = $2',
      [params.data.id, ownerId],
    )
    if (!existing) return reply.code(404).send({ code: 'not-found' })

    const {
      rows: [updated],
    } = await pool.query<WatcherRow>(
      `UPDATE proactive_watchers
       SET name = $3,
           description = $4,
           interval_minutes = $5,
           condition_spec = $6::jsonb,
           enabled = $7,
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING *`,
      [
        existing.id,
        ownerId,
        body.data.name ?? existing.name,
        body.data.description ?? existing.description,
        body.data.intervalMinutes ?? existing.interval_minutes,
        JSON.stringify(body.data.conditionSpec ?? existing.condition_spec ?? {}),
        body.data.enabled ?? existing.enabled,
      ],
    )
    return { watcher: mapWatcher(updated) }
  })

  app.delete('/api/watchers/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })
    const { rowCount } = await pool.query(
      'DELETE FROM proactive_watchers WHERE id = $1::uuid AND owner_id = $2',
      [params.data.id, ownerId],
    )
    if (!rowCount) return reply.code(404).send({ code: 'not-found' })
    return { ok: true }
  })

  app.post('/api/watchers/:id/run', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })
    const outcome = await runWatcherById(pool, ownerId, params.data.id, { boss })
    if (!outcome) return reply.code(404).send({ code: 'not-found' })
    return outcome
  })
}
