import type { Pool } from 'pg'
import type { RpdBudgetStatus } from '../../../shared/proactive.ts'
import type { DbQueryable } from './signal-bus.ts'

export type LlmRpdPurpose = 'chat' | 'triage_pass1' | 'triage_critic' | 'other'

export function readRpdBudgetConfig(env: NodeJS.ProcessEnv = process.env): {
  dailyBudget: number
  chatReservePct: number
  chatReserve: number
  backgroundCap: number
  goalRecheckCron: string
} {
  const rawBudget = Number(env.PAPA_OPENROUTER_RPD_BUDGET ?? '900')
  const dailyBudget =
    Number.isFinite(rawBudget) && rawBudget >= 10 && rawBudget <= 100_000
      ? Math.floor(rawBudget)
      : 900

  const rawReservePct = Number(env.PAPA_OPENROUTER_CHAT_RESERVE_PCT ?? '15')
  const chatReservePct =
    Number.isFinite(rawReservePct) && rawReservePct >= 0 && rawReservePct <= 90
      ? Math.floor(rawReservePct)
      : 15

  const chatReserve = Math.ceil((dailyBudget * chatReservePct) / 100)
  const backgroundCap = Math.max(0, dailyBudget - chatReserve)
  const rawCron = env.PAPA_GOAL_RECHECK_CRON?.trim()
  const goalRecheckCron =
    rawCron && /^[\d*/,-]+\s+[\d*/,-]+\s+[\d*/,-]+\s+[\d*/,-]+\s+[\d*/,-]+$/.test(rawCron)
      ? rawCron
      : '*/2 * * * *'

  return { dailyBudget, chatReservePct, chatReserve, backgroundCap, goalRecheckCron }
}

export function getUtcDateString(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function getNextUtcMidnightIso(now = new Date()): string {
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0),
  )
  return next.toISOString()
}

export async function recordLlmRpdUsage(
  db: DbQueryable,
  input: {
    ownerId: string
    provider: string
    modelId: string
    purpose: LlmRpdPurpose
    count?: number
    now?: Date
  },
): Promise<void> {
  const usageDate = getUtcDateString(input.now ?? new Date())
  const delta = Math.max(1, Math.floor(input.count ?? 1))
  await db.query(
    `INSERT INTO llm_rpd_usage
       (owner_id, usage_date, provider, model_id, purpose, requests_count, updated_at)
     VALUES ($1, $2::date, $3, $4, $5, $6, now())
     ON CONFLICT (owner_id, usage_date, provider, purpose) DO UPDATE SET
       model_id = EXCLUDED.model_id,
       requests_count = llm_rpd_usage.requests_count + EXCLUDED.requests_count,
       updated_at = now()`,
    [input.ownerId, usageDate, input.provider, input.modelId, input.purpose, delta],
  )
}

export async function getOwnerRpdBudgetStatus(
  db: DbQueryable,
  ownerId: string,
  opts: { provider?: string; now?: Date; env?: NodeJS.ProcessEnv } = {},
): Promise<RpdBudgetStatus> {
  const now = opts.now ?? new Date()
  const usageDate = getUtcDateString(now)
  const provider = opts.provider ?? 'openrouter'
  const cfg = readRpdBudgetConfig(opts.env)

  const { rows } = await db.query<{ purpose: string; total: number }>(
    `SELECT purpose, COALESCE(SUM(requests_count), 0)::int AS total
     FROM llm_rpd_usage
     WHERE owner_id = $1 AND usage_date = $2::date AND provider = $3
     GROUP BY purpose`,
    [ownerId, usageDate, provider],
  )

  let chatUsedToday = 0
  let backgroundUsedToday = 0
  for (const row of rows) {
    if (row.purpose === 'chat') chatUsedToday += row.total
    else backgroundUsedToday += row.total
  }
  const usedToday = chatUsedToday + backgroundUsedToday
  const remainingTotal = Math.max(0, cfg.dailyBudget - usedToday)
  // Protect interactive chat quota: background sweeps must leave chatReserve unused for chat.
  const unusedChatReserve = Math.max(0, cfg.chatReserve - chatUsedToday)
  const remainingBackground = Math.max(0, remainingTotal - unusedChatReserve)

  return {
    provider,
    usageDate,
    usedToday,
    chatUsedToday,
    backgroundUsedToday,
    dailyBudget: cfg.dailyBudget,
    chatReservePct: cfg.chatReservePct,
    chatReserve: cfg.chatReserve,
    remainingBackground,
    canRunBackgroundSweep: remainingBackground > 0,
    resetAtUtcIso: getNextUtcMidnightIso(now),
  }
}

export async function canConsumeBackgroundRpd(
  db: DbQueryable,
  ownerId: string,
  neededRequests = 1,
  opts: { provider?: string; now?: Date; env?: NodeJS.ProcessEnv } = {},
): Promise<boolean> {
  const status = await getOwnerRpdBudgetStatus(db, ownerId, opts)
  return status.remainingBackground >= Math.max(1, neededRequests)
}

/**
 * Atomically checks remainingBackground and reserves quota in llm_rpd_usage
 * BEFORE issuing an outbound LLM HTTP request. Uses a transaction-scoped
 * advisory lock keyed on (ownerId, provider, usageDate) so concurrent sweeps
 * cannot race into chatReserve, and failed/timed-out calls remain counted.
 */
export async function tryReserveBackgroundRpd(
  pool: Pool,
  input: {
    ownerId: string
    provider: string
    modelId: string
    purpose: LlmRpdPurpose
    count?: number
    now?: Date
    env?: NodeJS.ProcessEnv
  },
): Promise<boolean> {
  const now = input.now ?? new Date()
  const usageDate = getUtcDateString(now)
  const needed = Math.max(1, Math.floor(input.count ?? 1))
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `rpd:${input.ownerId}:${input.provider}:${usageDate}`,
    ])
    const status = await getOwnerRpdBudgetStatus(client, input.ownerId, {
      provider: input.provider,
      now,
      env: input.env,
    })
    if (status.remainingBackground < needed) {
      await client.query('ROLLBACK')
      return false
    }
    await recordLlmRpdUsage(client, {
      ownerId: input.ownerId,
      provider: input.provider,
      modelId: input.modelId,
      purpose: input.purpose,
      count: needed,
      now,
    })
    await client.query('COMMIT')
    return true
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
