import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { LanguageModel } from 'ai'
import type { PgBoss } from 'pg-boss'
import type { Pool, PoolClient } from 'pg'
import { createAdaptiveRepository } from '../memory/adaptive-repository.ts'
import { modelFromEnvironment } from '../harness/ai-provider.ts'
import { reviewMode } from './review-signals.ts'
import { createReviewLifecycle, runBackgroundReview, type ReviewJob } from './background-review.ts'
import { backgroundRunFailures, recordRun, updateRun } from '../../../platform/jobs/repository.ts'
import { adaptiveRunKey, encodeAdaptiveReason } from './ops-trace.ts'
import { transaction } from '../../../platform/transaction.mjs'

const queue = 'papa-agent-adaptive'
type SavedResult = {
  shopping?: { products?: unknown[]; recipe?: { verified?: boolean } }
}
type Origin = {
  ownerId: string
  conversationId: string
  turnId: string
  mode: ReviewJob['mode']
  memoryGrant?: string
}
type AdaptiveReviewOptions = { retryLimit?: number; retryDelay?: number }

export function registerAdaptiveReview(
  app: FastifyInstance,
  pool: Pool,
  boss: PgBoss,
  model?: LanguageModel,
  verifiedOwners = false,
  options?: AdaptiveReviewOptions,
) {
  const repository = createAdaptiveRepository(pool, verifiedOwners)
  const retryLimit = options?.retryLimit ?? 3
  const retryDelay = options?.retryDelay ?? (process.env.NODE_ENV === 'production' ? 15 : 1)
  const runKeyFor = (id: string) => adaptiveRunKey('shopping', 'review', id)

  app.addHook('onReady', async () => {
    await boss.createQueue(queue)
    if (process.env.PAPA_WORKER === '0') return
    const pollingIntervalSeconds = process.env.NODE_ENV === 'production' ? 15 : 1
    await boss.work<Origin, void, { includeMetadata: true; pollingIntervalSeconds: number }>(
      queue,
      { includeMetadata: true, pollingIntervalSeconds },
      async ([job]) => {
        const { ownerId, conversationId, turnId, mode, memoryGrant } = job.data
        const grant = await repository.readMemoryGrant(ownerId)
        if (!grant || (memoryGrant ?? (verifiedOwners ? null : grant)) !== grant) return
        const run = { ownerId, kind: 'adaptive-review' as const, key: runKeyFor(job.id) }
        await recordRun(pool, {
          ...run,
          resourceId: conversationId,
          scheduledAt: new Date(),
          queue,
          jobId: job.id,
        })
        await updateRun(pool, run, { state: 'running' })
        try {
          const {
            rows: [turn],
          } = await pool.query<{ created_at: string; response: SavedResult }>(
            `SELECT created_at::text AS created_at, response
          FROM agent_chat_turns WHERE recipient = $1 AND conversation_id = $2 AND id = $3
          AND (NOT $4::boolean OR EXISTS (SELECT 1 FROM app_accounts WHERE id = $1))`,
            [ownerId, conversationId, turnId, verifiedOwners],
          )
          if (!turn)
            return updateRun(pool, run, {
              state: 'completed',
              reason: 'adaptive-origin-unavailable',
            })
          const observations =
            mode === 'skill' ? [] : await repository.readEvidence(ownerId, turn.created_at)
          const repeatChoice = observations.some((item, index) =>
            observations.slice(index + 1).some((next) => next.value === item.value),
          )
          const products = turn.response.shopping?.products?.length ?? 0
          const verifiedRecipe = turn.response.shopping?.recipe?.verified === true
          const workflowEvidence: string[] = []
          if (mode !== 'memory' && products)
            workflowEvidence.push(`Shopping đã tra Abby và trả ${products} sản phẩm có ID nguồn.`)
          if (mode !== 'memory' && verifiedRecipe)
            workflowEvidence.push('Shopping đã trả phương án từ công thức được xác minh.')
          const effectiveMode = reviewMode(repeatChoice, workflowEvidence.length > 0)
          if (effectiveMode === 'none')
            return updateRun(pool, run, {
              state: 'completed',
              reason: 'adaptive-insufficient-evidence',
            })
          const preference = await repository.readPreference(ownerId)
          const previouslyReviewed =
            preference &&
            observations.every(
              (item) =>
                item.value === preference.value ||
                !observations.some((other) => other.id !== item.id && other.value === item.value),
            )
          if (effectiveMode === 'memory' && previouslyReviewed)
            return updateRun(pool, run, { state: 'completed', reason: 'adaptive-already-reviewed' })
          const reviewed = await runBackgroundReview(
            model ?? modelFromEnvironment(),
            { ownerId, turnId: job.id, mode: effectiveMode, observations, workflowEvidence },
            {
              writePreference: repository.writePreference(preference?.version ?? 0, grant),
              skills: repository.skillsForGrant(grant),
            },
            process.env.PAPA_AI_PROVIDER === 'ollama' ? 40_000 : undefined,
          )
          const reason = reviewed.outcome.preferenceSaved
            ? encodeAdaptiveReason((preference?.version ?? 0) > 0 ? 'updated' : 'learned', [
                'shopping',
              ])
            : reviewed.outcome.skillSaved
              ? encodeAdaptiveReason('skill-updated', ['shopping'])
              : encodeAdaptiveReason('no-change', ['shopping'])
          await updateRun(pool, run, { state: 'completed', reason })
        } catch (error) {
          if (job.retryCount >= job.retryLimit) {
            await updateRun(pool, run, {
              state: 'failed',
              reason: encodeAdaptiveReason('failed', ['shopping']),
            })
          } else {
            await updateRun(pool, run, { state: 'queued' })
          }
          throw error
        }
      },
    )
  })

  const lifecycle = createReviewLifecycle({
    canReview: () => true,
    memoryInterval: 1,
    skillInterval: 1,
    // The worker resolves evidence from committed Shopping results and choices.
    async enqueue(job, scope, client?: PoolClient) {
      const hex = createHash('sha256')
        .update(JSON.stringify([job.ownerId, scope.conversationId, job.turnId]))
        .digest('hex')
        .slice(0, 32)
      const id = hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
      const key = runKeyFor(id)
      async function schedule(db: PoolClient) {
        const memoryGrant = await repository.readMemoryGrant(job.ownerId, db, true)
        if (!memoryGrant) return
        const jobId = await boss.send(
          queue,
          {
            ownerId: job.ownerId,
            conversationId: scope.conversationId,
            turnId: job.turnId,
            mode: job.mode,
            memoryGrant,
          },
          {
            id,
            retryLimit,
            retryDelay,
            retryBackoff: true,
            expireInSeconds: 60,
            deadLetter: backgroundRunFailures,
            db: { executeSql: (sql, values) => db.query(sql, values) },
          },
        )
        if (jobId)
          await recordRun(db, {
            ownerId: job.ownerId,
            kind: 'adaptive-review',
            key,
            resourceId: scope.conversationId,
            scheduledAt: new Date(),
            queue,
            jobId,
          })
      }
      if (client) await schedule(client)
      else await transaction(pool, schedule)
    },
  })
  return { repository, lifecycle }
}
