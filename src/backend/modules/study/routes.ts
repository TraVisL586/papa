import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import { redactSecrets } from '../byok/crypto.ts'
import { ByokError, validateSafeEndpointUrl } from '../byok/providers.ts'
import {
  STUDY_SYNC_QUEUE,
  createIcsFeedFromRaw,
  listUpcomingDeadlines,
  mapFeedRow,
  syncRemoteIcsFeed,
  type StudyDeadlineRow,
  type StudyFeedRow,
  mapDeadlineRow,
} from './service.ts'

const CreateFeedSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    feedUrl: z.string().trim().max(1000).optional(),
    rawIcs: z.string().min(20).max(500_000).optional(),
    syncIntervalMinutes: z.number().int().min(15).max(1440).default(60),
  })
  .strict()
  .refine((v) => Boolean(v.feedUrl || v.rawIcs), 'Provide either feedUrl or rawIcs')

const UpdateDeadlineSchema = z
  .object({
    status: z.enum(['upcoming', 'completed', 'dismissed']),
  })
  .strict()

const idParamSchema = z.object({ id: z.string().uuid() })

export function registerStudyModule(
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
        await boss.createQueue(STUDY_SYNC_QUEUE)
        await boss.work(STUDY_SYNC_QUEUE, { pollingIntervalSeconds: 30 }, async () => {
          const { rows } = await pool.query<{ id: string; owner_id: string }>(
            `SELECT id, owner_id FROM study_ics_feeds
             WHERE enabled = true AND source_kind = 'url'
               AND (last_synced_at IS NULL OR last_synced_at + make_interval(mins => sync_interval_minutes) <= now())
             LIMIT 10`,
          )
          for (const row of rows) {
            await syncRemoteIcsFeed(pool, row.owner_id, row.id, { boss }).catch(() => {})
          }
        })
        await boss.schedule(STUDY_SYNC_QUEUE, '*/15 * * * *')
      } catch (err) {
        app.log.warn(
          { errorName: err instanceof Error ? err.name : 'Error' },
          'Failed to initialize study ICS sync queue',
        )
      }
    })
  }

  app.get('/api/study/feeds', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { feeds: [] }
    const ownerId = resolveOwnerId(request, reply)
    const { rows } = await pool.query<StudyFeedRow>(
      'SELECT * FROM study_ics_feeds WHERE owner_id = $1 ORDER BY created_at DESC',
      [ownerId],
    )
    return { feeds: rows.map(mapFeedRow) }
  })

  app.post('/api/study/feeds', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const parsed = CreateFeedSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'invalid-feed',
        error: 'Vui lòng cung cấp URL .ics hợp lệ hoặc dán nội dung file .ics.',
      })
    }
    const input = parsed.data

    if (input.rawIcs) {
      const created = await createIcsFeedFromRaw(pool, ownerId, input.label, input.rawIcs, { boss })
      return reply.code(201).send(created)
    }

    let safeUrl: string
    try {
      safeUrl = validateSafeEndpointUrl(input.feedUrl!, { allowLoopback: false })
    } catch (err) {
      if (err instanceof ByokError) {
        return reply.code(err.statusCode).send({ code: err.code, error: err.message })
      }
      throw err
    }

    const id = randomUUID()
    await pool.query<StudyFeedRow>(
      `INSERT INTO study_ics_feeds (id, owner_id, label, feed_url, source_kind, sync_interval_minutes, enabled)
       VALUES ($1::uuid, $2, $3, $4, 'url', $5, true)
       RETURNING *`,
      [id, ownerId, input.label, safeUrl, input.syncIntervalMinutes],
    )

    try {
      const syncResult = await syncRemoteIcsFeed(pool, ownerId, id, { boss })
      const {
        rows: [refreshed],
      } = await pool.query<StudyFeedRow>(
        'SELECT * FROM study_ics_feeds WHERE id = $1::uuid AND owner_id = $2',
        [id, ownerId],
      )
      return reply.code(201).send({ feed: mapFeedRow(refreshed), ...syncResult })
    } catch {
      const {
        rows: [refreshed],
      } = await pool.query<StudyFeedRow>(
        'SELECT * FROM study_ics_feeds WHERE id = $1::uuid AND owner_id = $2',
        [id, ownerId],
      )
      return reply.code(201).send({
        feed: mapFeedRow(refreshed),
        upserted: 0,
        signaled: 0,
        totalParsed: 0,
        warning: 'Đã lưu lịch nhưng chưa đồng bộ được ngay. Kiểm tra lại URL .ics.',
      })
    }
  })

  app.post('/api/study/feeds/:id/sync', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })
    try {
      return await syncRemoteIcsFeed(pool, ownerId, params.data.id, { boss })
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Chưa đồng bộ được lịch .ics.'
      const safeMsg = redactSecrets(
        rawMsg.replace(/https?:\/\/[^\s?#]+[?#][^\s]*/gi, '[redacted-url]'),
        [],
      ).slice(0, 200)
      return reply.code(502).send({
        code: 'sync-failed',
        error: safeMsg,
      })
    }
  })

  app.delete('/api/study/feeds/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })
    const { rowCount } = await pool.query(
      'DELETE FROM study_ics_feeds WHERE id = $1::uuid AND owner_id = $2',
      [params.data.id, ownerId],
    )
    if (!rowCount) return reply.code(404).send({ code: 'not-found' })
    return { ok: true }
  })

  app.get('/api/study/deadlines', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { deadlines: [] }
    const ownerId = resolveOwnerId(request, reply)
    const includeDone = (request.query as { all?: string } | undefined)?.all === '1'
    const deadlines = await listUpcomingDeadlines(pool, ownerId, { includeDone })
    return { deadlines }
  })

  app.patch('/api/study/deadlines/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    const body = UpdateDeadlineSchema.safeParse(request.body)
    if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-request' })
    const {
      rows: [updated],
    } = await pool.query<StudyDeadlineRow>(
      `UPDATE study_deadlines
       SET status = $3, updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING *`,
      [params.data.id, ownerId, body.data.status],
    )
    if (!updated) return reply.code(404).send({ code: 'not-found' })
    return { deadline: mapDeadlineRow(updated) }
  })
}
