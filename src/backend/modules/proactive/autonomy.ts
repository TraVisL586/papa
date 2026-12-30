import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  ACTION_CLASS_CATALOG,
  ActionReceiptSchema,
  ActionSnoozeRequestSchema,
  ActionStatusSchema,
  AutonomyModeSchema,
  AutonomyTierSchema,
  DEFAULT_QUIET_HOURS,
  L3_HARD_LOCKED_ACTIONS,
  QuietHoursSchema,
  RiskLevelSchema,
  UpdateAutonomyRequestSchema,
  isHardLockedActionClass,
  type ActionLedgerItem,
  type ActionReceipt,
  type AutonomyMode,
  type AutonomyPolicy,
  type AutonomyTier,
  type QuietHours,
  type RiskLevel,
  type UpdateAutonomyRequest,
} from '../../../shared/proactive.ts'
import { redactSecrets } from '../byok/crypto.ts'
import { executeMcpTool, McpHubError } from '../mcp-hub/client.ts'
import { transaction } from '../../platform/transaction.mjs'
import {
  DEFAULT_DAILY_PUSH_CAP,
  DEFAULT_POLICY_SENTINEL,
  recordAttentionDecision,
} from './attention-gate.ts'
import { emitLifeSignal, isUuid, notifyOwnerEvent, type DbQueryable } from './signal-bus.ts'

const PRE_DISPATCH_MCP_ERROR_CODES = new Set([
  'not-found',
  'mcp-server-unavailable',
  'server-disabled',
  'stdio-disabled',
  'stdio-command-blocked',
  'stdio-command-path-blocked',
  'ssrf-blocked',
  'loopback-blocked',
  'https-required',
  'dns-lookup-failed',
  'invalid-endpoint',
  'invalid-url',
  'url-credentials-blocked',
  'cross-origin-redirect-blocked',
])

const STALE_EXECUTING_MS = 120_000

function isMcpActionClass(actionClass: string): boolean {
  return (
    actionClass === 'mcp_l1_action' ||
    actionClass === 'mcp_l3_tool_call' ||
    actionClass === 'os_external_action' ||
    actionClass.startsWith('mcp_l3:')
  )
}

export class AutonomyError extends Error {
  statusCode: number
  code: string

  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.name = 'AutonomyError'
    this.statusCode = statusCode
    this.code = code
  }
}

export function isHardLockedAction(actionClass: string): boolean {
  return isHardLockedActionClass(actionClass)
}

const catalogByClass = new Map(ACTION_CLASS_CATALOG.map((entry) => [entry.actionClass, entry]))

export function describeActionClass(actionClass: string) {
  return (
    catalogByClass.get(actionClass) ?? {
      actionClass,
      label: actionClass,
      domain: 'system' as const,
      defaultMode: 'prepare' as AutonomyMode,
      hardLocked: isHardLockedAction(actionClass),
    }
  )
}

type PolicyRow = {
  owner_id: string
  action_class: string
  mode: string
  constraints: Record<string, unknown>
  quiet_hours: unknown
  daily_push_cap: number
  consecutive_approved: number
  consecutive_reverted: number
  promotion_offered_at: Date | null
  updated_at: Date
}

function mapPolicyRow(
  row: PolicyRow,
  fallbackQuietHours: QuietHours,
  fallbackCap: number,
): AutonomyPolicy {
  const meta = describeActionClass(row.action_class)
  const hardLocked = isHardLockedAction(row.action_class)
  const parsedMode = AutonomyModeSchema.safeParse(row.mode)
  const parsedQuiet = QuietHoursSchema.safeParse(row.quiet_hours)
  const effectiveMode: AutonomyMode = hardLocked
    ? 'prepare'
    : parsedMode.success
      ? parsedMode.data
      : meta.defaultMode

  return {
    ownerId: row.owner_id,
    actionClass: row.action_class,
    label: meta.label,
    domain: meta.domain,
    mode: effectiveMode,
    hardLocked,
    constraints: row.constraints && typeof row.constraints === 'object' ? row.constraints : {},
    quietHours: parsedQuiet.success ? parsedQuiet.data : fallbackQuietHours,
    dailyPushCap:
      Number.isInteger(row.daily_push_cap) && row.daily_push_cap >= 0
        ? row.daily_push_cap
        : fallbackCap,
    consecutiveApproved: Math.max(0, row.consecutive_approved ?? 0),
    consecutiveReverted: Math.max(0, row.consecutive_reverted ?? 0),
    promotionOfferedAt: hardLocked
      ? null
      : row.promotion_offered_at
        ? row.promotion_offered_at.toISOString()
        : null,
    updatedAt: row.updated_at.toISOString(),
  }
}

export async function getPolicy(
  db: DbQueryable,
  ownerId: string,
  actionClass: string,
): Promise<AutonomyPolicy> {
  const meta = describeActionClass(actionClass)
  const { rows } = await db.query<PolicyRow>(
    `SELECT owner_id, action_class, mode, constraints, quiet_hours, daily_push_cap,
       consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at
     FROM autonomy_policies
     WHERE owner_id = $1 AND action_class IN ($2, $3)`,
    [ownerId, actionClass, DEFAULT_POLICY_SENTINEL],
  )
  const defaultRow = rows.find((row) => row.action_class === DEFAULT_POLICY_SENTINEL)
  const specificRow = rows.find((row) => row.action_class === actionClass)
  const fallbackQuiet = QuietHoursSchema.safeParse(defaultRow?.quiet_hours).success
    ? QuietHoursSchema.parse(defaultRow?.quiet_hours)
    : { ...DEFAULT_QUIET_HOURS }
  const fallbackCap =
    defaultRow && Number.isInteger(defaultRow.daily_push_cap)
      ? defaultRow.daily_push_cap
      : DEFAULT_DAILY_PUSH_CAP

  if (specificRow) {
    return mapPolicyRow(specificRow, fallbackQuiet, fallbackCap)
  }

  return {
    ownerId,
    actionClass,
    label: meta.label,
    domain: meta.domain,
    mode: meta.hardLocked ? 'prepare' : meta.defaultMode,
    hardLocked: meta.hardLocked,
    constraints: {},
    quietHours: fallbackQuiet,
    dailyPushCap: fallbackCap,
    consecutiveApproved: 0,
    consecutiveReverted: 0,
    promotionOfferedAt: null,
    updatedAt: new Date().toISOString(),
  }
}

