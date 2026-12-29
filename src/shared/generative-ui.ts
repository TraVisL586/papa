import { z } from 'zod'

/**
 * Shared Generative UI Contract for PAPA v2.
 *
 * Combines core Personal Calendar widgets with 6 Generic Schema-Driven
 * primitives (`generic.*`) so any connected MCP server or domain tool renders
 * cohesive PA1 Atelier Ivory & Living Emerald cards with HITL actions.
 */

// ---------------------------------------------------------------------------
// 1. Shared Primitives
// ---------------------------------------------------------------------------

export const IsoDateTimeSchema = z.string().datetime({ offset: true })
export const VietnamDateSchema = z.string().date()

export const VndAmountSchema = z.number().int().safe()
export const NonNegativeVndSchema = z.number().int().nonnegative().safe()

export const DomainSchema = z.enum(['personal', 'finance', 'study', 'mcp', 'os', 'system'])

export const DataSourceSchema = z.enum(['live', 'sandbox', 'simulated'])

export const UrgencySchema = z.enum(['calm', 'attention', 'urgent'])

export const ProactiveTriggerSchema = z.enum([
  'user_turn_cross_check',
  'worker_schedule',
  'webhook_event',
  'calendar_sync',
  'ics_sync',
  'watcher_poll',
  'budget_threshold',
])

export const ProactiveMetaSchema = z
  .object({
    whyNow: z.string().trim().min(1).max(240),
    urgency: UrgencySchema,
    trigger: ProactiveTriggerSchema,
    expiresAt: IsoDateTimeSchema.nullable().optional(),
  })
  .strict()

export const CaseRefSchema = z
  .object({
    caseKind: z.enum(['appointment', 'finance', 'study', 'mcp', 'watcher']),
    caseId: z.string().uuid(),
    path: z
      .string()
      .regex(/^\/(?!\/)[a-z0-9/_-]+$/)
      .max(200),
  })
  .strict()

export const GuardCodeSchema = z.enum([
  'INSUFFICIENT_BALANCE',
  'STALE_VERSION',
  'PAST_DEPARTURE',
  'WRITE_PERMISSION_REQUIRED',
  'QUOTA_EXHAUSTED',
  'ALREADY_COMPLETED',
  'SOURCE_UNAVAILABLE',
  'OUT_OF_SESSION',
  'L3_CONFIRMATION_REQUIRED',
])

export const ActionIconSchema = z.enum([
  'arrow',
  'wallet',
  'calendar',
  'check',
  'alert',
  'external',
  'clock',
  'phone',
  'copy',
  'plug',
  'book',
  'shield',
])

export const ActionVariantSchema = z.enum(['primary', 'secondary', 'danger', 'ghost'])

export const WidgetIdSchema = z.string().regex(/^[A-Za-z0-9_:-]{1,80}$/)

export const WIDGET_TYPES = [
  'personal.schedule_overview',
  'personal.event_detail',
  'personal.calendar_diff',
  'generic.kv_card',
  'generic.table',
  'generic.checklist',
  'generic.timeline',
  'generic.media_card',
  'generic.action_confirm',
] as const

export const WidgetTypeSchema = z.enum(WIDGET_TYPES)

// ---------------------------------------------------------------------------
// 2. HITL Actions (Direct Business Actions + Confirmation Guards)
// ---------------------------------------------------------------------------

export const HitlInputFieldSchema = z
  .object({
    name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/),
    label: z.string().trim().min(1).max(80),
    inputType: z.enum(['text', 'email', 'number', 'datetime-local']),
    required: z.boolean(),
    placeholder: z.string().max(120).optional(),
    defaultValue: z.union([z.string(), z.number()]).nullable().optional(),
    maxLength: z.number().int().positive().optional(),
  })
  .strict()

export const HitlConfirmPromptSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(320),
    confirmLabel: z.string().trim().min(1).max(60),
    cancelLabel: z.string().trim().min(1).max(60).optional(),
  })
  .strict()

const hitlActionBaseFields = {
  id: z.string().min(1).max(80),
  label: z.string().trim().min(1).max(80),
  variant: ActionVariantSchema,
  icon: ActionIconSchema.optional(),
  disabled: z.boolean().default(false),
  disabledReason: z.string().trim().min(1).max(240).nullable().optional(),
  guardCode: GuardCodeSchema.nullable().optional(),
  expiresAt: IsoDateTimeSchema.nullable().optional(),
}

