import { z } from 'zod'

/**
 * Shared Generative UI Contract for PAPA.
 *
 * Runtime stack:
 * - PostgreSQL `agent_chat_turns` (`response jsonb`, 0 new migrations needed)
 * - Fastify 5 + NDJSON streaming (`POST /api/chat`, `Accept: application/x-ndjson`) + optional SSE
 * - Vercel AI SDK v6 (`ai@6.0.336`) + Zod v3 (`zod@3.25.76`)
 * - React 19 + TypeScript strict + Node 24 native TS execution (erasable syntax only)
 */

// ---------------------------------------------------------------------------
// 1. Shared Primitives & Design Tokens Alignment (`DESIGN.md`)
// ---------------------------------------------------------------------------

export const IsoDateTimeSchema = z.string().datetime({ offset: true })
export const VietnamDateSchema = z.string().date()

/** Integer VND amount (may be negative for remainingAfterBillsVnd). Never coerce unknown `null` to `0`. */
export const VndAmountSchema = z.number().int().safe()
export const NonNegativeVndSchema = z.number().int().nonnegative().safe()

export const DomainSchema = z.enum(['workshop', 'shopping', 'finance', 'personal'])

/** Maps to `SourceLabel.tsx`: live -> "Thật", sandbox -> "Sandbox", simulated -> "Mô phỏng". */
export const DataSourceSchema = z.enum(['live', 'sandbox', 'simulated'])

export const UrgencySchema = z.enum(['calm', 'attention', 'urgent'])

export const ProactiveTriggerSchema = z.enum([
  'user_turn_cross_check',
  'worker_schedule',
  'webhook_event',
  'calendar_sync',
  'stock_watch',
  'repayment_milestone',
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
    caseKind: z.enum(['workshop', 'shopping', 'repayment', 'appointment', 'finance']),
    caseId: z.string().uuid(),
    path: z
      .string()
      .regex(/^\/(?!\/)[a-z0-9/_-]+$/)
      .max(200),
  })
  .strict()

export const GuardCodeSchema = z.enum([
  'INSUFFICIENT_BALANCE',
  'PRICE_UNAVAILABLE',
  'STALE_VERSION',
  'PAST_DEPARTURE',
  'WRITE_PERMISSION_REQUIRED',
  'QUOTA_EXHAUSTED',
  'ALREADY_COMPLETED',
  'SOURCE_UNAVAILABLE',
  'OUT_OF_SESSION',
])

export const ActionIconSchema = z.enum([
  'arrow',
  'bag',
  'wallet',
  'calendar',
  'car',
  'ticket',
  'check',
  'alert',
  'external',
  'clock',
  'phone',
])

export const ActionVariantSchema = z.enum(['primary', 'secondary', 'danger', 'ghost'])

export const WidgetIdSchema = z.string().regex(/^[A-Za-z0-9_:-]{1,80}$/)

export const WIDGET_TYPES = [
  'workshop.event_suggestions',
  'workshop.schedule_change',
  'workshop.ticket_confirm',
  'workshop.registration_result',
  'shopping.cart_planner',
  'shopping.product_suggestions',
  'finance.budget_bar',
  'finance.wallet_overview',
  'finance.spending_breakdown',
  'finance.repayment_card',
  'personal.schedule_overview',
  'personal.event_detail',
  'personal.ride_progress',
  'personal.calendar_diff',
] as const

export const WidgetTypeSchema = z.enum(WIDGET_TYPES)

// ---------------------------------------------------------------------------
// 2. HITL Actions (Zero-LLM Direct Business Actions + Guardian)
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
          .regex(/^\/api\/[a-z0-9/_-]+$/)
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
// 3. Domain-Specific Widget Payloads (10 Registry Widgets)
// ---------------------------------------------------------------------------

