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
import { canConsumeBackgroundRpd, readRpdBudgetConfig } from './rpd-budget.ts'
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
  const goal = await transaction(pool, async (client: PoolClient) => {
    const {
      rows: [created],
    } = await client.query<StandingGoalRow>(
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
    const mapped = mapGoalRow(created)
    await emitLifeSignal(
      client,
      {
        ownerId,
        domain: mapped.domain,
        signalType: 'goal.created',
        entityId: mapped.id,
        severity: 'calm',
        dedupeKey: `goal.created:${mapped.id}`,
        payload: { goalId: mapped.id, title: mapped.title, priority: mapped.priority },
      },
      { skipEnqueue: true },
    )
    await notifyOwnerEvent(client, ownerId, 'goal', {
      domain: mapped.domain,
      title: mapped.title,
      payload: { goalId: mapped.id, status: mapped.status },
    })
    return mapped
  })
  return goal
}

export async function updateGoal(
  pool: Pool,
  ownerId: string,
  goalId: string,
  rawInput: unknown,
  opts: { expectedUpdatedAt?: string | null } = {},
): Promise<StandingGoal | null> {
  const input = UpdateStandingGoalSchema.parse(rawInput)
  return transaction(pool, async (client: PoolClient) => {
    const {
      rows: [existing],
    } = await client.query<StandingGoalRow>(
      'SELECT * FROM standing_goals WHERE id = $1::uuid AND owner_id = $2 FOR UPDATE',
      [goalId, ownerId],
    )
    if (!existing) return null

    if (
      opts.expectedUpdatedAt &&
      Number.isFinite(Date.parse(opts.expectedUpdatedAt)) &&
      existing.updated_at.getTime() !== Date.parse(opts.expectedUpdatedAt)
    ) {
      const err = new Error(
        'Mục tiêu đã được cập nhật ở phiên khác. Vui lòng tải lại.',
      ) as Error & {
        statusCode?: number
        code?: string
      }
      err.statusCode = 409
      err.code = 'goal-version-conflict'
      throw err
    }

    const {
      rows: [updated],
    } = await client.query<StandingGoalRow>(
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
    const mapped = mapGoalRow(updated)
    await emitLifeSignal(
      client,
      {
        ownerId,
        domain: mapped.domain,
        signalType: 'goal.updated',
        entityId: mapped.id,
        severity: 'calm',
        dedupeKey: `goal.updated:${mapped.id}:${mapped.updatedAt}`,
        payload: { goalId: mapped.id, title: mapped.title, status: mapped.status },
      },
      { skipEnqueue: true },
    )
    await notifyOwnerEvent(client, ownerId, 'goal', {
      domain: mapped.domain,
      title: mapped.title,
      payload: { goalId: mapped.id, status: mapped.status },
    })
    return mapped
  })
}

export async function deleteGoal(pool: Pool, ownerId: string, goalId: string): Promise<boolean> {
  return transaction(pool, async (client: PoolClient) => {
    const {
      rows: [removed],
    } = await client.query<{ id: string; domain: string; title: string }>(
      `DELETE FROM standing_goals
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING id, domain, title`,
      [goalId, ownerId],
    )
    if (!removed) return false
    const domain = LifeDomainSchema.safeParse(removed.domain)
    await emitLifeSignal(
      client,
      {
        ownerId,
        domain: domain.success ? domain.data : 'personal',
        signalType: 'goal.deleted',
        entityId: removed.id,
        severity: 'calm',
        dedupeKey: `goal.deleted:${removed.id}`,
        payload: { goalId: removed.id, title: removed.title },
      },
      { skipEnqueue: true },
    )
    await notifyOwnerEvent(client, ownerId, 'goal', {
      domain: domain.success ? domain.data : 'personal',
      payload: { goalId: removed.id, deleted: true },
    })
    return true
  })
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

  // Acquire session-level advisory lock BEFORE external Decision Gate / LLM calls
  // so concurrent evaluations for the same goal never waste duplicate LLM requests.
  const lockClient = await pool.connect()
  let lockHeld = false
  try {
    const {
      rows: [lockRow],
    } = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended('goal-eval:' || $1 || ':' || $2, 0)) AS locked",
      [ownerId, goalId],
    )
    lockHeld = Boolean(lockRow?.locked)
    if (!lockHeld) {
      const briefing = await synthesizeBriefing(lockClient, ownerId, { now })
      return {
        goal: currentGoal,
        decision: {
          decision: currentGoal.lastDecision ?? 'silent',
          reason: 'Mục tiêu đang được đánh giá đồng thời bởi tiến trình khác.',
          severity: 'calm',
          waitUntilIso: null,
          actionClass: 'goal_proactive_suggestion',
          tier: 'L1',
          citations: [],
          epistemicGaps: [],
          microActions: [],
          usedModel: null,
          fallbackUsed: false,
        },
        action: null,
        evidenceHash: currentGoal.lastEvidenceHash ?? '',
        skippedStage0: true,
        briefing,
      }
    }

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
        rows: [freshRow],
      } = await client.query<StandingGoalRow>(
        'SELECT * FROM standing_goals WHERE id = $1::uuid AND owner_id = $2 FOR UPDATE',
        [goalId, ownerId],
      )
      if (!freshRow) {
        return null
      }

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
        const {
          rows: [dupRow],
        } = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
           SELECT 1 FROM proactive_action_ledger
           WHERE owner_id = $1 AND status = 'prepared'
             AND forward_payload->>'goalId' = $2
         ) AS exists`,
          [ownerId, goalId],
        )
        if (!dupRow?.exists) {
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
        }
      } else if (!skippedStage0 || opts.force) {
        await recordAttentionDecision(client, ownerId, {
          signalType:
            decision.decision === 'wait_until'
              ? 'goal.self_scheduled_wait'
              : 'goal.evaluated_silent',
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

    if (!txResult) return null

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
  } finally {
    if (lockHeld) {
      await lockClient
        .query("SELECT pg_advisory_unlock(hashtextextended('goal-eval:' || $1 || ':' || $2, 0))", [
          ownerId,
          goalId,
        ])
        .catch(() => {})
    }
    lockClient.release()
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
        const cfg = readRpdBudgetConfig()
        await boss.createQueue(GOAL_RECHECK_QUEUE)
        await boss.work(GOAL_RECHECK_QUEUE, { pollingIntervalSeconds: 30 }, async () => {
          const rows = await transaction(pool, async (client: PoolClient) => {
            const { rows: claimed } = await client.query<{ id: string; owner_id: string }>(
              `WITH picked AS (
                 SELECT id, owner_id FROM standing_goals
                 WHERE status = 'active'
                   AND (next_check_at IS NULL OR next_check_at <= now())
                 ORDER BY next_check_at ASC NULLS FIRST
                 LIMIT 50
                 FOR UPDATE SKIP LOCKED
               )
               UPDATE standing_goals g
               SET next_check_at = now() + interval '10 minutes', updated_at = now()
               FROM picked
               WHERE g.id = picked.id
               RETURNING g.id, g.owner_id`,
            )
            return claimed
          })
          const exhaustedOwners = new Set<string>()
          for (const row of rows) {
            if (exhaustedOwners.has(row.owner_id)) continue
            try {
              const allowed = await canConsumeBackgroundRpd(pool, row.owner_id, 1)
              if (!allowed) {
                exhaustedOwners.add(row.owner_id)
                continue
              }
              await evaluateGoalById(pool, row.owner_id, row.id, { boss })
            } catch (err) {
              app.log.warn(
                {
                  goalId: row.id,
                  errorName: err instanceof Error ? err.name : 'Error',
                },
                'Standing goal recheck failed; backing off 30 minutes',
              )
              await pool
                .query(
                  `UPDATE standing_goals
                   SET next_check_at = now() + interval '30 minutes', updated_at = now()
                   WHERE id = $1::uuid AND owner_id = $2`,
                  [row.id, row.owner_id],
                )
                .catch(() => {})
            }
          }
        })
        await boss.schedule(GOAL_RECHECK_QUEUE, cfg.goalRecheckCron)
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
    const expectedUpdatedAt =
      typeof request.headers['if-unmodified-since'] === 'string'
        ? request.headers['if-unmodified-since']
        : typeof request.headers['x-expected-updated-at'] === 'string'
          ? request.headers['x-expected-updated-at']
          : null
    try {
      const goal = await updateGoal(pool, ownerId, params.data.id, body.data, {
        expectedUpdatedAt,
      })
      if (!goal) return reply.code(404).send({ code: 'goal-not-found' })
      return { goal }
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode
      const code = (err as { code?: string }).code
      if (statusCode === 409) {
        return reply
          .code(409)
          .send({ code: code ?? 'goal-version-conflict', error: (err as Error).message })
      }
      throw err
    }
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
