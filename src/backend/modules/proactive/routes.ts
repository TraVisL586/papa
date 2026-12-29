import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import {
  ActionApproveRequestSchema,
  ActionDismissRequestSchema,
  BatchActionRequestSchema,
  UpdateAutonomyRequestSchema,
} from '../../../shared/proactive.ts'
import { listSilentLog } from './attention-gate.ts'
import {
  AutonomyError,
  approveAction,
  batchApproveActions,
  dismissAction,
  listPolicies,
  undoAction,
  updatePolicy,
} from './autonomy.ts'
import { getCurrentBriefing, synthesizeBriefing } from './briefing.ts'
import { processSignal } from './ripple-engine.ts'
import {
  BRIEFING_SYNTH_QUEUE,
  SIGNAL_DISPATCH_QUEUE,
  attachProactiveBoss,
  notifyOwnerEvent,
} from './signal-bus.ts'
import { registerProactiveSse } from './sse.ts'

export type RegisterProactiveOptions = {
  pool?: Pool | null
  boss?: PgBoss | null
  resolveOwnerId: (request: FastifyRequest, reply: FastifyReply) => string
  workerEnabled?: boolean
  connectionString?: string
}

const uuidParamSchema = z.object({ id: z.string().uuid() })
const silentLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
})

function sendAutonomyError(reply: FastifyReply, error: unknown) {
  if (error instanceof AutonomyError) {
    return reply.code(error.statusCode).send({ code: error.code, error: error.message })
  }
  throw error
}

