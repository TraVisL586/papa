import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import {
  CreateStandingGoalSchema,
  LifeDomainSchema,
  UpdateStandingGoalSchema,
  WorthActingDecisionTypeSchema,
  GoalPrioritySchema,
  GoalStatusSchema,
  type ActionLedgerItem,
  type StandingGoal,
  type WorthActingDecision,
} from '../../../shared/proactive.ts'
import { transaction } from '../../platform/transaction.mjs'
import { evaluateAttentionGate, recordAttentionDecision } from './attention-gate.ts'
import { createPreparedAction } from './autonomy.ts'
import { synthesizeBriefing } from './briefing.ts'
import { dispatchOutboundAlerts } from './outbound-delivery.ts'
import { emitLifeSignal, notifyOwnerEvent, type DbQueryable } from './signal-bus.ts'
import { buildEvidenceDigest } from './synthesizer.ts'
import { evaluateWorthActingOn } from './triage-judge.ts'

export const GOAL_RECHECK_QUEUE = 'papa-goal-recheck'

const idParamSchema = z.object({ id: z.string().uuid() })
const evaluateBodySchema = z
  .object({
    force: z.boolean().optional(),
    skipLlm: z.boolean().optional(),
  })
  .strict()

type StandingGoalRow = {
  id: string
  owner_id: string
  title: string
  description: string
  domain: string
  priority: string
  status: string
  linked_sources: unknown
  next_check_at: Date | null
  last_evaluated_at: Date | null
  last_decision: string | null
  last_reason: string | null
  last_evidence_hash: string | null
  context_notes: string
  created_at: Date
  updated_at: Date
}

