import { z } from 'zod'

export const AUTONOMY_TIERS = ['L0', 'L1', 'L2', 'L3'] as const
export const AutonomyTierSchema = z.enum(AUTONOMY_TIERS)
export type AutonomyTier = z.infer<typeof AutonomyTierSchema>

export const AUTONOMY_MODES = ['observe', 'prepare', 'auto_with_undo'] as const
export const AutonomyModeSchema = z.enum(AUTONOMY_MODES)
export type AutonomyMode = z.infer<typeof AutonomyModeSchema>

export const L3_HARD_LOCKED_ACTIONS = [
  'stripe_checkout',
  'pretix_submit',
  'calendar_external_write',
  'external_call_or_message',
  'account_delete',
  'mcp_l3_tool_call',
  'os_external_action',
] as const
export const HardLockedActionSchema = z.enum(L3_HARD_LOCKED_ACTIONS)
export type HardLockedAction = z.infer<typeof HardLockedActionSchema>

export const LIFE_DOMAINS = [
  'finance',
  'personal',
  'study',
  'mcp',
  'os',
  'memory',
  'system',
] as const
export const LifeDomainSchema = z.enum(LIFE_DOMAINS)
export type LifeDomain = z.infer<typeof LifeDomainSchema>

export const SIGNAL_SEVERITIES = ['calm', 'attention', 'urgent'] as const
export const SignalSeveritySchema = z.enum(SIGNAL_SEVERITIES)
export type SignalSeverity = z.infer<typeof SignalSeveritySchema>

export const ACTION_STATUSES = [
  'prepared',
  'applied',
  'undone',
  'dismissed',
  'expired',
  'failed',
] as const
export const ActionStatusSchema = z.enum(ACTION_STATUSES)
export type ActionStatus = z.infer<typeof ActionStatusSchema>

export const RISK_LEVELS = ['low', 'medium', 'high'] as const
export const RiskLevelSchema = z.enum(RISK_LEVELS)
export type RiskLevel = z.infer<typeof RiskLevelSchema>

export const ATTENTION_DECISIONS = [
  'notified',
  'silent',
  'deferred_quiet_hours',
  'deferred_meeting',
  'capped_daily_budget',
  'cooldown_briefing_only',
] as const
export const AttentionDecisionSchema = z.enum(ATTENTION_DECISIONS)
export type AttentionDecision = z.infer<typeof AttentionDecisionSchema>

export const DEMO_SCENARIO_IDS = [
  'study-calendar-triage',
  'expense-budget-guard',
  'mcp-hitl-safety',
  'adaptive-watcher-memory',
] as const
export const DemoScenarioIdSchema = z.enum(DEMO_SCENARIO_IDS)
export type DemoScenarioId = z.infer<typeof DemoScenarioIdSchema>

const hhmmPattern = /^([01]\d|2[0-3]):[0-5]\d$/

export const QuietHoursSchema = z
  .object({
    enabled: z.boolean().default(true),
    start: z.string().regex(hhmmPattern).default('22:00'),
    end: z.string().regex(hhmmPattern).default('07:00'),
    tz: z.string().trim().min(1).max(64).default('Asia/Ho_Chi_Minh'),
  })
  .strict()
export type QuietHours = z.infer<typeof QuietHoursSchema>

export const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: true,
  start: '22:00',
  end: '07:00',
  tz: 'Asia/Ho_Chi_Minh',
}

