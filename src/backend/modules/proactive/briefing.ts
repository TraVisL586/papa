import {
  ActionReceiptSchema,
  ActionStatusSchema,
  AutonomyTierSchema,
  BriefingCitationSchema,
  ConnectorHintSchema,
  LifeDomainSchema,
  MicroActionSchema,
  ProactiveBriefingSchema,
  RiskLevelSchema,
  type BriefingItem,
  type BriefingPulse,
  type LifeDomain,
  type ProactiveBriefing,
  type PromotionOffer,
  type SignalSeverity,
} from '../../../shared/proactive.ts'
import { computeExpenseSummary } from '../expenses/service.ts'
import { buildReceiptForAction, describeActionClass, isHardLockedAction } from './autonomy.ts'
import { isPool, isUuid, type DbQueryable } from './signal-bus.ts'

export function getVietnamDateString(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now)
}

export function getLiveWindowKey(now = new Date()): string {
  return `${getVietnamDateString(now)}:live`
}

type LedgerBriefingRow = {
  id: string
  owner_id?: string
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
  executed_at?: Date | null
  undone_at?: Date | null
  created_at: Date
  updated_at?: Date
  signal_domain: string | null
}

function resolveDomain(row: LedgerBriefingRow): LifeDomain {
  const fromSignal = row.signal_domain ? LifeDomainSchema.safeParse(row.signal_domain) : null
  if (fromSignal?.success) return fromSignal.data
  const fromPayload =
    row.forward_payload && typeof row.forward_payload.domain === 'string'
      ? LifeDomainSchema.safeParse(row.forward_payload.domain)
      : null
  if (fromPayload?.success) return fromPayload.data
  return describeActionClass(row.action_class).domain
}

function mapBriefingItem(row: LedgerBriefingRow, now: Date): BriefingItem {
  const tier = AutonomyTierSchema.parse(row.tier)
  const status = ActionStatusSchema.parse(row.status)
  const riskLevel = RiskLevelSchema.parse(row.risk_level)
  const hardLocked = isHardLockedAction(row.action_class)
  const canUndo =
    status === 'applied' &&
    tier !== 'L3' &&
    !hardLocked &&
    Boolean(row.undo_payload) &&
    (!row.undo_expires_at || row.undo_expires_at.getTime() > now.getTime())

  const fp =
    row.forward_payload && typeof row.forward_payload === 'object' ? row.forward_payload : {}
  const goalId = typeof fp.goalId === 'string' && isUuid(fp.goalId) ? fp.goalId : null
  const goalTitle =
    typeof fp.goalTitle === 'string' && fp.goalTitle.trim() ? fp.goalTitle.trim() : null
  const citationsRaw = Array.isArray(fp.citations) ? fp.citations : []
  const citations = citationsRaw
    .map((c) => BriefingCitationSchema.safeParse(c))
    .filter((res) => res.success)
    .map((res) => res.data)
    .slice(0, 6)
  const epistemicGaps = Array.isArray(fp.epistemicGaps)
    ? fp.epistemicGaps
        .filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
        .map((g) => g.trim().slice(0, 240))
        .slice(0, 6)
    : []
  const microRaw = Array.isArray(fp.microActions) ? fp.microActions : []
  const microActions = microRaw
    .map((m) => MicroActionSchema.safeParse(m))
    .filter((res) => res.success)
    .map((res) => res.data)
    .slice(0, 4)
  const connectorParsed = fp.connectorHint ? ConnectorHintSchema.safeParse(fp.connectorHint) : null
  const connectorHint = connectorParsed?.success ? connectorParsed.data : null
  const snoozedUntil =
    typeof fp.snoozedUntil === 'string' && Number.isFinite(Date.parse(fp.snoozedUntil))
      ? new Date(fp.snoozedUntil).toISOString()
      : null
  const receipt = ActionReceiptSchema.safeParse(fp.receipt).success
    ? ActionReceiptSchema.parse(fp.receipt)
    : buildReceiptForAction(
        {
          id: row.id,
          owner_id: row.owner_id ?? '',
          signal_id: row.signal_id,
          action_class: row.action_class,
          tier: row.tier,
          status: row.status,
          risk_level: row.risk_level,
          title: row.title,
          summary: row.summary,
          why_now: row.why_now,
          source_label: row.source_label,
          target_route: row.target_route,
          forward_payload: fp,
          undo_payload: row.undo_payload,
          undo_expires_at: row.undo_expires_at,
          executed_at: row.executed_at ?? null,
          undone_at: row.undone_at ?? null,
          created_at: row.created_at,
          updated_at: row.updated_at ?? row.created_at,
        },
        now,
      )

  return {
    id: row.id,
    actionClass: row.action_class,
    tier,
    status,
    riskLevel,
    domain: resolveDomain(row),
    title: row.title,
    summary: row.summary,
    whyNow: row.why_now,
    sourceLabel: row.source_label,
    targetRoute: row.target_route,
    batchEligible: status === 'prepared' && tier === 'L1' && !hardLocked,
    canUndo,
    undoExpiresAt: row.undo_expires_at ? row.undo_expires_at.toISOString() : null,
    forwardPayload: fp,
    createdAt: row.created_at.toISOString(),
    goalId,
    goalTitle,
    citations,
    epistemicGaps,
    microActions,
    receipt,
    connectorHint,
    snoozedUntil,
  }
}

