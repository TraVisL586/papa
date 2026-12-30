import type { Pool } from 'pg'
import type {
  AiBillingTier,
  AiUsageBudgetMode,
  AiUsageBudgetStatus,
  AiUsageEffectiveMode,
  RpdBudgetStatus,
  UpdateAiUsageBudget,
} from '../../../shared/proactive.ts'
import { DEFAULT_OPENROUTER_FREE_MODEL, resolveEnvFallbackMeta } from '../byok/providers.ts'
import type { DbQueryable } from './signal-bus.ts'

export type LlmRpdPurpose =
  'chat' | 'triage_pass1' | 'triage_critic' | 'triage_gate' | 'chat_router' | 'other'

type ModelPricingPerMillion = {
  inputUsd: number
  outputUsd: number
}

const REFERENCE_PRICING_PER_1M: readonly { match: string; price: ModelPricingPerMillion }[] = [
  { match: 'gemini-3.5-flash-lite', price: { inputUsd: 0.1, outputUsd: 0.4 } },
  { match: 'gemini-3.1-flash-lite', price: { inputUsd: 0.075, outputUsd: 0.3 } },
  { match: 'gemini-2.5-pro', price: { inputUsd: 1.25, outputUsd: 10.0 } },
  { match: 'gemini-2.5-flash', price: { inputUsd: 0.15, outputUsd: 0.6 } },
  { match: 'gpt-4.1-mini', price: { inputUsd: 0.4, outputUsd: 1.6 } },
  { match: 'gpt-4.1', price: { inputUsd: 2.0, outputUsd: 8.0 } },
  { match: 'gpt-4o-mini', price: { inputUsd: 0.15, outputUsd: 0.6 } },
  { match: 'gpt-4o', price: { inputUsd: 2.5, outputUsd: 10.0 } },
  { match: 'claude-haiku-4-5', price: { inputUsd: 1.0, outputUsd: 5.0 } },
  { match: 'claude-haiku-4.5', price: { inputUsd: 1.0, outputUsd: 5.0 } },
  { match: 'claude-sonnet-4-5', price: { inputUsd: 3.0, outputUsd: 15.0 } },
  { match: 'claude-sonnet-4.5', price: { inputUsd: 3.0, outputUsd: 15.0 } },
  { match: 'deepseek-chat-v3-0324', price: { inputUsd: 0.28, outputUsd: 0.42 } },
]

const DEFAULT_PAID_PRICING_PER_1M: ModelPricingPerMillion = {
  inputUsd: 0.5,
  outputUsd: 1.5,
}

export function estimateModelUsageCost(
  provider: string,
  modelId: string | null | undefined,
  promptTokens = 0,
  completionTokens = 0,
  env: NodeJS.ProcessEnv = process.env,
): { costUsd: number; billingTier: AiBillingTier; pricingEstimated: boolean } {
  const normProvider = provider.trim().toLowerCase()
  const normModel = (modelId ?? '').trim().toLowerCase()
  const inTok = Number.isFinite(promptTokens) ? Math.max(0, Math.floor(promptTokens)) : 0
  const outTok = Number.isFinite(completionTokens) ? Math.max(0, Math.floor(completionTokens)) : 0

  if (normProvider === 'ollama') {
    return { costUsd: 0, billingTier: 'local', pricingEstimated: false }
  }
  if (normProvider === 'google-decisions' || normModel.includes('gemini-decision-')) {
    if (env.PAPA_DECISION_BILLING_TIER === 'paid') {
      const costUsd = Number(((inTok * 0.1) / 1_000_000).toFixed(6))
      return { costUsd, billingTier: 'paid', pricingEstimated: true }
    }
    return { costUsd: 0, billingTier: 'free', pricingEstimated: false }
  }
  if (normModel.endsWith(':free')) {
    return { costUsd: 0, billingTier: 'free', pricingEstimated: false }
  }

  const matched = REFERENCE_PRICING_PER_1M.find((entry) => normModel.includes(entry.match))
  const price = matched?.price ?? DEFAULT_PAID_PRICING_PER_1M
  const costUsd = Number(
    ((inTok * price.inputUsd + outTok * price.outputUsd) / 1_000_000).toFixed(6),
  )
  return { costUsd, billingTier: 'paid', pricingEstimated: true }
}