export const LifeSignalSchema = z
  .object({
    id: z.string().uuid(),
    ownerId: z.string().min(1).max(128),
    domain: LifeDomainSchema,
    signalType: z.string().trim().min(1).max(120),
    entityId: z.string().max(160).nullable(),
    severity: SignalSeveritySchema,
    payload: z.record(z.unknown()),
    dedupeKey: z.string().trim().min(1).max(255),
    createdAt: z.string().datetime({ offset: true }),
    expiresAt: z.string().datetime({ offset: true }).nullable(),
    consumedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict()
export type LifeSignal = z.infer<typeof LifeSignalSchema>

export const AutonomyPolicySchema = z
  .object({
    ownerId: z.string().min(1).max(128),
    actionClass: z.string().trim().min(1).max(120),
    label: z.string().trim().min(1).max(120).optional(),
    domain: LifeDomainSchema.optional(),
    mode: AutonomyModeSchema,
    hardLocked: z.boolean().default(false),
    constraints: z.record(z.unknown()).default({}),
    quietHours: QuietHoursSchema,
    dailyPushCap: z.number().int().min(0).max(50).default(5),
    consecutiveApproved: z.number().int().nonnegative().default(0),
    consecutiveReverted: z.number().int().nonnegative().default(0),
    promotionOfferedAt: z.string().datetime({ offset: true }).nullable().default(null),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
export type AutonomyPolicy = z.infer<typeof AutonomyPolicySchema>

export const ActionLedgerItemSchema = z
  .object({
    id: z.string().uuid(),
    ownerId: z.string().min(1).max(128),
    signalId: z.string().uuid().nullable(),
    actionClass: z.string().trim().min(1).max(120),
    tier: AutonomyTierSchema,
    status: ActionStatusSchema,
    riskLevel: RiskLevelSchema,
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(600),
    whyNow: z.string().trim().max(320).nullable(),
    sourceLabel: z.string().trim().min(1).max(60),
    targetRoute: z.string().max(240).nullable(),
    forwardPayload: z.record(z.unknown()),
    undoPayload: z.record(z.unknown()).nullable(),
    undoExpiresAt: z.string().datetime({ offset: true }).nullable(),
    executedAt: z.string().datetime({ offset: true }).nullable(),
    undoneAt: z.string().datetime({ offset: true }).nullable(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    canUndo: z.boolean().optional(),
  })
  .strict()
export type ActionLedgerItem = z.infer<typeof ActionLedgerItemSchema>

export const BriefingItemSchema = z
  .object({
    id: z.string().uuid(),
    actionClass: z.string().trim().min(1).max(120),
    tier: AutonomyTierSchema,
    status: ActionStatusSchema,
    riskLevel: RiskLevelSchema,
    domain: LifeDomainSchema,
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(600),
    whyNow: z.string().trim().max(320).nullable(),
    sourceLabel: z.string().trim().min(1).max(60),
    targetRoute: z.string().max(240).nullable(),
    batchEligible: z.boolean(),
    canUndo: z.boolean(),
    undoExpiresAt: z.string().datetime({ offset: true }).nullable(),
    forwardPayload: z.record(z.unknown()),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict()
export type BriefingItem = z.infer<typeof BriefingItemSchema>

export const BriefingPulseSchema = z
  .object({
    pendingDecisions: z.number().int().nonnegative(),
    autoActedToday: z.number().int().nonnegative(),
    eventsToday: z.number().int().nonnegative(),
    upcomingDeadlines72h: z.number().int().nonnegative().default(0),
    connectedMcpServers: z.number().int().nonnegative().default(0),
    activeWatchers: z.number().int().nonnegative().default(0),
    safeUntilDate: z.string().max(40).nullable(),
    silentPreventedToday: z.number().int().nonnegative(),
    freeToSpendVnd: z.number().int().safe().nullable().optional(),
    budgetUtilizationPct: z.number().min(0).max(999).nullable().optional(),
  })
  .strict()
export type BriefingPulse = z.infer<typeof BriefingPulseSchema>

export const PromotionOfferSchema = z
  .object({
    actionClass: z.string().trim().min(1).max(120),
    label: z.string().trim().min(1).max(120),
    consecutiveApproved: z.number().int().nonnegative(),
    offeredAt: z.string().datetime({ offset: true }),
    suggestedMode: z.literal('auto_with_undo'),
  })
  .strict()
export type PromotionOffer = z.infer<typeof PromotionOfferSchema>

export const ProactiveBriefingSchema = z
  .object({
    id: z.string().uuid(),
    windowKey: z.string().trim().min(1).max(80),
    summary: z.string().trim().min(1).max(600),
    ambientState: SignalSeveritySchema,
    pulse: BriefingPulseSchema,
    items: z.array(BriefingItemSchema).max(3),
    autoActed: z.array(BriefingItemSchema).max(10),
    promotionOffers: z.array(PromotionOfferSchema).max(10),
    signalIds: z.array(z.string().uuid()),
    generatedAt: z.string().datetime({ offset: true }),
    readAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict()
export type ProactiveBriefing = z.infer<typeof ProactiveBriefingSchema>

export const SilentLogEntrySchema = z
  .object({
    id: z.string().uuid(),
    signalId: z.string().uuid().nullable(),
    signalType: z.string().trim().min(1).max(120),
    domain: LifeDomainSchema,
    decision: AttentionDecisionSchema,
    reason: z.string().trim().min(1).max(400),
    title: z.string().trim().max(200).nullable(),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict()
export type SilentLogEntry = z.infer<typeof SilentLogEntrySchema>

export const ProactiveSseEventSchema = z
  .object({
    id: z.string().min(1).max(128),
    type: z.enum(['connected', 'signal', 'briefing', 'action', 'autonomy', 'silent', 'demo']),
    ownerId: z.string().min(1).max(128),
    domain: LifeDomainSchema.optional(),
    signalType: z.string().max(120).optional(),
    severity: SignalSeveritySchema.optional(),
    ambientState: SignalSeveritySchema.optional(),
    actionId: z.string().uuid().optional(),
    title: z.string().max(200).optional(),
    summary: z.string().max(400).optional(),
    payload: z.record(z.unknown()).optional(),
    timestamp: z.string().datetime({ offset: true }),
  })
  .strict()
export type ProactiveSseEvent = z.infer<typeof ProactiveSseEventSchema>

export const BatchActionRequestSchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(20),
  })
  .strict()
export type BatchActionRequest = z.infer<typeof BatchActionRequestSchema>

export const ActionApproveRequestSchema = z
  .object({
    edited: z.boolean().optional(),
    confirm: z.boolean().optional(),
    payload: z.record(z.unknown()).optional(),
  })
  .strict()
export type ActionApproveRequest = z.infer<typeof ActionApproveRequestSchema>

export const ActionDismissRequestSchema = z
  .object({
    reason: z.string().trim().max(240).optional(),
  })
  .strict()
export type ActionDismissRequest = z.infer<typeof ActionDismissRequestSchema>

export const UpdateAutonomyRequestSchema = z
  .object({
    actionClass: z.string().trim().min(1).max(120).default('__default__'),
    mode: AutonomyModeSchema.optional(),
    constraints: z.record(z.unknown()).optional(),
    quietHours: QuietHoursSchema.optional(),
    dailyPushCap: z.number().int().min(0).max(50).optional(),
    acceptPromotion: z.boolean().optional(),
    declinePromotion: z.boolean().optional(),
  })
  .strict()
export type UpdateAutonomyRequest = z.input<typeof UpdateAutonomyRequestSchema>

export type ActionClassDefinition = {
  actionClass: string
  label: string
  domain: LifeDomain
  defaultMode: AutonomyMode
  hardLocked: boolean
}

export const ACTION_CLASS_CATALOG: readonly ActionClassDefinition[] = [
  {
    actionClass: 'study_block_plan',
    label: 'Gợi ý khung giờ ôn tập trước deadline',
    domain: 'study',
    defaultMode: 'prepare',
    hardLocked: false,
  },
  {
    actionClass: 'expense_budget_guard',
    label: 'Cảnh báo vượt ngưỡng ngân sách tháng',
    domain: 'finance',
    defaultMode: 'prepare',
    hardLocked: false,
  },
  {
    actionClass: 'bill_reminder',
    label: 'Nhắc hóa đơn định kỳ sắp đến hạn',
    domain: 'finance',
    defaultMode: 'prepare',
    hardLocked: false,
  },
  {
    actionClass: 'appointment_rain_buffer',
    label: 'Đệm giờ xuất phát nội bộ khi mưa / kẹt xe',
    domain: 'personal',
    defaultMode: 'prepare',
    hardLocked: false,
  },
  {
    actionClass: 'watcher_alert',
    label: 'Thông báo từ Proactive Watcher tùy chỉnh',
    domain: 'system',
    defaultMode: 'prepare',
    hardLocked: false,
  },
  {
    actionClass: 'mcp_l1_action',
    label: 'Thao tác MCP mức L1 (tạo nháp / ghi chú cục bộ)',
    domain: 'mcp',
    defaultMode: 'prepare',
    hardLocked: false,
  },
  {
    actionClass: 'alert_fold',
    label: 'Gộp thông báo trùng vào Bản tin',
    domain: 'system',
    defaultMode: 'auto_with_undo',
    hardLocked: false,
  },
  {
    actionClass: 'memory_derived_match',
    label: 'Gợi ý từ sở thích đã học',
    domain: 'memory',
    defaultMode: 'prepare',
    hardLocked: false,
  },
  {
    actionClass: 'calendar_external_write',
    label: 'Ghi / sửa Google Calendar (Khóa L3)',
    domain: 'personal',
    defaultMode: 'prepare',
    hardLocked: true,
  },
  {
    actionClass: 'external_call_or_message',
    label: 'Gọi điện / gửi tin nhắn ngoài hệ thống (Khóa L3)',
    domain: 'personal',
    defaultMode: 'prepare',
    hardLocked: true,
  },
  {
    actionClass: 'mcp_l3_tool_call',
    label: 'Công cụ MCP rủi ro cao: gửi / xóa / thanh toán (Khóa L3)',
    domain: 'mcp',
    defaultMode: 'prepare',
    hardLocked: true,
  },
  {
    actionClass: 'os_external_action',
    label: 'Thực thi / mở ứng dụng OS bên ngoài (Khóa L3)',
    domain: 'os',
    defaultMode: 'prepare',
    hardLocked: true,
  },
  {
    actionClass: 'stripe_checkout',
    label: 'Thanh toán Stripe (Khóa L3)',
    domain: 'finance',
    defaultMode: 'prepare',
    hardLocked: true,
  },
  {
    actionClass: 'pretix_submit',
    label: 'Đăng ký vé ngoài hệ thống (Khóa L3)',
    domain: 'system',
    defaultMode: 'prepare',
    hardLocked: true,
  },
  {
    actionClass: 'account_delete',
    label: 'Xóa tài khoản & toàn bộ dữ liệu (Khóa L3)',
    domain: 'system',
    defaultMode: 'prepare',
    hardLocked: true,
  },
] as const

export function isHardLockedActionClass(actionClass: string): boolean {
  return (
    (L3_HARD_LOCKED_ACTIONS as readonly string[]).includes(actionClass) ||
    actionClass.startsWith('mcp_l3:')
  )
}
