import {
  ActionStatusSchema,
  AutonomyTierSchema,
  LifeDomainSchema,
  ProactiveBriefingSchema,
  RiskLevelSchema,
  type BriefingItem,
  type BriefingPulse,
  type LifeDomain,
  type ProactiveBriefing,
  type PromotionOffer,
  type SignalSeverity,
} from '../../../shared/proactive.ts'
import { describeActionClass, isHardLockedAction } from './autonomy.ts'
import { isPool, isUuid, type DbQueryable } from './signal-bus.ts'

export function getVietnamDateString(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now)
}

export function getLiveWindowKey(now = new Date()): string {
  return `${getVietnamDateString(now)}:live`
}

type LedgerBriefingRow = {
  id: string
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
  created_at: Date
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
    forwardPayload:
      row.forward_payload && typeof row.forward_payload === 'object' ? row.forward_payload : {},
    createdAt: row.created_at.toISOString(),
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

async function computeWalletPulseSnapshot(
  db: DbQueryable,
  ownerId: string,
  todayVn: string,
): Promise<{ safeUntilDate: string | null; freeToSpendVnd: number | null }> {
  if (!isUuid(ownerId)) return { safeUntilDate: null, freeToSpendVnd: null }
  const {
    rows: [table],
  } = await db.query<{ present: boolean }>(
    "SELECT to_regclass('public.wallet_demo_sessions') IS NOT NULL AS present",
  )
  if (!table?.present) return { safeUntilDate: null, freeToSpendVnd: null }

  const {
    rows: [wallet],
  } = await db.query<{
    balance_vnd: string | null
    balance_revision: number
    bill: Record<string, unknown> | null
  }>(
    'SELECT balance_vnd, balance_revision, bill FROM wallet_demo_sessions WHERE recipient = $1::uuid',
    [ownerId],
  )
  if (!wallet || wallet.balance_vnd === null) {
    return { safeUntilDate: null, freeToSpendVnd: null }
  }

  let balance = Number(wallet.balance_vnd)
  const {
    rows: [delta],
  } = await db.query<{ delta: string | null }>(
    `SELECT COALESCE(SUM(amount_vnd), 0)::text AS delta
     FROM wallet_demo_transactions
     WHERE recipient = $1::uuid AND posted_revision > $2`,
    [ownerId, wallet.balance_revision],
  )
  balance += Number(delta?.delta ?? 0)

  const billObj = wallet.bill ?? {}
  const bills: Array<{ amountVnd: number; dueDate: string }> = []
  for (const key of ['electricity', 'water']) {
    const entry = billObj[key] as Record<string, unknown> | undefined
    if (
      entry &&
      !entry.paid &&
      typeof entry.amountVnd === 'number' &&
      typeof entry.dueDate === 'string'
    ) {
      bills.push({ amountVnd: entry.amountVnd, dueDate: entry.dueDate })
    }
  }
  bills.sort((a, b) => a.dueDate.localeCompare(b.dueDate))

  let running = balance
  let firstShortfallDate: string | null = null
  for (const bill of bills) {
    running -= bill.amountVnd
    if (running < 0 && !firstShortfallDate) {
      firstShortfallDate = bill.dueDate
    }
  }

  const endDate = new Date(`${todayVn}T00:00:00Z`)
  endDate.setUTCDate(endDate.getUTCDate() + 14)
  const safeHorizon = endDate.toISOString().slice(0, 10)

  return {
    safeUntilDate: firstShortfallDate ? `Hụt từ ${firstShortfallDate}` : safeHorizon,
    freeToSpendVnd: Number.isSafeInteger(running) ? running : null,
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
    const autoHint =
      pulse.autoActedToday > 0
        ? ` PAPA đã tự xử lý ${pulse.autoActedToday} việc kèm nút hoàn tác.`
        : ''
    return `Có ${pulse.pendingDecisions} đề xuất sẵn sàng${batchHint}.${autoHint}`
  }

  if (promotionOffers.length > 0) {
    return `Mọi việc đang ổn định. PAPA đề xuất nâng ${promotionOffers.length} tác vụ quen thuộc lên L2 (tự xử lý kèm hoàn tác).`
  }

  if (pulse.autoActedToday > 0) {
    return `Hôm nay ổn định. PAPA đã tự xử lý ${pulse.autoActedToday} việc và chặn ${pulse.silentPreventedToday} thông báo nhiễu.`
  }

  if (pulse.silentPreventedToday > 0) {
    return `Mọi thứ đều ổn định. PAPA đã chủ động chặn ${pulse.silentPreventedToday} thông báo không cần thiết giúp bạn tập trung.`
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

  // Expire prepared items linked to expired signals.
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
      `SELECT l.id, l.signal_id, l.action_class, l.tier, l.status, l.risk_level, l.title,
         l.summary, l.why_now, l.source_label, l.target_route, l.forward_payload,
         l.undo_payload, l.undo_expires_at, l.created_at, s.domain AS signal_domain
       FROM proactive_action_ledger l
       LEFT JOIN life_signals s ON s.id = l.signal_id
       WHERE l.owner_id = $1 AND l.status = 'prepared'
       ORDER BY
         CASE l.tier WHEN 'L3' THEN 0 ELSE 1 END,
         CASE l.risk_level WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
         l.created_at DESC
       LIMIT 3`,
      [ownerId],
    )
  const queryPendingCount = () =>
    db.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM proactive_action_ledger
       WHERE owner_id = $1 AND status = 'prepared'`,
      [ownerId],
    )
  const queryAutoActed = () =>
    db.query<LedgerBriefingRow>(
      `SELECT l.id, l.signal_id, l.action_class, l.tier, l.status, l.risk_level, l.title,
         l.summary, l.why_now, l.source_label, l.target_route, l.forward_payload,
         l.undo_payload, l.undo_expires_at, l.created_at, s.domain AS signal_domain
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
       WHERE owner_id = $1
         AND promotion_offered_at IS NOT NULL
         AND mode <> 'auto_with_undo'
       ORDER BY promotion_offered_at DESC
       LIMIT 10`,
      [ownerId],
    )
  const queryUrgentSignals = () =>
    db.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM life_signals
       WHERE owner_id = $1
         AND severity = 'urgent'
         AND (expires_at IS NULL OR expires_at > $2)
         AND created_at >= $2::timestamptz - interval '12 hours'`,
      [ownerId, now.toISOString()],
    )
  const querySilentPrevented = () =>
    db.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM proactive_attention_log
       WHERE owner_id = $1
         AND decision <> 'notified'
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
    walletPulse,
  ] = isPool(db)
    ? await Promise.all([
        queryPrepared(),
        queryPendingCount(),
        queryAutoActed(),
        queryPromotions(),
        queryUrgentSignals(),
        querySilentPrevented(),
        countEventsToday(db, ownerId, todayVn),
        computeWalletPulseSnapshot(db, ownerId, todayVn),
      ])
    : [
        await queryPrepared(),
        await queryPendingCount(),
        await queryAutoActed(),
        await queryPromotions(),
        await queryUrgentSignals(),
        await querySilentPrevented(),
        await countEventsToday(db, ownerId, todayVn),
        await computeWalletPulseSnapshot(db, ownerId, todayVn),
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
    safeUntilDate: walletPulse.safeUntilDate,
    silentPreventedToday: silentPreventedRow.rows[0]?.total ?? 0,
    ...(walletPulse.freeToSpendVnd !== null ? { freeToSpendVnd: walletPulse.freeToSpendVnd } : {}),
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
