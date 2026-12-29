import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { createPretixClient, PretixClientError } from './pretix.mjs'
import { createWorkshopProactive } from './proactive.mjs'
import { createWorkshopService, WorkshopServiceError } from './service.mjs'

const createRegistrationSchema = z
  .object({
    eventSlug: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9._-]*$/i),
    itemId: z.number().int().positive().safe().optional(),
    attendeeName: z.string().trim().min(1).max(120),
    attendeeEmail: z.string().trim().email().max(160),
    idempotencyKey: z
      .string()
      .trim()
      .min(8)
      .max(120)
      .regex(/^[\w.:-]+$/)
      .optional(),
  })
  .strict()

const profileSchema = z
  .object({
    preferredKeywords: z.array(z.string().trim().min(1).max(60)).max(12),
    maxBudgetVnd: z.number().int().nonnegative().safe().nullable().optional(),
  })
  .strict()

const watchSchema = z
  .object({
    eventSlug: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9._-]*$/i),
    state: z.enum(['interested', 'dismissed']),
  })
  .strict()

const proactiveQueue = 'workshop-proactive-scan'
const scanGroup = { id: proactiveQueue }

function continuationId(jobId, after) {
  const hash = createHash('sha256')
    .update(jobId + ':' + after)
    .digest('hex')
    .slice(0, 32)
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    hash.slice(12, 16),
    hash.slice(16, 20),
    hash.slice(20),
  ].join('-')
}

const idempotencyHeaderSchema = z
  .string()
  .trim()
  .min(8)
  .max(120)
  .regex(/^[\w.:-]+$/)

function sendError(reply, error, logger) {
  if (error instanceof PretixClientError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code })
  }
  if (error instanceof WorkshopServiceError) {
    return reply.code(error.statusCode).send({
      error: error.message,
      code: error.code,
      ...(error.path ? { path: error.path } : {}),
      ...(error.registrationId ? { registrationId: error.registrationId } : {}),
    })
  }
  logger?.error?.({ err: error }, 'Unhandled workshop route error')
  return reply.code(500).send({ error: 'Có lỗi nội bộ khi xử lý sự kiện thử.' })
}

/**
 * Register Pretix Test Mode workshop discovery and registration routes.
 * @param {import('fastify').FastifyInstance} app
 * @param {(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) => string} guest
 * @param {any} pool
 * @param {any} notifications
 * @param {{ pretix?: ReturnType<typeof createPretixClient>, pretixBaseUrl?: string, pretixOrganizer?: string, pretixApiToken?: string, cacheTtlMs?: number, timeoutMs?: number, fetch?: typeof fetch, proactiveRankModel?: any, requireAccount?: boolean, onSignalTx?: (client: any, input: any) => Promise<void> | void }} [options]
 */
