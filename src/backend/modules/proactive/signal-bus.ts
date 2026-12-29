import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import {
  LifeDomainSchema,
  SignalSeveritySchema,
  type LifeDomain,
  type LifeSignal,
  type ProactiveSseEvent,
  type SignalSeverity,
} from '../../../shared/proactive.ts'

export type DbQueryable = Pool | PoolClient

export const PROACTIVE_NOTIFY_CHANNEL = 'papa_owner_events'
export const SIGNAL_DISPATCH_QUEUE = 'papa-signal-dispatch'
export const BRIEFING_SYNTH_QUEUE = 'papa-briefing-synth'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string | null | undefined): value is string {
  return Boolean(value && UUID_RE.test(value))
}

const poolBossMap = new WeakMap<object, PgBoss>()
const localFallbackListeners = new Set<(event: ProactiveSseEvent) => void>()

export function attachProactiveBoss(pool: Pool, boss: PgBoss | null | undefined) {
  if (boss) {
    poolBossMap.set(pool, boss)
  }
}

export function getAttachedProactiveBoss(db: DbQueryable): PgBoss | undefined {
  return poolBossMap.get(db)
}

export function subscribeLocalOwnerEvents(listener: (event: ProactiveSseEvent) => void) {
  localFallbackListeners.add(listener)
  return () => {
    localFallbackListeners.delete(listener)
  }
}

export function publishLocalOwnerEvent(event: ProactiveSseEvent) {
  for (const listener of localFallbackListeners) {
    try {
      listener(event)
    } catch {
      // Never let a broken subscriber interrupt signal emission.
    }
  }
}

export type NotifyEventExtras = {
  id?: string
  domain?: LifeDomain
  signalType?: string
  severity?: SignalSeverity
  ambientState?: SignalSeverity
  actionId?: string
  title?: string
  summary?: string
  payload?: Record<string, unknown>
}

function serializeNotifyPayload(event: ProactiveSseEvent): string {
  const full = JSON.stringify(event)
  if (Buffer.byteLength(full, 'utf8') <= 7200) return full
  const compact: ProactiveSseEvent = {
    id: event.id,
    type: event.type,
    ownerId: event.ownerId,
    ...(event.domain ? { domain: event.domain } : {}),
    ...(event.signalType ? { signalType: event.signalType } : {}),
    ...(event.severity ? { severity: event.severity } : {}),
    ...(event.ambientState ? { ambientState: event.ambientState } : {}),
    ...(event.actionId ? { actionId: event.actionId } : {}),
    ...(event.title ? { title: event.title.slice(0, 140) } : {}),
    ...(event.summary ? { summary: event.summary.slice(0, 220) } : {}),
    timestamp: event.timestamp,
  }
  return JSON.stringify(compact)
}

export function isPool(db: DbQueryable): db is Pool {
  return 'totalCount' in db && typeof (db as Pool).connect === 'function'
}

export async function notifyOwnerEvent(
  db: DbQueryable,
  ownerId: string,
  type: ProactiveSseEvent['type'],
  extras: NotifyEventExtras = {},
): Promise<ProactiveSseEvent> {
  const event: ProactiveSseEvent = {
    id: extras.id ?? randomUUID(),
    type,
    ownerId,
    ...(extras.domain ? { domain: extras.domain } : {}),
    ...(extras.signalType ? { signalType: extras.signalType } : {}),
    ...(extras.severity ? { severity: extras.severity } : {}),
    ...(extras.ambientState ? { ambientState: extras.ambientState } : {}),
    ...(extras.actionId ? { actionId: extras.actionId } : {}),
    ...(extras.title ? { title: extras.title } : {}),
    ...(extras.summary ? { summary: extras.summary } : {}),
    ...(extras.payload ? { payload: extras.payload } : {}),
    timestamp: new Date().toISOString(),
  }
  const serialized = serializeNotifyPayload(event)
  await db.query('SELECT pg_notify($1, $2)', [PROACTIVE_NOTIFY_CHANNEL, serialized])
  // Only fan out in-process when invoked on a Pool (auto-committed). Inside a PoolClient
  // transaction, wait for COMMIT via PostgreSQL LISTEN/NOTIFY so rolled-back writes never leak.
  if (isPool(db)) {
    publishLocalOwnerEvent(event)
  }
  return event
}

export type EmitLifeSignalInput = {
  ownerId: string
  domain: LifeDomain
  signalType: string
  entityId?: string | null
  severity?: SignalSeverity
  payload?: Record<string, unknown>
  dedupeKey?: string
  expiresAt?: string | Date | null
}

export type EmitLifeSignalOptions = {
  boss?: PgBoss | null
  skipNotify?: boolean
  skipEnqueue?: boolean
  refreshOnConflict?: boolean
}

type SignalRow = {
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
}