export async function listPolicies(
  db: DbQueryable,
  ownerId: string,
): Promise<{
  policies: AutonomyPolicy[]
  quietHours: QuietHours
  dailyPushCap: number
  hardLockedActions: readonly string[]
}> {
  const { rows } = await db.query<PolicyRow>(
    `SELECT owner_id, action_class, mode, constraints, quiet_hours, daily_push_cap,
       consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at
     FROM autonomy_policies
     WHERE owner_id = $1
     ORDER BY action_class ASC`,
    [ownerId],
  )
  const byClass = new Map(rows.map((row) => [row.action_class, row]))
  const sentinel = byClass.get(DEFAULT_POLICY_SENTINEL) ?? rows[0]
  const parsedQuiet = QuietHoursSchema.safeParse(sentinel?.quiet_hours)
  const quietHours = parsedQuiet.success ? parsedQuiet.data : { ...DEFAULT_QUIET_HOURS }
  const dailyPushCap =
    sentinel && Number.isInteger(sentinel.daily_push_cap)
      ? sentinel.daily_push_cap
      : DEFAULT_DAILY_PUSH_CAP

  const seen = new Set<string>([DEFAULT_POLICY_SENTINEL])
  const policies: AutonomyPolicy[] = []
  const nowIso = new Date().toISOString()

  for (const def of ACTION_CLASS_CATALOG) {
    seen.add(def.actionClass)
    const row = byClass.get(def.actionClass)
    if (row) {
      policies.push(mapPolicyRow(row, quietHours, dailyPushCap))
    } else {
      policies.push({
        ownerId,
        actionClass: def.actionClass,
        label: def.label,
        domain: def.domain,
        mode: def.hardLocked ? 'prepare' : def.defaultMode,
        hardLocked: def.hardLocked,
        constraints: {},
        quietHours,
        dailyPushCap,
        consecutiveApproved: 0,
        consecutiveReverted: 0,
        promotionOfferedAt: null,
        updatedAt: nowIso,
      })
    }
  }

  for (const row of rows) {
    if (seen.has(row.action_class)) continue
    policies.push(mapPolicyRow(row, quietHours, dailyPushCap))
  }

  return {
    policies,
    quietHours,
    dailyPushCap,
    hardLockedActions: L3_HARD_LOCKED_ACTIONS,
  }
}

export async function updatePolicy(
  pool: Pool,
  ownerId: string,
  rawInput: UpdateAutonomyRequest,
): Promise<AutonomyPolicy> {
  const parsed = UpdateAutonomyRequestSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new AutonomyError(400, 'invalid-autonomy-policy', 'Cấu hình quyền tự chủ không hợp lệ.')
  }
  const input = parsed.data
  const hardLocked = isHardLockedAction(input.actionClass)

  if (hardLocked && (input.mode === 'auto_with_undo' || input.acceptPromotion === true)) {
    throw new AutonomyError(
      400,
      'l3-hard-locked',
      `Hành động "${input.actionClass}" bị khóa cứng ở mức L3 và không thể bật tự động.`,
    )
  }

  const updated = await transaction(pool, async (client: PoolClient) => {
    const existing = await getPolicy(client, ownerId, input.actionClass)
    let nextMode: AutonomyMode = input.mode ?? existing.mode
    let nextPromotionOfferedAt: string | null = existing.promotionOfferedAt
    let nextConsecutiveApproved = existing.consecutiveApproved
    let nextConsecutiveReverted = existing.consecutiveReverted

    if (input.acceptPromotion) {
      nextMode = 'auto_with_undo'
      nextPromotionOfferedAt = null
      nextConsecutiveReverted = 0
    } else if (input.declinePromotion) {
      nextPromotionOfferedAt = null
      nextConsecutiveApproved = 0
    } else if (input.mode && input.mode !== 'auto_with_undo') {
      nextPromotionOfferedAt = null
    }

    if (hardLocked) {
      nextMode = 'prepare'
      nextPromotionOfferedAt = null
    }

    const nextQuietHours = input.quietHours ?? existing.quietHours
    const nextCap = input.dailyPushCap ?? existing.dailyPushCap
    const nextConstraints = input.constraints ?? existing.constraints

    const {
      rows: [saved],
    } = await client.query<PolicyRow>(
      `INSERT INTO autonomy_policies
         (owner_id, action_class, mode, constraints, quiet_hours, daily_push_cap,
          consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, now())
       ON CONFLICT (owner_id, action_class) DO UPDATE SET
         mode = EXCLUDED.mode,
         constraints = EXCLUDED.constraints,
         quiet_hours = EXCLUDED.quiet_hours,
         daily_push_cap = EXCLUDED.daily_push_cap,
         consecutive_approved = EXCLUDED.consecutive_approved,
         consecutive_reverted = EXCLUDED.consecutive_reverted,
         promotion_offered_at = EXCLUDED.promotion_offered_at,
         updated_at = now()
       RETURNING owner_id, action_class, mode, constraints, quiet_hours, daily_push_cap,
         consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at`,
      [
        ownerId,
        input.actionClass,
        nextMode,
        JSON.stringify(nextConstraints),
        JSON.stringify(nextQuietHours),
        nextCap,
        nextConsecutiveApproved,
        nextConsecutiveReverted,
        nextPromotionOfferedAt,
      ],
    )

    if (input.quietHours !== undefined || input.dailyPushCap !== undefined) {
      await client.query(
        `INSERT INTO autonomy_policies
           (owner_id, action_class, mode, constraints, quiet_hours, daily_push_cap, updated_at)
         VALUES ($1, $2, 'prepare', '{}'::jsonb, $3::jsonb, $4, now())
         ON CONFLICT (owner_id, action_class) DO UPDATE SET
           quiet_hours = EXCLUDED.quiet_hours,
           daily_push_cap = EXCLUDED.daily_push_cap,
           updated_at = now()`,
        [ownerId, DEFAULT_POLICY_SENTINEL, JSON.stringify(nextQuietHours), nextCap],
      )
      await client.query(
        `UPDATE autonomy_policies
         SET quiet_hours = $2::jsonb, daily_push_cap = $3, updated_at = now()
         WHERE owner_id = $1`,
        [ownerId, JSON.stringify(nextQuietHours), nextCap],
      )
    }

    await notifyOwnerEvent(client, ownerId, 'autonomy', {
      payload: {
        actionClass: input.actionClass,
        mode: nextMode,
        quietHours: nextQuietHours,
        dailyPushCap: nextCap,
      },
    })

    return mapPolicyRow(saved, nextQuietHours, nextCap)
  })

  return updated
}

type ActionLedgerRow = {
  id: string
  owner_id: string
  signal_id: string | null
  action_class: string
  tier: string
  status: string
  risk_level: string
  title: string
  summary: string
  why_now: string | null
  source_label: string
  target_route: string | null
  forward_payload: Record<string, unknown>
  undo_payload: Record<string, unknown> | null
  undo_expires_at: Date | null
  executed_at: Date | null
  undone_at: Date | null
  created_at: Date
  updated_at: Date
}