const HitlApiActionSchema = z
  .object({
    ...hitlActionBaseFields,
    kind: z.literal('api'),
    request: z
      .object({
        method: z.enum(['POST', 'PATCH', 'DELETE']),
        endpoint: z
          .string()
          .regex(/^\/api\/[a-zA-Z0-9/_:-]+$/)
          .max(200),
        body: z.record(z.unknown()),
        inputFields: z.array(HitlInputFieldSchema).max(6).optional(),
        versionField: z.enum(['version', 'revision', 'etag']).optional(),
        expectedVersion: z
          .union([z.number().int().nonnegative().safe(), z.string().min(1).max(200)])
          .optional(),
        idempotencyKey: z
          .string()
          .regex(/^[\w.:-]{8,120}$/)
          .optional(),
        sessionBound: z.literal(true),
      })
      .strict(),
    confirmPrompt: HitlConfirmPromptSchema.optional(),
    onSuccess: z
      .object({
        kind: z.enum([
          'patch_widget',
          'replace_widget',
          'navigate',
          'redirect_external',
          'refresh_thread',
        ]),
        targetPath: z
          .string()
          .regex(/^\/(?!\/)[a-z0-9/_#?-]*$/)
          .max(200)
          .optional(),
        successMessage: z.string().trim().max(200).optional(),
      })
      .strict(),
    onConflict: z.enum(['reload_widget', 'prompt_review']).default('reload_widget'),
  })
  .strict()

const HitlNavigateActionSchema = z
  .object({
    ...hitlActionBaseFields,
    kind: z.literal('navigate'),
    href: z.string().min(1).max(1000),
    external: z.boolean().default(false),
  })
  .strict()

const HitlChatPromptActionSchema = z
  .object({
    ...hitlActionBaseFields,
    kind: z.literal('chat_prompt'),
    prompt: z.string().trim().min(1).max(600),
    mode: z.enum(['prefill', 'send']),
    focusId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional(),
  })
  .strict()

const HitlOAuthConnectActionSchema = z
  .object({
    ...hitlActionBaseFields,
    kind: z.literal('oauth_connect'),
    provider: z.literal('google_calendar'),
    write: z.boolean(),
    endpoint: z.literal('/api/appointments/calendar/connect'),
  })
  .strict()

export const HitlActionCoreSchema = z.discriminatedUnion('kind', [
  HitlApiActionSchema,
  HitlNavigateActionSchema,
  HitlChatPromptActionSchema,
  HitlOAuthConnectActionSchema,
])

export const HitlActionSchema = HitlActionCoreSchema.superRefine((action, ctx) => {
  if (action.disabled && (!action.disabledReason || !action.guardCode)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['disabledReason'],
      message: 'disabledReason and guardCode are mandatory when disabled is true',
    })
  }
  if (action.kind === 'navigate') {
    if (action.external) {
      if (!action.href.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['href'],
          message: 'External navigate href must start with https://',
        })
      }
    } else if (!action.href.startsWith('/') || action.href.startsWith('//')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['href'],
        message: 'Internal navigate href must start with a single /',
      })
    }
  }
})

// ---------------------------------------------------------------------------
// 3. Personal Calendar Widgets
// ---------------------------------------------------------------------------

export const PersonalEventStatusSchema = z.enum([
  'in-person',
  'online',
  'missing-location',
  'not-travel',
  'cancelled',
])

export const PersonalCalendarSourceSchema = z.enum(['google', 'local', 'sample'])

export const PersonalScheduleEventItemSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    caseId: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(300),
    status: PersonalEventStatusSchema,
    source: z.enum(['google', 'practice', 'sample']),
    startAt: IsoDateTimeSchema.nullable(),
    endAt: IsoDateTimeSchema.nullable(),
    allDayDate: VietnamDateSchema.nullable().optional(),
    location: z.string().trim().max(300).nullable(),
    joinUrl: z.string().url().max(1000).nullable().optional(),
    editable: z.boolean().default(false),
    casePath: z
      .string()
      .regex(/^\/(?!\/)[a-z0-9/_-]+$/)
      .max(200)
      .nullable()
      .optional(),
  })
  .strict()

