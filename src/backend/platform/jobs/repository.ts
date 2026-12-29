import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'

type Db = Pool | PoolClient
export type JobKind =
  'shopping-stock' | 'appointment-reminder' | 'repayment-review' | 'adaptive-review'
type JobKey = { ownerId: string; kind: JobKind; key: string }
export type JobState = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed'
type JobResult = { state: JobState; reason?: string; noticeId?: string }

export type BackgroundRunRecord = {
  id: string
  kind: JobKind
  resourceId: string
  resourceLabel: string | null
  scheduledAt: Date
  updatedAt: Date
  state: JobState
  reason: string | null
  noticeId: string | null
  watchActive: boolean
  delivery: 'notified' | 'silent' | 'none'
  noticePath: string | null
}

export type BackgroundRunMeta = {
  runKey: string
  queueName: string | null
  queueJobId: string | null
}

export const backgroundRunFailures = 'papa-ops-terminal-failures'
const workerPollSeconds = process.env.NODE_ENV === 'production' ? 15 : 1

export async function trackBackgroundRunFailures(pool: Pool, boss: PgBoss) {
  await boss.createQueue(backgroundRunFailures)
  if (process.env.PAPA_WORKER === '0') return
  await boss.work(
    backgroundRunFailures,
    { includeMetadata: true, pollingIntervalSeconds: workerPollSeconds },
    async ([job]) => {
      if (!job.sourceName || !job.sourceId) return
      await pool.query(
        `UPDATE app_background_runs SET state = 'failed', reason = 'worker-failed', updated_at = now()
      WHERE queue_name = $1 AND queue_job_id = $2 AND state IN ('queued', 'running')`,
        [job.sourceName, job.sourceId],
      )
    },
  )
}

export async function recordRun(
  db: Db,
  job: JobKey & {
    resourceId: string
    scheduledAt: Date
    queue?: string
    jobId?: string
    reason?: string
  },
) {
  await db.query(
    `INSERT INTO app_background_runs
    (owner_id, kind, run_key, resource_id, scheduled_at, queue_name, queue_job_id, reason)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (owner_id, kind, run_key) DO NOTHING`,
    [
      job.ownerId,
      job.kind,
      job.key,
      job.resourceId,
      job.scheduledAt,
      job.queue ?? null,
      job.jobId ?? null,
      job.reason ?? null,
    ],
  )
}

export async function updateRun(db: Db, job: JobKey, result: JobResult) {
  await db.query(
    `UPDATE app_background_runs SET state = $4, reason = $5, notice_id = $6, updated_at = now()
    WHERE owner_id = $1 AND kind = $2 AND run_key = $3 AND state IN ('queued', 'running')`,
    [job.ownerId, job.kind, job.key, result.state, result.reason ?? null, result.noticeId ?? null],
  )
}

export async function cancelRuns(
  db: Db,
  ownerId: string,
  kind: JobKind,
  resourceId: string,
  reason: string,
) {
  await db.query(
    `UPDATE app_background_runs SET state = 'cancelled', reason = $4, updated_at = now()
    WHERE owner_id = $1 AND kind = $2 AND resource_id = $3 AND state IN ('queued', 'running')`,
    [ownerId, kind, resourceId, reason],
  )
}

type RunRow = {
  id: string
  kind: JobKind
  runKey: string
  resourceId: string
  resourceLabel: string | null
  scheduledAt: Date
  updatedAt: Date
  state: JobState
  noticeId: string | null
  noticeAvailable: boolean
  watchActive: boolean
  reason: string | null
  queueName: string | null
  queueJobId: string | null
}

