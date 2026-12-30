import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import { transaction } from '../../platform/transaction.mjs'
import { redactSecrets } from '../byok/crypto.ts'
import { safeFetch, validateSafeEndpointUrl } from '../byok/providers.ts'
import { emitLifeSignal } from '../proactive/signal-bus.ts'
import { parseIcsDeadlines, type ParsedIcsDeadline } from './ics-parser.ts'

export const STUDY_SYNC_QUEUE = 'papa-study-ics-sync'

export type StudyFeedRow = {
  id: string
  owner_id: string
  label: string
  feed_url: string | null
  source_kind: 'url' | 'uploaded_ics'
  sync_interval_minutes: number
  enabled: boolean
  last_synced_at: Date | null
  last_error: string | null
  event_count: number
  created_at: Date
  updated_at: Date
}

export type StudyDeadlineRow = {
  id: string
  owner_id: string
  feed_id: string | null
  external_uid: string
  course_name: string
  title: string
  description: string | null
  due_at: Date
  starts_at: Date | null
  status: 'upcoming' | 'completed' | 'dismissed'
  source_label: string
  updated_at: Date
}

export function mapFeedRow(row: StudyFeedRow) {
  return {
    id: row.id,
    label: row.label,
    feedUrl: row.feed_url,
    sourceKind: row.source_kind,
    syncIntervalMinutes: row.sync_interval_minutes,
    enabled: row.enabled,
    lastSyncedAt: row.last_synced_at ? row.last_synced_at.toISOString() : null,
    lastError: row.last_error,
    eventCount: row.event_count,
    createdAt: row.created_at.toISOString(),
  }
}

export function mapDeadlineRow(row: StudyDeadlineRow) {
  return {
    id: row.id,
    feedId: row.feed_id,
    externalUid: row.external_uid,
    courseName: row.course_name,
    title: row.title,
    description: row.description,
    dueAt: row.due_at.toISOString(),
    startsAt: row.starts_at ? row.starts_at.toISOString() : null,
    status: row.status,
    sourceLabel: row.source_label,
    updatedAt: row.updated_at.toISOString(),
  }
}

export async function ingestParsedDeadlines(
  pool: Pool,
  ownerId: string,
  feedId: string,
  parsed: ParsedIcsDeadline[],
  opts: { sourceLabel?: string; boss?: PgBoss | null } = {},
) {
  const sourceLabel = opts.sourceLabel ?? 'Thật'
  const nowMs = Date.now()
  let upserted = 0
  let signaled = 0

  await transaction(pool, async (client: PoolClient) => {
    for (const item of parsed) {
      const {
        rows: [saved],
      } = await client.query<{ id: string; status: string }>(
        `INSERT INTO study_deadlines
           (owner_id, feed_id, external_uid, course_name, title, description, due_at, starts_at, source_label, updated_at)
         VALUES ($1, $2::uuid, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9, now())
         ON CONFLICT (owner_id, external_uid) DO UPDATE SET
           course_name = EXCLUDED.course_name,
           title = EXCLUDED.title,
           description = EXCLUDED.description,
           due_at = EXCLUDED.due_at,
           starts_at = EXCLUDED.starts_at,
           updated_at = now()
         RETURNING id, status`,
        [
          ownerId,
          feedId,
          item.uid,
          item.courseName,
          item.title,
          item.description,
          item.dueAt,
          item.startsAt,
          sourceLabel,
        ],
      )
      upserted += 1

      const dueMs = Date.parse(item.dueAt)
      const hoursLeft = (dueMs - nowMs) / 3_600_000
      if (saved.status === 'upcoming' && hoursLeft > 0 && hoursLeft <= 48) {
        const severity = hoursLeft <= 6 ? 'urgent' : 'attention'
        await emitLifeSignal(
          client,
          {
            ownerId,
            domain: 'study',
            signalType: 'study.deadline_upcoming',
            entityId: saved.id,
            severity,
            dedupeKey: `study.deadline:${saved.id}:${severity}`,
            payload: {
              deadlineId: saved.id,
              courseName: item.courseName,
              title: item.title,
              dueAt: item.dueAt,
              hoursLeft: Math.round(hoursLeft * 10) / 10,
              sourceLabel,
            },
          },
          { boss: opts.boss ?? undefined, skipEnqueue: !opts.boss },
        )
        signaled += 1
      }
    }

    await client.query(
      `UPDATE study_ics_feeds
       SET last_synced_at = now(), last_error = NULL, event_count = $3, updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2`,
      [feedId, ownerId, parsed.length],
    )
  })

  return { upserted, signaled, totalParsed: parsed.length }
}