// 3.1 Workshop
export const WorkshopEventSuggestionsDataSchema = z
  .object({
    cachedAt: IsoDateTimeSchema,
    querySummary: z.string().trim().min(1).max(160).optional(),
    events: z
      .array(
        z
          .object({
            slug: z.string().trim().min(1).max(64),
            name: z.string().trim().min(1).max(200),
            location: z.string().trim().max(300).nullable(),
            startsAt: IsoDateTimeSchema.nullable(),
            endsAt: IsoDateTimeSchema.nullable(),
            defaultPriceVnd: NonNegativeVndSchema.nullable(),
            currency: z.literal('VND'),
            available: z.boolean(),
            availableNumber: z.number().int().nonnegative().nullable(),
            registrable: z.boolean(),
            calendarFit: z
              .object({
                status: z.enum(['free', 'conflict', 'tight', 'unknown']),
                conflictTitle: z.string().trim().max(200).nullable().optional(),
                freeWindowText: z.string().trim().max(160).nullable().optional(),
                calendarSource: z.enum(['live', 'simulated', 'none']),
                rainProbability: z.number().int().min(0).max(100).nullable().optional(),
              })
              .strict(),
            walletFit: z.enum(['enough', 'tight', 'short', 'unknown']),
            announcement: z.string().trim().max(320).nullable().optional(),
            matchedPreferences: z.array(z.string().trim().min(1).max(80)).max(6).optional(),
          })
          .strict(),
      )
      .max(6),
  })
  .strict()

export const WorkshopScheduleChangeDataSchema = z
  .object({
    registrationId: z.string().uuid(),
    eventSlug: z.string().trim().min(1).max(64),
    eventName: z.string().trim().min(1).max(200),
    pretixOrderCode: z.string().trim().min(1).max(64).nullable(),
    location: z.string().trim().max(300).nullable(),
    previousSchedule: z
      .object({
        startsAt: IsoDateTimeSchema,
        endsAt: IsoDateTimeSchema,
      })
      .strict(),
    newSchedule: z
      .object({
        startsAt: IsoDateTimeSchema,
        endsAt: IsoDateTimeSchema,
      })
      .strict(),
    changedAt: IsoDateTimeSchema,
    changeSummary: z.string().trim().min(1).max(240),
    calendarConflict: z
      .object({
        hasConflict: z.boolean(),
        severity: z.enum(['none', 'tight_buffer', 'overlap']),
        conflictingEvent: z
          .object({
            caseId: z.string().uuid(),
            title: z.string().trim().min(1).max(300),
            startsAt: IsoDateTimeSchema,
            endsAt: IsoDateTimeSchema,
            location: z.string().trim().max(300).nullable(),
            source: z.enum(['live', 'simulated']),
          })
          .strict()
          .nullable(),
        overlapMinutes: z.number().int().nonnegative().nullable(),
      })
      .strict(),
    suggestedAlternatives: z
      .array(
        z
          .object({
            kind: z.enum(['reschedule_calendar', 'keep_calendar_skip_workshop', 'view_workshop']),
            label: z.string().trim().min(1).max(160),
            detail: z.string().trim().min(1).max(240),
          })
          .strict(),
      )
      .max(4)
      .optional(),
  })
  .strict()

const WorkshopTicketOptionSchema = z
  .object({
    itemId: z.number().int().positive().safe(),
    itemName: z.string().trim().min(1).max(160),
    amountVnd: NonNegativeVndSchema,
    available: z.boolean(),
    availableNumber: z.number().int().nonnegative().nullable(),
  })
  .strict()

