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
  'executing',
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

export const GOAL_PRIORITIES = ['low', 'medium', 'high'] as const
export const GoalPrioritySchema = z.enum(GOAL_PRIORITIES)
export type GoalPriority = z.infer<typeof GoalPrioritySchema>

export const GOAL_STATUSES = ['active', 'paused', 'completed'] as const
export const GoalStatusSchema = z.enum(GOAL_STATUSES)
export type GoalStatus = z.infer<typeof GoalStatusSchema>

export const WORTH_ACTING_DECISIONS = ['act', 'silent', 'wait_until'] as const
export const WorthActingDecisionTypeSchema = z.enum(WORTH_ACTING_DECISIONS)
export type WorthActingDecisionType = z.infer<typeof WorthActingDecisionTypeSchema>

export const OUTBOUND_CHANNEL_KINDS = ['telegram', 'webhook'] as const
export const OutboundChannelKindSchema = z.enum(OUTBOUND_CHANNEL_KINDS)
export type OutboundChannelKind = z.infer<typeof OutboundChannelKindSchema>

export const MICRO_ACTION_KINDS = ['approve', 'snooze', 'discuss', 'dismiss', 'connect'] as const
export const MicroActionKindSchema = z.enum(MICRO_ACTION_KINDS)
export type MicroActionKind = z.infer<typeof MicroActionKindSchema>

export const BriefingCitationSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    source: z.string().trim().min(1).max(80),
    url: z.string().trim().max(400).nullable().optional(),
    excerpt: z.string().trim().max(240).nullable().optional(),
  })
  .strict()
export type BriefingCitation = z.infer<typeof BriefingCitationSchema>

export const MicroActionSchema = z
  .object({
    kind: MicroActionKindSchema,
    label: z.string().trim().min(1).max(80),
    payload: z.record(z.unknown()).optional(),
  })
  .strict()
export type MicroAction = z.infer<typeof MicroActionSchema>

export const ActionReceiptLineSchema = z
  .object({
    label: z.string().trim().min(1).max(200),
    url: z.string().trim().max(400).nullable().optional(),
  })
  .strict()
export type ActionReceiptLine = z.infer<typeof ActionReceiptLineSchema>

export const ActionReceiptSchema = z
  .object({
    statusLabel: z.string().trim().min(1).max(80),
    lines: z.array(ActionReceiptLineSchema).max(5),
    traceUrl: z.string().trim().max(240).nullable().optional(),
  })
  .strict()
export type ActionReceipt = z.infer<typeof ActionReceiptSchema>

export const ConnectorHintSchema = z
  .object({
    presetId: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(1).max(240),
    targetRoute: z.string().trim().max(240).optional(),
  })
  .strict()
export type ConnectorHint = z.infer<typeof ConnectorHintSchema>

export const WorthActingDecisionSchema = z
  .object({
    decision: WorthActingDecisionTypeSchema,
    reason: z.string().trim().min(1).max(400),
    severity: SignalSeveritySchema.default('calm'),
    waitUntilIso: z.string().datetime({ offset: true }).nullable().optional(),
    actionClass: z.string().trim().min(1).max(120).default('goal_proactive_suggestion'),
    tier: AutonomyTierSchema.default('L1'),
    title: z.string().trim().max(200).optional(),
    summary: z.string().trim().max(600).optional(),
    whyNow: z.string().trim().max(320).optional(),
    citations: z.array(BriefingCitationSchema).max(6).default([]),
    epistemicGaps: z.array(z.string().trim().min(1).max(240)).max(6).default([]),
    microActions: z.array(MicroActionSchema).max(4).default([]),
    receiptSummary: z.array(z.string().trim().min(1).max(200)).max(3).optional(),
    connectorHint: ConnectorHintSchema.nullable().optional(),
    usedModel: z.string().trim().max(120).nullable().optional(),
    fallbackUsed: z.boolean().optional(),
  })
  .strict()
export type WorthActingDecision = z.infer<typeof WorthActingDecisionSchema>

export const StandingGoalSchema = z
  .object({
    id: z.string().uuid(),
    ownerId: z.string().min(1).max(128),
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(1000).default(''),
    domain: LifeDomainSchema.default('personal'),
    priority: GoalPrioritySchema.default('medium'),
    status: GoalStatusSchema.default('active'),
    linkedSources: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
    nextCheckAt: z.string().datetime({ offset: true }).nullable().default(null),
    lastEvaluatedAt: z.string().datetime({ offset: true }).nullable().default(null),
    lastDecision: WorthActingDecisionTypeSchema.nullable().default(null),
    lastReason: z.string().trim().max(600).nullable().default(null),
    lastEvidenceHash: z.string().max(128).nullable().default(null),
    contextNotes: z.string().max(2000).default(''),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
export type StandingGoal = z.infer<typeof StandingGoalSchema>

export const CreateStandingGoalSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(1000).default(''),
    domain: LifeDomainSchema.default('personal'),
    priority: GoalPrioritySchema.default('medium'),
    linkedSources: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
    nextCheckAt: z.string().datetime({ offset: true }).nullable().optional(),
    contextNotes: z.string().max(2000).default(''),
  })
  .strict()