export function buildReceiptForAction(
  row: ActionLedgerRow,
  now = new Date(),
): ActionReceipt | null {
  if (row.status !== 'applied') return null
  const fp =
    row.forward_payload && typeof row.forward_payload === 'object' ? row.forward_payload : {}
  const up = row.undo_payload && typeof row.undo_payload === 'object' ? row.undo_payload : {}
  const isL3 = row.tier === 'L3' || isHardLockedAction(row.action_class)
  const canUndo =
    !isL3 &&
    Boolean(row.undo_payload) &&
    (!row.undo_expires_at || row.undo_expires_at.getTime() > now.getTime())
  const rawReceipt = ActionReceiptSchema.safeParse(fp.receipt ?? up.receipt)
  if (rawReceipt.success) return rawReceipt.data

  const summaryLines = Array.isArray(fp.receiptSummary)
    ? fp.receiptSummary
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .slice(0, 3)
        .map((label) => ({ label }))
    : []

  const undoLine = isL3
    ? 'Xác nhận trực tiếp L3 (không hoàn tác tự động)'
    : canUndo
      ? 'Có thể hoàn tác trong 24 giờ'
      : row.undo_payload && row.undo_expires_at && row.undo_expires_at.getTime() <= now.getTime()
        ? 'Cửa sổ hoàn tác 24 giờ đã hết'
        : 'Không có dữ liệu hoàn tác tự động'

  const lines =
    summaryLines.length > 0
      ? summaryLines
      : [
          {
            label: `Đã áp dụng lúc ${new Date(row.executed_at ?? row.updated_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })}`,
          },
          {
            label: `Nguồn: ${row.source_label}${row.target_route ? ' · Mở trang chi tiết' : ''}`,
            url: row.target_route ?? null,
          },
          { label: undoLine },
        ]

  return {
    statusLabel: row.tier === 'L2' ? 'Đã tự xử lý' : 'Đã thực thi',
    lines: lines.slice(0, 3),
    traceUrl: '/hoat-dong-nen',
  }
}

export function mapActionRow(row: ActionLedgerRow, now = new Date()): ActionLedgerItem {
  const tier = AutonomyTierSchema.parse(row.tier)
  const status = ActionStatusSchema.parse(row.status)
  const riskLevel = RiskLevelSchema.parse(row.risk_level)
  const canUndo =
    status === 'applied' &&
    tier !== 'L3' &&
    !isHardLockedAction(row.action_class) &&
    Boolean(row.undo_payload) &&
    (!row.undo_expires_at || row.undo_expires_at.getTime() > now.getTime())

  return {
    id: row.id,
    ownerId: row.owner_id,
    signalId: row.signal_id,
    actionClass: row.action_class,
    tier,
    status,
    riskLevel,
    title: row.title,
    summary: row.summary,
    whyNow: row.why_now,
    sourceLabel: row.source_label,
    targetRoute: row.target_route,
    forwardPayload:
      row.forward_payload && typeof row.forward_payload === 'object' ? row.forward_payload : {},
    undoPayload: row.undo_payload && typeof row.undo_payload === 'object' ? row.undo_payload : null,
    undoExpiresAt: row.undo_expires_at ? row.undo_expires_at.toISOString() : null,
    executedAt: row.executed_at ? row.executed_at.toISOString() : null,
    undoneAt: row.undone_at ? row.undone_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    canUndo,
    receipt: buildReceiptForAction(row, now),
  }
}

export type CreatePreparedActionInput = {
  ownerId: string
  signalId?: string | null
  actionClass: string
  tier?: AutonomyTier
  riskLevel?: RiskLevel
  title: string
  summary: string
  whyNow?: string | null
  sourceLabel?: string
  targetRoute?: string | null
  forwardPayload?: Record<string, unknown>
  undoPayload?: Record<string, unknown> | null
  replaceExistingClass?: boolean
}

export async function createPreparedAction(
  db: DbQueryable,
  input: CreatePreparedActionInput,
): Promise<ActionLedgerItem> {
  const hardLocked = isHardLockedAction(input.actionClass)
  const tier: AutonomyTier = hardLocked ? 'L3' : (input.tier ?? 'L1')
  const riskLevel: RiskLevel = hardLocked ? 'high' : (input.riskLevel ?? 'medium')

  if (input.replaceExistingClass) {
    await db.query(
      `UPDATE proactive_action_ledger
       SET status = 'expired', updated_at = now()
       WHERE owner_id = $1 AND action_class = $2 AND status = 'prepared'`,
      [input.ownerId, input.actionClass],
    )
  }

  const {
    rows: [inserted],
  } = await db.query<ActionLedgerRow>(
    `INSERT INTO proactive_action_ledger
       (owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
        why_now, source_label, target_route, forward_payload, undo_payload)
     VALUES ($1, $2, $3, $4, 'prepared', $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb)
     RETURNING id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
       why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
       executed_at, undone_at, created_at, updated_at`,
    [
      input.ownerId,
      input.signalId ?? null,
      input.actionClass,
      tier,
      riskLevel,
      input.title,
      input.summary,
      input.whyNow ?? null,
      input.sourceLabel ?? 'Mô phỏng',
      input.targetRoute ?? null,
      JSON.stringify(input.forwardPayload ?? {}),
      input.undoPayload ? JSON.stringify(input.undoPayload) : null,
    ],
  )
  return mapActionRow(inserted)
}

export type ApplyL2AutoActionInput = {
  ownerId: string
  signalId?: string | null
  actionClass: string
  riskLevel?: RiskLevel
  title: string
  summary: string
  whyNow?: string | null
  sourceLabel?: string
  targetRoute?: string | null
  forwardPayload?: Record<string, unknown>
  undoPayload: Record<string, unknown>
  undoHours?: number
  skipNotify?: boolean
}

export async function applyL2AutoAction(
  db: DbQueryable,
  input: ApplyL2AutoActionInput,
): Promise<ActionLedgerItem> {
  if (isHardLockedAction(input.actionClass)) {
    throw new AutonomyError(
      400,
      'l3-hard-locked',
      `Không thể tự động thực thi hành động L3 "${input.actionClass}".`,
    )
  }
  const undoHours = Math.max(1, Math.min(168, input.undoHours ?? 24))
  const undoExpiresAt = new Date(Date.now() + undoHours * 3600_000).toISOString()

  const {
    rows: [inserted],
  } = await db.query<ActionLedgerRow>(
    `INSERT INTO proactive_action_ledger
       (owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
        why_now, source_label, target_route, forward_payload, undo_payload,
        undo_expires_at, executed_at)
     VALUES ($1, $2, $3, 'L2', 'applied', $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, now())
     RETURNING id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
       why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
       executed_at, undone_at, created_at, updated_at`,
    [
      input.ownerId,
      input.signalId ?? null,
      input.actionClass,
      input.riskLevel ?? 'low',
      input.title,
      input.summary,
      input.whyNow ?? null,
      input.sourceLabel ?? 'Mô phỏng',
      input.targetRoute ?? null,
      JSON.stringify(input.forwardPayload ?? {}),
      JSON.stringify(input.undoPayload),
      undoExpiresAt,
    ],
  )
  const action = mapActionRow(inserted)
  if (!input.skipNotify) {
    await notifyOwnerEvent(db, input.ownerId, 'action', {
      actionId: action.id,
      title: action.title,
      summary: action.summary,
      severity: 'calm',
      payload: {
        status: action.status,
        tier: action.tier,
        actionClass: action.actionClass,
        canUndo: action.canUndo,
      },
    })
  }
  return action
}