export const WorkshopTicketConfirmDataSchema = z
  .object({
    eventSlug: z.string().trim().min(1).max(64),
    eventName: z.string().trim().min(1).max(200),
    eventLocation: z.string().trim().max(300).nullable(),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    selectedItem: WorkshopTicketOptionSchema.extend({
      currency: z.literal('VND'),
    }).strict(),
    availableItems: z.array(WorkshopTicketOptionSchema).max(8).optional(),
    attendeePrefill: z
      .object({
        name: z.string().trim().max(120).nullable(),
        email: z.string().trim().max(160).nullable(),
      })
      .strict(),
    calendarWriteEligible: z.boolean(),
    stripeRequired: z.boolean(),
    announcement: z.string().trim().max(320).nullable().optional(),
    calendarFit: z
      .object({
        status: z.enum(['free', 'conflict', 'tight', 'unknown']),
        reason: z.string().trim().max(240).nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export const WorkshopRegistrationResultDataSchema = z
  .object({
    registrationId: z.string().uuid(),
    eventSlug: z.string().trim().min(1).max(64),
    eventName: z.string().trim().min(1).max(200),
    eventLocation: z.string().trim().max(300).nullable(),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    itemName: z.string().trim().min(1).max(160).nullable(),
    amountVnd: NonNegativeVndSchema,
    currency: z.literal('VND'),
    pretixOrderCode: z.string().trim().min(1).max(64).nullable(),
    pretixStatus: z.string().trim().min(1).max(16).nullable(),
    status: z.enum([
      'pending',
      'reserved',
      'pending_payment',
      'registered',
      'paid',
      'confirmed',
      'expired',
      'canceled',
      'cancelled',
    ]),
    attendeeName: z.string().trim().min(1).max(120).nullable(),
    attendeeEmail: z.string().trim().email().max(160).nullable(),
    calendarSynced: z.boolean(),
    createdAt: IsoDateTimeSchema,
  })
  .strict()

// 3.2 Shopping
const ShoppingLinkSchema = z
  .string()
  .max(1000)
  .url()
  .refine((url) => /^https?:\/\//i.test(url))
const ShoppingImageUrlSchema = ShoppingLinkSchema.refine((url) =>
  /^https:\/\//i.test(url),
).optional()
const ShoppingProductLinkSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    url: ShoppingLinkSchema.nullable(),
  })
  .strict()

export const ShoppingCartPlannerDataSchema = z
  .object({
    dish: z.string().trim().min(1).max(160),
    count: z.number().finite().positive().nullable(),
    unit: z.string().trim().min(1).max(40),
    pantryExcluded: z.array(z.string().trim().min(1).max(80)).max(12),
    branch: z.string().trim().min(1).max(120).nullable(),
    stockSource: z.enum(['live', 'simulated']),
    recipeUrl: ShoppingLinkSchema.nullable().optional(),
    recipeYield: z.string().max(160).optional(),
    unverified: z.boolean().optional(),
    ingredients: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(200),
            amount: z.string().max(240).optional(),
            status: z.string().trim().min(1).max(160),
            product: ShoppingProductLinkSchema.optional(),
            alternatives: z.array(ShoppingProductLinkSchema).max(4),
          })
          .strict(),
      )
      .max(40)
      .optional(),
    steps: z.array(z.string().max(1000)).max(20).optional(),
    assumptions: z.array(z.string().max(500)).max(12).optional(),
    items: z
      .array(
        z
          .object({
            id: z.number().int().positive().safe(),
            sku: z.string().trim().min(1).max(40),
            name: z.string().trim().min(1).max(200),
            quantity: z.number().int().min(1).max(99),
            unitPriceVnd: NonNegativeVndSchema.nullable(),
            lineTotalVnd: NonNegativeVndSchema.nullable(),
            stockOutcome: z.enum(['listed', 'short', 'unknown']),
            stockQuantity: z.number().int().nonnegative().nullable(),
            missingQuantity: z.number().int().nonnegative().nullable(),
            stockLabel: z.string().trim().max(160),
            productUrl: ShoppingLinkSchema.nullable().optional(),
            imageUrl: ShoppingImageUrlSchema,
          })
          .strict(),
      )
      .max(25),
    merchandiseTotalVnd: NonNegativeVndSchema.nullable(),
    estimated: z.boolean(),
    budgetCapVnd: NonNegativeVndSchema.nullable(),
    alternatives: z
      .array(
        z
          .object({
            proposalId: z.string().trim().min(1).max(90),
            kind: z.enum(['branch', 'recipe']),
            branch: z.string().trim().min(1).max(120).nullable(),
            address: z.string().trim().max(240).optional(),
            url: ShoppingLinkSchema.nullable().optional(),
            totalVnd: NonNegativeVndSchema.nullable(),
            summary: z.string().trim().min(1).max(240),
          })
          .strict(),
      )
      .max(4),
    watch: z
      .object({
        id: z.string().uuid(),
        active: z.boolean(),
        path: z
          .string()
          .regex(/^\/(?!\/)[a-z0-9/_-]+$/)
          .max(200),
      })
      .strict()
      .nullable(),
    fetchedAt: IsoDateTimeSchema,
  })
  .strict()