export function registerWorkshop(app, guest, pool, notifications, options = {}) {
  const pretix =
    options.pretix ??
    createPretixClient({
      baseUrl:
        typeof options.pretixBaseUrl === 'string' || options.pretixBaseUrl === ''
          ? options.pretixBaseUrl
          : undefined,
      organizer:
        typeof options.pretixOrganizer === 'string' || options.pretixOrganizer === ''
          ? options.pretixOrganizer
          : undefined,
      apiToken:
        typeof options.pretixApiToken === 'string' || options.pretixApiToken === ''
          ? options.pretixApiToken
          : undefined,
      cacheTtlMs: typeof options.cacheTtlMs === 'number' ? options.cacheTtlMs : undefined,
      timeoutMs: typeof options.timeoutMs === 'number' ? options.timeoutMs : undefined,
      fetch: typeof options.fetch === 'function' ? options.fetch : undefined,
      logger: app.log,
    })

  const service = createWorkshopService({
    pool,
    pretix,
    notifications,
    logger: app.log,
    onSignalTx: options.onSignalTx,
  })

  const proactive = createWorkshopProactive({
    pool,
    pretix,
    notifications,
    logger: app.log,
    rankModel: options.proactiveRankModel,
    requireAccount: Boolean(options.requireAccount),
  })

  notifications?.registerCaseType?.('workshop', {
    path: (/** @type {string} */ id) => `/workshop/${id}`,
    owns: service.ownsRegistration,
  })

  let proactiveWorkerReady = false
  if (notifications?.boss && pool) {
    app.addHook('onReady', async () => {
      try {
        const {
          rows: [check],
        } = await pool.query(`SELECT to_regclass('public.workshop_watches') AS present`)
        if (!check?.present) return
        await notifications.boss.createQueue(proactiveQueue)
        if (process.env.PAPA_WORKER === '0') return
        await notifications.boss.work(
          proactiveQueue,
          { pollingIntervalSeconds: 2, groupConcurrency: 1 },
          async ([job]) => {
            if (typeof job.data?.sessionId === 'string' && job.data.sessionId) {
              return await proactive.evaluateSession(job.data.sessionId, {
                forceRefresh: Boolean(job.data?.forceRefresh),
              })
            }
            const summary = await proactive.sweepSessionPage({
              after: job.data?.after,
              signal: job.signal,
            })
            job.signal.throwIfAborted()
            if (summary.next) {
              // A retry of this job reuses the same ID if it has already queued the next page.
              await notifications.boss.send(
                proactiveQueue,
                { after: summary.next },
                {
                  id: continuationId(job.id, summary.next),
                  group: scanGroup,
                  priority: 1,
                },
              )
            }
            return summary
          },
        )
        await notifications.boss.schedule(
          proactiveQueue,
          '*/5 * * * *',
          {},
          { tz: 'Asia/Ho_Chi_Minh', group: scanGroup },
        )
        proactiveWorkerReady = true
      } catch (error) {
        app.log.warn({ err: error }, 'Workshop proactive pg-boss worker skipped during startup')
      }
    })
  }

  function scheduleProactiveForSession(sessionId, { forceRefresh = false, delaySeconds = 2 } = {}) {
    if (!proactiveWorkerReady || !notifications?.boss || !sessionId) return
    notifications.boss
      .send(
        proactiveQueue,
        { sessionId, forceRefresh },
        {
          group: scanGroup,
          priority: 1,
          startAfter: delaySeconds,
          singletonKey: `ws-session:${sessionId}`,
        },
      )
      .catch((error) => {
        app.log.warn(
          { err: error, sessionId },
          'Failed to enqueue workshop proactive scan for session',
        )
      })
  }

  app.get('/api/workshop/events', async (request, reply) => {
    const sessionId = guest(request, reply)
    const query = /** @type {Record<string, unknown> | undefined} */ (request.query)
    const forceRefresh = query?.refresh === '1'
    try {
      return await service.listEvents({ sessionId, forceRefresh })
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.get('/api/workshop/registrations', async (request, reply) => {
    const sessionId = guest(request, reply)
    try {
      return await service.listRegistrationsForSession(sessionId)
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/workshop/registrations', async (request, reply) => {
    const sessionId = guest(request, reply)
    const parsed = createRegistrationSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Thông tin đăng ký sự kiện chưa hợp lệ. Bạn kiểm tra lại họ tên và email thử nhé.',
        code: 'INVALID_WORKSHOP_REGISTRATION',
      })
    }

    const rawHeaderKey = request.headers['idempotency-key']
    let idempotencyKey = parsed.data.idempotencyKey
    if (!idempotencyKey && rawHeaderKey !== undefined) {
      const headerValue = Array.isArray(rawHeaderKey) ? rawHeaderKey[0] : rawHeaderKey
      const parsedHeader = idempotencyHeaderSchema.safeParse(headerValue)
      if (!parsedHeader.success) {
        return reply.code(400).send({
          error: 'Khóa chống bấm lặp không hợp lệ.',
          code: 'INVALID_IDEMPOTENCY_KEY',
        })
      }
      idempotencyKey = parsedHeader.data
    }

    try {
      const result = await service.createRegistration({
        sessionId,
        eventSlug: parsed.data.eventSlug,
        itemId: parsed.data.itemId,
        attendeeName: parsed.data.attendeeName,
        attendeeEmail: parsed.data.attendeeEmail,
        idempotencyKey,
      })
      return reply.code(result.reused ? 200 : 201).send(result)
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.get('/api/workshop/registrations/:id', async (request, reply) => {
    const sessionId = guest(request, reply)
    const params = /** @type {Record<string, string | undefined>} */ (request.params)
    try {
      const registration = await service.getRegistrationForSession(sessionId, params?.id ?? '')
      if (!registration) {
        return reply.code(404).send({
          error: 'Hồ sơ đăng ký không có hoặc không thuộc phiên trình duyệt này.',
          code: 'WORKSHOP_REGISTRATION_NOT_FOUND',
        })
      }
      return registration
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/workshop/registrations/:id/reconcile', async (request, reply) => {
    const sessionId = guest(request, reply)
    const params = /** @type {Record<string, string | undefined>} */ (request.params)
    try {
      const registration = await service.reconcileRegistrationForSession(
        sessionId,
        params?.id ?? '',
      )
      if (!registration) {
        return reply.code(404).send({
          error: 'Hồ sơ đăng ký không có hoặc không thuộc phiên trình duyệt này.',
          code: 'WORKSHOP_REGISTRATION_NOT_FOUND',
        })
      }
      return registration
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/workshop/registrations/:id/cancel', async (request, reply) => {
    const sessionId = guest(request, reply)
    const params = /** @type {Record<string, string | undefined>} */ (request.params)
    try {
      const registration = await service.cancelRegistrationForSession(sessionId, params?.id ?? '')
      if (!registration) {
        return reply.code(404).send({
          error: 'Hồ sơ đăng ký không có hoặc không thuộc phiên trình duyệt này.',
          code: 'WORKSHOP_REGISTRATION_NOT_FOUND',
        })
      }
      return registration
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/workshop/registrations/:id/calendar-synced', async (request, reply) => {
    const sessionId = guest(request, reply)
    const params = /** @type {Record<string, string | undefined>} */ (request.params)
    try {
      const registration = await service.markCalendarSyncedForSession(sessionId, params?.id ?? '')
      if (!registration) {
        return reply.code(404).send({
          error: 'Hồ sơ đăng ký không có hoặc không thuộc phiên trình duyệt này.',
          code: 'WORKSHOP_REGISTRATION_NOT_FOUND',
        })
      }
      return registration
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.get('/api/workshop/profile', async (request, reply) => {
    const sessionId = guest(request, reply)
    try {
      return await service.getProfileForSession(sessionId)
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/workshop/profile', async (request, reply) => {
    const sessionId = guest(request, reply)
    const parsed = profileSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Sở thích hoặc ngân sách sự kiện không hợp lệ.',
        code: 'INVALID_WORKSHOP_PROFILE',
      })
    }
    try {
      const saved = await service.updateProfileForSession(sessionId, parsed.data)
      scheduleProactiveForSession(sessionId)
      return saved
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.get('/api/workshop/watches', async (request, reply) => {
    const sessionId = guest(request, reply)
    try {
      return await service.listWatchesForSession(sessionId)
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/workshop/watches', async (request, reply) => {
    const sessionId = guest(request, reply)
    const parsed = watchSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Trạng thái quan tâm sự kiện không hợp lệ.',
        code: 'INVALID_WORKSHOP_WATCH',
      })
    }
    try {
      const saved = await service.setWatchStateForSession(sessionId, parsed.data)
      if (parsed.data.state === 'interested') {
        scheduleProactiveForSession(sessionId)
      }
      return saved
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.get('/api/workshop/watches/:id', async (request, reply) => {
    const sessionId = guest(request, reply)
    const params = /** @type {Record<string, string | undefined>} */ (request.params)
    try {
      const watch = await service.getWatchForSession(sessionId, params?.id ?? '')
      if (!watch) {
        return reply.code(404).send({
          error: 'Hồ sơ theo dõi sự kiện không có hoặc không thuộc phiên trình duyệt này.',
          code: 'WORKSHOP_WATCH_NOT_FOUND',
        })
      }
      return watch
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/workshop/proactive/run', async (request, reply) => {
    const sessionId = guest(request, reply)
    try {
      return await proactive.evaluateSession(sessionId, { forceRefresh: true })
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/workshop/webhooks/pretix', async (request, reply) => {
    const expectedSecret = (
      typeof options.pretixWebhookSecret === 'string'
        ? options.pretixWebhookSecret
        : process.env.PRETIX_WEBHOOK_SECRET || ''
    ).trim()
    if (!expectedSecret) {
      return reply.code(503).send({
        error: 'Pretix webhook chưa được cấu hình.',
        code: 'PRETIX_WEBHOOK_NOT_CONFIGURED',
      })
    }
    const authHeader = String(request.headers.authorization || '')
    const tokenHeader = String(request.headers['x-pretix-webhook-secret'] || '')
    const candidate = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : tokenHeader.trim()
    const a = Buffer.from(candidate, 'utf8')
    const b = Buffer.from(expectedSecret, 'utf8')
    if (a.length === 0 || a.length !== b.length || !timingSafeEqual(a, b)) {
      return reply.code(401).send({
        error: 'Chữ ký webhook Pretix không hợp lệ.',
        code: 'INVALID_PRETIX_WEBHOOK_SECRET',
      })
    }
    pretix.invalidateEventsCache()
    if (proactiveWorkerReady && notifications?.boss) {
      notifications.boss
        .send(proactiveQueue, {}, { group: scanGroup, priority: 1 })
        .catch((error) => {
          app.log.warn(
            { err: error },
            'Failed to enqueue workshop proactive sweep from Pretix webhook',
          )
        })
    }
    return { ok: true, cacheInvalidated: true }
  })

  return { pretix, service, proactive, scheduleProactiveForSession }
}