async function applyActionSideEffect(
  client: PoolClient,
  ownerId: string,
  row: ActionLedgerRow,
  overridePayload?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const payload = { ...(row.forward_payload ?? {}), ...(overridePayload ?? {}) }
  const existingUndo =
    row.undo_payload && typeof row.undo_payload === 'object' ? { ...row.undo_payload } : {}

  if (!isUuid(ownerId)) {
    return Object.keys(existingUndo).length
      ? existingUndo
      : { actionClass: row.action_class, appliedAt: new Date().toISOString() }
  }

  if (row.action_class === 'appointment_rain_buffer') {
    const caseId = typeof payload.caseId === 'string' ? payload.caseId : null
    const hasClientBuffer =
      overridePayload !== undefined && Object.hasOwn(overridePayload, 'bufferMinutes')
    const rawBuffer = payload.bufferMinutes
    let bufferMinutes = 15
    if (hasClientBuffer || (rawBuffer !== undefined && rawBuffer !== null)) {
      if (
        typeof rawBuffer !== 'number' ||
        !Number.isInteger(rawBuffer) ||
        rawBuffer < 5 ||
        rawBuffer > 180
      ) {
        throw new AutonomyError(
          400,
          'invalid-buffer-minutes',
          'Số phút đệm phải là số nguyên từ 5 đến 180.',
        )
      }
      bufferMinutes = rawBuffer
    }
    if (isUuid(caseId)) {
      const {
        rows: [existing],
      } = await client.query<{
        plan: Record<string, unknown> | null
        reminder_at: Date | null
      }>(
        'SELECT plan, reminder_at FROM appointment_cases WHERE id = $1::uuid AND recipient = $2::uuid',
        [caseId, ownerId],
      )
      if (existing) {
        const previousPlan = existing.plan ?? {}
        const previousBuffer =
          typeof previousPlan.departureBufferMinutes === 'number'
            ? previousPlan.departureBufferMinutes
            : 0
        const nextPlan = {
          ...previousPlan,
          departureBufferMinutes: previousBuffer + bufferMinutes,
          rainBufferApplied: true,
        }
        const nextReminderAt = existing.reminder_at
          ? new Date(existing.reminder_at.getTime() - bufferMinutes * 60_000).toISOString()
          : null
        await client.query(
          `UPDATE appointment_cases
           SET plan = $3::jsonb,
               reminder_at = COALESCE($4::timestamptz, reminder_at),
               updated_at = now()
           WHERE id = $1::uuid AND recipient = $2::uuid`,
          [caseId, ownerId, JSON.stringify(nextPlan), nextReminderAt],
        )
        return {
          ...existingUndo,
          caseId,
          previousPlan,
          previousReminderAt: existing.reminder_at ? existing.reminder_at.toISOString() : null,
          appliedBufferMinutes: bufferMinutes,
        }
      }
    }
  } else if (
    row.action_class === 'mcp_l1_action' ||
    row.action_class === 'mcp_l3_tool_call' ||
    row.action_class === 'os_external_action' ||
    row.action_class.startsWith('mcp_l3:')
  ) {
    const authoritative = row.forward_payload ?? {}
    const serverId = typeof authoritative.serverId === 'string' ? authoritative.serverId : null
    const toolName = typeof authoritative.toolName === 'string' ? authoritative.toolName : null
    const args =
      authoritative.arguments &&
      typeof authoritative.arguments === 'object' &&
      !Array.isArray(authoritative.arguments)
        ? (authoritative.arguments as Record<string, unknown>)
        : {}
    if (!serverId || !toolName) {
      throw new AutonomyError(
        400,
        'mcp-payload-incomplete',
        'Đề xuất công cụ MCP thiếu serverId hoặc toolName.',
      )
    }
    const poolRef = { query: client.query.bind(client) } as unknown as Pool
    const execution = await executeMcpTool(poolRef, ownerId, serverId, toolName, args)
    if (execution.isError) {
      throw new AutonomyError(
        502,
        'mcp-execution-error',
        `Công cụ MCP "${toolName}" trả lỗi khi thực thi.`,
      )
    }
    return {
      ...existingUndo,
      actionClass: row.action_class,
      serverId,
      toolName,
      executionResult: execution.content,
      appliedAt: new Date().toISOString(),
    }
  } else if (row.action_class === 'calendar_external_write') {
    const authoritative = row.forward_payload ?? {}
    const caseId = typeof authoritative.caseId === 'string' ? authoritative.caseId : null
    const eventTitle =
      typeof authoritative.eventTitle === 'string' ? authoritative.eventTitle.trim() : ''
    const proposedStartAt =
      typeof authoritative.proposedStartAt === 'string' ? authoritative.proposedStartAt : null
    const proposedEndAt =
      typeof authoritative.proposedEndAt === 'string' ? authoritative.proposedEndAt : null
    const location =
      typeof authoritative.location === 'string' ? authoritative.location.trim() : undefined
    const expectedVersion =
      typeof authoritative.expectedVersion === 'number' &&
      Number.isInteger(authoritative.expectedVersion) &&
      authoritative.expectedVersion >= 0
        ? authoritative.expectedVersion
        : null

    if (isUuid(caseId) && proposedStartAt) {
      const patch: Record<string, unknown> = { startAt: proposedStartAt }
      if (proposedEndAt) patch.endAt = proposedEndAt
      if (eventTitle) patch.title = eventTitle
      if (location !== undefined) patch.location = location
      const result =
        expectedVersion !== null
          ? await client.query(
              `UPDATE appointment_cases
               SET event = event || $3::jsonb,
                   version = version + 1,
                   updated_at = now()
               WHERE id = $1::uuid AND recipient = $2::uuid AND version = $4`,
              [caseId, ownerId, JSON.stringify(patch), expectedVersion],
            )
          : await client.query(
              `UPDATE appointment_cases
               SET event = event || $3::jsonb,
                   version = version + 1,
                   updated_at = now()
               WHERE id = $1::uuid AND recipient = $2::uuid`,
              [caseId, ownerId, JSON.stringify(patch)],
            )
      if (!result.rowCount) {
        throw new AutonomyError(
          expectedVersion !== null ? 409 : 404,
          expectedVersion !== null ? 'calendar-version-conflict' : 'calendar-event-not-found',
          expectedVersion !== null
            ? 'Cuộc hẹn đã thay đổi trước khi áp dụng. Vui lòng xem lại thẻ mới nhất.'
            : 'Không tìm thấy cuộc hẹn cần cập nhật.',
        )
      }
      await emitLifeSignal(
        client,
        {
          ownerId,
          domain: 'personal',
          signalType: 'calendar.updated',
          entityId: caseId,
          dedupeKey: `calendar.updated:${caseId}:${Date.now()}`,
          payload: { caseId, updatedFields: Object.keys(patch) },
        },
        { skipEnqueue: true },
      )
    } else if (eventTitle && proposedStartAt && proposedEndAt && isUuid(ownerId)) {
      const newCaseId = randomUUID()
      const newEvent = {
        id: newCaseId,
        title: eventTitle,
        status: location ? 'in-person' : 'online',
        location: location ?? '',
        startAt: proposedStartAt,
        endAt: proposedEndAt,
        source: 'sample',
        practice: true,
        organizedHere: true,
        etag: 'practice-v1',
      }
      await client.query(
        `INSERT INTO appointment_cases (id, recipient, source, event_ref, event, version)
         VALUES ($1::uuid, $2::uuid, 'sample', $3, $4::jsonb, 1)`,
        [newCaseId, ownerId, `practice:${newCaseId}`, JSON.stringify(newEvent)],
      )
      await emitLifeSignal(
        client,
        {
          ownerId,
          domain: 'personal',
          signalType: 'calendar.created',
          entityId: newCaseId,
          dedupeKey: `calendar.created:${newCaseId}`,
          payload: { caseId: newCaseId, title: eventTitle, startAt: proposedStartAt },
        },
        { skipEnqueue: true },
      )
      return {
        ...existingUndo,
        actionClass: row.action_class,
        caseId: newCaseId,
        appliedAt: new Date().toISOString(),
      }
    } else {
      throw new AutonomyError(
        422,
        'calendar-payload-incomplete',
        'Đề xuất ghi lịch thiếu caseId hoặc đủ eventTitle/startAt/endAt nên chưa thể thực thi.',
      )
    }
  }

  return Object.keys(existingUndo).length
    ? existingUndo
    : { actionClass: row.action_class, appliedAt: new Date().toISOString() }
}