export const ShoppingProductSuggestionsDataSchema = z
  .object({
    products: z
      .array(
        z
          .object({
            ...ShoppingProductLinkSchema.shape,
            imageUrl: ShoppingImageUrlSchema,
            sku: z.string().max(80),
            priceVnd: NonNegativeVndSchema.nullable(),
            online: z.boolean().nullable(),
            proposedQuantity: z.number().int().positive().nullable(),
            stock: z
              .array(
                z
                  .object({
                    branch: z.string().trim().min(1).max(120).nullable(),
                    label: z.string().trim().min(1).max(240),
                    source: z.enum(['live', 'simulated']),
                  })
                  .strict(),
              )
              .max(40),
            stockUpdatedAt: IsoDateTimeSchema.nullable(),
          })
          .strict(),
      )
      .max(25),
    market: z
      .array(
        z
          .object({
            query: z.string().trim().min(1).max(240),
            area: z.string().max(160).optional(),
            purpose: z.enum(['products', 'stores', 'ideas']),
            status: z.enum(['found', 'not_found', 'unavailable']),
            readAt: IsoDateTimeSchema.nullable(),
            items: z
              .array(
                ShoppingProductLinkSchema.extend({
                  description: z.string().max(600),
                  url: ShoppingLinkSchema,
                }),
              )
              .max(8),
          })
          .strict(),
      )
      .max(6),
  })
  .strict()

// 3.3 Finance (including cross-domain `finance.budget_bar`)
const FinanceTransactionSchema = z
  .object({
    id: z.string().min(1).max(120),
    amountVnd: NonNegativeVndSchema,
    occurredAt: IsoDateTimeSchema,
    senderLabel: z.string().max(160).nullable().optional(),
    reference: z.string().max(160).nullable().optional(),
    memo: z.string().max(160).nullable().optional(),
    status: z.enum(['posted', 'pending']).optional(),
    reason: z.string().max(240),
  })
  .strict()