export function mapGoalRow(row: StandingGoalRow): StandingGoal {
  const domain = LifeDomainSchema.safeParse(row.domain)
  const priority = GoalPrioritySchema.safeParse(row.priority)
  const status = GoalStatusSchema.safeParse(row.status)
  const lastDecision = row.last_decision
    ? WorthActingDecisionTypeSchema.safeParse(row.last_decision)
    : null
  const linkedSources = Array.isArray(row.linked_sources)
    ? row.linked_sources.filter((item): item is string => typeof item === 'string').slice(0, 12)
    : []

  return {
    id: row.id,
    ownerId: row.owner_id,
    title: row.title,
    description: row.description ?? '',
    domain: domain.success ? domain.data : 'personal',
    priority: priority.success ? priority.data : 'medium',
    status: status.success ? status.data : 'active',
    linkedSources,
    nextCheckAt: row.next_check_at ? row.next_check_at.toISOString() : null,
    lastEvaluatedAt: row.last_evaluated_at ? row.last_evaluated_at.toISOString() : null,
    lastDecision: lastDecision?.success ? lastDecision.data : null,
    lastReason: row.last_reason ?? null,
    lastEvidenceHash: row.last_evidence_hash ?? null,
    contextNotes: row.context_notes ?? '',
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

export async function listGoals(db: DbQueryable, ownerId: string): Promise<StandingGoal[]> {
  const { rows } = await db.query<StandingGoalRow>(
    `SELECT * FROM standing_goals
     WHERE owner_id = $1
     ORDER BY
       CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
       CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
       COALESCE(next_check_at, created_at) ASC`,
    [ownerId],
  )
  return rows.map(mapGoalRow)
}

export async function createGoal(
  pool: Pool,
  ownerId: string,
  rawInput: unknown,
): Promise<StandingGoal> {
  const input = CreateStandingGoalSchema.parse(rawInput)
  const {
    rows: [created],
  } = await pool.query<StandingGoalRow>(
    `INSERT INTO standing_goals
       (owner_id, title, description, domain, priority, status, linked_sources, next_check_at, context_notes)
     VALUES ($1, $2, $3, $4, $5, 'active', $6::jsonb, $7::timestamptz, $8)
     RETURNING *`,
    [
      ownerId,
      input.title,
      input.description,
      input.domain,
      input.priority,
      JSON.stringify(input.linkedSources),
      input.nextCheckAt ?? new Date().toISOString(),
      input.contextNotes,
    ],
  )
  const goal = mapGoalRow(created)
  await notifyOwnerEvent(pool, ownerId, 'goal', {
    domain: goal.domain,
    title: goal.title,
    payload: { goalId: goal.id, status: goal.status },
  }).catch(() => {})
  return goal
}

export async function updateGoal(
  pool: Pool,
  ownerId: string,
  goalId: string,
  rawInput: unknown,
): Promise<StandingGoal | null> {
  const input = UpdateStandingGoalSchema.parse(rawInput)
  const {
    rows: [existing],
  } = await pool.query<StandingGoalRow>(
    'SELECT * FROM standing_goals WHERE id = $1::uuid AND owner_id = $2',
    [goalId, ownerId],
  )
  if (!existing) return null

  const {
    rows: [updated],
  } = await pool.query<StandingGoalRow>(
    `UPDATE standing_goals
     SET title = $3,
         description = $4,
         domain = $5,
         priority = $6,
         status = $7,
         linked_sources = $8::jsonb,
         next_check_at = $9::timestamptz,
         context_notes = $10,
         updated_at = now()
     WHERE id = $1::uuid AND owner_id = $2
     RETURNING *`,
    [
      goalId,
      ownerId,
      input.title ?? existing.title,
      input.description ?? existing.description,
      input.domain ?? existing.domain,
      input.priority ?? existing.priority,
      input.status ?? existing.status,
      JSON.stringify(
        input.linkedSources !== undefined
          ? input.linkedSources
          : Array.isArray(existing.linked_sources)
            ? existing.linked_sources
            : [],
      ),
      input.nextCheckAt !== undefined
        ? input.nextCheckAt
        : existing.next_check_at
          ? existing.next_check_at.toISOString()
          : null,
      input.contextNotes ?? existing.context_notes,
    ],
  )
  const goal = mapGoalRow(updated)
  await notifyOwnerEvent(pool, ownerId, 'goal', {
    domain: goal.domain,
    title: goal.title,
    payload: { goalId: goal.id, status: goal.status },
  }).catch(() => {})
  return goal
}

export async function deleteGoal(pool: Pool, ownerId: string, goalId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    'DELETE FROM standing_goals WHERE id = $1::uuid AND owner_id = $2',
    [goalId, ownerId],
  )
  if (rowCount) {
    await notifyOwnerEvent(pool, ownerId, 'goal', {
      payload: { goalId, deleted: true },
    }).catch(() => {})
  }
  return Boolean(rowCount)
}

export async function evaluateGoalById(
  pool: Pool,
  ownerId: string,
  goalId: string,
  opts: {
    force?: boolean
    skipLlm?: boolean
    skipOutbound?: boolean
    boss?: PgBoss | null
    now?: Date
  } = {},
): Promise<{
  goal: StandingGoal
  decision: WorthActingDecision
  action: ActionLedgerItem | null
  evidenceHash: string
  skippedStage0: boolean
  briefing: Awaited<ReturnType<typeof synthesizeBriefing>>
} | null> {
  const {
    rows: [existingRow],
  } = await pool.query<StandingGoalRow>(
    'SELECT * FROM standing_goals WHERE id = $1::uuid AND owner_id = $2',
    [goalId, ownerId],
  )
  if (!existingRow) return null
  const currentGoal = mapGoalRow(existingRow)
  const now = opts.now ?? new Date()

  const digest = await buildEvidenceDigest(pool, ownerId, {
    now,
    linkedSources: currentGoal.linkedSources,
  })
  const { decision, skippedStage0 } = await evaluateWorthActingOn(
    pool,
    ownerId,
    currentGoal,
    digest,
    {
      now,
      force: opts.force,
      skipLlm: opts.skipLlm,
    },
  )

  const defaultNextCheck = new Date(now.getTime() + 6 * 3_600_000).toISOString()
  const nextCheckAt =
    decision.decision === 'wait_until' && decision.waitUntilIso
      ? decision.waitUntilIso
      : defaultNextCheck

  const txResult = await transaction(pool, async (client: PoolClient) => {
    const {
      rows: [savedRow],
    } = await client.query<StandingGoalRow>(
      `UPDATE standing_goals
       SET last_evaluated_at = $3::timestamptz,
           last_decision = $4,
           last_reason = $5,
           last_evidence_hash = $6,
           next_check_at = $7::timestamptz,
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING *`,
      [
        goalId,
        ownerId,
        now.toISOString(),
        decision.decision,
        decision.reason,
        digest.evidenceHash,
        nextCheckAt,
      ],
    )

    let action: ActionLedgerItem | null = null
    let shouldPushOutbound = false

    if (decision.decision === 'act') {
      const { signal } = await emitLifeSignal(
        client,
        {
          ownerId,
          domain: currentGoal.domain,
          signalType: 'goal.action_proposed',
          entityId: goalId,
          severity: decision.severity,
          dedupeKey: `goal.act:${goalId}:${digest.evidenceHash}`,
          payload: {
            goalId,
            goalTitle: currentGoal.title,
            reason: decision.reason,
            evidenceHash: digest.evidenceHash,
          },
        },
        { skipEnqueue: true },
      )

      const gate = await evaluateAttentionGate(client, ownerId, {
        signalId: signal.id,
        signalType: 'goal.action_proposed',
        domain: currentGoal.domain,
        severity: decision.severity,
        actionClass: decision.actionClass,
        title: decision.title ?? currentGoal.title,
        now,
      })
      shouldPushOutbound = gate.allowed

      const targetRoute =
        currentGoal.domain === 'study'
          ? '/hoc-tap'
          : currentGoal.domain === 'finance'
            ? '/chi-tieu'
            : currentGoal.domain === 'mcp'
              ? '/ket-noi'
              : currentGoal.domain === 'os'
                ? '/hoat-dong-nen'
                : '/'

      action = await createPreparedAction(client, {
        ownerId,
        signalId: signal.id,
        actionClass: decision.actionClass,
        tier: decision.tier,
        riskLevel:
          decision.tier === 'L3'
            ? 'high'
            : decision.severity === 'urgent'
              ? 'high'
              : decision.severity === 'attention'
                ? 'medium'
                : 'low',
        title: decision.title || currentGoal.title,
        summary: decision.summary || decision.reason,
        whyNow: decision.whyNow || decision.reason,
        sourceLabel: decision.fallbackUsed ? 'Tổng hợp' : 'AI',
        targetRoute,
        forwardPayload: {
          domain: currentGoal.domain,
          goalId,
          goalTitle: currentGoal.title,
          citations: decision.citations,
          epistemicGaps: decision.epistemicGaps,
          microActions: decision.microActions,
          receiptSummary: decision.receiptSummary,
          connectorHint: decision.connectorHint ?? null,
          evidenceHash: digest.evidenceHash,
        },
      })
    } else if (!skippedStage0 || opts.force) {
      await recordAttentionDecision(client, ownerId, {
        signalType:
          decision.decision === 'wait_until' ? 'goal.self_scheduled_wait' : 'goal.evaluated_silent',
        domain: currentGoal.domain,
        decision: 'silent',
        title: currentGoal.title,
        reason: decision.reason,
        skipNotify: true,
      })
    }

    const updatedGoal = mapGoalRow(savedRow)
    const briefing = await synthesizeBriefing(client, ownerId, { now })
    await notifyOwnerEvent(client, ownerId, 'goal', {
      domain: updatedGoal.domain,
      title: updatedGoal.title,
      severity: decision.severity,
      payload: {
        goalId: updatedGoal.id,
        decision: decision.decision,
        nextCheckAt: updatedGoal.nextCheckAt,
      },
    })
    await notifyOwnerEvent(client, ownerId, 'briefing', {
      ambientState: briefing.ambientState,
      summary: briefing.summary,
      payload: { pendingDecisions: briefing.pulse.pendingDecisions },
    })
    return { goal: updatedGoal, action, shouldPushOutbound, briefing }
  })

  if (txResult.shouldPushOutbound && txResult.action && !opts.skipOutbound) {
    await dispatchOutboundAlerts(pool, ownerId, {
      title: txResult.action.title,
      summary: txResult.action.summary,
      severity: decision.severity,
      citations: decision.citations,
      epistemicGaps: decision.epistemicGaps,
      checklist: decision.receiptSummary,
      deepLink: txResult.action.targetRoute ?? '/',
    }).catch(() => {})
  }

  return {
    goal: txResult.goal,
    decision,
    action: txResult.action,
    evidenceHash: digest.evidenceHash,
    skippedStage0,
    briefing: txResult.briefing,
  }
}

export async function evaluateMatchingGoals(
  pool: Pool,
  ownerId: string,
  sourceTag: string,
  opts: { skipLlm?: boolean; boss?: PgBoss | null } = {},
): Promise<number> {
  const { rows } = await pool.query<{ id: string; linked_sources: unknown }>(
    `SELECT id, linked_sources FROM standing_goals
     WHERE owner_id = $1 AND status = 'active'
     ORDER BY priority = 'high' DESC, updated_at DESC
     LIMIT 8`,
    [ownerId],
  )
  let count = 0
  for (const row of rows) {
    const sources = Array.isArray(row.linked_sources)
      ? row.linked_sources.filter((s): s is string => typeof s === 'string')
      : []
    if (
      sources.length === 0 ||
      sources.some((s) => s.toLowerCase() === sourceTag.toLowerCase() || s.toLowerCase() === 'os')
    ) {
      const outcome = await evaluateGoalById(pool, ownerId, row.id, {
        skipLlm: opts.skipLlm,
        boss: opts.boss,
      }).catch(() => null)
      if (outcome) count += 1
      if (count >= 5) break
    }
  }
  return count
}

export function registerGoalsModule(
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
        await boss.createQueue(GOAL_RECHECK_QUEUE)
        await boss.work(GOAL_RECHECK_QUEUE, { pollingIntervalSeconds: 30 }, async () => {
          const { rows } = await pool.query<{ id: string; owner_id: string }>(
            `SELECT id, owner_id FROM standing_goals
             WHERE status = 'active'
               AND (next_check_at IS NULL OR next_check_at <= now())
             ORDER BY next_check_at ASC NULLS FIRST
             LIMIT 10`,
          )
          for (const row of rows) {
            await evaluateGoalById(pool, row.owner_id, row.id, { boss }).catch(() => {})
          }
        })
        await boss.schedule(GOAL_RECHECK_QUEUE, '*/5 * * * *')
      } catch (err) {
        app.log.warn(
          { errorName: err instanceof Error ? err.name : 'Error' },
          'Failed to initialize standing goals recheck worker',
        )
      }
    })
  }

  app.get('/api/goals', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { goals: [] }
    const ownerId = resolveOwnerId(request, reply)
    return { goals: await listGoals(pool, ownerId) }
  })

  app.post('/api/goals', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const parsed = CreateStandingGoalSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-goal', error: 'Dữ liệu mục tiêu thường trực không hợp lệ.' })
    }
    const goal = await createGoal(pool, ownerId, parsed.data)
    return reply.code(201).send({ goal })
  })

  app.patch('/api/goals/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    const body = UpdateStandingGoalSchema.safeParse(request.body)
    if (!params.success || !body.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-request', error: 'Yêu cầu cập nhật không hợp lệ.' })
    }
    const goal = await updateGoal(pool, ownerId, params.data.id, body.data)
    if (!goal) return reply.code(404).send({ code: 'goal-not-found' })
    return { goal }
  })

  app.delete('/api/goals/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-goal-id' })
    const removed = await deleteGoal(pool, ownerId, params.data.id)
    if (!removed) return reply.code(404).send({ code: 'goal-not-found' })
    return { ok: true }
  })

  app.post('/api/goals/:id/evaluate', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    const body = evaluateBodySchema.safeParse(request.body ?? {})
    if (!params.success || !body.success) {
      return reply.code(400).send({ code: 'invalid-request' })
    }
    const outcome = await evaluateGoalById(pool, ownerId, params.data.id, {
      force: body.data.force,
      skipLlm: body.data.skipLlm,
      boss,
    })
    if (!outcome) return reply.code(404).send({ code: 'goal-not-found' })
    return outcome
  })
}