export function readRpdBudgetConfig(env: NodeJS.ProcessEnv = process.env): {
  dailyBudget: number
  dailySpendLimitUsd: number
  dailyTokenLimit: number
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

  const rawSpend = Number(env.PAPA_AI_DAILY_SPEND_LIMIT_USD ?? '1.0')
  const dailySpendLimitUsd =
    Number.isFinite(rawSpend) && rawSpend >= 0.01 && rawSpend <= 1000
      ? Number(rawSpend.toFixed(4))
      : 1.0

  const rawTokens = Number(env.PAPA_AI_DAILY_TOKEN_LIMIT ?? '2000000')
  const dailyTokenLimit =
    Number.isFinite(rawTokens) && rawTokens >= 10_000 && rawTokens <= 1_000_000_000
      ? Math.floor(rawTokens)
      : 2_000_000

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

  return {
    dailyBudget,
    dailySpendLimitUsd,
    dailyTokenLimit,
    chatReservePct,
    chatReserve,
    backgroundCap,
    goalRecheckCron,
  }
}

export type OwnerBudgetSettings = {
  budgetMode: AiUsageBudgetMode
  dailyRequestLimit: number
  dailySpendLimitUsd: number
  dailyTokenLimit: number
  chatReservePct: number
}

export async function readOwnerBudgetSettings(
  db: DbQueryable,
  ownerId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<OwnerBudgetSettings> {
  const defaults = readRpdBudgetConfig(env)
  try {
    const {
      rows: [row],
    } = await db.query<{
      budget_mode: AiUsageBudgetMode
      daily_request_limit: number
      daily_spend_limit_usd: string | number
      daily_token_limit: string | number
      chat_reserve_pct: number
    }>(
      `SELECT budget_mode, daily_request_limit, daily_spend_limit_usd, daily_token_limit, chat_reserve_pct
       FROM owner_ai_usage_budgets
       WHERE owner_id = $1
       LIMIT 1`,
      [ownerId],
    )
    if (row) {
      return {
        budgetMode: row.budget_mode,
        dailyRequestLimit: Number(row.daily_request_limit),
        dailySpendLimitUsd: Number(row.daily_spend_limit_usd),
        dailyTokenLimit: Number(row.daily_token_limit),
        chatReservePct: Number(row.chat_reserve_pct),
      }
    }
  } catch (err) {
    const pgCode = (err as { code?: string })?.code
    if (pgCode !== '42P01') throw err
  }
  return {
    budgetMode: 'auto',
    dailyRequestLimit: defaults.dailyBudget,
    dailySpendLimitUsd: defaults.dailySpendLimitUsd,
    dailyTokenLimit: defaults.dailyTokenLimit,
    chatReservePct: defaults.chatReservePct,
  }
}

async function resolveActiveProviderMeta(
  db: DbQueryable,
  ownerId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ provider: string; modelId: string }> {
  try {
    const {
      rows: [row],
    } = await db.query<{ provider: string; default_model: string }>(
      `SELECT provider, default_model
       FROM owner_ai_providers
       WHERE owner_id = $1
       ORDER BY is_primary DESC, is_fallback DESC, updated_at DESC
       LIMIT 1`,
      [ownerId],
    )
    if (row?.provider && row?.default_model) {
      return { provider: row.provider, modelId: row.default_model }
    }
  } catch (err) {
    const pgCode = (err as { code?: string })?.code
    if (pgCode !== '42P01') throw err
  }
  const envFallback = resolveEnvFallbackMeta(env)
  if (envFallback) {
    return { provider: envFallback.provider, modelId: envFallback.modelId }
  }
  return { provider: 'openrouter', modelId: DEFAULT_OPENROUTER_FREE_MODEL }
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
    promptTokens?: number
    completionTokens?: number
    estimatedCostUsd?: number
    now?: Date
    env?: NodeJS.ProcessEnv
  },
): Promise<void> {
  const usageDate = getUtcDateString(input.now ?? new Date())
  const delta = Math.max(1, Math.floor(input.count ?? 1))
  const inTok =
    typeof input.promptTokens === 'number' && Number.isFinite(input.promptTokens)
      ? Math.max(0, Math.floor(input.promptTokens))
      : 0
  const outTok =
    typeof input.completionTokens === 'number' && Number.isFinite(input.completionTokens)
      ? Math.max(0, Math.floor(input.completionTokens))
      : 0
  const costUsd =
    typeof input.estimatedCostUsd === 'number' && Number.isFinite(input.estimatedCostUsd)
      ? Math.max(0, Number(input.estimatedCostUsd.toFixed(6)))
      : inTok > 0 || outTok > 0
        ? estimateModelUsageCost(input.provider, input.modelId, inTok, outTok, input.env).costUsd
        : 0

  await db.query(
    `INSERT INTO llm_rpd_usage
       (owner_id, usage_date, provider, model_id, purpose, requests_count, prompt_tokens, completion_tokens, estimated_cost_usd, updated_at)
     VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (owner_id, usage_date, provider, purpose) DO UPDATE SET
       model_id = EXCLUDED.model_id,
       requests_count = llm_rpd_usage.requests_count + EXCLUDED.requests_count,
       prompt_tokens = llm_rpd_usage.prompt_tokens + EXCLUDED.prompt_tokens,
       completion_tokens = llm_rpd_usage.completion_tokens + EXCLUDED.completion_tokens,
       estimated_cost_usd = llm_rpd_usage.estimated_cost_usd + EXCLUDED.estimated_cost_usd,
       updated_at = now()`,
    [
      input.ownerId,
      usageDate,
      input.provider,
      input.modelId,
      input.purpose,
      delta,
      inTok,
      outTok,
      costUsd,
    ],
  )
}