export const PersonalScheduleOverviewDataSchema = z
  .object({
    rangeLabel: z.string().trim().min(1).max(120),
    calendarSource: PersonalCalendarSourceSchema,
    totalCount: z.number().int().nonnegative(),
    freeSummary: z.string().trim().max(240).nullable().optional(),
    events: z.array(PersonalScheduleEventItemSchema).max(12),
  })
  .strict()

export const PersonalEventDetailDataSchema = z
  .object({
    caseId: z.string().uuid().nullable().optional(),
    eventTitle: z.string().trim().min(1).max(300),
    eventStatus: PersonalEventStatusSchema,
    calendarSource: PersonalCalendarSourceSchema,
    startAt: IsoDateTimeSchema.nullable(),
    endAt: IsoDateTimeSchema.nullable(),
    allDayDate: VietnamDateSchema.nullable().optional(),
    location: z.string().trim().max(300).nullable(),
    joinUrl: z.string().url().max(1000).nullable().optional(),
    notes: z.string().trim().max(1200).nullable().optional(),
    remindEnabled: z.boolean().optional(),
    editable: z.boolean().default(false),
    noticeTitle: z.string().trim().max(160).nullable().optional(),
    noticeBody: z.string().trim().max(320).nullable().optional(),
  })
  .strict()

const CalendarEventSnapshotSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    startAt: IsoDateTimeSchema,
    endAt: IsoDateTimeSchema,
    location: z.string().trim().max(1000),
    online: z.boolean().optional(),
  })
  .strict()

export const PersonalCalendarDiffDataSchema = z
  .object({
    operation: z.enum(['create', 'update', 'cancel']),
    caseId: z.string().uuid().nullable(),
    etag: z.string().trim().min(1).max(200).nullable(),
    canWriteCalendar: z.boolean(),
    before: CalendarEventSnapshotSchema.nullable(),
    after: CalendarEventSnapshotSchema.nullable(),
    changedFields: z.array(z.enum(['title', 'startAt', 'endAt', 'location', 'online'])).max(5),
    notifyAttendeesWarning: z.boolean(),
  })
  .strict()

// ---------------------------------------------------------------------------
// 4. Generic Schema-Driven Primitives (for any MCP / Domain / OS Integration)
// ---------------------------------------------------------------------------

export const MetricToneSchema = z.enum(['neutral', 'good', 'warn', 'danger'])

export const GenericKvCardDataSchema = z
  .object({
    subtitle: z.string().trim().max(240).optional(),
    metrics: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(80),
            value: z.string().trim().min(1).max(160),
            tone: MetricToneSchema.optional(),
            mono: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(12),
    notes: z.string().trim().max(480).optional(),
  })
  .strict()

export const GenericTableDataSchema = z
  .object({
    columns: z
      .array(
        z
          .object({
            key: z.string().trim().min(1).max(60),
            label: z.string().trim().min(1).max(80),
            align: z.enum(['left', 'right', 'center']).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(8),
    rows: z.array(z.record(z.union([z.string().max(240), z.number().finite(), z.null()]))).max(50),
    footnote: z.string().trim().max(240).optional(),
  })
  .strict()

export const GenericChecklistDataSchema = z
  .object({
    summary: z.string().trim().max(240).optional(),
    items: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(80),
            title: z.string().trim().min(1).max(180),
            subtitle: z.string().trim().max(240).optional(),
            meta: z.string().trim().max(120).optional(),
            badge: z.string().trim().max(40).optional(),
            checked: z.boolean().optional(),
            urgency: UrgencySchema.optional(),
          })
          .strict(),
      )
      .max(30),
  })
  .strict()

export const GenericTimelineDataSchema = z
  .object({
    rangeLabel: z.string().trim().max(120).optional(),
    entries: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(80),
            timeLabel: z.string().trim().min(1).max(80),
            title: z.string().trim().min(1).max(180),
            subtitle: z.string().trim().max(240).optional(),
            tag: z.string().trim().max(40).optional(),
            tone: MetricToneSchema.optional(),
          })
          .strict(),
      )
      .max(30),
  })
  .strict()

