import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { LanguageModel } from 'ai'
import type { PgBoss } from 'pg-boss'
import type { Pool, PoolClient } from 'pg'
import { createAdaptiveRepository } from '../memory/adaptive-repository.ts'
import { modelFromEnvironment } from '../harness/ai-provider.ts'
import {
  extractTaskMemory,
  inferTaskMemoryFlows,
  shouldExtractTaskMemory,
  taskMemoryFlowsForFields,
  type TaskMemoryField,
} from './task-memory.ts'
import { backgroundRunFailures, recordRun, updateRun } from '../../../platform/jobs/repository.ts'
import { adaptiveRunKey, encodeAdaptiveReason, type AdaptiveFlow } from './ops-trace.ts'
import { transaction } from '../../../platform/transaction.mjs'
import { fastDemoPolling } from '../../../platform/demo-mode.ts'

const taskMemoryQueue = 'papa-agent-task-memory'
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type TaskMemoryJobData = {
  ownerId: string
  conversationId: string
  turnId: string
  message: string
  route: string
  domains?: string[]
  runKey?: string
  memoryGrant?: string
}

export type TaskMemoryRunResult = {
  outcome: 'updated' | 'no-change'
  changeKind: 'learned' | 'updated' | 'none'
  flows: AdaptiveFlow[]
  savedCount: number
}

type QueuedTaskMemoryJob = Omit<TaskMemoryJobData, 'message'>

type TaskMemoryReviewOptions = {
  requireAccount?: boolean
  retryLimit?: number
  retryDelay?: number
  onSaved?: (ownerId: string, fields: readonly TaskMemoryField[]) => void
}

function taskMemoryJobId(
  data: Pick<TaskMemoryJobData, 'ownerId' | 'conversationId' | 'turnId'>,
): string {
  const hex = createHash('sha256')
    .update(JSON.stringify(['task-memory', data.ownerId, data.conversationId, data.turnId]))
    .digest('hex')
    .slice(0, 32)
  return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
}

function safeResourceId(conversationId: string, fallbackId: string): string {
  return uuidRe.test(conversationId) ? conversationId : fallbackId
}

