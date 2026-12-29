import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import pg from 'pg'
import type { Pool } from 'pg'
import { ProactiveSseEventSchema, type ProactiveSseEvent } from '../../../shared/proactive.ts'
import {
  PROACTIVE_NOTIFY_CHANNEL,
  isUuid,
  mapSignalRow,
  subscribeLocalOwnerEvents,
} from './signal-bus.ts'

export type RegisterProactiveSseOptions = {
  pool: Pool
  resolveOwnerId: (request: FastifyRequest, reply: FastifyReply) => string
  connectionString?: string
  heartbeatMs?: number
}

type ClientEntry = {
  res: ServerResponse
  seenIds: Set<string>
}

function writeSseFrame(res: ServerResponse, eventName: string, id: string, data: unknown) {
  if (res.writableEnded || res.destroyed) return
  const safeId = id.replace(/[\r\n]/g, '')
  const safeEvent = eventName.replace(/[\r\n]/g, '')
  try {
    res.write(`id: ${safeId}\nevent: ${safeEvent}\ndata: ${JSON.stringify(data)}\n\n`)
  } catch {
    // Ignore write errors on closing sockets; close handler cleans up.
  }
}

function resolveClientConfig(pool: Pool, connectionString?: string): pg.ClientConfig {
  if (connectionString) return { connectionString }
  const poolOptions = (pool as unknown as { options?: pg.ClientConfig }).options
  if (poolOptions && (poolOptions.connectionString || poolOptions.host || poolOptions.database)) {
    return {
      connectionString: poolOptions.connectionString,
      host: poolOptions.host,
      port: poolOptions.port,
      user: poolOptions.user,
      password: poolOptions.password,
      database: poolOptions.database,
      ssl: poolOptions.ssl,
    }
  }
  return { connectionString: process.env.DATABASE_URL }
}