export const GenericMediaCardDataSchema = z
  .object({
    kind: z.enum(['music', 'draft', 'link', 'file']),
    title: z.string().trim().min(1).max(180),
    subtitle: z.string().trim().max(240).optional(),
    body: z.string().trim().max(2400).optional(),
    copyText: z.string().max(2400).optional(),
    externalUrl: z
      .string()
      .url()
      .max(1000)
      .refine((u) => /^https?:\/\//i.test(u), 'URL must use http or https')
      .optional(),
    meta: z.string().trim().max(180).optional(),
  })
  .strict()

export const GenericActionConfirmDataSchema = z
  .object({
    actionId: z.string().uuid().optional(),
    serviceName: z.string().trim().min(1).max(100),
    toolName: z.string().trim().min(1).max(120),
    tier: z.enum(['L1', 'L3']),
    riskReason: z.string().trim().min(1).max(320),
    previewFields: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(80),
            value: z.string().trim().max(240),
          })
          .strict(),
      )
      .max(10),
    argumentsJson: z.string().max(4000).optional(),
  })
  .strict()

// ---------------------------------------------------------------------------
// 5. Unified Widget Envelope
// ---------------------------------------------------------------------------

const widgetEnvelopeBaseFields = {
  id: WidgetIdSchema,
  source: DataSourceSchema,
  sourceDetail: z.string().trim().min(1).max(120).optional(),
  version: z.number().int().nonnegative().safe(),
  title: z.string().trim().min(1).max(120),
  subtitle: z.string().trim().min(1).max(160).optional(),
  caseRef: CaseRefSchema.optional(),
  proactive: ProactiveMetaSchema.optional(),
  hitlActions: z.array(HitlActionSchema).max(4).default([]),
}

export const PersonalScheduleOverviewWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('personal.schedule_overview'),
    domain: z.literal('personal'),
    data: PersonalScheduleOverviewDataSchema,
  })
  .strict()

export const PersonalEventDetailWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('personal.event_detail'),
    domain: z.literal('personal'),
    data: PersonalEventDetailDataSchema,
  })
  .strict()

export const PersonalCalendarDiffWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('personal.calendar_diff'),
    domain: z.literal('personal'),
    data: PersonalCalendarDiffDataSchema,
  })
  .strict()

export const GenericKvCardWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('generic.kv_card'),
    domain: DomainSchema,
    data: GenericKvCardDataSchema,
  })
  .strict()

export const GenericTableWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('generic.table'),
    domain: DomainSchema,
    data: GenericTableDataSchema,
  })
  .strict()

export const GenericChecklistWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('generic.checklist'),
    domain: DomainSchema,
    data: GenericChecklistDataSchema,
  })
  .strict()

export const GenericTimelineWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('generic.timeline'),
    domain: DomainSchema,
    data: GenericTimelineDataSchema,
  })
  .strict()

export const GenericMediaCardWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('generic.media_card'),
    domain: DomainSchema,
    data: GenericMediaCardDataSchema,
  })
  .strict()

export const GenericActionConfirmWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('generic.action_confirm'),
    domain: DomainSchema,
    data: GenericActionConfirmDataSchema,
  })
  .strict()

export const GenerativeWidgetSchema = z.discriminatedUnion('type', [
  PersonalScheduleOverviewWidgetSchema,
  PersonalEventDetailWidgetSchema,
  PersonalCalendarDiffWidgetSchema,
  GenericKvCardWidgetSchema,
  GenericTableWidgetSchema,
  GenericChecklistWidgetSchema,
  GenericTimelineWidgetSchema,
  GenericMediaCardWidgetSchema,
  GenericActionConfirmWidgetSchema,
])

// ---------------------------------------------------------------------------
// 6. Actions, Turn Payloads & Stream Events
// ---------------------------------------------------------------------------

export const ChatRouteKindSchema = z.enum([
  'general',
  'personal',
  'finance',
  'study',
  'mcp',
  'os',
  'unified',
])

export const LegacyAgentActionSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('appointment'),
      id: z.string(),
      label: z.string(),
      source: z.enum(['live', 'simulated']),
      facts: z.array(z.object({ label: z.string(), value: z.string() }).strict()),
      openPath: z.string().optional(),
      joinUrl: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('create-calendar-event'),
      draft: CalendarEventSnapshotSchema.optional(),
    })
    .strict(),
  z.object({ kind: z.literal('open-calendar') }).strict(),
  z.object({ kind: z.literal('open-expenses') }).strict(),
  z.object({ kind: z.literal('open-study') }).strict(),
  z.object({ kind: z.literal('open-hub') }).strict(),
  z.object({ kind: z.literal('connect-calendar') }).strict(),
])