async function executeUndoRollback(
  client: PoolClient,
  ownerId: string,
  row: ActionLedgerRow,
): Promise<boolean> {
  const undo = row.undo_payload && typeof row.undo_payload === 'object' ? row.undo_payload : null
  if (!undo || !isUuid(ownerId)) return true

  if (row.action_class === 'appointment_rain_buffer') {
    const caseId = typeof undo.caseId === 'string' ? undo.caseId : null
    if (isUuid(caseId)) {
      const {
        rows: [existing],
      } = await client.query<{ plan: Record<string, unknown> | null }>(
        'SELECT plan FROM appointment_cases WHERE id = $1::uuid AND recipient = $2::uuid',
        [caseId, ownerId],
      )
      if (existing) {
        const restoredPlan =
          undo.previousPlan && typeof undo.previousPlan === 'object'
            ? undo.previousPlan
            : {
                ...(existing.plan ?? {}),
                departureBufferMinutes:
                  typeof undo.previousBufferMinutes === 'number' ? undo.previousBufferMinutes : 0,
                rainBufferApplied: false,
              }
        const prevReminder =
          typeof undo.previousReminderAt === 'string' ? undo.previousReminderAt : null
        await client.query(
          `UPDATE appointment_cases
           SET plan = $3::jsonb,
               reminder_at = COALESCE($4::timestamptz, reminder_at),
               updated_at = now()
           WHERE id = $1::uuid AND recipient = $2::uuid`,
          [caseId, ownerId, JSON.stringify(restoredPlan), prevReminder],
        )
      }
    }
    return true
  }

  // alert_fold or generic reversible metadata actions require no destructive DB change to undo.
  return true
}

async function recordApprovalForEarnedAutonomy(
  client: PoolClient,
  ownerId: string,
  actionClass: string,
  tier: string,
  edited: boolean,
): Promise<boolean> {
  if (tier !== 'L1' || isHardLockedAction(actionClass)) return false
  const policy = await getPolicy(client, ownerId, actionClass)
  const nextApproved = edited ? 0 : policy.consecutiveApproved + 1
  const shouldOfferPromotion = !edited && nextApproved >= 3 && policy.mode !== 'auto_with_undo'
  const nextPromotionAt = shouldOfferPromotion
    ? (policy.promotionOfferedAt ?? new Date().toISOString())
    : edited
      ? null
      : policy.promotionOfferedAt

  await client.query(
    `INSERT INTO autonomy_policies
       (owner_id, action_class, mode, constraints, quiet_hours, daily_push_cap,
        consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, 0, $8, now())
     ON CONFLICT (owner_id, action_class) DO UPDATE SET
       consecutive_approved = EXCLUDED.consecutive_approved,
       consecutive_reverted = 0,
       promotion_offered_at = EXCLUDED.promotion_offered_at,
       updated_at = now()`,
    [
      ownerId,
      actionClass,
      policy.mode,
      JSON.stringify(policy.constraints),
      JSON.stringify(policy.quietHours),
      policy.dailyPushCap,
      nextApproved,
      nextPromotionAt,
    ],
  )
  return Boolean(shouldOfferPromotion && !policy.promotionOfferedAt)
}

async function recordReversionForEarnedAutonomy(
  client: PoolClient,
  ownerId: string,
  actionClass: string,
  tier: string,
  trigger: 'undo' | 'dismiss',
): Promise<boolean> {
  if (isHardLockedAction(actionClass)) return false
  const policy = await getPolicy(client, ownerId, actionClass)

  if (tier === 'L1' && trigger === 'dismiss') {
    await client.query(
      `INSERT INTO autonomy_policies
         (owner_id, action_class, mode, constraints, quiet_hours, daily_push_cap,
          consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, 0, $7, NULL, now())
       ON CONFLICT (owner_id, action_class) DO UPDATE SET
         consecutive_approved = 0,
         promotion_offered_at = NULL,
         updated_at = now()`,
      [
        ownerId,
        actionClass,
        policy.mode,
        JSON.stringify(policy.constraints),
        JSON.stringify(policy.quietHours),
        policy.dailyPushCap,
        policy.consecutiveReverted,
      ],
    )
    return false
  }

  const nextReverted = policy.consecutiveReverted + 1
  const demote = (policy.mode === 'auto_with_undo' || tier === 'L2') && nextReverted >= 2
  const nextMode: AutonomyMode = demote ? 'prepare' : policy.mode

  await client.query(
    `INSERT INTO autonomy_policies
       (owner_id, action_class, mode, constraints, quiet_hours, daily_push_cap,
        consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, 0, $7, NULL, now())
     ON CONFLICT (owner_id, action_class) DO UPDATE SET
       mode = EXCLUDED.mode,
       consecutive_approved = 0,
       consecutive_reverted = EXCLUDED.consecutive_reverted,
       promotion_offered_at = NULL,
       updated_at = now()`,
    [
      ownerId,
      actionClass,
      nextMode,
      JSON.stringify(policy.constraints),
      JSON.stringify(policy.quietHours),
      policy.dailyPushCap,
      demote ? 0 : nextReverted,
    ],
  )

  if (demote) {
    const meta = describeActionClass(actionClass)
    await recordAttentionDecision(client, ownerId, {
      signalType: 'autonomy.auto_demoted',
      domain: 'system',
      decision: 'silent',
      title: `Hạ "${meta.label}" về mức L1 (Soạn sẵn)`,
      reason: `Tự động hạ từ L2 về L1 sau 2 lần ${trigger === 'undo' ? 'hoàn tác' : 'bỏ qua'} liên tiếp để giữ quyền kiểm soát cho bạn.`,
    })
    await notifyOwnerEvent(client, ownerId, 'autonomy', {
      title: `Đã hạ "${meta.label}" về L1`,
      payload: { actionClass, mode: 'prepare', demoted: true },
    })
  }

  return demote
}

