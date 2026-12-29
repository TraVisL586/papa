import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { createAdaptiveRepository } from '../memory/adaptive-repository.ts'
import { runBackgroundReview } from './background-review.ts'
import { modelFromEnvironment } from '../harness/ai-provider.ts'
import type { PgBoss } from 'pg-boss'
import type { LanguageModel } from 'ai'

const queue = 'papa-finance-adaptive'
type Evidence = { ownerId: string; caseId: string; revision: number; memoryGrant?: string }

export function registerFinanceAdaptiveReview(
  app: FastifyInstance,
  pool: Pool,
  boss: PgBoss,
  model?: LanguageModel,
  requireAccount = false,
) {
  const repository = createAdaptiveRepository(pool, requireAccount)
  app.addHook('onReady', async () => {
    await boss.createQueue(queue)
    if (process.env.PAPA_WORKER === '0') return
    await boss.work<Evidence>(queue, { pollingIntervalSeconds: 1 }, async ([job]) => {
      const { ownerId, caseId, revision, memoryGrant } = job.data
      const grant = await repository.readMemoryGrant(ownerId)
      if (!grant || (memoryGrant ?? (requireAccount ? null : grant)) !== grant) return
      const workflowEvidence = await repository.financeEvidence(ownerId, caseId, revision)
      if (!workflowEvidence.length) return
      await runBackgroundReview(
        model ?? modelFromEnvironment(),
        {
          ownerId,
          turnId: job.id,
          mode: 'skill',
          domain: 'finance',
          observations: [],
          workflowEvidence,
        },
        {
          writePreference: async () => ({ saved: false }),
          skills: repository.financeSkills(caseId, revision, grant),
        },
      )
    })
  })
  return async (client: PoolClient, ownerId: string, caseId: string, revision: number) => {
    const memoryGrant = await repository.readMemoryGrant(ownerId, client, true)
    if (!memoryGrant) return
    const hex = createHash('sha256')
      .update(JSON.stringify([queue, ownerId, caseId, revision]))
      .digest('hex')
      .slice(0, 32)
    const id = hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
    await boss.send(
      queue,
      { ownerId, caseId, revision, memoryGrant },
      {
        id,
        retryLimit: 3,
        retryDelay: 15,
        expireInSeconds: 60,
        db: { executeSql: (sql, values) => client.query(sql, values) },
      },
    )
  }
}