export function registerProactiveSse(app: FastifyInstance, options: RegisterProactiveSseOptions) {
  const { pool, resolveOwnerId } = options
  const heartbeatMs = options.heartbeatMs ?? 25_000
  const clientsByOwner = new Map<string, Set<ClientEntry>>()
  let listenClient: pg.Client | null = null
  let listenConnected = false
  let closing = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0

  function deliverToOwner(event: ProactiveSseEvent) {
    const entries = clientsByOwner.get(event.ownerId)
    if (!entries || entries.size === 0) return
    for (const entry of entries) {
      if (entry.seenIds.has(event.id)) continue
      entry.seenIds.add(event.id)
      if (entry.seenIds.size > 200) {
        const oldest = entry.seenIds.values().next().value
        if (oldest) entry.seenIds.delete(oldest)
      }
      writeSseFrame(entry.res, event.type, event.id, event)
    }
  }

  function scheduleReconnect() {
    if (closing || reconnectTimer) return
    const delayMs = Math.min(15_000, 500 * 2 ** Math.min(reconnectAttempt, 5))
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connectListener()
    }, delayMs)
    reconnectTimer.unref?.()
  }

  async function connectListener() {
    if (closing) return
    const config = resolveClientConfig(pool, options.connectionString)
    if (!config.connectionString && !config.host && !config.database) return

    if (listenClient) {
      const previousClient = listenClient
      listenClient = null
      listenConnected = false
      void previousClient.end().catch(() => {})
    }

    const client = new pg.Client(config)
    listenClient = client

    client.on('notification', (msg) => {
      if (msg.channel !== PROACTIVE_NOTIFY_CHANNEL || !msg.payload) return
      try {
        const parsed = ProactiveSseEventSchema.safeParse(JSON.parse(msg.payload))
        if (parsed.success) {
          deliverToOwner(parsed.data)
        }
      } catch {
        // Ignore malformed NOTIFY payloads.
      }
    })

    client.on('error', (error) => {
      listenConnected = false
      if (!closing) {
        app.log.warn(
          { errorName: error.name },
          'Proactive SSE listener error; scheduling reconnect',
        )
        scheduleReconnect()
      }
    })

    client.on('end', () => {
      listenConnected = false
      if (listenClient === client) listenClient = null
      if (!closing) scheduleReconnect()
    })

    try {
      await client.connect()
      await client.query(`LISTEN ${PROACTIVE_NOTIFY_CHANNEL}`)
      listenConnected = true
      reconnectAttempt = 0
    } catch (error) {
      listenConnected = false
      if (listenClient === client) listenClient = null
      try {
        await client.end()
      } catch {}
      if (!closing) {
        app.log.warn(
          { errorName: error instanceof Error ? error.name : 'Error' },
          'Failed to open proactive SSE LISTEN client',
        )
        scheduleReconnect()
      }
    }
  }

  // Fallback local delivery ONLY when dedicated PG LISTEN client is not connected yet.
  const unsubscribeLocal = subscribeLocalOwnerEvents((event) => {
    if (!listenConnected) {
      deliverToOwner(event)
    }
  })

  const heartbeatTimer = setInterval(() => {
    for (const entries of clientsByOwner.values()) {
      for (const entry of entries) {
        if (entry.res.writableEnded || entry.res.destroyed) continue
        try {
          entry.res.write(': ping\n\n')
        } catch {}
      }
    }
  }, heartbeatMs)
  heartbeatTimer.unref?.()

  function closeAllClients() {
    for (const entries of clientsByOwner.values()) {
      for (const entry of entries) {
        try {
          entry.res.end()
        } catch {}
        try {
          entry.res.socket?.destroy()
        } catch {}
      }
    }
    clientsByOwner.clear()
  }

  app.addHook('onReady', async () => {
    await connectListener()
  })

  // Close active SSE streams BEFORE Fastify's server.close() waits for open HTTP sockets.
  app.addHook('preClose', async () => {
    closing = true
    unsubscribeLocal()
    clearInterval(heartbeatTimer)
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    closeAllClients()
  })

  app.addHook('onClose', async () => {
    closing = true
    unsubscribeLocal()
    clearInterval(heartbeatTimer)
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    closeAllClients()
    if (listenClient) {
      const client = listenClient
      listenClient = null
      listenConnected = false
      try {
        await client.end()
      } catch {}
    }
  })

  app.get('/api/events', async (request, reply) => {
    const ownerId = resolveOwnerId(request, reply)
    const headerLastId = request.headers['last-event-id']
    const queryLastId = (request.query as Record<string, unknown> | undefined)?.lastEventId
    const rawLastEventId =
      typeof headerLastId === 'string'
        ? headerLastId.trim()
        : typeof queryLastId === 'string'
          ? queryLastId.trim()
          : null

    const headers: Record<string, string | string[]> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    }
    const existingSetCookie = reply.getHeader('Set-Cookie')
    if (existingSetCookie) {
      headers['Set-Cookie'] = Array.isArray(existingSetCookie)
        ? existingSetCookie.map(String)
        : String(existingSetCookie)
    }

    reply.hijack()
    reply.raw.writeHead(200, headers)

    const entry: ClientEntry = { res: reply.raw, seenIds: new Set() }
    let ownerSet = clientsByOwner.get(ownerId)
    if (!ownerSet) {
      ownerSet = new Set()
      clientsByOwner.set(ownerId, ownerSet)
    }
    ownerSet.add(entry)

    const cleanup = () => {
      const set = clientsByOwner.get(ownerId)
      if (!set) return
      set.delete(entry)
      if (set.size === 0) clientsByOwner.delete(ownerId)
    }
    request.raw.on('close', cleanup)
    request.raw.on('error', cleanup)
    reply.raw.on('close', cleanup)
    reply.raw.on('error', cleanup)

    const connectedEvent: ProactiveSseEvent = {
      id: randomUUID(),
      type: 'connected',
      ownerId,
      timestamp: new Date().toISOString(),
    }
    writeSseFrame(reply.raw, 'connected', connectedEvent.id, connectedEvent)

    if (rawLastEventId && isUuid(rawLastEventId)) {
      try {
        const { rows } = await pool.query<{
          id: string
          owner_id: string
          domain: string
          signal_type: string
          entity_id: string | null
          severity: string
          payload: Record<string, unknown>
          dedupe_key: string
          created_at: Date
          expires_at: Date | null
          consumed_at: Date | null
        }>(
          `WITH anchor AS (
             SELECT created_at, id
             FROM life_signals
             WHERE owner_id = $1 AND id = $2::uuid
             LIMIT 1
           )
           SELECT s.id, s.owner_id, s.domain, s.signal_type, s.entity_id, s.severity, s.payload,
             s.dedupe_key, s.created_at, s.expires_at, s.consumed_at
           FROM life_signals s
           JOIN anchor a ON (s.created_at, s.id) > (a.created_at, a.id)
           WHERE s.owner_id = $1
           ORDER BY s.created_at ASC, s.id ASC
           LIMIT 50`,
          [ownerId, rawLastEventId],
        )
        for (const row of rows) {
          const signal = mapSignalRow(row)
          const replayEvent: ProactiveSseEvent = {
            id: signal.id,
            type: 'signal',
            ownerId: signal.ownerId,
            domain: signal.domain,
            signalType: signal.signalType,
            severity: signal.severity,
            payload: { entityId: signal.entityId, dedupeKey: signal.dedupeKey, replayed: true },
            timestamp: signal.createdAt,
          }
          if (entry.seenIds.has(replayEvent.id)) continue
          entry.seenIds.add(replayEvent.id)
          if (entry.seenIds.size > 200) {
            const oldest = entry.seenIds.values().next().value
            if (oldest) entry.seenIds.delete(oldest)
          }
          writeSseFrame(reply.raw, 'signal', replayEvent.id, replayEvent)
        }
      } catch {
        // Ignore replay query errors on transient DB states.
      }
    }
  })

  return {
    activeConnectionCount: () => {
      let total = 0
      for (const set of clientsByOwner.values()) total += set.size
      return total
    },
  }
}