export async function approveAction(
  pool: Pool,
  ownerId: string,
  id: string,
  opts: { edited?: boolean; payload?: Record<string, unknown>; confirm?: boolean } = {},
): Promise<{ action: ActionLedgerItem; idempotent: boolean; promotionOffered: boolean }> {
  // Phase 1: lock row, re-check MCP disabled policy, and atomically claim status='executing'
  // so external MCP/OS I/O never runs inside a DB lock or executes concurrently across replicas.
  const precheck = await transaction(pool, async (client: PoolClient) => {
    const {
      rows: [row],
    } = await client.query<ActionLedgerRow>(
      `SELECT id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at
       FROM proactive_action_ledger
       WHERE id = $1::uuid AND owner_id = $2
       FOR UPDATE`,
      [id, ownerId],
    )
    if (!row) {
      throw new AutonomyError(404, 'action-not-found', 'Không tìm thấy đề xuất hành động.')
    }
    if (row.status === 'applied') {
      return { done: true as const, action: mapActionRow(row) }
    }
    if (row.status === 'executing') {
      const ageMs = Date.now() - row.updated_at.getTime()
      if (ageMs > STALE_EXECUTING_MS) {
        const failureMeta = {
          failedAt: new Date().toISOString(),
          code: 'action-execution-stale',
          reason:
            'Thực thi bị gián đoạn trước khi hoàn tất. Vui lòng kiểm tra dịch vụ bên ngoài trước khi tạo hành động mới.',
        }
        await client.query(
          `UPDATE proactive_action_ledger
           SET status = 'failed',
               undo_payload = COALESCE(undo_payload, '{}'::jsonb) || $3::jsonb,
               updated_at = now()
           WHERE id = $1::uuid AND owner_id = $2 AND status = 'executing'`,
          [id, ownerId, JSON.stringify({ failure: failureMeta })],
        )
        return { done: false as const, stale: true as const }
      }
      throw new AutonomyError(
        409,
        'action-in-flight',
        'Hành động MCP này đang được thực thi, vui lòng chờ hoàn tất.',
      )
    }
    if (row.status !== 'prepared') {
      throw new AutonomyError(
        409,
        'action-not-prepared',
        `Hành động đang ở trạng thái "${row.status}" nên không thể duyệt.`,
      )
    }
    const isL3 = row.tier === 'L3' || isHardLockedAction(row.action_class)
    if (isL3 && opts.confirm !== true) {
      throw new AutonomyError(
        400,
        'l3-confirmation-required',
        'Hành động mức L3 yêu cầu xác nhận trực tiếp (confirm: true).',
      )
    }
    if (!isMcpActionClass(row.action_class)) {
      return { done: false as const, isMcp: false as const, isL3 }
    }
    const authoritative = row.forward_payload ?? {}
    const serverId = typeof authoritative.serverId === 'string' ? authoritative.serverId : null
    const toolName = typeof authoritative.toolName === 'string' ? authoritative.toolName : null
    const args =
      authoritative.arguments &&
      typeof authoritative.arguments === 'object' &&
      !Array.isArray(authoritative.arguments)
        ? (authoritative.arguments as Record<string, unknown>)
        : {}
    if (!serverId || !isUuid(serverId) || !toolName) {
      throw new AutonomyError(
        400,
        'mcp-payload-incomplete',
        'Đề xuất công cụ MCP thiếu serverId hoặc toolName.',
      )
    }
    const {
      rows: [policyRow],
    } = await client.query<{ mode: string }>(
      `SELECT mode FROM mcp_tool_policies
       WHERE owner_id = $1 AND server_id = $2::uuid AND tool_name = $3`,
      [ownerId, serverId, toolName],
    )
    if (policyRow?.mode === 'disabled') {
      throw new AutonomyError(
        403,
        'mcp-tool-disabled',
        `Công cụ MCP "${toolName}" đã bị tắt theo chính sách người dùng.`,
      )
    }
    const claimed = await client.query(
      `UPDATE proactive_action_ledger
       SET status = 'executing', updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2 AND status = 'prepared'`,
      [id, ownerId],
    )
    if (claimed.rowCount !== 1) {
      throw new AutonomyError(
        409,
        'action-in-flight',
        'Hành động MCP này đang được thực thi, vui lòng chờ hoàn tất.',
      )
    }
    return {
      done: false as const,
      isMcp: true as const,
      isL3,
      actionClass: row.action_class,
      existingUndo:
        row.undo_payload && typeof row.undo_payload === 'object' ? row.undo_payload : {},
      serverId,
      toolName,
      args,
    }
  })

  if ('stale' in precheck && precheck.stale) {
    throw new AutonomyError(
      409,
      'action-execution-stale',
      'Hành động MCP trước đó bị gián đoạn và đã chuyển sang trạng thái thất bại. Vui lòng kiểm tra dịch vụ bên ngoài trước khi thử lại.',
    )
  }

  if (precheck.done) {
    return { action: precheck.action, idempotent: true, promotionOffered: false }
  }

  let mcpUndoPayload: Record<string, unknown> | null = null
  if (precheck.isMcp) {
    try {
      const execution = await executeMcpTool(
        pool,
        ownerId,
        precheck.serverId,
        precheck.toolName,
        precheck.args,
        AbortSignal.timeout(20_000),
      )
      if (execution.isError) {
        throw new AutonomyError(
          502,
          'mcp-execution-error',
          `Công cụ MCP "${precheck.toolName}" trả lỗi khi thực thi.`,
        )
      }
      mcpUndoPayload = {
        ...precheck.existingUndo,
        actionClass: precheck.actionClass,
        serverId: precheck.serverId,
        toolName: precheck.toolName,
        executionResult: execution.content,
        appliedAt: new Date().toISOString(),
      }
    } catch (err) {
      const isGuaranteedPreDispatch =
        err instanceof McpHubError && PRE_DISPATCH_MCP_ERROR_CODES.has(err.code)
      if (isGuaranteedPreDispatch) {
        await pool
          .query(
            `UPDATE proactive_action_ledger
             SET status = 'prepared', updated_at = now()
             WHERE id = $1::uuid AND owner_id = $2 AND status = 'executing'`,
            [id, ownerId],
          )
          .catch(() => {})
        throw err
      }
      const errMessage = redactSecrets(
        err instanceof Error ? err.message : 'MCP execution failed',
        [],
      ).slice(0, 240)
      const errCode =
        err instanceof AutonomyError || err instanceof McpHubError
          ? err.code
          : 'mcp-execution-indeterminate'
      await pool
        .query(
          `UPDATE proactive_action_ledger
           SET status = 'failed',
               undo_payload = COALESCE(undo_payload, '{}'::jsonb) || $3::jsonb,
               updated_at = now()
           WHERE id = $1::uuid AND owner_id = $2 AND status = 'executing'`,
          [
            id,
            ownerId,
            JSON.stringify({
              failure: {
                failedAt: new Date().toISOString(),
                code: errCode,
                reason: errMessage,
              },
            }),
          ],
        )
        .catch(() => {})
      if (err instanceof AutonomyError) {
        throw err
      }
      throw new AutonomyError(
        502,
        'mcp-execution-indeterminate',
        'Hành động đã gửi đi nhưng chưa xác nhận được kết quả từ máy chủ MCP. Vui lòng kiểm tra dịch vụ bên ngoài trước khi thử lại để tránh thực thi trùng lặp.',
      )
    }
  }

  return transaction(pool, async (client: PoolClient) => {
    const expectedStatus = precheck.isMcp ? 'executing' : 'prepared'
    const {
      rows: [row],
    } = await client.query<ActionLedgerRow>(
      `SELECT id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at
       FROM proactive_action_ledger
       WHERE id = $1::uuid AND owner_id = $2 AND status = $3
       FOR UPDATE`,
      [id, ownerId, expectedStatus],
    )
    if (!row) {
      const {
        rows: [current],
      } = await client.query<ActionLedgerRow>(
        `SELECT id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
           why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
           executed_at, undone_at, created_at, updated_at
         FROM proactive_action_ledger
         WHERE id = $1::uuid AND owner_id = $2`,
        [id, ownerId],
      )
      if (!current) {
        throw new AutonomyError(404, 'action-not-found', 'Không tìm thấy đề xuất hành động.')
      }
      if (current.status === 'applied') {
        return { action: mapActionRow(current), idempotent: true, promotionOffered: false }
      }
      if (current.status === 'executing') {
        throw new AutonomyError(
          409,
          'action-in-flight',
          'Hành động MCP này đang được thực thi, vui lòng chờ hoàn tất.',
        )
      }
      throw new AutonomyError(
        409,
        'action-not-prepared',
        `Hành động đang ở trạng thái "${current.status}" nên không thể duyệt.`,
      )
    }

    const isL3 = row.tier === 'L3' || isHardLockedAction(row.action_class)
    if (isL3 && opts.confirm !== true) {
      throw new AutonomyError(
        400,
        'l3-confirmation-required',
        'Hành động mức L3 yêu cầu xác nhận trực tiếp (confirm: true).',
      )
    }

    const undoPayload =
      mcpUndoPayload ?? (await applyActionSideEffect(client, ownerId, row, opts.payload))
    const undoExpiresAt = isL3 ? null : new Date(Date.now() + 24 * 3600_000).toISOString()

    const {
      rows: [updated],
    } = await client.query<ActionLedgerRow>(
      `UPDATE proactive_action_ledger
       SET status = 'applied',
           undo_payload = $3::jsonb,
           undo_expires_at = $4,
           executed_at = now(),
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2 AND status = $5
       RETURNING id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at`,
      [id, ownerId, isL3 ? null : JSON.stringify(undoPayload), undoExpiresAt, expectedStatus],
    )
    if (!updated) {
      throw new AutonomyError(
        409,
        'action-state-conflict',
        'Trạng thái hành động đã thay đổi, vui lòng thử lại.',
      )
    }

    const promotionOffered = await recordApprovalForEarnedAutonomy(
      client,
      ownerId,
      row.action_class,
      row.tier,
      Boolean(opts.edited),
    )

    const action = mapActionRow(updated)
    await notifyOwnerEvent(client, ownerId, 'action', {
      actionId: action.id,
      title: action.title,
      payload: {
        status: action.status,
        tier: action.tier,
        promotionOffered,
      },
    })

    return { action, idempotent: false, promotionOffered }
  })
}