/**
 * Adds token and estimated USD cost counters for an LLM call whose request slot
 * was already reserved atomically by `tryReserveBackgroundRpd`, without double-counting
 * `requests_count`.
 */
export async function recordLlmUsageTokens(
  db: DbQueryable,
  input: {
    ownerId: string
    provider: string
    modelId: string
    purpose: LlmRpdPurpose
    promptTokens?: number
    completionTokens?: number
    estimatedCostUsd?: number
    now?: Date
    env?: NodeJS.ProcessEnv
  },
): Promise<void> {
  const inTok =
    typeof input.promptTokens === 'number' && Number.isFinite(input.promptTokens)
      ? Math.max(0, Math.floor(input.promptTokens))
      : 0
  const outTok =
    typeof input.completionTokens === 'number' && Number.isFinite(input.completionTokens)
      ? Math.max(0, Math.floor(input.completionTokens))
      : 0
  const hasExplicitCost =
    typeof input.estimatedCostUsd === 'number' &&
    Number.isFinite(input.estimatedCostUsd) &&
    input.estimatedCostUsd > 0
  if (inTok === 0 && outTok === 0 && !hasExplicitCost) return
  const usageDate = getUtcDateString(input.now ?? new Date())
  const costUsd =
    typeof input.estimatedCostUsd === 'number' && Number.isFinite(input.estimatedCostUsd)
      ? Math.max(0, Number(input.estimatedCostUsd.toFixed(6)))
      : estimateModelUsageCost(input.provider, input.modelId, inTok, outTok, input.env).costUsd

  await db.query(
    `INSERT INTO llm_rpd_usage
       (owner_id, usage_date, provider, model_id, purpose, requests_count, prompt_tokens, completion_tokens, estimated_cost_usd, updated_at)
     VALUES ($1, $2::date, $3, $4, $5, 0, $6, $7, $8, now())
     ON CONFLICT (owner_id, usage_date, provider, purpose) DO UPDATE SET
       model_id = EXCLUDED.model_id,
       prompt_tokens = llm_rpd_usage.prompt_tokens + EXCLUDED.prompt_tokens,
       completion_tokens = llm_rpd_usage.completion_tokens + EXCLUDED.completion_tokens,
       estimated_cost_usd = llm_rpd_usage.estimated_cost_usd + EXCLUDED.estimated_cost_usd,
       updated_at = now()`,
    [
      input.ownerId,
      usageDate,
      input.provider,
      input.modelId,
      input.purpose,
      inTok,
      outTok,
      costUsd,
    ],
  )
}