const MAX_ICS_BYTES = 2_000_000

async function readResponseTextWithByteCap(res: Response, maxBytes: number): Promise<string> {
  const contentLength = res.headers.get('content-length')
  if (contentLength) {
    const parsedLen = Number(contentLength)
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      await res.body?.cancel().catch(() => {})
      throw new Error('ICS payload exceeds 2 MB limit')
    }
  }
  if (!res.body) {
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('ICS payload exceeds 2 MB limit')
    }
    return text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('ICS payload exceeds 2 MB limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
  return merged.toString('utf8')
}

export async function syncRemoteIcsFeed(
  pool: Pool,
  ownerId: string,
  feedId: string,
  opts: { boss?: PgBoss | null } = {},
) {
  const {
    rows: [feed],
  } = await pool.query<StudyFeedRow>(
    'SELECT * FROM study_ics_feeds WHERE id = $1::uuid AND owner_id = $2',
    [feedId, ownerId],
  )
  if (!feed) throw new Error('Feed not found')
  if (feed.source_kind !== 'url' || !feed.feed_url) {
    return { upserted: 0, signaled: 0, totalParsed: feed.event_count }
  }

  try {
    const safeUrl = validateSafeEndpointUrl(feed.feed_url, { allowLoopback: false })
    const res = await safeFetch(
      safeUrl,
      {
        signal: AbortSignal.timeout(10_000),
        headers: { Accept: 'text/calendar, text/plain, */*' },
      },
      { allowLoopback: false },
    )
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const rawIcs = await readResponseTextWithByteCap(res, MAX_ICS_BYTES)
    const parsed = parseIcsDeadlines(rawIcs)
    return await ingestParsedDeadlines(pool, ownerId, feedId, parsed, {
      sourceLabel: 'Thật',
      boss: opts.boss,
    })
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Sync failed'
    const msg = redactSecrets(
      rawMsg.replace(/https?:\/\/[^\s?#]+[?#][^\s]*/gi, '[redacted-url]'),
      [],
    ).slice(0, 200)
    await pool.query(
      `UPDATE study_ics_feeds SET last_error = $3, updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2`,
      [feedId, ownerId, msg],
    )
    throw err
  }
}

export async function createIcsFeedFromRaw(
  pool: Pool,
  ownerId: string,
  label: string,
  rawIcs: string,
  opts: { boss?: PgBoss | null; sourceLabel?: string } = {},
) {
  const feedId = randomUUID()
  await pool.query(
    `INSERT INTO study_ics_feeds (id, owner_id, label, source_kind, enabled)
     VALUES ($1::uuid, $2, $3, 'uploaded_ics', true)`,
    [feedId, ownerId, label],
  )
  const parsed = parseIcsDeadlines(rawIcs)
  const summary = await ingestParsedDeadlines(pool, ownerId, feedId, parsed, {
    sourceLabel: opts.sourceLabel ?? 'Thật',
    boss: opts.boss,
  })
  const {
    rows: [feed],
  } = await pool.query<StudyFeedRow>(
    'SELECT * FROM study_ics_feeds WHERE id = $1::uuid AND owner_id = $2',
    [feedId, ownerId],
  )
  return { feed: mapFeedRow(feed), ...summary }
}

export async function listUpcomingDeadlines(
  pool: Pool,
  ownerId: string,
  opts: { includeDone?: boolean; limit?: number } = {},
) {
  const limit = Math.min(100, Math.max(1, opts.limit ?? 30))
  const { rows } = await pool.query<StudyDeadlineRow>(
    `SELECT * FROM study_deadlines
     WHERE owner_id = $1 ${opts.includeDone ? '' : "AND status = 'upcoming'"}
     ORDER BY
       CASE status WHEN 'upcoming' THEN 0 ELSE 1 END,
       due_at ASC
     LIMIT $2`,
    [ownerId, limit],
  )
  return rows.map(mapDeadlineRow)
}