export const FinanceBudgetBarDataSchema = z
  .object({
    subjectKind: z.enum(['shopping_cart', 'workshop_ticket', 'general_spend']),
    subjectLabel: z.string().trim().min(1).max(160),
    currency: z.literal('VND'),
    walletRevision: z.number().int().nonnegative().safe().nullable(),
    balanceVnd: VndAmountSchema.nullable(),
    pendingIncomingVnd: NonNegativeVndSchema,
    itemCostVnd: NonNegativeVndSchema.nullable(),
    feeVnd: NonNegativeVndSchema.nullable(),
    estimated: z.boolean(),
    budgetCapVnd: NonNegativeVndSchema.nullable(),
    remainingAfterSpendVnd: VndAmountSchema.nullable(),
    dueBillsWindowDays: z.number().int().min(1).max(30),
    dueBillsTotalVnd: NonNegativeVndSchema.nullable(),
    dueBills: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(64),
            label: z.string().trim().min(1).max(120),
            amountVnd: NonNegativeVndSchema.nullable(),
            dueDate: VietnamDateSchema.nullable(),
            status: z.enum(['enough', 'provisional', 'short', 'unknown']),
            shortfallVnd: NonNegativeVndSchema.nullable(),
          })
          .strict(),
      )
      .max(10),
    remainingAfterBillsVnd: VndAmountSchema.nullable(),
    verdict: z.enum([
      'safe',
      'tight',
      'bill_risk',
      'estimated_shortfall',
      'over_budget',
      'insufficient_balance',
      'unknown',
    ]),
    shortfallVnd: NonNegativeVndSchema.nullable(),
    balanceRecordedAt: IsoDateTimeSchema.nullable(),
    through: VietnamDateSchema.optional(),
    overview: z
      .object({
        status: z.enum(['enough', 'short', 'incomplete']),
        firstShortfallDate: VietnamDateSchema.nullable(),
        firstShortfallVnd: NonNegativeVndSchema.nullable(),
      })
      .strict()
      .optional(),
    missingFacts: z.array(z.string().max(160)).max(20).optional(),
    historyProjection: z
      .object({
        estimated: z.literal(true),
        asOf: VietnamDateSchema,
        through: VietnamDateSchema,
        status: z.enum(['enough', 'short', 'incomplete']),
        shortfallVnd: NonNegativeVndSchema.nullable(),
        firstShortfallDate: VietnamDateSchema.nullable(),
        firstShortfallVnd: NonNegativeVndSchema.nullable().optional(),
        peakShortfallDate: VietnamDateSchema.nullable().optional(),
        evidenceIds: z.array(z.string().max(120)).max(120),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()

export const FinanceRepaymentCardDataSchema = z
  .object({
    caseId: z.string().uuid(),
    kind: z.enum(['group', 'rental', 'expense', 'invoice', 'memo']),
    status: z.enum(['pending', 'missing', 'settled', 'archived']),
    currency: z.literal('VND'),
    advance: z
      .object({
        label: z.string().trim().min(1).max(160),
        amountVnd: NonNegativeVndSchema,
        occurredAt: IsoDateTimeSchema,
        memo: z.string().max(160).nullable().optional(),
        reference: z.string().max(160).nullable().optional(),
      })
      .strict(),
    ownShareVnd: NonNegativeVndSchema.nullable().optional(),
    expectedVnd: NonNegativeVndSchema.nullable(),
    receivedVnd: NonNegativeVndSchema,
    remainingVnd: NonNegativeVndSchema.nullable(),
    dueAt: IsoDateTimeSchema.nullable(),
    reviewReason: z.string().trim().min(1).max(240),
    participants: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(120),
            expectedVnd: NonNegativeVndSchema.nullable(),
            receivedVnd: NonNegativeVndSchema,
            status: z.enum(['settled', 'partial', 'unpaid', 'unknown']),
            remainingVnd: NonNegativeVndSchema.nullable().optional(),
          })
          .strict(),
      )
      .max(12),
    matchedTransactions: z.array(FinanceTransactionSchema).max(12),
    needsReviewTransactions: z.array(FinanceTransactionSchema).max(12),
    pendingTransactionsCount: z.number().int().nonnegative(),
    pendingTransactions: z.array(FinanceTransactionSchema).max(12).optional(),
    detection: z
      .object({ state: z.enum(['verified', 'needs_revalidation', 'rejected']) })
      .strict()
      .optional(),
    documents: z
      .array(
        z
          .object({
            label: z.string().max(160),
            kind: z.string().max(30),
            dueAt: IsoDateTimeSchema.nullable().optional(),
            invoiceId: z.string().max(100).optional(),
            statementId: z.string().max(100).nullable().optional(),
            submissionStatus: z.string().max(40).optional(),
            receiptId: z.string().max(100).optional(),
            returnConfirmationId: z.string().max(100).nullable().optional(),
            confirmationId: z.string().max(100).optional(),
            eligible: z.boolean().nullable().optional(),
            refundable: z.boolean().nullable().optional(),
            deductedAsFee: z.boolean().optional(),
            returnedAt: IsoDateTimeSchema.nullable().optional(),
            completedAt: IsoDateTimeSchema.nullable().optional(),
            workLabel: z.string().max(160).optional(),
            amountVnd: NonNegativeVndSchema.optional(),
          })
          .strict(),
      )
      .max(12)
      .optional(),
    transactionCounts: z
      .object({
        matched: z.number().int().nonnegative(),
        needsReview: z.number().int().nonnegative(),
        pending: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    messageDraft: z.string().trim().max(600).nullable(),
  })
  .strict()

// 3.4 Personal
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
    freeSummary: z.string().trim().min(1).max(240).nullable().optional(),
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

export const PersonalRideProgressDataSchema = z
  .object({
    caseId: z.string().uuid(),
    eventTitle: z.string().trim().min(1).max(300),
    rideStatus: z.enum(['confirmed-simulation', 'driver-arriving', 'arrived', 'cancelled']),
    decidedAt: IsoDateTimeSchema,
    pickupMinutes: z.number().int().nonnegative().nullable(),
    originLabel: z.string().trim().min(1).max(240),
    destinationLabel: z.string().trim().min(1).max(240),
    directionsUrl: z.string().url().max(1000).nullable(),
    steps: z
      .array(
        z
          .object({
            key: z.enum(['confirmed', 'arriving', 'arrived']),
            label: z.string().trim().min(1).max(80),
            state: z.enum(['done', 'current', 'upcoming']),
          })
          .strict(),
      )
      .min(3)
      .max(3),
    trialDisclaimer: z.string().trim().min(1).max(200),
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
    linkedRegistrationId: z.string().uuid().optional(),
    before: CalendarEventSnapshotSchema.nullable(),
    after: CalendarEventSnapshotSchema.nullable(),
    changedFields: z.array(z.enum(['title', 'startAt', 'endAt', 'location', 'online'])).max(5),
    notifyAttendeesWarning: z.boolean(),
  })
  .strict()

// ---------------------------------------------------------------------------
// 4. Unified Widget Envelope (`GenerativeWidgetSchema`)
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

export const WorkshopEventSuggestionsWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('workshop.event_suggestions'),
    domain: z.literal('workshop'),
    data: WorkshopEventSuggestionsDataSchema,
  })
  .strict()

export const WorkshopScheduleChangeWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('workshop.schedule_change'),
    domain: z.literal('workshop'),
    data: WorkshopScheduleChangeDataSchema,
  })
  .strict()

export const WorkshopTicketConfirmWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('workshop.ticket_confirm'),
    domain: z.literal('workshop'),
    data: WorkshopTicketConfirmDataSchema,
  })
  .strict()

export const WorkshopRegistrationResultWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('workshop.registration_result'),
    domain: z.literal('workshop'),
    data: WorkshopRegistrationResultDataSchema,
  })
  .strict()

export const ShoppingCartPlannerWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('shopping.cart_planner'),
    domain: z.literal('shopping'),
    data: ShoppingCartPlannerDataSchema,
  })
  .strict()

export const ShoppingProductSuggestionsWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('shopping.product_suggestions'),
    domain: z.literal('shopping'),
    data: ShoppingProductSuggestionsDataSchema,
  })
  .strict()

export const ShoppingWidgetSnapshotSchema = z
  .object({
    type: z.literal('shopping-update'),
    taskId: z.string().min(1).max(80),
    event: z
      .object({
        type: z.literal('widgets'),
        widgets: z
          .array(
            z.discriminatedUnion('type', [
              ShoppingCartPlannerWidgetSchema,
              ShoppingProductSuggestionsWidgetSchema,
            ]),
          )
          .max(2),
      })
      .strict(),
  })
  .strict()

export const FinanceBudgetBarWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('finance.budget_bar'),
    domain: z.literal('finance'),
    data: FinanceBudgetBarDataSchema,
  })
  .strict()

export const FinanceWalletOverviewWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('finance.wallet_overview'),
    domain: z.literal('finance'),
    data: z
      .object({
        balanceVnd: VndAmountSchema.nullable(),
        pendingIncomingVnd: NonNegativeVndSchema,
        fromDate: VietnamDateSchema,
        through: VietnamDateSchema,
        postedCount: z.number().int().nonnegative(),
        incomeVnd: NonNegativeVndSchema.nullable(),
        expenseVnd: NonNegativeVndSchema.nullable(),
        netVnd: VndAmountSchema.nullable(),
      })
      .strict(),
  })
  .strict()

export const FinanceSpendingBreakdownWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('finance.spending_breakdown'),
    domain: z.literal('finance'),
    data: z
      .object({
        fromDate: VietnamDateSchema,
        through: VietnamDateSchema,
        totalVnd: NonNegativeVndSchema,
        groupCount: z.number().int().nonnegative(),
        groups: z
          .array(
            z
              .object({
                label: z.string().min(1).max(160),
                amountVnd: NonNegativeVndSchema,
                count: z.number().int().positive(),
              })
              .strict(),
          )
          .max(5),
      })
      .strict(),
  })
  .strict()

export const FinanceRepaymentCardWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('finance.repayment_card'),
    domain: z.literal('finance'),
    data: FinanceRepaymentCardDataSchema,
  })
  .strict()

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