export async function dismissAction(
  pool: Pool,
  ownerId: string,
  id: string,
  opts: { reason?: string } = {},
): Promise<{ action: ActionLedgerItem; idempotent: boolean; demoted: boolean }> {
  return transaction(pool, async (client: PoolClient) => {
    const {
      rows: [row],
    } = await client.query<ActionLedgerRow>(
      `SELECT id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at
       FROM proactive_action_ledger
       WHERE id = $1::uuid AND owner_id = $2
       FOR UPDATE`,
      [id, ownerId],
    )
    if (!row) {
      throw new AutonomyError(404, 'action-not-found', 'Không tìm thấy đề xuất hành động.')
    }
    if (row.status === 'dismissed') {
      return { action: mapActionRow(row), idempotent: true, demoted: false }
    }
    if (row.status !== 'prepared') {
      throw new AutonomyError(
        409,
        'action-not-dismissable',
        `Hành động đang ở trạng thái "${row.status}" nên không thể bỏ qua.`,
      )
    }

    const nextForward = {
      ...(row.forward_payload ?? {}),
      ...(opts.reason ? { dismissReason: opts.reason } : {}),
    }

    const {
      rows: [updated],
    } = await client.query<ActionLedgerRow>(
      `UPDATE proactive_action_ledger
       SET status = 'dismissed',
           forward_payload = $3::jsonb,
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at`,
      [id, ownerId, JSON.stringify(nextForward)],
    )

    const demoted = await recordReversionForEarnedAutonomy(
      client,
      ownerId,
      row.action_class,
      row.tier,
      'dismiss',
    )

    const action = mapActionRow(updated)
    await notifyOwnerEvent(client, ownerId, 'action', {
      actionId: action.id,
      title: action.title,
      payload: { status: action.status, demoted },
    })
    return { action, idempotent: false, demoted }
  })
}

export async function undoAction(
  pool: Pool,
  ownerId: string,
  id: string,
): Promise<{ action: ActionLedgerItem; idempotent: boolean; demoted: boolean }> {
  return transaction(pool, async (client: PoolClient) => {
    const {
      rows: [row],
    } = await client.query<ActionLedgerRow>(
      `SELECT id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at
       FROM proactive_action_ledger
       WHERE id = $1::uuid AND owner_id = $2
       FOR UPDATE`,
      [id, ownerId],
    )
    if (!row) {
      throw new AutonomyError(404, 'action-not-found', 'Không tìm thấy hành động cần hoàn tác.')
    }
    if (row.status === 'undone') {
      return { action: mapActionRow(row), idempotent: true, demoted: false }
    }
    if (row.status !== 'applied') {
      throw new AutonomyError(
        409,
        'action-not-applied',
        `Chỉ có thể hoàn tác hành động đã thực thi (hiện tại: "${row.status}").`,
      )
    }
    if (row.tier === 'L3' || isHardLockedAction(row.action_class)) {
      throw new AutonomyError(
        400,
        'l3-not-undoable',
        'Hành động mức L3 không hỗ trợ hoàn tác tự động.',
      )
    }
    if (row.undo_expires_at && row.undo_expires_at.getTime() < Date.now()) {
      throw new AutonomyError(
        410,
        'undo-window-expired',
        'Đã hết cửa sổ 24 giờ hoàn tác cho hành động này.',
      )
    }

    await executeUndoRollback(client, ownerId, row)

    const {
      rows: [updated],
    } = await client.query<ActionLedgerRow>(
      `UPDATE proactive_action_ledger
       SET status = 'undone',
           undone_at = now(),
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at`,
      [id, ownerId],
    )

    const demoted = await recordReversionForEarnedAutonomy(
      client,
      ownerId,
      row.action_class,
      row.tier,
      'undo',
    )

    const action = mapActionRow(updated)
    await notifyOwnerEvent(client, ownerId, 'action', {
      actionId: action.id,
      title: action.title,
      payload: { status: action.status, demoted },
    })

    return { action, idempotent: false, demoted }
  })
}

