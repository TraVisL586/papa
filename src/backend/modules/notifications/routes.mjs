import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { PgBoss } from 'pg-boss'
import webPush from 'web-push'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { trackBackgroundRunFailures } from '../../platform/jobs/repository.ts'

const queue = 'demo-notifications'
const pushQueue = 'actionable-inbox-push'
const cleanupQueue = 'papa-maintenance-cleanup'
const cleanupTables = [
  {
    table: 'push_delivery_receipts',
    sql: "DELETE FROM push_delivery_receipts WHERE created_at < now() - interval '30 days'",
  },
  {
    table: 'agent_chat_turns',
    sql: "DELETE FROM agent_chat_turns WHERE created_at <= now() - interval '30 days'",
  },
  { table: 'app_sessions', sql: 'DELETE FROM app_sessions WHERE expires_at <= now()' },
  {
    table: 'app_login_links',
    sql: "DELETE FROM app_login_links WHERE expires_at <= now() - interval '15 minutes'",
  },
  { table: 'app_oauth_states', sql: 'DELETE FROM app_oauth_states WHERE expires_at <= now()' },
  {
    table: 'app_auth_attempts',
    sql: "DELETE FROM app_auth_attempts WHERE created_at <= now() - interval '1 day'",
  },
  {
    table: 'appointment_calendar_authorizations',
    sql: 'DELETE FROM appointment_calendar_authorizations WHERE expires_at <= now()',
  },
]
const noticeSchema = z.object({
  sessionId: z.string().uuid(),
  caseKind: z.enum(['appointment', 'shopping', 'repayment', 'workshop', 'finance']),
  caseId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(600),
  path: z
    .string()
    .regex(/^\/[a-z0-9/-]+$/)
    .max(200),
  dedupeKey: z.string().trim().min(1).max(255),
  expiresAt: z.string().datetime().optional(),
})
const subscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(1500)
    .refine((value) => {
      const url = new URL(value)
      return (
        url.protocol === 'https:' &&
        !url.port &&
        !url.username &&
        !url.password &&
        /^(fcm\.googleapis\.com|jmt17\.google\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z\d-]+\.notify\.windows\.com)$/i.test(
          url.hostname,
        )
      )
    }),
  keys: z.object({
    p256dh: z.string().regex(/^[\w-]{87}$/),
    auth: z.string().regex(/^[\w-]{22}$/),
  }),
})

/**
 * @param {(request: import('fastify').FastifyRequest) => import('../../platform/auth/session.js').AccountSession | undefined} [accountSession]
 * @param {{ attentionGate?: (db: any, ownerId: string, input: any) => Promise<{ allowed: boolean, decision?: string, reason?: string }> }} [options]
 */