export const PersonalRideProgressWidgetSchema = z
  .object({
    ...widgetEnvelopeBaseFields,
    type: z.literal('personal.ride_progress'),
    domain: z.literal('personal'),
    data: PersonalRideProgressDataSchema,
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

export const GenerativeWidgetSchema = z.discriminatedUnion('type', [
  WorkshopEventSuggestionsWidgetSchema,
  WorkshopScheduleChangeWidgetSchema,
  WorkshopTicketConfirmWidgetSchema,
  WorkshopRegistrationResultWidgetSchema,
  ShoppingCartPlannerWidgetSchema,
  ShoppingProductSuggestionsWidgetSchema,
  FinanceBudgetBarWidgetSchema,
  FinanceWalletOverviewWidgetSchema,
  FinanceSpendingBreakdownWidgetSchema,
  FinanceRepaymentCardWidgetSchema,
  PersonalScheduleOverviewWidgetSchema,
  PersonalEventDetailWidgetSchema,
  PersonalRideProgressWidgetSchema,
  PersonalCalendarDiffWidgetSchema,
])

// ---------------------------------------------------------------------------
// 5. Lightweight LLM Intent Plan (Backend Hydration Enforcement)
// ---------------------------------------------------------------------------

export const ChatRouteKindSchema = z.enum([
  'general',
  'personal',
  'shopping',
  'finance',
  'workshop',
  'multi',
])

export const WidgetIntentPlanSchema = z
  .object({
    route: ChatRouteKindSchema,
    widgets: z
      .array(
        z
          .object({
            type: WidgetTypeSchema,
            refId: z.string().max(120).optional(),
            crossCheckFinance: z.boolean().optional(),
            crossCheckCalendar: z.boolean().optional(),
            focusFields: z.array(z.string().max(40)).max(8).optional(),
          })
          .strict(),
      )
      .max(3),
    needsNarration: z.boolean().default(true),
  })
  .strict()

// ---------------------------------------------------------------------------
// 6. Legacy Action Compatibility (`AgentActions.tsx`) & Turn Payload
// ---------------------------------------------------------------------------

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
  z
    .object({
      kind: z.literal('open-workshop'),
      id: z.string().optional(),
      label: z.string().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('open-calendar') }).strict(),
  z.object({ kind: z.literal('open-finance') }).strict(),
  z.object({ kind: z.literal('open-shopping') }).strict(),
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
    cartRevision: z.number().int().nonnegative().optional(),
    walletRevision: z.number().int().nonnegative().optional(),
  })
  .strict()