export async function batchApproveActions(
  pool: Pool,
  ownerId: string,
  ids: string[],
): Promise<{ approved: ActionLedgerItem[]; promotionOffers: string[] }> {
  const uniqueIds = [...new Set(ids)]
  if (!uniqueIds.length) {
    throw new AutonomyError(
      400,
      'empty-batch',
      'Danh sách hành động duyệt theo lô không được rỗng.',
    )
  }

  return transaction(pool, async (client: PoolClient) => {
    const { rows } = await client.query<ActionLedgerRow>(
      `SELECT id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at
       FROM proactive_action_ledger
       WHERE owner_id = $1 AND id = ANY($2::uuid[])
       ORDER BY created_at ASC, id ASC
       FOR UPDATE`,
      [ownerId, uniqueIds],
    )

    if (rows.length !== uniqueIds.length) {
      throw new AutonomyError(
        404,
        'batch-action-not-found',
        'Một hoặc nhiều hành động trong lô không tồn tại hoặc không thuộc phiên này.',
      )
    }

    const forbiddenL3 = rows.find(
      (row) => row.tier === 'L3' || isHardLockedAction(row.action_class),
    )
    if (forbiddenL3) {
      throw new AutonomyError(
        400,
        'l3-batch-forbidden',
        `Không thể duyệt theo lô vì "${forbiddenL3.title}" là hành động khóa cứng mức L3.`,
      )
    }

    const forbiddenMcp = rows.find((row) => isMcpActionClass(row.action_class))
    if (forbiddenMcp) {
      throw new AutonomyError(
        400,
        'mcp-batch-forbidden',
        `Không thể duyệt theo lô hành động MCP "${forbiddenMcp.title}"; hãy duyệt từng mục để tránh giữ khóa DB khi gọi công cụ ngoài.`,
      )
    }

    const invalidStatus = rows.find((row) => row.status !== 'prepared' && row.status !== 'applied')
    if (invalidStatus) {
      throw new AutonomyError(
        409,
        'batch-action-invalid-status',
        `Hành động "${invalidStatus.title}" đang ở trạng thái "${invalidStatus.status}".`,
      )
    }

    const approved: ActionLedgerItem[] = []
    const promotionOffers: string[] = []

    for (const row of rows) {
      if (row.status === 'applied') {
        approved.push(mapActionRow(row))
        continue
      }
      const undoPayload = await applyActionSideEffect(client, ownerId, row)
      const undoExpiresAt = new Date(Date.now() + 24 * 3600_000).toISOString()
      const {
        rows: [updated],
      } = await client.query<ActionLedgerRow>(
        `UPDATE proactive_action_ledger
         SET status = 'applied',
             undo_payload = $3::jsonb,
             undo_expires_at = $4,
             executed_at = now(),
             updated_at = now()
         WHERE id = $1::uuid AND owner_id = $2
         RETURNING id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
           why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
           executed_at, undone_at, created_at, updated_at`,
        [row.id, ownerId, JSON.stringify(undoPayload), undoExpiresAt],
      )
      const promoted = await recordApprovalForEarnedAutonomy(
        client,
        ownerId,
        row.action_class,
        row.tier,
        false,
      )
      if (promoted) promotionOffers.push(row.action_class)
      approved.push(mapActionRow(updated))
    }

    await notifyOwnerEvent(client, ownerId, 'action', {
      title: `Đã duyệt nhanh ${approved.length} mục`,
      payload: {
        batchCount: approved.length,
        ids: approved.map((item) => item.id),
        promotionOffers,
      },
    })

    return { approved, promotionOffers }
  })
}

export async function snoozeAction(
  pool: Pool,
  ownerId: string,
  id: string,
  rawOpts: { waitUntilIso?: string; minutes?: number; reason?: string } = {},
  idempotencyKey?: string | null,
): Promise<{ action: ActionLedgerItem; waitUntilIso: string; idempotent?: boolean }> {
  const parsed = ActionSnoozeRequestSchema.safeParse(rawOpts)
  if (!parsed.success) {
    throw new AutonomyError(400, 'invalid-snooze', 'Thời gian nhắc lại không hợp lệ.')
  }
  const waitUntilMs = parsed.data.waitUntilIso
    ? Date.parse(parsed.data.waitUntilIso)
    : Date.now() + (parsed.data.minutes ?? 120) * 60_000
  if (!Number.isFinite(waitUntilMs) || waitUntilMs <= Date.now() + 60_000) {
    throw new AutonomyError(
      400,
      'invalid-snooze-time',
      'Thời điểm nhắc lại phải nằm trong tương lai (ít nhất 1 phút).',
    )
  }
  const waitUntilIso = new Date(waitUntilMs).toISOString()
  const cleanKey = idempotencyKey?.trim().slice(0, 128) || null

  return transaction(pool, async (client: PoolClient) => {
    const {
      rows: [row],
    } = await client.query<ActionLedgerRow>(
      `SELECT id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at
       FROM proactive_action_ledger
       WHERE id = $1::uuid AND owner_id = $2
       FOR UPDATE`,
      [id, ownerId],
    )
    if (!row) {
      throw new AutonomyError(404, 'action-not-found', 'Không tìm thấy đề xuất hành động.')
    }
    const existingFp =
      row.forward_payload && typeof row.forward_payload === 'object' ? row.forward_payload : {}
    if (
      cleanKey &&
      existingFp.snoozeIdempotencyKey === cleanKey &&
      typeof existingFp.snoozedUntil === 'string'
    ) {
      return {
        action: mapActionRow(row),
        waitUntilIso: existingFp.snoozedUntil,
        idempotent: true,
      }
    }
    if (row.status !== 'prepared') {
      throw new AutonomyError(
        409,
        'action-not-snoozable',
        `Chỉ có thể tạm hoãn đề xuất đang chờ (hiện tại: "${row.status}").`,
      )
    }

    const nextForward = {
      ...existingFp,
      snoozedUntil: waitUntilIso,
      ...(cleanKey ? { snoozeIdempotencyKey: cleanKey } : {}),
      ...(parsed.data.reason ? { snoozeReason: parsed.data.reason } : {}),
    }

    const {
      rows: [updated],
    } = await client.query<ActionLedgerRow>(
      `UPDATE proactive_action_ledger
       SET forward_payload = $3::jsonb,
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2 AND status = 'prepared'
       RETURNING id, owner_id, signal_id, action_class, tier, status, risk_level, title, summary,
         why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at,
         executed_at, undone_at, created_at, updated_at`,
      [id, ownerId, JSON.stringify(nextForward)],
    )
    if (!updated) {
      throw new AutonomyError(
        409,
        'action-stale',
        'Đề xuất đã thay đổi trạng thái trước khi tạm hoãn.',
      )
    }

    const goalId = typeof existingFp.goalId === 'string' ? existingFp.goalId : null
    if (isUuid(goalId)) {
      const {
        rows: [hasGoals],
      } = await client.query<{ ok: boolean }>(
        "SELECT to_regclass('public.standing_goals') IS NOT NULL AS ok",
      )
      if (hasGoals?.ok) {
        await client.query(
          `UPDATE standing_goals
           SET next_check_at = $3::timestamptz,
               last_decision = 'wait_until',
               last_reason = $4,
               updated_at = now()
           WHERE id = $1::uuid AND owner_id = $2`,
          [
            goalId,
            ownerId,
            waitUntilIso,
            parsed.data.reason ?? `Người dùng tạm hoãn đề xuất đến ${waitUntilIso}`,
          ],
        )
      }
    }

    const action = mapActionRow(updated)
    await notifyOwnerEvent(client, ownerId, 'action', {
      actionId: action.id,
      title: action.title,
      payload: { status: action.status, snoozedUntil: waitUntilIso },
    })

    return { action, waitUntilIso, idempotent: false }
  })
}