async function countEventsToday(
  db: DbQueryable,
  ownerId: string,
  todayVn: string,
): Promise<number> {
  if (!isUuid(ownerId)) return 0
  const {
    rows: [table],
  } = await db.query<{ present: boolean }>(
    "SELECT to_regclass('public.appointment_cases') IS NOT NULL AS present",
  )
  if (!table?.present) return 0
  const { rows } = await db.query<{ event: Record<string, unknown> }>(
    'SELECT event FROM appointment_cases WHERE recipient = $1::uuid',
    [ownerId],
  )
  let count = 0
  for (const row of rows) {
    const ev = row.event ?? {}
    if (ev.status === 'cancelled') continue
    if (typeof ev.allDayDate === 'string' && ev.allDayDate === todayVn) {
      count += 1
      continue
    }
    if (typeof ev.startAt === 'string') {
      const parsed = Date.parse(ev.startAt)
      if (Number.isFinite(parsed) && getVietnamDateString(new Date(parsed)) === todayVn) {
        count += 1
      }
    }
  }
  return count
}

async function computeV2PulseCounters(
  db: DbQueryable,
  ownerId: string,
  now: Date,
): Promise<{
  upcomingDeadlines72h: number
  connectedMcpServers: number
  activeWatchers: number
  activeGoals: number
  scheduledWaits: number
  outboundChannels: number
  safeUntilDate: string | null
  freeToSpendVnd: number | null
  budgetUtilizationPct: number | null
}> {
  const {
    rows: [presence],
  } = await db.query<{
    has_study: boolean
    has_mcp: boolean
    has_watchers: boolean
    has_expenses: boolean
    has_goals: boolean
    has_outbound: boolean
  }>(
    `SELECT
       to_regclass('public.study_deadlines') IS NOT NULL AS has_study,
       to_regclass('public.mcp_servers') IS NOT NULL AS has_mcp,
       to_regclass('public.proactive_watchers') IS NOT NULL AS has_watchers,
       to_regclass('public.expense_entries') IS NOT NULL AS has_expenses,
       to_regclass('public.standing_goals') IS NOT NULL AS has_goals,
       to_regclass('public.outbound_channels') IS NOT NULL AS has_outbound`,
  )

  let upcomingDeadlines72h = 0
  if (presence?.has_study) {
    const horizonIso = new Date(now.getTime() + 72 * 3_600_000).toISOString()
    const {
      rows: [r],
    } = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM study_deadlines
       WHERE owner_id = $1 AND status = 'upcoming' AND due_at > $2::timestamptz AND due_at <= $3::timestamptz`,
      [ownerId, now.toISOString(), horizonIso],
    )
    upcomingDeadlines72h = r?.total ?? 0
  }

  let connectedMcpServers = 0
  if (presence?.has_mcp) {
    const {
      rows: [r],
    } = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM mcp_servers WHERE owner_id = $1 AND enabled = true`,
      [ownerId],
    )
    connectedMcpServers = r?.total ?? 0
  }

  let activeWatchers = 0
  if (presence?.has_watchers) {
    const {
      rows: [r],
    } = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM proactive_watchers WHERE owner_id = $1 AND enabled = true`,
      [ownerId],
    )
    activeWatchers = r?.total ?? 0
  }

  let activeGoals = 0
  let scheduledWaits = 0
  if (presence?.has_goals) {
    const {
      rows: [r],
    } = await db.query<{ active: number; waits: number }>(
      `SELECT
         count(*) FILTER (WHERE status = 'active')::int AS active,
         count(*) FILTER (
           WHERE status = 'active'
             AND last_decision = 'wait_until'
             AND next_check_at IS NOT NULL
             AND next_check_at > $2::timestamptz
         )::int AS waits
       FROM standing_goals
       WHERE owner_id = $1`,
      [ownerId, now.toISOString()],
    )
    activeGoals = r?.active ?? 0
    scheduledWaits = r?.waits ?? 0
  }

  const {
    rows: [snoozedRow],
  } = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM proactive_action_ledger
     WHERE owner_id = $1 AND status = 'prepared'
       AND (CASE
         WHEN jsonb_typeof(forward_payload->'snoozedUntil') = 'string'
           AND (forward_payload->>'snoozedUntil') ~ '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$'
         THEN (forward_payload->>'snoozedUntil')::timestamptz
         ELSE NULL
       END) > $2::timestamptz`,
    [ownerId, now.toISOString()],
  )
  scheduledWaits += snoozedRow?.total ?? 0

  let outboundChannels = 0
  if (presence?.has_outbound) {
    const {
      rows: [r],
    } = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM outbound_channels WHERE owner_id = $1 AND enabled = true`,
      [ownerId],
    )
    outboundChannels = r?.total ?? 0
  }

  let safeUntilDate: string | null = null
  let freeToSpendVnd: number | null = null
  let budgetUtilizationPct: number | null = null

  if (presence?.has_expenses) {
    const exp = await computeExpenseSummary(db, ownerId)
    budgetUtilizationPct = exp.budgetUtilizationPct
    if (exp.remainingBudgetVnd !== null) {
      freeToSpendVnd = exp.remainingBudgetVnd - exp.upcomingBillsTotalVnd
      safeUntilDate =
        freeToSpendVnd < 0
          ? exp.upcomingBills[0]?.nextDueDate
            ? `Hụt từ ${exp.upcomingBills[0].nextDueDate}`
            : 'Vượt hạn mức'
          : (exp.upcomingBills[0]?.nextDueDate ?? `${exp.monthKey}`)
    } else if (exp.upcomingBills.length > 0) {
      safeUntilDate = `Hóa đơn ${exp.upcomingBills[0].nextDueDate}`
    }
  }

  return {
    upcomingDeadlines72h,
    connectedMcpServers,
    activeWatchers,
    activeGoals,
    scheduledWaits,
    outboundChannels,
    safeUntilDate,
    freeToSpendVnd,
    budgetUtilizationPct,
  }
}

function buildBriefingSummary(
  ambientState: SignalSeverity,
  pulse: BriefingPulse,
  items: BriefingItem[],
  promotionOffers: PromotionOffer[],
): string {
  if (ambientState === 'urgent') {
    const top = items[0]
    if (top) {
      return `Cần chú ý ngay: ${top.title}. Có ${pulse.pendingDecisions} quyết định đang chờ bạn xác nhận.`
    }
    return `Có tín hiệu khẩn cấp cần xem ngay (${pulse.pendingDecisions} mục đang chờ).`
  }

  if (pulse.pendingDecisions > 0) {
    const batchCount = items.filter((item) => item.batchEligible).length
    const batchHint = batchCount >= 2 ? ` (${batchCount} mục duyệt nhanh 1 chạm)` : ''
    const deadlineHint =
      pulse.upcomingDeadlines72h > 0 ? ` · ${pulse.upcomingDeadlines72h} deadline trong 72h` : ''
    return `Có ${pulse.pendingDecisions} đề xuất sẵn sàng${batchHint}${deadlineHint}.`
  }

  if (promotionOffers.length > 0) {
    return `Mọi việc đang ổn định. PAPA đề xuất nâng ${promotionOffers.length} tác vụ quen thuộc lên L2 (tự xử lý kèm hoàn tác).`
  }

  if (pulse.upcomingDeadlines72h > 0) {
    return `Hôm nay ổn định. Bạn có ${pulse.upcomingDeadlines72h} deadline trong 72 giờ tới.`
  }

  if (pulse.autoActedToday > 0) {
    return `Hôm nay ổn định. PAPA đã tự xử lý ${pulse.autoActedToday} việc và chặn ${pulse.silentPreventedToday} thông báo nhiễu.`
  }

  if (pulse.silentPreventedToday > 0) {
    return `Mọi thứ đều ổn định. PAPA đã chủ động chặn ${pulse.silentPreventedToday} thông báo không cần thiết.`
  }

  return 'Mọi thứ đang ổn định. Không có quyết định nào cần bạn xử lý ngay lúc này.'
}

export async function synthesizeBriefing(
  db: DbQueryable,
  ownerId: string,
  opts: { now?: Date; windowKey?: string } = {},
): Promise<ProactiveBriefing> {
  const now = opts.now ?? new Date()
  const todayVn = getVietnamDateString(now)
  const windowKey = opts.windowKey ?? getLiveWindowKey(now)

  await db.query(
    `UPDATE proactive_action_ledger l
     SET status = 'expired', updated_at = now()
     FROM life_signals s
     WHERE l.signal_id = s.id
       AND l.owner_id = $1
       AND l.status = 'prepared'
       AND s.expires_at IS NOT NULL
       AND s.expires_at < $2`,
    [ownerId, now.toISOString()],
  )

  const queryPrepared = () =>
    db.query<LedgerBriefingRow>(
      `SELECT l.id, l.owner_id, l.signal_id, l.action_class, l.tier, l.status, l.risk_level, l.title,
         l.summary, l.why_now, l.source_label, l.target_route, l.forward_payload,
         l.undo_payload, l.undo_expires_at, l.executed_at, l.undone_at, l.created_at, l.updated_at,
         s.domain AS signal_domain
       FROM proactive_action_ledger l
       LEFT JOIN life_signals s ON s.id = l.signal_id
       WHERE l.owner_id = $1 AND l.status = 'prepared'
         AND COALESCE((CASE
           WHEN jsonb_typeof(l.forward_payload->'snoozedUntil') = 'string'
             AND (l.forward_payload->>'snoozedUntil') ~ '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$'
           THEN (l.forward_payload->>'snoozedUntil')::timestamptz
           ELSE NULL
         END) > $2::timestamptz, false) = false
       ORDER BY
         CASE l.tier WHEN 'L3' THEN 0 ELSE 1 END,
         CASE l.risk_level WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
         l.created_at DESC
       LIMIT 3`,
      [ownerId, now.toISOString()],
    )
  const queryPendingCount = () =>
    db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM proactive_action_ledger
       WHERE owner_id = $1 AND status = 'prepared'
         AND COALESCE((CASE
           WHEN jsonb_typeof(forward_payload->'snoozedUntil') = 'string'
             AND (forward_payload->>'snoozedUntil') ~ '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$'
           THEN (forward_payload->>'snoozedUntil')::timestamptz
           ELSE NULL
         END) > $2::timestamptz, false) = false`,
      [ownerId, now.toISOString()],
    )
  const queryAutoActed = () =>
    db.query<LedgerBriefingRow>(
      `SELECT l.id, l.owner_id, l.signal_id, l.action_class, l.tier, l.status, l.risk_level, l.title,
         l.summary, l.why_now, l.source_label, l.target_route, l.forward_payload,
         l.undo_payload, l.undo_expires_at, l.executed_at, l.undone_at, l.created_at, l.updated_at,
         s.domain AS signal_domain
       FROM proactive_action_ledger l
       LEFT JOIN life_signals s ON s.id = l.signal_id
       WHERE l.owner_id = $1
         AND l.tier = 'L2'
         AND l.status = 'applied'
         AND l.executed_at >= $2::timestamptz - interval '24 hours'
       ORDER BY l.executed_at DESC
       LIMIT 10`,
      [ownerId, now.toISOString()],
    )
  const queryPromotions = () =>
    db.query<{
      action_class: string
      consecutive_approved: number
      promotion_offered_at: Date
    }>(
      `SELECT action_class, consecutive_approved, promotion_offered_at
       FROM autonomy_policies
       WHERE owner_id = $1 AND promotion_offered_at IS NOT NULL AND mode <> 'auto_with_undo'
       ORDER BY promotion_offered_at DESC
       LIMIT 10`,
      [ownerId],
    )
  const queryUrgentSignals = () =>
    db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM life_signals
       WHERE owner_id = $1 AND severity = 'urgent'
         AND (expires_at IS NULL OR expires_at > $2)
         AND created_at >= $2::timestamptz - interval '12 hours'`,
      [ownerId, now.toISOString()],
    )
  const querySilentPrevented = () =>
    db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM proactive_attention_log
       WHERE owner_id = $1 AND decision <> 'notified'
         AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = ($2::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`,
      [ownerId, now.toISOString()],
    )

  const [
    preparedRows,
    pendingCountRow,
    autoActedRows,
    promotionsRows,
    urgentSignalRow,
    silentPreventedRow,
    eventsToday,
    v2Counters,
  ] = isPool(db)
    ? await Promise.all([
        queryPrepared(),
        queryPendingCount(),
        queryAutoActed(),
        queryPromotions(),
        queryUrgentSignals(),
        querySilentPrevented(),
        countEventsToday(db, ownerId, todayVn),
        computeV2PulseCounters(db, ownerId, now),
      ])
    : [
        await queryPrepared(),
        await queryPendingCount(),
        await queryAutoActed(),
        await queryPromotions(),
        await queryUrgentSignals(),
        await querySilentPrevented(),
        await countEventsToday(db, ownerId, todayVn),
        await computeV2PulseCounters(db, ownerId, now),
      ]

  const items = preparedRows.rows.map((row) => mapBriefingItem(row, now))
  const autoActed = autoActedRows.rows.map((row) => mapBriefingItem(row, now))
  const promotionOffers: PromotionOffer[] = promotionsRows.rows
    .filter((row) => !isHardLockedAction(row.action_class))
    .map((row) => ({
      actionClass: row.action_class,
      label: describeActionClass(row.action_class).label,
      consecutiveApproved: row.consecutive_approved,
      offeredAt: row.promotion_offered_at.toISOString(),
      suggestedMode: 'auto_with_undo' as const,
    }))

  const pendingDecisions = pendingCountRow.rows[0]?.total ?? items.length
  const pulse: BriefingPulse = {
    pendingDecisions,
    autoActedToday: autoActed.length,
    eventsToday,
    upcomingDeadlines72h: v2Counters.upcomingDeadlines72h,
    connectedMcpServers: v2Counters.connectedMcpServers,
    activeWatchers: v2Counters.activeWatchers,
    activeGoals: v2Counters.activeGoals,
    scheduledWaits: v2Counters.scheduledWaits,
    outboundChannels: v2Counters.outboundChannels,
    safeUntilDate: v2Counters.safeUntilDate,
    silentPreventedToday: silentPreventedRow.rows[0]?.total ?? 0,
    ...(v2Counters.freeToSpendVnd !== null ? { freeToSpendVnd: v2Counters.freeToSpendVnd } : {}),
    ...(v2Counters.budgetUtilizationPct !== null
      ? { budgetUtilizationPct: v2Counters.budgetUtilizationPct }
      : {}),
  }

  const hasUrgentPrepared = items.some((item) => item.riskLevel === 'high' || item.tier === 'L3')
  const hasUrgentSignal = (urgentSignalRow.rows[0]?.total ?? 0) > 0
  const ambientState: SignalSeverity =
    hasUrgentPrepared || (hasUrgentSignal && pendingDecisions > 0)
      ? 'urgent'
      : pendingDecisions > 0 || promotionOffers.length > 0
        ? 'attention'
        : 'calm'

  const summary = buildBriefingSummary(ambientState, pulse, items, promotionOffers)
  const signalIds = [
    ...new Set(
      [...preparedRows.rows, ...autoActedRows.rows]
        .map((row) => row.signal_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ]

  const {
    rows: [saved],
  } = await db.query<{
    id: string
    generated_at: Date
    read_at: Date | null
  }>(
    `INSERT INTO proactive_briefings
       (owner_id, window_key, summary, ambient_state, items, pulse, signal_ids, generated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::uuid[], $8)
     ON CONFLICT (owner_id, window_key) DO UPDATE SET
       summary = EXCLUDED.summary,
       ambient_state = EXCLUDED.ambient_state,
       items = EXCLUDED.items,
       pulse = EXCLUDED.pulse,
       signal_ids = EXCLUDED.signal_ids,
       generated_at = EXCLUDED.generated_at
     RETURNING id, generated_at, read_at`,
    [
      ownerId,
      windowKey,
      summary,
      ambientState,
      JSON.stringify(items),
      JSON.stringify(pulse),
      signalIds,
      now.toISOString(),
    ],
  )

  return ProactiveBriefingSchema.parse({
    id: saved.id,
    windowKey,
    summary,
    ambientState,
    pulse,
    items,
    autoActed,
    promotionOffers,
    signalIds,
    generatedAt: saved.generated_at.toISOString(),
    readAt: saved.read_at ? saved.read_at.toISOString() : null,
  })
}

export async function getCurrentBriefing(
  db: DbQueryable,
  ownerId: string,
): Promise<ProactiveBriefing> {
  return synthesizeBriefing(db, ownerId)
}