export type CreateStandingGoal = z.input<typeof CreateStandingGoalSchema>

export const UpdateStandingGoalSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(1000).optional(),
    domain: LifeDomainSchema.optional(),
    priority: GoalPrioritySchema.optional(),
    status: GoalStatusSchema.optional(),
    linkedSources: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
    nextCheckAt: z.string().datetime({ offset: true }).nullable().optional(),
    contextNotes: z.string().max(2000).optional(),
  })
  .strict()
export type UpdateStandingGoal = z.input<typeof UpdateStandingGoalSchema>

export const OutboundChannelSchema = z
  .object({
    id: z.string().uuid(),
    ownerId: z.string().min(1).max(128),
    kind: OutboundChannelKindSchema,
    label: z.string().trim().min(1).max(100),
    targetId: z.string().trim().max(120).nullable().default(null),
    endpointUrl: z.string().trim().max(500).nullable().default(null),
    hasSecret: z.boolean().default(false),
    secretHint: z.string().max(40).nullable().default(null),
    enabled: z.boolean().default(true),
    minSeverity: SignalSeveritySchema.default('attention'),
    lastSentAt: z.string().datetime({ offset: true }).nullable().default(null),
    lastError: z.string().max(300).nullable().default(null),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
export type OutboundChannel = z.infer<typeof OutboundChannelSchema>

export const CreateOutboundChannelSchema = z
  .object({
    kind: OutboundChannelKindSchema,
    label: z.string().trim().min(1).max(100),
    targetId: z.string().trim().max(120).nullable().optional(),
    endpointUrl: z.string().trim().max(500).nullable().optional(),
    secret: z.string().trim().max(500).nullable().optional(),
    enabled: z.boolean().default(true),
    minSeverity: SignalSeveritySchema.default('attention'),
  })
  .strict()
export type CreateOutboundChannel = z.input<typeof CreateOutboundChannelSchema>

export const UpdateOutboundChannelSchema = z
  .object({
    label: z.string().trim().min(1).max(100).optional(),
    targetId: z.string().trim().max(120).nullable().optional(),
    endpointUrl: z.string().trim().max(500).nullable().optional(),
    secret: z.string().trim().max(500).nullable().optional(),
    enabled: z.boolean().optional(),
    minSeverity: SignalSeveritySchema.optional(),
  })
  .strict()
export type UpdateOutboundChannel = z.input<typeof UpdateOutboundChannelSchema>

export const OsNotificationEventInputSchema = z
  .object({
    appName: z.string().trim().min(1).max(120),
    groupLabel: z.string().trim().max(160).nullable().optional(),
    title: z.string().trim().min(1).max(200),
    bodyPreview: z.string().max(600).default(''),
    receivedAt: z.string().datetime({ offset: true }).optional(),
    dedupeKey: z.string().trim().min(1).max(255).optional(),
  })
  .strict()
export type OsNotificationEventInput = z.input<typeof OsNotificationEventInputSchema>

export const OsNotificationIngestSchema = z
  .object({
    notifications: z.array(OsNotificationEventInputSchema).min(1).max(50),
  })
  .strict()
export type OsNotificationIngest = z.input<typeof OsNotificationIngestSchema>

export const ActionSnoozeRequestSchema = z
  .object({
    waitUntilIso: z.string().datetime({ offset: true }).optional(),
    minutes: z.number().int().min(5).max(10080).optional(),
    reason: z.string().trim().max(240).optional(),
  })
  .strict()
export type ActionSnoozeRequest = z.input<typeof ActionSnoozeRequestSchema>

export const AI_USAGE_BUDGET_MODES = [
  'auto',
  'requests',
  'spend_usd',
  'tokens',
  'unlimited',
] as const
export const AiUsageBudgetModeSchema = z.enum(AI_USAGE_BUDGET_MODES)
export type AiUsageBudgetMode = z.infer<typeof AiUsageBudgetModeSchema>

export const AI_USAGE_EFFECTIVE_MODES = ['requests', 'spend_usd', 'tokens', 'unlimited'] as const
export const AiUsageEffectiveModeSchema = z.enum(AI_USAGE_EFFECTIVE_MODES)
export type AiUsageEffectiveMode = z.infer<typeof AiUsageEffectiveModeSchema>

export const AI_BILLING_TIERS = ['free', 'paid', 'local'] as const
export const AiBillingTierSchema = z.enum(AI_BILLING_TIERS)
export type AiBillingTier = z.infer<typeof AiBillingTierSchema>

export const UpdateAiUsageBudgetSchema = z
  .object({
    budgetMode: AiUsageBudgetModeSchema.optional(),
    dailyRequestLimit: z.number().int().min(10).max(100_000).optional(),
    dailySpendLimitUsd: z.number().min(0.01).max(1000).optional(),
    dailyTokenLimit: z.number().int().min(10_000).max(1_000_000_000).optional(),
    chatReservePct: z.number().int().min(0).max(90).optional(),
  })
  .strict()
export type UpdateAiUsageBudget = z.input<typeof UpdateAiUsageBudgetSchema>

export const RpdBudgetStatusSchema = z
  .object({
    provider: z.string().trim().min(1).max(60),
    usageDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    usedToday: z.number().int().nonnegative(),
    chatUsedToday: z.number().int().nonnegative(),
    backgroundUsedToday: z.number().int().nonnegative(),
    dailyBudget: z.number().int().nonnegative(),
    chatReservePct: z.number().int().min(0).max(90),
    chatReserve: z.number().int().nonnegative(),
    remainingBackground: z.number().int().nonnegative(),
    canRunBackgroundSweep: z.boolean(),
    resetAtUtcIso: z.string().datetime({ offset: true }),
    activeModel: z.string().max(120).nullable().default(null),
    billingTier: AiBillingTierSchema.default('free'),
    budgetMode: AiUsageBudgetModeSchema.default('auto'),
    effectiveMode: AiUsageEffectiveModeSchema.default('requests'),
    promptTokensToday: z.number().int().nonnegative().default(0),
    completionTokensToday: z.number().int().nonnegative().default(0),
    totalTokensToday: z.number().int().nonnegative().default(0),
    estimatedCostUsdToday: z.number().nonnegative().default(0),
    dailySpendLimitUsd: z.number().positive().default(1),
    dailyTokenLimit: z.number().int().positive().default(2_000_000),
    utilizationPct: z.number().min(0).max(999).default(0),
    pricingEstimated: z.boolean().default(true),
  })
  .strict()
export type RpdBudgetStatus = z.infer<typeof RpdBudgetStatusSchema>

export const AiUsageBudgetStatusSchema = RpdBudgetStatusSchema
export type AiUsageBudgetStatus = RpdBudgetStatus

export const DECISION_GATE_STATUSES = [
  'ready',
  'degraded_cooldown',
  'unconfigured',
  'disabled',
] as const
export const DecisionGateStatusSchema = z
  .object({
    enabled: z.boolean(),
    status: z.enum(DECISION_GATE_STATUSES),
    model: z.string().trim().min(1).max(120),
    billingTier: z.enum(['free', 'paid']),
    usageDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    configuredKeysCount: z.number().int().nonnegative(),
    activeKeysCount: z.number().int().nonnegative(),
    coolingDownKeysCount: z.number().int().nonnegative(),
    dailyBudgetPerKey: z.number().int().positive(),
    triageCallsToday: z.number().int().nonnegative(),
    routerCallsToday: z.number().int().nonnegative(),
    totalCallsToday: z.number().int().nonnegative(),
    inputTokensToday: z.number().int().nonnegative(),
    estimatedCostUsdToday: z.number().nonnegative(),
    resetAtUtcIso: z.string().datetime({ offset: true }),
  })
  .strict()
export type DecisionGateStatus = z.infer<typeof DecisionGateStatusSchema>

export const ChatConversationSummarySchema = z
  .object({
    conversationId: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    lastMessage: z.string().max(300).optional(),
    turnCount: z.number().int().nonnegative(),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
export type ChatConversationSummary = z.infer<typeof ChatConversationSummarySchema>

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
    receipt: ActionReceiptSchema.nullable().optional(),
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
    goalId: z.string().uuid().nullable().optional(),
    goalTitle: z.string().trim().max(160).nullable().optional(),
    citations: z.array(BriefingCitationSchema).max(6).default([]),
    epistemicGaps: z.array(z.string().trim().max(240)).max(6).default([]),
    microActions: z.array(MicroActionSchema).max(4).default([]),
    receipt: ActionReceiptSchema.nullable().optional(),
    connectorHint: ConnectorHintSchema.nullable().optional(),
    snoozedUntil: z.string().datetime({ offset: true }).nullable().optional(),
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
    activeGoals: z.number().int().nonnegative().default(0),
    scheduledWaits: z.number().int().nonnegative().default(0),
    outboundChannels: z.number().int().nonnegative().default(0),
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
    type: z.enum([
      'connected',
      'signal',
      'briefing',
      'action',
      'autonomy',
      'silent',
      'demo',
      'goal',
      'outbound',
    ]),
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
    actionClass: 'goal_proactive_suggestion',
    label: 'Đề xuất chủ động từ Mục tiêu thường trực (Standing Goal)',
    domain: 'personal',
    defaultMode: 'prepare',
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