export async function getOwnerRpdBudgetStatus(
  db: DbQueryable,
  ownerId: string,
  opts: { provider?: string; now?: Date; env?: NodeJS.ProcessEnv } = {},
): Promise<RpdBudgetStatus> {
  const env = opts.env ?? process.env
  const now = opts.now ?? new Date()
  const usageDate = getUtcDateString(now)
  const settings = await readOwnerBudgetSettings(db, ownerId, env)
  const activeMeta = await resolveActiveProviderMeta(db, ownerId, env)
  const isDecisionsView = opts.provider === 'google-decisions'
  const provider = opts.provider ?? activeMeta.provider
  const activeModel = isDecisionsView
    ? env.PAPA_DECISION_MODEL?.trim() || 'gemini-decision-2'
    : activeMeta.modelId
  const pricingMeta = estimateModelUsageCost(provider, activeModel, 0, 0, env)
  const includePaidDecisions = !opts.provider && env.PAPA_DECISION_BILLING_TIER === 'paid'

  const whereSql = opts.provider
    ? 'WHERE owner_id = $1 AND usage_date = $2::date AND provider = $3'
    : includePaidDecisions
      ? 'WHERE owner_id = $1 AND usage_date = $2::date'
      : "WHERE owner_id = $1 AND usage_date = $2::date AND provider <> 'google-decisions'"
  const queryParams = opts.provider ? [ownerId, usageDate, opts.provider] : [ownerId, usageDate]

  const { rows } = await db.query<{
    provider: string
    purpose: string
    total_req: number
    total_prompt_tokens: string | number
    total_completion_tokens: string | number
    total_cost_usd: string | number
  }>(
    `SELECT provider,
            purpose,
            COALESCE(SUM(requests_count), 0)::int AS total_req,
            COALESCE(SUM(prompt_tokens), 0)::bigint AS total_prompt_tokens,
            COALESCE(SUM(completion_tokens), 0)::bigint AS total_completion_tokens,
            COALESCE(SUM(estimated_cost_usd), 0)::numeric AS total_cost_usd
     FROM llm_rpd_usage
     ${whereSql}
     GROUP BY provider, purpose`,
    queryParams,
  )

  let chatUsedToday = 0
  let backgroundUsedToday = 0
  let promptTokensToday = 0
  let completionTokensToday = 0
  let estimatedCostUsdToday = 0
  for (const row of rows) {
    const reqCount = Number(row.total_req) || 0
    // Exclude high-volume Decisions API request counts from chat-model RPD budgets,
    // while still rolling paid Decisions API tokens/cost into USD/token caps.
    if (isDecisionsView || row.provider !== 'google-decisions') {
      if (row.purpose === 'chat' || row.purpose === 'chat_router') chatUsedToday += reqCount
      else backgroundUsedToday += reqCount
    }
    promptTokensToday += Number(row.total_prompt_tokens) || 0
    completionTokensToday += Number(row.total_completion_tokens) || 0
    estimatedCostUsdToday += Number(row.total_cost_usd) || 0
  }
  const usedToday = chatUsedToday + backgroundUsedToday
  const totalTokensToday = promptTokensToday + completionTokensToday
  const roundedCost = Number(estimatedCostUsdToday.toFixed(6))

  const dailyBudget = isDecisionsView ? 10_000 : settings.dailyRequestLimit
  const chatReserve = Math.ceil((dailyBudget * settings.chatReservePct) / 100)
  const remainingTotal = Math.max(0, dailyBudget - usedToday)
  // Protect interactive chat quota: background sweeps must leave chatReserve unused for chat.
  const unusedChatReserve = Math.max(0, chatReserve - chatUsedToday)
  const remainingBackground = Math.max(0, remainingTotal - unusedChatReserve)

  const effectiveMode: AiUsageEffectiveMode =
    settings.budgetMode !== 'auto'
      ? settings.budgetMode
      : pricingMeta.billingTier === 'local'
        ? 'unlimited'
        : pricingMeta.billingTier === 'paid'
          ? 'spend_usd'
          : 'requests'

  const reserveFraction = 1 - settings.chatReservePct / 100
  let canRunBackgroundSweep: boolean
  let utilizationPct: number
  if (effectiveMode === 'unlimited') {
    canRunBackgroundSweep = true
    utilizationPct = 0
  } else if (effectiveMode === 'spend_usd') {
    const bgCapUsd = settings.dailySpendLimitUsd * reserveFraction
    canRunBackgroundSweep = roundedCost < bgCapUsd
    utilizationPct =
      settings.dailySpendLimitUsd > 0
        ? Math.min(999, Number(((roundedCost / settings.dailySpendLimitUsd) * 100).toFixed(1)))
        : 0
  } else if (effectiveMode === 'tokens') {
    const bgCapTokens = Math.floor(settings.dailyTokenLimit * reserveFraction)
    canRunBackgroundSweep = totalTokensToday < bgCapTokens
    utilizationPct =
      settings.dailyTokenLimit > 0
        ? Math.min(999, Number(((totalTokensToday / settings.dailyTokenLimit) * 100).toFixed(1)))
        : 0
  } else {
    canRunBackgroundSweep = remainingBackground > 0
    utilizationPct =
      dailyBudget > 0 ? Math.min(999, Number(((usedToday / dailyBudget) * 100).toFixed(1))) : 0
  }

  return {
    provider,
    usageDate,
    usedToday,
    chatUsedToday,
    backgroundUsedToday,
    dailyBudget,
    chatReservePct: settings.chatReservePct,
    chatReserve,
    remainingBackground,
    canRunBackgroundSweep,
    resetAtUtcIso: getNextUtcMidnightIso(now),
    activeModel,
    billingTier: pricingMeta.billingTier,
    budgetMode: settings.budgetMode,
    effectiveMode,
    promptTokensToday,
    completionTokensToday,
    totalTokensToday,
    estimatedCostUsdToday: roundedCost,
    dailySpendLimitUsd: settings.dailySpendLimitUsd,
    dailyTokenLimit: settings.dailyTokenLimit,
    utilizationPct,
    pricingEstimated: pricingMeta.pricingEstimated,
  }
}