/** Stored in PostgreSQL `agent_chat_turns.response` (`jsonb`) and returned by `GET/POST /api/chat`. */
export const AgentTurnPayloadSchema = z
  .object({
    schemaVersion: z.literal(2),
    turnId: z.string().uuid(),
    route: ChatRouteKindSchema,
    source: z.enum(['model', 'fallback', 'proactive']),
    answer: z.string().trim().max(1200),
    widgets: z.array(GenerativeWidgetSchema).max(3),
    legacyActions: z.array(LegacyAgentActionSchema).optional(),
    createdAt: IsoDateTimeSchema,
    meta: z
      .object({
        traceId: z.string().min(1).max(128),
        requestFocus: z.string().nullable().optional(),
        hydratedMs: z.number().int().nonnegative().optional(),
        totalMs: z.number().int().nonnegative().optional(),
        commitGuard: CommitGuardSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

// ---------------------------------------------------------------------------
// 7. Stream Event Schemas (NDJSON in `home-chat.mjs` + Standard SSE)
// ---------------------------------------------------------------------------

export const WidgetPatchBodySchema = z
  .object({
    version: z.number().int().nonnegative().safe().optional(),
    proactive: ProactiveMetaSchema.optional(),
    data: z.record(z.unknown()).optional(),
    hitlActions: z.array(HitlActionSchema).max(4).optional(),
  })
  .strict()

/** Incremental widget frames emitted on `POST /api/chat` (`Accept: application/x-ndjson`). */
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

export const SseStatusEventSchema = z
  .object({
    type: z.literal('status'),
    turnId: z.string().uuid(),
    seq: z.number().int().nonnegative(),
    phase: z.enum(['routing', 'hydrating', 'composing', 'committing']),
    label: z.string().trim().min(1).max(160),
    activeDomains: z.array(DomainSchema).max(4).optional(),
  })
  .strict()

export const SseWidgetEventSchema = z
  .object({
    type: z.literal('widget'),
    turnId: z.string().uuid(),
    seq: z.number().int().nonnegative(),
    widget: GenerativeWidgetSchema,
  })
  .strict()

export const SseWidgetPatchEventSchema = z
  .object({
    type: z.literal('widget_patch'),
    turnId: z.string().uuid(),
    seq: z.number().int().nonnegative(),
    widgetId: WidgetIdSchema,
    patch: WidgetPatchBodySchema,
  })
  .strict()

export const SseTextDeltaEventSchema = z
  .object({
    type: z.literal('text_delta'),
    turnId: z.string().uuid(),
    seq: z.number().int().nonnegative(),
    delta: z.string().min(1).max(1200),
  })
  .strict()

export const SseDoneEventSchema = z
  .object({
    type: z.literal('done'),
    turnId: z.string().uuid(),
    seq: z.number().int().nonnegative(),
    payload: AgentTurnPayloadSchema,
    latencyMs: z
      .object({
        total: z.number().int().nonnegative(),
        firstWidgetMs: z.number().int().nonnegative().nullable(),
        firstTextMs: z.number().int().nonnegative().nullable(),
      })
      .strict(),
    usage: z
      .object({
        inputTokens: z.number().int().nonnegative().optional(),
        outputTokens: z.number().int().nonnegative().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export const SseErrorEventSchema = z
  .object({
    type: z.literal('error'),
    turnId: z.string().uuid(),
    seq: z.number().int().nonnegative(),
    code: z.enum(['CHAT_BUSY', 'MODEL_BUSY', 'CONFLICT', 'SOURCE_UNAVAILABLE', 'INTERNAL_ERROR']),
    message: z.string().trim().min(1).max(320),
    retryable: z.boolean(),
    retryAfterSec: z.number().int().positive().optional(),
  })
  .strict()

export const SseEventSchema = z.discriminatedUnion('type', [
  SseStatusEventSchema,
  SseWidgetEventSchema,
  SseWidgetPatchEventSchema,
  SseTextDeltaEventSchema,
  SseDoneEventSchema,
  SseErrorEventSchema,
])

// ---------------------------------------------------------------------------
// 8. Exported TypeScript Types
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

export type WorkshopEventSuggestionsWidget = z.infer<typeof WorkshopEventSuggestionsWidgetSchema>
export type WorkshopScheduleChangeWidget = z.infer<typeof WorkshopScheduleChangeWidgetSchema>
export type WorkshopTicketConfirmWidget = z.infer<typeof WorkshopTicketConfirmWidgetSchema>
export type WorkshopRegistrationResultWidget = z.infer<
  typeof WorkshopRegistrationResultWidgetSchema
>
export type ShoppingCartPlannerWidget = z.infer<typeof ShoppingCartPlannerWidgetSchema>
export type ShoppingProductSuggestionsWidget = z.infer<
  typeof ShoppingProductSuggestionsWidgetSchema
>
export type FinanceSpendingBreakdownWidget = z.infer<typeof FinanceSpendingBreakdownWidgetSchema>
export type FinanceWalletOverviewWidget = z.infer<typeof FinanceWalletOverviewWidgetSchema>
export type FinanceBudgetBarWidget = z.infer<typeof FinanceBudgetBarWidgetSchema>
export type FinanceRepaymentCardWidget = z.infer<typeof FinanceRepaymentCardWidgetSchema>
export type PersonalEventStatus = z.infer<typeof PersonalEventStatusSchema>
export type PersonalCalendarSource = z.infer<typeof PersonalCalendarSourceSchema>
export type PersonalScheduleEventItem = z.infer<typeof PersonalScheduleEventItemSchema>
export type PersonalScheduleOverviewWidget = z.infer<typeof PersonalScheduleOverviewWidgetSchema>
export type PersonalEventDetailWidget = z.infer<typeof PersonalEventDetailWidgetSchema>
export type PersonalRideProgressWidget = z.infer<typeof PersonalRideProgressWidgetSchema>
export type PersonalCalendarDiffWidget = z.infer<typeof PersonalCalendarDiffWidgetSchema>

export type GenerativeWidget = z.infer<typeof GenerativeWidgetSchema>
export type ChatRouteKind = z.infer<typeof ChatRouteKindSchema>
export type WidgetIntentPlan = z.infer<typeof WidgetIntentPlanSchema>
export type LegacyAgentAction = z.infer<typeof LegacyAgentActionSchema>
export type CommitGuard = z.infer<typeof CommitGuardSchema>
export type AgentTurnPayload = z.infer<typeof AgentTurnPayloadSchema>

export type NdjsonWidgetEvent = z.infer<typeof NdjsonWidgetEventSchema>
export type SseStatusEvent = z.infer<typeof SseStatusEventSchema>
export type SseWidgetEvent = z.infer<typeof SseWidgetEventSchema>
export type SseWidgetPatchEvent = z.infer<typeof SseWidgetPatchEventSchema>
export type SseTextDeltaEvent = z.infer<typeof SseTextDeltaEventSchema>
export type SseDoneEvent = z.infer<typeof SseDoneEventSchema>
export type SseErrorEvent = z.infer<typeof SseErrorEventSchema>
export type SseEvent = z.infer<typeof SseEventSchema>