export function mapSignalRow(row: SignalRow): LifeSignal {
  const parsedDomain = LifeDomainSchema.safeParse(row.domain)
  const parsedSeverity = SignalSeveritySchema.safeParse(row.severity)
  return {
    id: row.id,
    ownerId: row.owner_id,
    domain: parsedDomain.success ? parsedDomain.data : 'system',
    signalType: row.signal_type,
    entityId: row.entity_id,
    severity: parsedSeverity.success ? parsedSeverity.data : 'calm',
    payload: row.payload && typeof row.payload === 'object' ? row.payload : {},
    dedupeKey: row.dedupe_key,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    consumedAt: row.consumed_at ? row.consumed_at.toISOString() : null,
  }
}

async function hasPgBossQueue(db: DbQueryable, queueName: string): Promise<boolean> {
  const {
    rows: [reg],
  } = await db.query<{ present: boolean }>(
    "SELECT to_regclass('pgboss.queue') IS NOT NULL AS present",
  )
  if (!reg?.present) return false
  const {
    rows: [queue],
  } = await db.query<{ present: boolean }>(
    'SELECT EXISTS(SELECT 1 FROM pgboss.queue WHERE name = $1) AS present',
    [queueName],
  )
  return Boolean(queue?.present)
}

export async function emitLifeSignal(
  db: DbQueryable,
  input: EmitLifeSignalInput,
  opts: EmitLifeSignalOptions = {},
): Promise<{ signal: LifeSignal; created: boolean }> {
  const domain = LifeDomainSchema.parse(input.domain)
  const severity = SignalSeveritySchema.parse(input.severity ?? 'attention')
  const signalType = input.signalType.trim()
  if (!signalType) throw new Error('signalType is required')
  const entityId = input.entityId ?? null
  const payload = input.payload ?? {}
  const dedupeKey = input.dedupeKey?.trim() || `${domain}:${signalType}:${entityId ?? randomUUID()}`
  const expiresAt =
    input.expiresAt instanceof Date ? input.expiresAt.toISOString() : (input.expiresAt ?? null)

  let row: SignalRow | undefined
  let created = false

  if (opts.refreshOnConflict) {
    const result = await db.query<SignalRow>(
      `INSERT INTO life_signals
         (owner_id, domain, signal_type, entity_id, severity, payload, dedupe_key, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
       ON CONFLICT (owner_id, dedupe_key) DO UPDATE SET
         domain = EXCLUDED.domain,
         signal_type = EXCLUDED.signal_type,
         entity_id = EXCLUDED.entity_id,
         severity = EXCLUDED.severity,
         payload = EXCLUDED.payload,
         expires_at = EXCLUDED.expires_at,
         consumed_at = NULL,
         created_at = now()
       RETURNING id, owner_id, domain, signal_type, entity_id, severity, payload,
         dedupe_key, created_at, expires_at, consumed_at`,
      [
        input.ownerId,
        domain,
        signalType,
        entityId,
        severity,
        JSON.stringify(payload),
        dedupeKey,
        expiresAt,
      ],
    )
    row = result.rows[0]
    created = true
  } else {
    const inserted = await db.query<SignalRow>(
      `INSERT INTO life_signals
         (owner_id, domain, signal_type, entity_id, severity, payload, dedupe_key, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
       ON CONFLICT (owner_id, dedupe_key) DO NOTHING
       RETURNING id, owner_id, domain, signal_type, entity_id, severity, payload,
         dedupe_key, created_at, expires_at, consumed_at`,
      [
        input.ownerId,
        domain,
        signalType,
        entityId,
        severity,
        JSON.stringify(payload),
        dedupeKey,
        expiresAt,
      ],
    )
    if (inserted.rows[0]) {
      row = inserted.rows[0]
      created = true
    } else {
      const existing = await db.query<SignalRow>(
        `SELECT id, owner_id, domain, signal_type, entity_id, severity, payload,
           dedupe_key, created_at, expires_at, consumed_at
         FROM life_signals
         WHERE owner_id = $1 AND dedupe_key = $2`,
        [input.ownerId, dedupeKey],
      )
      row = existing.rows[0]
    }
  }

  if (!row) {
    throw new Error('Failed to persist life signal')
  }

  const signal = mapSignalRow(row)

  if (created) {
    if (!opts.skipNotify) {
      await notifyOwnerEvent(db, input.ownerId, 'signal', {
        id: signal.id,
        domain: signal.domain,
        signalType: signal.signalType,
        severity: signal.severity,
        payload: {
          entityId: signal.entityId,
          dedupeKey: signal.dedupeKey,
        },
      })
    }

    const boss = opts.boss ?? getAttachedProactiveBoss(db)
    if (boss && !opts.skipEnqueue) {
      const queueReady = await hasPgBossQueue(db, SIGNAL_DISPATCH_QUEUE)
      if (queueReady) {
        await boss.send(
          SIGNAL_DISPATCH_QUEUE,
          { signalId: signal.id, ownerId: input.ownerId },
          {
            retryLimit: 2,
            retryDelay: 10,
            db: { executeSql: (sql: string, values?: unknown[]) => db.query(sql, values) },
          },
        )
      }
    }
  }

  return { signal, created }
}
