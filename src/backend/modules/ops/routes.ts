import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import { readRuns } from '../../platform/jobs/repository.ts'
import { describeAdaptiveRun } from '../agent/adaptive/ops-trace.ts'

const opsJobsQuerySchema = z
  .object({
    kind: z
      .enum(['shopping-stock', 'appointment-reminder', 'repayment-review', 'adaptive-review'])
      .optional(),
    limit: z.coerce.number().int().min(1).max(60).optional(),
  })
  .strict()

const opsJobsResponseSchema = z.object({
  jobs: z.array(
    z.object({
      id: z.string(),
      kind: z.enum([
        'shopping-stock',
        'appointment-reminder',
        'repayment-review',
        'adaptive-review',
      ]),
      resourceId: z.string(),
      resourceLabel: z.string().nullable(),
      scheduledAt: z.date(),
      updatedAt: z.date(),
      state: z.enum(['queued', 'running', 'completed', 'cancelled', 'failed']),
      reason: z.string().nullable(),
      noticeId: z.string().nullable(),
      watchActive: z.boolean(),
      delivery: z.enum(['notified', 'silent', 'none']),
      noticePath: z.string().nullable(),
      preferencesPath: z.string().nullable(),
      adaptive: z.unknown().optional(),
    }),
  ),
})

export function registerOps(
  app: FastifyInstance,
  owner: (req: FastifyRequest, reply: FastifyReply) => string,
  services?: { pool: Pool; boss: PgBoss } | null,
) {
  app.get('/api/ops/jobs', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!services) return reply.code(503).send({ code: 'ops-unavailable' })
    const query = opsJobsQuerySchema.safeParse(request.query ?? {})
    if (!query.success) return reply.code(400).send({ code: 'invalid-ops-query' })
    const allJobs = await readRuns(
      services.pool,
      services.boss,
      owner(request, reply),
      (run, meta) => {
        const adaptive =
          run.kind === 'adaptive-review'
            ? describeAdaptiveRun({
                state: run.state,
                reason: run.reason,
                runKey: meta.runKey,
                queueName: meta.queueName,
              })
            : undefined
        return {
          ...run,
          preferencesPath: adaptive ? adaptive.preferencesPath : null,
          ...(adaptive ? { adaptive } : {}),
        }
      },
    )
    const filtered = query.data.kind
      ? allJobs.filter((job) => job.kind === query.data.kind)
      : allJobs
    const jobs = query.data.limit ? filtered.slice(0, query.data.limit) : filtered
    return opsJobsResponseSchema.parse({ jobs })
  })
}