export function registerTaskMemoryReview(
  app: FastifyInstance,
  pool: Pool | null,
  boss?: PgBoss,
  model?: LanguageModel,
  options?: TaskMemoryReviewOptions,
) {
  const repository = createAdaptiveRepository(pool, options?.requireAccount)
  const retryLimit = options?.retryLimit ?? 2
  const retryDelay = options?.retryDelay ?? (process.env.NODE_ENV === 'production' ? 15 : 1)
  const pollingIntervalSeconds =
    process.env.NODE_ENV === 'production' ? (fastDemoPolling() ? 2 : 15) : 1

  async function processJob(data: TaskMemoryJobData): Promise<TaskMemoryRunResult> {
    const initialFlows = inferTaskMemoryFlows({
      message: data.message,
      route: data.route,
      domains: data.domains,
    })
    const grant = await repository.readMemoryGrant(data.ownerId)
    if (
      !grant ||
      (data.memoryGrant ?? grant) !== grant ||
      !shouldExtractTaskMemory({
        message: data.message,
        route: data.route,
        tasks: data.domains?.map((domain) => ({ domain })),
      })
    ) {
      return { outcome: 'no-change', changeKind: 'none', flows: initialFlows, savedCount: 0 }
    }
    const activeModel = model ?? modelFromEnvironment()
    const extracted = await extractTaskMemory({
      model: activeModel,
      message: data.message,
      route: data.route,
      domains: data.domains,
    })
    if (!extracted.length) {
      return { outcome: 'no-change', changeKind: 'none', flows: initialFlows, savedCount: 0 }
    }
    const savedFields: TaskMemoryField[] = []
    let hadUpdate = false
    for (const item of extracted) {
      const result = await repository.writeTaskMemory(
        {
          ownerId: data.ownerId,
          field: item.field,
          value: item.value,
          evidence: {
            turnId: data.turnId,
            conversationId: data.conversationId,
            quote: item.quote,
          },
        },
        grant,
      )
      if (result.saved) {
        savedFields.push(item.field)
        if (result.version > 1) hadUpdate = true
      }
    }
    if (savedFields.length) {
      try {
        options?.onSaved?.(data.ownerId, savedFields)
      } catch {
        /* non-fatal */
      }
      return {
        outcome: 'updated',
        changeKind: hadUpdate ? 'updated' : 'learned',
        flows: taskMemoryFlowsForFields(savedFields),
        savedCount: savedFields.length,
      }
    }
    const extractedFlows = taskMemoryFlowsForFields(extracted.map((item) => item.field))
    return {
      outcome: 'no-change',
      changeKind: 'none',
      flows: extractedFlows[0] !== 'general' ? extractedFlows : initialFlows,
      savedCount: 0,
    }
  }

  if (boss && pool) {
    app.addHook('onReady', async () => {
      await boss.createQueue(taskMemoryQueue)
      if (process.env.PAPA_WORKER === '0') return
      await boss.work<
        QueuedTaskMemoryJob,
        void,
        { includeMetadata: true; pollingIntervalSeconds: number }
      >(taskMemoryQueue, { includeMetadata: true, pollingIntervalSeconds }, async ([job]) => {
        const queued = job.data
        const grant = await repository.readMemoryGrant(queued.ownerId)
        if (!grant || (queued.memoryGrant ?? (options?.requireAccount ? null : grant)) !== grant)
          return
        const {
          rows: [turn],
        } = await pool.query<{ message: string }>(
          `SELECT message FROM agent_chat_turns
          WHERE recipient=$1 AND conversation_id=$2 AND id=$3`,
          [queued.ownerId, queued.conversationId, queued.turnId],
        )
        if (!turn) return
        const data = { ...queued, message: turn.message }
        const initialFlows = inferTaskMemoryFlows({
          message: data.message,
          route: data.route,
          domains: data.domains,
        })
        const key = data.runKey ?? adaptiveRunKey(initialFlows[0] ?? 'general', 'memory', job.id)
        const resourceId = safeResourceId(data.conversationId, job.id)
        const run = { ownerId: data.ownerId, kind: 'adaptive-review' as const, key }
        await recordRun(pool, {
          ...run,
          resourceId,
          scheduledAt: new Date(),
          queue: taskMemoryQueue,
          jobId: job.id,
        })
        await updateRun(pool, run, { state: 'running' })
        try {
          const result = await processJob(data)
          const reason =
            result.outcome === 'updated'
              ? encodeAdaptiveReason(
                  result.changeKind === 'updated' ? 'updated' : 'learned',
                  result.flows,
                )
              : encodeAdaptiveReason('no-change', result.flows)
          await updateRun(pool, run, { state: 'completed', reason })
        } catch (error) {
          if (job.retryCount >= job.retryLimit) {
            await updateRun(pool, run, {
              state: 'failed',
              reason: encodeAdaptiveReason('failed', initialFlows),
            })
          } else {
            await updateRun(pool, run, { state: 'queued' })
          }
          throw error
        }
      })
    })
  }

  return {
    repository,
    processJob,
    async enqueue(data: TaskMemoryJobData, client?: PoolClient | null) {
      if (
        !shouldExtractTaskMemory({
          message: data.message,
          route: data.route,
          tasks: data.domains?.map((domain) => ({ domain })),
        })
      )
        return false
      const id = taskMemoryJobId(data)
      const initialFlows = inferTaskMemoryFlows({
        message: data.message,
        route: data.route,
        domains: data.domains,
      })
      const runKey = data.runKey ?? adaptiveRunKey(initialFlows[0] ?? 'general', 'memory', id)
      const resourceId = safeResourceId(data.conversationId, id)

      if (boss && pool) {
        const payload: QueuedTaskMemoryJob = {
          ownerId: data.ownerId,
          conversationId: data.conversationId,
          turnId: data.turnId,
          route: data.route,
          domains: data.domains,
          runKey,
        }
        async function schedule(db: PoolClient) {
          const memoryGrant = await repository.readMemoryGrant(data.ownerId, db, true)
          if (!memoryGrant) return
          const jobId = await boss!.send(
            taskMemoryQueue,
            { ...payload, memoryGrant },
            {
              id,
              retryLimit,
              retryDelay,
              retryBackoff: true,
              expireInSeconds: 60,
              deadLetter: backgroundRunFailures,
              db: { executeSql: (sql: string, values: unknown[]) => db.query(sql, values) },
            },
          )
          if (jobId) {
            await recordRun(db, {
              ownerId: data.ownerId,
              kind: 'adaptive-review',
              key: runKey,
              resourceId,
              scheduledAt: new Date(),
              queue: taskMemoryQueue,
              jobId,
            })
          }
        }
        if (client) await schedule(client)
        else await transaction(pool, schedule)
        return true
      }

      if (pool) {
        const memoryGrant = await repository.readMemoryGrant(data.ownerId, client ?? pool)
        if (!memoryGrant) return false
        const run = { ownerId: data.ownerId, kind: 'adaptive-review' as const, key: runKey }
        try {
          await recordRun(client ?? pool, {
            ...run,
            resourceId,
            scheduledAt: new Date(),
          })
        } catch {
          // Optional Ops log in non-pg-boss fallback must not block chat delivery.
        }
        void (async () => {
          try {
            await updateRun(pool, run, { state: 'running' })
            const result = await processJob({ ...data, memoryGrant })
            const reason =
              result.outcome === 'updated'
                ? encodeAdaptiveReason(
                    result.changeKind === 'updated' ? 'updated' : 'learned',
                    result.flows,
                  )
                : encodeAdaptiveReason('no-change', result.flows)
            await updateRun(pool, run, { state: 'completed', reason })
          } catch (error) {
            await updateRun(pool, run, {
              state: 'failed',
              reason: encodeAdaptiveReason('failed', initialFlows),
            }).catch(() => {})
            app.log?.warn?.(
              { errorName: error instanceof Error ? error.name : 'Error' },
              'Task memory background extraction failed',
            )
          }
        })()
        return true
      }

      // Fallback non-blocking execution when Postgres/pg-boss is unavailable (e.g. unit/local mode without Postgres).
      void processJob(data).catch((error) => {
        app.log?.warn?.(
          { errorName: error instanceof Error ? error.name : 'Error' },
          'Task memory background extraction skipped',
        )
      })
      return true
    },
  }
}