export const CommitGuardSchema = z
  .object({
    calendarEpoch: z.string().nullable().optional(),
    calendarBasis: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            version: z.number().int().positive(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict()

export const AgentTurnPayloadSchema = z
  .object({
    schemaVersion: z.literal(2),
    turnId: z.string().uuid(),
    route: ChatRouteKindSchema,
    source: z.enum(['model', 'fallback', 'proactive']),
    answer: z.string().trim().max(2400),
    widgets: z.array(GenerativeWidgetSchema).max(4),
    legacyActions: z.array(LegacyAgentActionSchema).optional(),
    createdAt: IsoDateTimeSchema,
    meta: z
      .object({
        traceId: z.string().min(1).max(128),
        provider: z.string().max(40).optional(),
        model: z.string().max(120).optional(),
        requestFocus: z.string().nullable().optional(),
        totalMs: z.number().int().nonnegative().optional(),
        commitGuard: CommitGuardSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export const WidgetPatchBodySchema = z
  .object({
    version: z.number().int().nonnegative().safe().optional(),
    proactive: ProactiveMetaSchema.optional(),
    data: z.record(z.unknown()).optional(),
    hitlActions: z.array(HitlActionSchema).max(4).optional(),
  })
  .strict()

export const NdjsonWidgetEventSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('widget'),
      turnId: z.string().uuid(),
      widget: GenerativeWidgetSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('widget-patch'),
      turnId: z.string().uuid(),
      widgetId: WidgetIdSchema,
      patch: WidgetPatchBodySchema,
    })
    .strict(),
])

// ---------------------------------------------------------------------------
// 7. Exported TypeScript Types
// ---------------------------------------------------------------------------

export type Domain = z.infer<typeof DomainSchema>
export type DataSource = z.infer<typeof DataSourceSchema>
export type Urgency = z.infer<typeof UrgencySchema>
export type ProactiveTrigger = z.infer<typeof ProactiveTriggerSchema>
export type ProactiveMeta = z.infer<typeof ProactiveMetaSchema>
export type CaseRef = z.infer<typeof CaseRefSchema>
export type GuardCode = z.infer<typeof GuardCodeSchema>
export type ActionIcon = z.infer<typeof ActionIconSchema>
export type ActionVariant = z.infer<typeof ActionVariantSchema>
export type WidgetType = z.infer<typeof WidgetTypeSchema>

export type HitlInputField = z.infer<typeof HitlInputFieldSchema>
export type HitlConfirmPrompt = z.infer<typeof HitlConfirmPromptSchema>
export type HitlAction = z.infer<typeof HitlActionSchema>

export type PersonalEventStatus = z.infer<typeof PersonalEventStatusSchema>
export type PersonalCalendarSource = z.infer<typeof PersonalCalendarSourceSchema>
export type PersonalScheduleEventItem = z.infer<typeof PersonalScheduleEventItemSchema>
export type PersonalScheduleOverviewWidget = z.infer<typeof PersonalScheduleOverviewWidgetSchema>
export type PersonalEventDetailWidget = z.infer<typeof PersonalEventDetailWidgetSchema>
export type PersonalCalendarDiffWidget = z.infer<typeof PersonalCalendarDiffWidgetSchema>

export type GenericKvCardWidget = z.infer<typeof GenericKvCardWidgetSchema>
export type GenericTableWidget = z.infer<typeof GenericTableWidgetSchema>
export type GenericChecklistWidget = z.infer<typeof GenericChecklistWidgetSchema>
export type GenericTimelineWidget = z.infer<typeof GenericTimelineWidgetSchema>
export type GenericMediaCardWidget = z.infer<typeof GenericMediaCardWidgetSchema>
export type GenericActionConfirmWidget = z.infer<typeof GenericActionConfirmWidgetSchema>

export type GenerativeWidget = z.infer<typeof GenerativeWidgetSchema>
export type ChatRouteKind = z.infer<typeof ChatRouteKindSchema>
export type LegacyAgentAction = z.infer<typeof LegacyAgentActionSchema>
export type CommitGuard = z.infer<typeof CommitGuardSchema>
export type AgentTurnPayload = z.infer<typeof AgentTurnPayloadSchema>
export type NdjsonWidgetEvent = z.infer<typeof NdjsonWidgetEventSchema>