export const getOwnerAiUsageBudgetStatus = getOwnerRpdBudgetStatus

export async function updateOwnerAiUsageBudget(
  db: DbQueryable,
  ownerId: string,
  patch: UpdateAiUsageBudget,
  opts: { env?: NodeJS.ProcessEnv } = {},
): Promise<AiUsageBudgetStatus> {
  const current = await readOwnerBudgetSettings(db, ownerId, opts.env)
  const next: OwnerBudgetSettings = {
    budgetMode: patch.budgetMode ?? current.budgetMode,
    dailyRequestLimit: patch.dailyRequestLimit ?? current.dailyRequestLimit,
    dailySpendLimitUsd:
      patch.dailySpendLimitUsd !== undefined
        ? Number(patch.dailySpendLimitUsd.toFixed(4))
        : current.dailySpendLimitUsd,
    dailyTokenLimit: patch.dailyTokenLimit ?? current.dailyTokenLimit,
    chatReservePct: patch.chatReservePct ?? current.chatReservePct,
  }
  await db.query(
    `INSERT INTO owner_ai_usage_budgets
       (owner_id, budget_mode, daily_request_limit, daily_spend_limit_usd, daily_token_limit, chat_reserve_pct, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (owner_id) DO UPDATE SET
       budget_mode = EXCLUDED.budget_mode,
       daily_request_limit = EXCLUDED.daily_request_limit,
       daily_spend_limit_usd = EXCLUDED.daily_spend_limit_usd,
       daily_token_limit = EXCLUDED.daily_token_limit,
       chat_reserve_pct = EXCLUDED.chat_reserve_pct,
       updated_at = now()`,
    [
      ownerId,
      next.budgetMode,
      next.dailyRequestLimit,
      next.dailySpendLimitUsd,
      next.dailyTokenLimit,
      next.chatReservePct,
    ],
  )
  return getOwnerRpdBudgetStatus(db, ownerId, { env: opts.env })
}

export async function canConsumeBackgroundRpd(
  db: DbQueryable,
  ownerId: string,
  neededRequests = 1,
  opts: { provider?: string; now?: Date; env?: NodeJS.ProcessEnv } = {},
): Promise<boolean> {
  const status = await getOwnerRpdBudgetStatus(db, ownerId, opts)
  if (status.effectiveMode === 'requests') {
    return status.remainingBackground >= Math.max(1, neededRequests)
  }
  return status.canRunBackgroundSweep
}

/**
 * Atomically checks the owner's active AI usage budget under a 64-bit transaction-scoped
 * advisory lock keyed on (ownerId, usageDate) before issuing an outbound background LLM call:
 * - In `requests` mode: `requests_count` is strictly pre-reserved before the HTTP call so
 *   concurrent sweeps cannot race into `chatReserve`.
 * - In `spend_usd` and `tokens` modes: gates pre-call against currently recorded spend/tokens,
 *   while actual usage is settled post-call via `recordLlmUsageTokens` (soft post-call cap).
 * - In `unlimited` mode: always permits background sweeps.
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
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `rpd:${input.ownerId}:${usageDate}`,
    ])
    const status = await getOwnerRpdBudgetStatus(client, input.ownerId, {
      now,
      env: input.env,
    })
    const allowed =
      status.effectiveMode === 'requests'
        ? status.remainingBackground >= needed
        : status.canRunBackgroundSweep
    if (!allowed) {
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