export function registerProactiveModule(app: FastifyInstance, options: RegisterProactiveOptions) {
  const { pool, boss, resolveOwnerId } = options
  const workerEnabled = options.workerEnabled ?? process.env.PAPA_WORKER !== '0'

  if (!pool) {
    app.get('/api/briefing/current', async (_request, reply) =>
      reply.code(503).send({ code: 'proactive-unavailable' }),
    )
    app.get('/api/autonomy', async (_request, reply) =>
      reply.code(503).send({ code: 'proactive-unavailable' }),
    )
    app.get('/api/proactive/silent-log', async (_request, reply) =>
      reply.code(503).send({ code: 'proactive-unavailable' }),
    )
    return { sse: null }
  }

  attachProactiveBoss(pool, boss)

  const sse = registerProactiveSse(app, {
    pool,
    resolveOwnerId,
    connectionString: options.connectionString,
  })

  if (boss) {
    app.addHook('onReady', async () => {
      try {
        await boss.createQueue(SIGNAL_DISPATCH_QUEUE)
        await boss.createQueue(BRIEFING_SYNTH_QUEUE)
      } catch (error) {
        app.log.warn(
          { errorName: error instanceof Error ? error.name : 'Error' },
          'Failed to create proactive pg-boss queues',
        )
        return
      }
      if (!workerEnabled) return
      const pollSeconds = process.env.NODE_ENV === 'production' ? 5 : 1
      await boss.work<{ signalId?: string; ownerId?: string }>(
        SIGNAL_DISPATCH_QUEUE,
        { pollingIntervalSeconds: pollSeconds },
        async (jobs) => {
          for (const job of jobs) {
            const signalId = job.data?.signalId
            const ownerId = job.data?.ownerId
            if (typeof signalId === 'string' && typeof ownerId === 'string') {
              await processSignal(pool, signalId, ownerId)
            }
          }
        },
      )
      await boss.work<{ ownerId?: string }>(
        BRIEFING_SYNTH_QUEUE,
        { pollingIntervalSeconds: pollSeconds },
        async (jobs) => {
          for (const job of jobs) {
            const ownerId = job.data?.ownerId
            if (typeof ownerId === 'string') {
              const briefing = await synthesizeBriefing(pool, ownerId)
              await notifyOwnerEvent(pool, ownerId, 'briefing', {
                ambientState: briefing.ambientState,
                summary: briefing.summary,
                payload: { pendingDecisions: briefing.pulse.pendingDecisions },
              })
            }
          }
        },
      )
    })
  }

  app.get('/api/briefing/current', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    return getCurrentBriefing(pool, ownerId)
  })

  app.post('/api/actions/:id/approve', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const params = uuidParamSchema.safeParse(request.params)
    if (!params.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-action-id', error: 'Mã hành động không hợp lệ.' })
    }
    const body = ActionApproveRequestSchema.safeParse(request.body ?? {})
    if (!body.success) {
      return reply.code(400).send({ code: 'invalid-request', error: 'Dữ liệu duyệt không hợp lệ.' })
    }
    try {
      const result = await approveAction(pool, ownerId, params.data.id, body.data)
      const briefing = await synthesizeBriefing(pool, ownerId)
      await notifyOwnerEvent(pool, ownerId, 'briefing', {
        ambientState: briefing.ambientState,
        summary: briefing.summary,
        payload: { pendingDecisions: briefing.pulse.pendingDecisions },
      })
      return { ...result, briefing }
    } catch (error) {
      return sendAutonomyError(reply, error)
    }
  })

  app.post('/api/actions/:id/dismiss', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const params = uuidParamSchema.safeParse(request.params)
    if (!params.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-action-id', error: 'Mã hành động không hợp lệ.' })
    }
    const body = ActionDismissRequestSchema.safeParse(request.body ?? {})
    if (!body.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-request', error: 'Dữ liệu từ chối không hợp lệ.' })
    }
    try {
      const result = await dismissAction(pool, ownerId, params.data.id, body.data)
      const briefing = await synthesizeBriefing(pool, ownerId)
      await notifyOwnerEvent(pool, ownerId, 'briefing', {
        ambientState: briefing.ambientState,
        summary: briefing.summary,
        payload: { pendingDecisions: briefing.pulse.pendingDecisions },
      })
      return { ...result, briefing }
    } catch (error) {
      return sendAutonomyError(reply, error)
    }
  })

  app.post('/api/actions/:id/undo', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const params = uuidParamSchema.safeParse(request.params)
    if (!params.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-action-id', error: 'Mã hành động không hợp lệ.' })
    }
    try {
      const result = await undoAction(pool, ownerId, params.data.id)
      const briefing = await synthesizeBriefing(pool, ownerId)
      await notifyOwnerEvent(pool, ownerId, 'briefing', {
        ambientState: briefing.ambientState,
        summary: briefing.summary,
        payload: { pendingDecisions: briefing.pulse.pendingDecisions },
      })
      return { ...result, briefing }
    } catch (error) {
      return sendAutonomyError(reply, error)
    }
  })

  app.post('/api/actions/batch', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const body = BatchActionRequestSchema.safeParse(request.body)
    if (!body.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-batch-request', error: 'Danh sách duyệt theo lô không hợp lệ.' })
    }
    try {
      const result = await batchApproveActions(pool, ownerId, body.data.ids)
      const briefing = await synthesizeBriefing(pool, ownerId)
      await notifyOwnerEvent(pool, ownerId, 'briefing', {
        ambientState: briefing.ambientState,
        summary: briefing.summary,
        payload: { pendingDecisions: briefing.pulse.pendingDecisions },
      })
      return { ...result, briefing }
    } catch (error) {
      return sendAutonomyError(reply, error)
    }
  })

  app.get('/api/autonomy', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    return listPolicies(pool, ownerId)
  })

  app.patch('/api/autonomy', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const body = UpdateAutonomyRequestSchema.safeParse(request.body)
    if (!body.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-autonomy-policy', error: 'Cấu hình quyền tự chủ không hợp lệ.' })
    }
    try {
      const policy = await updatePolicy(pool, ownerId, body.data)
      const all = await listPolicies(pool, ownerId)
      const briefing = await synthesizeBriefing(pool, ownerId)
      await notifyOwnerEvent(pool, ownerId, 'briefing', {
        ambientState: briefing.ambientState,
        summary: briefing.summary,
        payload: { pendingDecisions: briefing.pulse.pendingDecisions },
      })
      return { policy, mode: policy.mode, actionClass: policy.actionClass, ...all, briefing }
    } catch (error) {
      return sendAutonomyError(reply, error)
    }
  })

  app.get('/api/proactive/silent-log', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const parsed = silentLogQuerySchema.safeParse(request.query ?? {})
    const limit = parsed.success ? parsed.data.limit : 30
    return listSilentLog(pool, ownerId, limit)
  })

  return { sse }
}