export async function readRuns(
  pool: Pool,
  boss: PgBoss,
  ownerId: string,
): Promise<BackgroundRunRecord[]>
export async function readRuns<T>(
  pool: Pool,
  boss: PgBoss,
  ownerId: string,
  mapRun: (run: BackgroundRunRecord, meta: BackgroundRunMeta) => T,
): Promise<T[]>
export async function readRuns<T = BackgroundRunRecord>(
  pool: Pool,
  boss: PgBoss,
  ownerId: string,
  mapRun?: (run: BackgroundRunRecord, meta: BackgroundRunMeta) => T,
): Promise<Array<T | BackgroundRunRecord>> {
  const { rows } = await pool.query<RunRow>(
    `WITH ranked AS (
      SELECT r.id, r.kind, r.run_key AS "runKey", r.resource_id AS "resourceId",
        LEFT(ac.event->>'title', 120) AS "resourceLabel",
        r.scheduled_at AS "scheduledAt", r.updated_at AS "updatedAt", r.state, r.reason,
        r.notice_id AS "noticeId", (n.id IS NOT NULL) AS "noticeAvailable",
        (w.id IS NOT NULL AND w.stopped_at IS NULL) AS "watchActive",
        r.queue_name AS "queueName", r.queue_job_id AS "queueJobId",
        ROW_NUMBER() OVER (PARTITION BY r.kind ORDER BY r.updated_at DESC, r.id DESC) AS kind_rank
      FROM app_background_runs r
      LEFT JOIN actionable_inbox n ON n.id = r.notice_id AND n.recipient = r.owner_id
      LEFT JOIN shopping_watches w ON r.kind = 'shopping-stock' AND w.id = r.resource_id AND w.recipient = r.owner_id
      LEFT JOIN appointment_cases ac ON r.kind = 'appointment-reminder' AND ac.id = r.resource_id AND ac.recipient = r.owner_id
      WHERE r.owner_id = $1
    )
    SELECT id, kind, "runKey", "resourceId", "resourceLabel", "scheduledAt", "updatedAt", state, reason,
      "noticeId", "noticeAvailable", "watchActive", "queueName", "queueJobId"
    FROM ranked
    WHERE kind_rank <= 15
    ORDER BY "updatedAt" DESC, id DESC
    LIMIT 60`,
    [ownerId],
  )
  const pending = rows.filter((row): row is RunRow & { queueName: string; queueJobId: string } =>
    Boolean(row.queueName && row.queueJobId && (row.state === 'queued' || row.state === 'running')),
  )
  const jobStates = new Map<string, string>()
  if (pending.length) {
    try {
      const live = await pool.query<{ name: string; id: string; state: string }>(
        `SELECT j.name, j.id, j.state::text AS state
        FROM pgboss.job j
        JOIN unnest($1::text[], $2::uuid[]) AS q(name, id) ON j.name = q.name AND j.id = q.id`,
        [pending.map((row) => row.queueName), pending.map((row) => row.queueJobId)],
      )
      for (const job of live.rows) jobStates.set(`${job.name}:${job.id}`, job.state)
    } catch {
      const looked = await Promise.all(
        pending.map(async (row) => ({
          key: `${row.queueName}:${row.queueJobId}`,
          state: (await boss.getJobById(row.queueName, row.queueJobId))?.state,
        })),
      )
      for (const item of looked) if (item.state) jobStates.set(item.key, item.state)
    }
  }
  return rows.map(({ runKey, queueName, queueJobId, noticeAvailable, ...row }) => {
    let { state, reason } = row
    if (queueName && queueJobId && (state === 'queued' || state === 'running')) {
      const jobState = jobStates.get(`${queueName}:${queueJobId}`)
      if (jobState === 'failed') {
        state = 'failed'
        reason = 'worker-failed'
      } else if (jobState === 'cancelled') state = 'cancelled'
      else if (jobState === 'active') state = 'running'
      else if (jobState === 'created' || jobState === 'retry') state = 'queued'
    }
    const record: BackgroundRunRecord = {
      ...row,
      state,
      reason,
      delivery: row.noticeId ? 'notified' : state === 'completed' ? 'silent' : 'none',
      noticePath: noticeAvailable ? '/hop-thu?tin=' + row.noticeId : null,
    }
    return mapRun ? mapRun(record, { runKey, queueName, queueJobId }) : record
  })
}