export function registerNotifications(app, guest, accountSession = () => undefined, options = {}) {
  const { attentionGate } = options ?? {}
  const url = process.env.DATABASE_URL
  if (!url) {
    app.get('/api/inbox', async () => ({ items: [], available: false }))
    return
  }
  const poolMax = Number(process.env.PG_POOL_MAX) || 12
  const pool = new pg.Pool({
    connectionString: url,
    max: poolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  })
  pool.on('error', (error) =>
    app.log.error(
      { errorName: error.name, errorCode: error.code },
      'PostgreSQL idle connection failed',
    ),
  )
  const bossDb = {
    executeSql: (text, values) => pool.query(text, values),
    poolCounts: () => ({
      max: poolMax,
      total: pool.totalCount,
      idle: pool.idleCount,
      waiting: pool.waitingCount,
    }),
  }
  const boss = new PgBoss({ db: bossDb, createSchema: false })
  boss.on('error', (error) =>
    app.log.error({ errorName: error.name, errorCode: error.code }, 'Background worker failed'),
  )
  const publicKey = process.env.VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  const pushEnabled = Boolean(publicKey && privateKey)
  const caseTypes = new Map()
  if (pushEnabled)
    webPush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:hello@papa.local',
      publicKey,
      privateKey,
    )

  async function runMaintenanceCleanup() {
    const { rows } = await pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [cleanupTables.map((item) => item.table)],
    )
    const existing = new Set(rows.map((row) => row.table_name))
    for (const item of cleanupTables) {
      if (existing.has(item.table)) await pool.query(item.sql)
    }
  }

  async function sendPush(recipient, id, message, expiresAt) {
    if (!pushEnabled) return
    const { rows } = await pool.query(
      `SELECT p.endpoint, p.subscription, p.session_id FROM push_subscriptions p
      LEFT JOIN app_sessions s ON s.id = p.session_id
      WHERE p.recipient = $1 AND (p.session_id IS NULL OR s.expires_at > now())
      AND NOT EXISTS (SELECT 1 FROM push_delivery_receipts d
        WHERE d.message_id = $2 AND d.recipient = p.recipient AND d.endpoint = p.endpoint)`,
      [recipient, id],
    )
    let retry
    for (let offset = 0; offset < rows.length; offset += 5) {
      const ttl = expiresAt
        ? Math.min(300, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000))
        : 300
      if (ttl <= 0) break
      await Promise.all(
        rows.slice(offset, offset + 5).map(async ({ endpoint, subscription, session_id }) => {
          let result = 'sent'
          try {
            await webPush.sendNotification(subscription, JSON.stringify({ ...message, tag: id }), {
              TTL: ttl,
              timeout: 8000,
              topic: id.replaceAll('-', ''),
            })
          } catch (error) {
            const { statusCode } = error
            if (statusCode === 404 || statusCode === 410) {
              await pool.query(
                `DELETE FROM push_subscriptions WHERE endpoint = $1 AND recipient = $2
              AND session_id IS NOT DISTINCT FROM $3`,
                [endpoint, recipient, session_id],
              )
              return
            }
            app.log.warn({ statusCode }, 'Web Push delivery failed')
            if (!(statusCode >= 400 && statusCode < 500) || [408, 425, 429].includes(statusCode)) {
              retry ??= error
              return
            }
            result = 'rejected'
          }
          await pool.query(
            `INSERT INTO push_delivery_receipts (message_id, recipient, endpoint, result)
          SELECT $1, recipient, endpoint, $5 FROM push_subscriptions
          WHERE recipient = $2 AND endpoint = $3 AND session_id IS NOT DISTINCT FROM $4
          ON CONFLICT DO NOTHING`,
            [id, recipient, endpoint, session_id, result],
          )
        }),
      )
    }
    if (retry) throw retry
  }

  async function enqueuePush(client, id) {
    if (pushEnabled) {
      const job = await boss.send(
        pushQueue,
        { id },
        {
          retryLimit: 3,
          retryDelay: 15,
          db: { executeSql: (sql, values) => client.query(sql, values) },
        },
      )
      if (!job) throw new Error('Could not queue inbox push')
    }
  }

  async function publish(client, recipient, message) {
    const id = randomUUID()
    await client.query(
      `INSERT INTO actionable_inbox (id, recipient, title, body, path)
      VALUES ($1, $2, $3, $4, $5)`,
      [id, recipient, message.title, message.body, message.path],
    )
    await enqueuePush(client, id)
  }

  function registerCaseType(caseKind, resolver) {
    if (caseTypes.has(caseKind)) throw new Error(`Inbox case type already registered: ${caseKind}`)
    caseTypes.set(caseKind, resolver)
  }

  async function publishNotice(client, input) {
    const { sessionId, caseKind, caseId, title, body, path, dedupeKey, expiresAt } =
      noticeSchema.parse(input)
    const resolver = caseTypes.get(caseKind)
    if (
      !resolver ||
      resolver.path(caseId) !== path ||
      !(await resolver.owns(client, sessionId, caseId))
    ) {
      throw new Error('Notice case or path is not available to this session')
    }
    const {
      rows: [created],
    } = await client.query(
      `INSERT INTO actionable_inbox
      (id, recipient, case_kind, case_id, title, body, path, dedupe_key, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (recipient, dedupe_key) WHERE dedupe_key IS NOT NULL
      DO NOTHING RETURNING id`,
      [randomUUID(), sessionId, caseKind, caseId, title, body, path, dedupeKey, expiresAt ?? null],
    )
    if (created) {
      let allowPush = true
      if (typeof attentionGate === 'function') {
        const domainMap = {
          appointment: 'personal',
          repayment: 'finance',
          finance: 'finance',
          shopping: 'shopping',
          workshop: 'workshop',
        }
        const urgent = caseKind === 'appointment' && dedupeKey.endsWith(':voice')
        const inTransaction = !('totalCount' in client && typeof client.connect === 'function')
        if (inTransaction) await client.query('SAVEPOINT papa_attention_gate')
        try {
          const decision = await attentionGate(client, sessionId, {
            signalType: `notice.${caseKind}`,
            domain: domainMap[caseKind] ?? 'system',
            severity: urgent ? 'urgent' : 'attention',
            title,
            urgentBreakthrough: urgent,
          })
          allowPush = decision?.allowed !== false
          if (inTransaction) await client.query('RELEASE SAVEPOINT papa_attention_gate')
        } catch (error) {
          if (inTransaction) await client.query('ROLLBACK TO SAVEPOINT papa_attention_gate')
          app.log.warn(
            { errorName: error?.name, caseKind },
            'Attention gate unavailable; delivering push normally',
          )
        }
      }
      if (allowPush) await enqueuePush(client, created.id)
      return { noticeId: created.id, created: true, pushAllowed: allowPush }
    }
    const {
      rows: [existing],
    } = await client.query(
      `SELECT id FROM actionable_inbox
      WHERE recipient = $1 AND dedupe_key = $2 AND case_kind = $3 AND case_id = $4`,
      [sessionId, dedupeKey, caseKind, caseId],
    )
    if (!existing) throw new Error('Notice key belongs to another case')
    return { noticeId: existing.id, created: false }
  }

  app.addHook('onReady', async () => {
    await transaction(pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('papa:pgboss-schema', 0))")
      const {
        rows: [schema],
      } = await client.query("SELECT to_regnamespace('pgboss') IS NOT NULL AS available")
      if (!schema.available) await client.query('CREATE SCHEMA IF NOT EXISTS pgboss')
    })
    await boss.start()
    await trackBackgroundRunFailures(pool, boss)
    await boss.createQueue(queue)
    await boss.createQueue(pushQueue)
    await boss.createQueue(cleanupQueue)
    if (process.env.PAPA_WORKER === '0') return
    const prod = process.env.NODE_ENV === 'production'
    await boss.work(pushQueue, { pollingIntervalSeconds: prod ? 5 : 1 }, async ([job]) => {
      const {
        rows: [message],
      } = await pool.query(
        `SELECT recipient, title, body, path, expires_at, case_kind, case_id,
        case_kind = 'appointment' AND dedupe_key LIKE '%:voice' AS urgent FROM actionable_inbox
        WHERE id = $1 AND (expires_at IS NULL OR expires_at > now())`,
        [job.data.id],
      )
      // A return/confirmation can arrive after inbox creation but before push retry.
      // Do not deliver an obsolete question from the queue.
      if (message && caseTypes.get(message.case_kind)?.present) {
        const current = await caseTypes
          .get(message.case_kind)
          .present(message.recipient, message.case_id)
        if (!current || current.status === 'closed') return
        if (current.message)
          message.body = (current.source === 'simulated' ? '[Mô phỏng] ' : '') + current.message
      }
      if (message)
        await sendPush(
          message.recipient,
          job.data.id,
          {
            title: message.title,
            body: message.body,
            path: message.path,
            urgent: message.urgent,
          },
          message.expires_at,
        )
    })
    await boss.work(queue, { pollingIntervalSeconds: prod ? 15 : 1 }, async ([job]) => {
      const { caseId } = job.data
      const {
        rows: [record],
      } = await pool.query('SELECT recipient FROM demo_cases WHERE id = $1', [caseId])
      if (!record) return
      await pool.query('INSERT INTO inbox_messages (case_id) VALUES ($1) ON CONFLICT DO NOTHING', [
        caseId,
      ])
      await sendPush(record.recipient, caseId, {
        title: 'Đến giờ xem hồ sơ thử',
        body: 'Bấm để mở trong PAPA.',
        path: '/viec/' + caseId,
      })
    })
    await boss.work(cleanupQueue, { pollingIntervalSeconds: prod ? 60 : 5 }, runMaintenanceCleanup)
    await boss.schedule(cleanupQueue, '0 */6 * * *')
  })
  app.addHook('onClose', async () => {
    try {
      await boss.stop({ close: false })
    } finally {
      await pool.end()
    }
  })

  app.get('/api/inbox', async (request, reply) => {
    const recipient = guest(request, reply)
    const selected = z.string().uuid().safeParse(request.query?.tin)
    const { rows } = await pool.query(
      `
      SELECT id, title, body, path, "sentAt", "caseKind", "caseId" FROM (
        SELECT c.id, 'Đến giờ xem hồ sơ thử' AS title, 'Dữ liệu thử' AS body,
          '/viec/' || c.id::text AS path, m.created_at AS "sentAt", 'demo'::text AS "caseKind", c.id AS "caseId" FROM inbox_messages m
        JOIN demo_cases c ON c.id = m.case_id WHERE c.recipient = $1
        UNION ALL
        SELECT id, title, body, path, created_at AS "sentAt", case_kind AS "caseKind", case_id AS "caseId" FROM actionable_inbox WHERE recipient = $1
      ) inbox ORDER BY (id = $2::uuid) DESC NULLS LAST, "sentAt" DESC, id LIMIT 50`,
      [recipient, selected.success ? selected.data : null],
    )
    // Optional domain-owned current context. Saved delivery text remains unchanged as history.
    const presented = new Set()
    const groups = new Map()
    // The selected link can put a historical notice first in the response.
    // The inbox thread displays the newest notice, so attach current context to that row.
    for (const item of [...rows].sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt))) {
      if (presented.has(item.path)) continue
      presented.add(item.path)
      const group = groups.get(item.caseKind) ?? []
      group.push(item)
      groups.set(item.caseKind, group)
    }
    await Promise.all(
      [...groups].map(async ([kind, items]) => {
        const resolver = caseTypes.get(kind)
        if (!resolver?.presentMany && !resolver?.present) return
        const unavailable = (item) => {
          if (kind === 'repayment')
            item.presentation = {
              subject: item.title,
              message:
                'Chưa kiểm lại được hồ sơ hiện tại. Mình giữ tin cũ trong lịch sử và chưa nhắc thu thêm.',
              source: 'simulated',
              status: 'closed',
              hidden: true,
              actionLabel: 'Xem hồ sơ',
            }
        }
        if (resolver.presentMany) {
          try {
            const result = await resolver.presentMany(
              recipient,
              items.map((item) => item.caseId),
            )
            for (const item of items) item.presentation = result[item.caseId] ?? null
          } catch {
            app.log.warn({ caseKind: kind }, 'Inbox current context unavailable')
            for (const item of items) unavailable(item)
          }
        } else {
          // Bound fallback concurrency; existing domain resolvers remain compatible.
          let cursor = 0
          await Promise.all(
            Array.from({ length: Math.min(4, items.length) }, async () => {
              while (cursor < items.length) {
                const item = items[cursor++]
                try {
                  item.presentation = await resolver.present(recipient, item.caseId)
                } catch {
                  app.log.warn({ caseKind: kind }, 'Inbox current context unavailable')
                  unavailable(item)
                }
              }
            }),
          )
        }
      }),
    )
    return { items: rows, available: true, publicKey: pushEnabled ? publicKey : null }
  })

  app.get('/api/cases/:id', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = z.string().uuid().safeParse(request.params.id)
    if (!id.success) return reply.code(404).send()
    const {
      rows: [record],
    } = await pool.query(
      `
      SELECT c.id, m.created_at AS "sentAt" FROM demo_cases c JOIN inbox_messages m ON c.id = m.case_id
      WHERE c.id = $1 AND c.recipient = $2`,
      [id.data, recipient],
    )
    if (!record) return reply.code(404).send()
    return record
  })

  app.post('/api/inbox/demo', async (request, reply) => {
    const recipient = guest(request, reply)
    const delay = z.number().int().min(0).max(120).safeParse(request.body?.delay)
    if (!delay.success) return reply.code(400).send()
    const caseId = randomUUID()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('INSERT INTO demo_cases (id, recipient) VALUES ($1, $2)', [
        caseId,
        recipient,
      ])
      const jobId = await boss.send(
        queue,
        { caseId },
        {
          startAfter: new Date(Date.now() + delay.data * 1000),
          retryLimit: 2,
          retryDelay: 10,
          db: { executeSql: (sql, values) => client.query(sql, values) },
        },
      )
      if (!jobId) throw new Error('Could not schedule demo notification')
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    return reply.code(202).send({ caseId })
  })

  app.get('/api/inbox/push-status', async (request, reply) => {
    const recipient = guest(request, reply)
    const {
      rows: [row],
    } = await pool.query(
      'SELECT count(*)::int AS devices FROM push_subscriptions WHERE recipient=$1',
      [recipient],
    )
    return { configured: pushEnabled, registered: row.devices > 0, devices: row.devices }
  })

  app.post('/api/inbox/subscriptions', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!pushEnabled) return reply.code(503).send()
    const subscription = subscriptionSchema.safeParse(request.body)
    if (!subscription.success) return reply.code(400).send()
    await pool.query(
      `
      INSERT INTO push_subscriptions (endpoint, recipient, subscription, session_id) VALUES ($1, $2, $3, $4)
      ON CONFLICT (endpoint) DO UPDATE SET recipient = EXCLUDED.recipient, subscription = EXCLUDED.subscription,
        session_id = EXCLUDED.session_id
    `,
      [
        subscription.data.endpoint,
        recipient,
        subscription.data,
        accountSession(request)?.id ?? null,
      ],
    )
    return reply.code(204).send()
  })
  return { pool, boss, publish, publishNotice, registerCaseType }
}
