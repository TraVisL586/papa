import type { Pool } from 'pg'
import type { ActionLedgerItem, LifeSignal, ProactiveBriefing } from '../../../shared/proactive.ts'
import { evaluateAttentionGate, recordAttentionDecision } from './attention-gate.ts'
import { applyL2AutoAction, createPreparedAction, getPolicy } from './autonomy.ts'
import { getVietnamDateString, synthesizeBriefing } from './briefing.ts'
import { isUuid, mapSignalRow, notifyOwnerEvent, type DbQueryable } from './signal-bus.ts'

function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')}đ`
}

export type FreeToSpendSnapshot = {
  balanceVnd: number | null
  upcomingBillsVnd: number
  activeCartVnd: number
  interestedWorkshopsVnd: number
  interestedWorkshopNames: string[]
  freeToSpendVnd: number | null
  shortfallVnd: number
}

export type FreeToSpendOverrides = {
  balanceVnd?: number
  upcomingBillsVnd?: number
  activeCartVnd?: number
  interestedWorkshopsVnd?: number
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null
}

function extractCartTotal(conversation: Record<string, unknown> | null): number {
  if (!conversation || typeof conversation !== 'object') return 0
  const view = conversation.view as Record<string, unknown> | undefined
  if (!view || typeof view !== 'object') return 0

  let total = 0
  const plan = view.plan as Record<string, unknown> | undefined
  if (plan && typeof plan === 'object') {
    const planTotal = readNumber(plan.total)
    if (planTotal !== null && planTotal >= 0) {
      total += planTotal
    } else if (Array.isArray(plan.items)) {
      for (const item of plan.items) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const price = readNumber(rec.price)
        const qty = readNumber(rec.quantity) ?? 1
        if (price !== null && price > 0) total += price * Math.max(1, qty)
      }
    }
  }

  if (Array.isArray(view.catalogItems)) {
    for (const item of view.catalogItems) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const price = readNumber(rec.price)
      const qty = readNumber(rec.quantity) ?? 1
      if (price !== null && price > 0) total += price * Math.max(1, qty)
    }
  }
  return total
}

export async function computeRealFreeToSpend(
  db: DbQueryable,
  ownerId: string,
  overrides: FreeToSpendOverrides = {},
): Promise<FreeToSpendSnapshot> {
  let balanceVnd: number | null = overrides.balanceVnd ?? null
  let upcomingBillsVnd = overrides.upcomingBillsVnd ?? 0
  let activeCartVnd = overrides.activeCartVnd ?? 0
  let interestedWorkshopsVnd = overrides.interestedWorkshopsVnd ?? 0
  const interestedWorkshopNames: string[] = []

  if (isUuid(ownerId)) {
    const { rows: tables } = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [
        [
          'wallet_demo_sessions',
          'wallet_demo_transactions',
          'shopping_conversations',
          'workshop_watches',
        ],
      ],
    )
    const present = new Set(tables.map((t) => t.table_name))

    if (balanceVnd === null && present.has('wallet_demo_sessions')) {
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
      if (wallet && wallet.balance_vnd !== null) {
        let posted = Number(wallet.balance_vnd)
        if (present.has('wallet_demo_transactions')) {
          const {
            rows: [delta],
          } = await db.query<{ delta: string | null }>(
            `SELECT COALESCE(SUM(amount_vnd), 0)::text AS delta
             FROM wallet_demo_transactions
             WHERE recipient = $1::uuid AND posted_revision > $2`,
            [ownerId, wallet.balance_revision],
          )
          posted += Number(delta?.delta ?? 0)
        }
        balanceVnd = posted

        if (overrides.upcomingBillsVnd === undefined && wallet.bill) {
          const horizon = new Date()
          horizon.setUTCDate(horizon.getUTCDate() + 14)
          const horizonDate = getVietnamDateString(horizon)
          for (const key of ['electricity', 'water']) {
            const entry = wallet.bill[key] as Record<string, unknown> | undefined
            if (
              entry &&
              !entry.paid &&
              typeof entry.amountVnd === 'number' &&
              entry.amountVnd > 0 &&
              (!entry.dueDate || String(entry.dueDate) <= horizonDate)
            ) {
              upcomingBillsVnd += Math.round(entry.amountVnd)
            }
          }
        }
      }
    }

    if (overrides.activeCartVnd === undefined && present.has('shopping_conversations')) {
      const {
        rows: [cart],
      } = await db.query<{ conversation: Record<string, unknown> }>(
        'SELECT conversation FROM shopping_conversations WHERE recipient = $1::uuid',
        [ownerId],
      )
      if (cart?.conversation) {
        activeCartVnd = extractCartTotal(cart.conversation)
      }
    }

    if (present.has('workshop_watches')) {
      const { rows: watches } = await db.query<{
        event_name: string
        amount_vnd: string | null
      }>(
        `SELECT event_name, amount_vnd
         FROM workshop_watches
         WHERE recipient = $1::uuid AND state = 'interested'
         ORDER BY updated_at DESC`,
        [ownerId],
      )
      let watchSum = 0
      for (const watch of watches) {
        interestedWorkshopNames.push(watch.event_name)
        if (watch.amount_vnd !== null) watchSum += Number(watch.amount_vnd)
      }
      if (overrides.interestedWorkshopsVnd === undefined) {
        interestedWorkshopsVnd = watchSum
      }
    }
  }

  const freeToSpendVnd =
    balanceVnd === null
      ? null
      : balanceVnd - upcomingBillsVnd - activeCartVnd - interestedWorkshopsVnd
  const shortfallVnd = freeToSpendVnd !== null && freeToSpendVnd < 0 ? -freeToSpendVnd : 0

  return {
    balanceVnd,
    upcomingBillsVnd,
    activeCartVnd,
    interestedWorkshopsVnd,
    interestedWorkshopNames,
    freeToSpendVnd,
    shortfallVnd,
  }
}

export async function runWalletShoppingWorkshopRipple(
  db: DbQueryable,
  ownerId: string,
  signal: Pick<LifeSignal, 'id' | 'signalType' | 'payload'>,
): Promise<{ snapshot: FreeToSpendSnapshot; action: ActionLedgerItem | null }> {
  const payload = signal.payload ?? {}
  const snapshot = await computeRealFreeToSpend(db, ownerId, {
    ...(readNumber(payload.balanceVnd) !== null
      ? { balanceVnd: readNumber(payload.balanceVnd)! }
      : {}),
    ...(readNumber(payload.upcomingBillsVnd) !== null
      ? { upcomingBillsVnd: readNumber(payload.upcomingBillsVnd)! }
      : {}),
    ...(readNumber(payload.activeCartVnd) !== null
      ? { activeCartVnd: readNumber(payload.activeCartVnd)! }
      : {}),
    ...(readNumber(payload.interestedWorkshopsVnd) !== null
      ? { interestedWorkshopsVnd: readNumber(payload.interestedWorkshopsVnd)! }
      : {}),
  })

  if (snapshot.shortfallVnd <= 0) {
    await db.query(
      `UPDATE proactive_action_ledger
       SET status = 'expired', updated_at = now()
       WHERE owner_id = $1 AND action_class = 'wallet_shortfall_plan' AND status = 'prepared'`,
      [ownerId],
    )
    return { snapshot, action: null }
  }

  const options: Array<{
    kind: 'defer_workshop' | 'trim_cart' | 'split_order'
    label: string
    deltaVnd: number
    resultingFreeVnd: number
  }> = []

  if (snapshot.interestedWorkshopsVnd > 0) {
    options.push({
      kind: 'defer_workshop',
      label: `Hoãn workshop quan tâm (${formatVnd(snapshot.interestedWorkshopsVnd)})`,
      deltaVnd: snapshot.interestedWorkshopsVnd,
      resultingFreeVnd: (snapshot.freeToSpendVnd ?? 0) + snapshot.interestedWorkshopsVnd,
    })
  }
  if (snapshot.activeCartVnd > 0) {
    const trimDelta = Math.min(snapshot.activeCartVnd, snapshot.shortfallVnd)
    options.push({
      kind: 'trim_cart',
      label: `Rút gọn giỏ mua sắm bớt ${formatVnd(trimDelta)}`,
      deltaVnd: trimDelta,
      resultingFreeVnd: (snapshot.freeToSpendVnd ?? 0) + trimDelta,
    })
  }
  options.push({
    kind: 'split_order',
    label: `Tách đơn thanh toán sau khi đối soát khoản thu (giảm áp lực ${formatVnd(snapshot.shortfallVnd)})`,
    deltaVnd: snapshot.shortfallVnd,
    resultingFreeVnd: 0,
  })

  const severity = snapshot.shortfallVnd >= 500_000 ? 'urgent' : 'attention'
  await evaluateAttentionGate(db, ownerId, {
    signalId: signal.id,
    signalType: signal.signalType,
    domain: 'finance',
    severity,
    actionClass: 'wallet_shortfall_plan',
    title: `Thiếu ${formatVnd(snapshot.shortfallVnd)} ngân sách khả dụng`,
  })

  const summary = `Số dư ${formatVnd(snapshot.balanceVnd ?? 0)} trừ hóa đơn (${formatVnd(snapshot.upcomingBillsVnd)}), giỏ hàng (${formatVnd(snapshot.activeCartVnd)}) và workshop (${formatVnd(snapshot.interestedWorkshopsVnd)}) đang hụt ${formatVnd(snapshot.shortfallVnd)}. Đề xuất: ${options[0].label}.`

  const action = await createPreparedAction(db, {
    ownerId,
    signalId: signal.id,
    actionClass: 'wallet_shortfall_plan',
    tier: 'L1',
    riskLevel: snapshot.shortfallVnd >= 500_000 ? 'high' : 'medium',
    title: `Cân đối hụt ngân sách ${formatVnd(snapshot.shortfallVnd)}`,
    summary,
    whyNow: `Tính toán chéo Ví × Giỏ hàng × Workshop phát hiện âm ${formatVnd(snapshot.shortfallVnd)} trước kỳ hóa đơn.`,
    sourceLabel: 'Mô phỏng',
    targetRoute: '/tai-chinh',
    replaceExistingClass: true,
    forwardPayload: {
      domain: 'finance',
      signalType: signal.signalType,
      ...snapshot,
      options,
    },
  })

  return { snapshot, action }
}

async function hasEveningWorkshopOverlap(db: DbQueryable, ownerId: string): Promise<boolean> {
  if (!isUuid(ownerId)) return false
  const {
    rows: [table],
  } = await db.query<{ present: boolean }>(
    "SELECT to_regclass('public.workshop_watches') IS NOT NULL AS present",
  )
  if (!table?.present) return false
  const {
    rows: [row],
  } = await db.query<{ found: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM workshop_watches
       WHERE recipient = $1::uuid
         AND state IN ('interested', 'registered')
         AND starts_at IS NOT NULL
         AND (starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
         AND EXTRACT(HOUR FROM (starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh')) BETWEEN 17 AND 21
     ) AS found`,
    [ownerId],
  )
  return Boolean(row?.found)
}

export async function runCalendarCommuteRainCascade(
  db: DbQueryable,
  ownerId: string,
  signal: Pick<LifeSignal, 'id' | 'signalType' | 'payload'>,
): Promise<{ actions: ActionLedgerItem[]; cookingSuppressed: boolean }> {
  const payload = signal.payload ?? {}
  const rainLikely = payload.rainLikely === true
  const tightGapMinutes = readNumber(payload.tightGapMinutes)
  const needsBuffer =
    rainLikely ||
    (tightGapMinutes !== null && tightGapMinutes <= 20) ||
    payload.departureUrgent === true

  const actions: ActionLedgerItem[] = []
  const caseId = typeof payload.caseId === 'string' ? payload.caseId : null
  const eventTitle =
    typeof payload.eventTitle === 'string' && payload.eventTitle.trim()
      ? payload.eventTitle.trim()
      : 'Cuộc hẹn sắp tới'
  const bufferMinutes = readNumber(payload.bufferMinutes) ?? 15

  if (needsBuffer) {
    const policy = await getPolicy(db, ownerId, 'appointment_rain_buffer')
    let previousPlan: Record<string, unknown> = {}
    let previousBufferMinutes = readNumber(payload.previousBufferMinutes) ?? 0
    let previousReminderAt: string | null = null

    if (isUuid(ownerId) && isUuid(caseId)) {
      const {
        rows: [appt],
      } = await db.query<{
        plan: Record<string, unknown> | null
        reminder_at: Date | null
        version: number
      }>(
        'SELECT plan, reminder_at, version FROM appointment_cases WHERE id = $1::uuid AND recipient = $2::uuid',
        [caseId, ownerId],
      )
      if (appt) {
        previousPlan = appt.plan ?? {}
        previousBufferMinutes =
          readNumber(previousPlan.departureBufferMinutes) ?? previousBufferMinutes
        previousReminderAt = appt.reminder_at ? appt.reminder_at.toISOString() : null
      }
    }

    const reasonText = rainLikely
      ? `Dự báo mưa lớn trước giờ "${eventTitle}" — cộng thêm +${bufferMinutes} phút đệm xuất phát.`
      : `Khoảng đệm di chuyển trước "${eventTitle}" quá sát — cộng thêm +${bufferMinutes} phút.`

    if (policy.mode === 'auto_with_undo') {
      if (isUuid(ownerId) && isUuid(caseId)) {
        const nextPlan = {
          ...previousPlan,
          departureBufferMinutes: previousBufferMinutes + bufferMinutes,
          rainBufferApplied: true,
        }
        const nextReminder = previousReminderAt
          ? new Date(Date.parse(previousReminderAt) - bufferMinutes * 60_000).toISOString()
          : null
        await db.query(
          `UPDATE appointment_cases
           SET plan = $3::jsonb,
               reminder_at = COALESCE($4::timestamptz, reminder_at),
               updated_at = now()
           WHERE id = $1::uuid AND recipient = $2::uuid`,
          [caseId, ownerId, JSON.stringify(nextPlan), nextReminder],
        )
      }

      const applied = await applyL2AutoAction(db, {
        ownerId,
        signalId: signal.id,
        actionClass: 'appointment_rain_buffer',
        riskLevel: 'low',
        title: `Đã tự cộng +${bufferMinutes} phút đệm giờ đi (${eventTitle})`,
        summary: reasonText,
        whyNow: rainLikely
          ? 'Thời tiết có mưa trên tuyến di chuyển.'
          : 'Khoảng trống giữa 2 lịch bị sát.',
        sourceLabel: 'Thật',
        targetRoute: '/ca-nhan',
        forwardPayload: {
          domain: 'personal',
          signalType: signal.signalType,
          caseId,
          bufferMinutes,
        },
        undoPayload: {
          caseId,
          previousPlan,
          previousBufferMinutes,
          previousReminderAt,
          appliedBufferMinutes: bufferMinutes,
        },
      })
      actions.push(applied)
    } else {
      const prepared = await createPreparedAction(db, {
        ownerId,
        signalId: signal.id,
        actionClass: 'appointment_rain_buffer',
        tier: 'L1',
        riskLevel: 'medium',
        title: `Cộng +${bufferMinutes} phút xuất phát sớm cho "${eventTitle}"`,
        summary: reasonText,
        whyNow: rainLikely ? 'Dự báo mưa dọc tuyến di chuyển.' : 'Khoảng trống giữa lịch quá ngắn.',
        sourceLabel: 'Thật',
        targetRoute: '/ca-nhan',
        replaceExistingClass: true,
        forwardPayload: {
          domain: 'personal',
          signalType: signal.signalType,
          caseId,
          bufferMinutes,
        },
        undoPayload: {
          caseId,
          previousPlan,
          previousBufferMinutes,
          previousReminderAt,
        },
      })
      actions.push(prepared)
    }
  }

  let cookingSuppressed = false
  if (payload.eveningWorkshopOverlap === true || (await hasEveningWorkshopOverlap(db, ownerId))) {
    cookingSuppressed = true
    await recordAttentionDecision(db, ownerId, {
      signalId: signal.id,
      signalType: 'shopping.cooking_suppressed',
      domain: 'shopping',
      decision: 'silent',
      title: 'Tạm ẩn gợi ý đi chợ nấu ăn tối nay',
      reason: 'Bạn đã có workshop buổi tối trùng khung giờ nấu ăn nên PAPA tự động giữ yên lặng.',
    })
  }

  if (payload.externalCalendarWriteRequired === true) {
    let expectedVersion: number | null =
      typeof payload.expectedVersion === 'number' &&
      Number.isInteger(payload.expectedVersion) &&
      payload.expectedVersion >= 0
        ? payload.expectedVersion
        : null
    if (expectedVersion === null && isUuid(ownerId) && isUuid(caseId)) {
      const {
        rows: [appt],
      } = await db.query<{ version: number }>(
        'SELECT version FROM appointment_cases WHERE id = $1::uuid AND recipient = $2::uuid',
        [caseId, ownerId],
      )
      if (appt && typeof appt.version === 'number') expectedVersion = appt.version
    }
    const proposedStartAt =
      typeof payload.proposedStartAt === 'string'
        ? payload.proposedStartAt
        : new Date(Date.now() + 2 * 3600_000).toISOString()
    const l3Action = await createPreparedAction(db, {
      ownerId,
      signalId: signal.id,
      actionClass: 'calendar_external_write',
      tier: 'L3',
      riskLevel: 'high',
      title: `Cập nhật giờ hẹn trên Google Calendar (${eventTitle})`,
      summary: `Đề xuất dời lịch "${eventTitle}" và gửi cập nhật tới người tham dự. Hành động mức L3 luôn yêu cầu bạn xác nhận trực tiếp.`,
      whyNow: 'Thay đổi lịch ngoài hệ thống ảnh hưởng tới người tham dự (khóa cứng L3).',
      sourceLabel: 'Thật',
      targetRoute: '/ca-nhan',
      replaceExistingClass: true,
      forwardPayload: {
        domain: 'personal',
        signalType: signal.signalType,
        caseId,
        eventTitle,
        proposedStartAt,
        ...(expectedVersion !== null ? { expectedVersion } : {}),
      },
    })
    actions.push(l3Action)
  }

  return { actions, cookingSuppressed }
}

export async function runRepaymentLiquidityUnlock(
  db: DbQueryable,
  ownerId: string,
  signal: Pick<LifeSignal, 'id' | 'signalType' | 'payload'>,
): Promise<{ action: ActionLedgerItem | null; snapshot: FreeToSpendSnapshot }> {
  const payload = signal.payload ?? {}
  const clearedAmountVnd = readNumber(payload.clearedAmountVnd) ?? 0
  const baseSnapshot = await computeRealFreeToSpend(db, ownerId, {
    ...(readNumber(payload.balanceVnd) !== null
      ? { balanceVnd: readNumber(payload.balanceVnd)! }
      : {}),
    ...(readNumber(payload.upcomingBillsVnd) !== null
      ? { upcomingBillsVnd: readNumber(payload.upcomingBillsVnd)! }
      : {}),
    ...(readNumber(payload.activeCartVnd) !== null
      ? { activeCartVnd: readNumber(payload.activeCartVnd)! }
      : {}),
    ...(readNumber(payload.interestedWorkshopsVnd) !== null
      ? { interestedWorkshopsVnd: readNumber(payload.interestedWorkshopsVnd)! }
      : {}),
  })

  const {
    rows: [blocked],
  } = await db.query<{ id: string }>(
    `SELECT id FROM proactive_action_ledger
     WHERE owner_id = $1 AND action_class = 'wallet_shortfall_plan' AND status = 'prepared'
     LIMIT 1`,
    [ownerId],
  )

  const hasPendingGoal =
    Boolean(blocked) ||
    baseSnapshot.activeCartVnd > 0 ||
    baseSnapshot.interestedWorkshopsVnd > 0 ||
    Boolean(payload.resumeTargetLabel)

  if (!hasPendingGoal || baseSnapshot.shortfallVnd > 0) {
    return { action: null, snapshot: baseSnapshot }
  }

  await db.query(
    `UPDATE proactive_action_ledger
     SET status = 'expired', updated_at = now()
     WHERE owner_id = $1 AND action_class = 'wallet_shortfall_plan' AND status = 'prepared'`,
    [ownerId],
  )

  const targetLabel =
    typeof payload.resumeTargetLabel === 'string' && payload.resumeTargetLabel.trim()
      ? payload.resumeTargetLabel.trim()
      : baseSnapshot.activeCartVnd > 0
        ? `giỏ mua sắm (${formatVnd(baseSnapshot.activeCartVnd)})`
        : baseSnapshot.interestedWorkshopNames[0]
          ? `workshop "${baseSnapshot.interestedWorkshopNames[0]}"`
          : 'kế hoạch chi tiêu đang tạm hoãn'

  const targetRoute =
    baseSnapshot.activeCartVnd > 0
      ? '/mua-sam'
      : baseSnapshot.interestedWorkshopsVnd > 0
        ? '/workshop'
        : '/tai-chinh'

  const unlockedHint =
    clearedAmountVnd > 0 ? `Khoản ${formatVnd(clearedAmountVnd)} vừa vào ví. ` : ''
  const action = await createPreparedAction(db, {
    ownerId,
    signalId: signal.id,
    actionClass: 'repayment_unlock',
    tier: 'L1',
    riskLevel: 'low',
    title: 'Đủ ngân sách trở lại — tiếp tục?',
    summary: `${unlockedHint}Ngân sách khả dụng hiện dương ${formatVnd(baseSnapshot.freeToSpendVnd ?? 0)}, bạn có thể tiếp tục ${targetLabel}.`,
    whyNow: 'Khoản thu hộ vừa được đối soát xong, gỡ nút thắt dòng tiền trước đó.',
    sourceLabel: 'Mô phỏng',
    targetRoute,
    replaceExistingClass: true,
    forwardPayload: {
      domain: 'finance',
      signalType: signal.signalType,
      clearedAmountVnd,
      freeToSpendVnd: baseSnapshot.freeToSpendVnd,
      targetLabel,
    },
  })

  return { action, snapshot: baseSnapshot }
}

async function isAiMemoryEnabledForOwner(db: DbQueryable, ownerId: string): Promise<boolean> {
  if (!isUuid(ownerId)) return true
  const {
    rows: [table],
  } = await db.query<{ present: boolean }>(
    "SELECT to_regclass('public.app_accounts') IS NOT NULL AS present",
  )
  if (!table?.present) return true
  const {
    rows: [account],
  } = await db.query<{ ai_memory_enabled: boolean }>(
    'SELECT ai_memory_enabled FROM app_accounts WHERE id = $1::uuid',
    [ownerId],
  )
  return account ? account.ai_memory_enabled : true
}

export async function runMemoryCascade(
  db: DbQueryable,
  ownerId: string,
  signal: Pick<LifeSignal, 'id' | 'signalType' | 'payload'>,
): Promise<{ action: ActionLedgerItem | null; skipped: boolean }> {
  const allowed = await isAiMemoryEnabledForOwner(db, ownerId)
  if (!allowed) {
    return { action: null, skipped: true }
  }

  const payload = signal.payload ?? {}
  let preferenceValue =
    typeof payload.preferenceValue === 'string' && payload.preferenceValue.trim()
      ? payload.preferenceValue.trim()
      : null
  let matchedWorkshopName =
    typeof payload.matchedWorkshopName === 'string' && payload.matchedWorkshopName.trim()
      ? payload.matchedWorkshopName.trim()
      : null
  let matchedWorkshopPrice = readNumber(payload.matchedWorkshopPriceVnd)
  let watchId = typeof payload.watchId === 'string' ? payload.watchId : null

  if (isUuid(ownerId)) {
    if (!preferenceValue) {
      const {
        rows: [mem],
      } = await db.query<{ value: string }>(
        `SELECT value FROM agent_conversational_memories
         WHERE owner_id = $1::uuid AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT 1`,
        [ownerId],
      )
      if (mem?.value) preferenceValue = mem.value
    }
    if (!matchedWorkshopName) {
      const {
        rows: [watch],
      } = await db.query<{
        id: string
        event_name: string
        amount_vnd: string | null
      }>(
        `SELECT id, event_name, amount_vnd FROM workshop_watches
         WHERE recipient = $1::uuid AND state IN ('suggested', 'interested')
         ORDER BY updated_at DESC LIMIT 1`,
        [ownerId],
      )
      if (watch) {
        watchId = watch.id
        matchedWorkshopName = watch.event_name
        matchedWorkshopPrice = watch.amount_vnd ? Number(watch.amount_vnd) : null
      }
    }
  }

  const label = matchedWorkshopName ?? 'Workshop phù hợp với sở thích mới học'
  const prefLabel = preferenceValue ?? 'sở thích bạn vừa cập nhật'
  const priceSuffix = matchedWorkshopPrice !== null ? ` (${formatVnd(matchedWorkshopPrice)})` : ''

  const action = await createPreparedAction(db, {
    ownerId,
    signalId: signal.id,
    actionClass: 'memory_derived_match',
    tier: 'L1',
    riskLevel: 'low',
    title: `Khớp sở thích: ${label}`,
    summary: `Dựa trên bộ nhớ "${prefLabel}", PAPA tìm thấy ${label}${priceSuffix} phù hợp lịch trống và ngân sách của bạn.`,
    whyNow: `Suy diễn từ bộ nhớ hội thoại "${prefLabel}" (tự động xóa sạch nếu bạn tắt AI Memory).`,
    sourceLabel: 'Mô phỏng',
    targetRoute: '/workshop',
    replaceExistingClass: true,
    forwardPayload: {
      domain: 'memory',
      signalType: signal.signalType,
      preferenceValue: prefLabel,
      matchedWorkshopName: label,
      matchedWorkshopPriceVnd: matchedWorkshopPrice,
      watchId,
    },
    undoPayload: watchId ? { watchId, previousState: 'suggested' } : null,
  })

  return { action, skipped: false }
}

export async function purgeMemoryDerivedData(
  db: DbQueryable,
  ownerId: string,
): Promise<{
  deletedSignals: number
  deletedActions: number
  deletedAttentionLogs: number
  briefing: ProactiveBriefing
}> {
  const actionsRes = await db.query(
    `DELETE FROM proactive_action_ledger
     WHERE owner_id = $1
       AND (
         action_class IN ('memory_derived_match', 'memory_cascade')
         OR forward_payload->>'domain' = 'memory'
       )`,
    [ownerId],
  )
  const logsRes = await db.query(
    `DELETE FROM proactive_attention_log
     WHERE owner_id = $1 AND (domain = 'memory' OR signal_type LIKE 'memory.%')`,
    [ownerId],
  )
  const signalsRes = await db.query(
    `DELETE FROM life_signals
     WHERE owner_id = $1 AND (domain = 'memory' OR signal_type LIKE 'memory.%')`,
    [ownerId],
  )
  await db.query(
    `UPDATE autonomy_policies
     SET promotion_offered_at = NULL, consecutive_approved = 0, updated_at = now()
     WHERE owner_id = $1 AND action_class IN ('memory_derived_match', 'memory_cascade')`,
    [ownerId],
  )

  const briefing = await synthesizeBriefing(db, ownerId)
  await notifyOwnerEvent(db, ownerId, 'briefing', {
    ambientState: briefing.ambientState,
    summary: briefing.summary,
    payload: { memoryPurged: true },
  })

  return {
    deletedSignals: signalsRes.rowCount ?? 0,
    deletedActions: actionsRes.rowCount ?? 0,
    deletedAttentionLogs: logsRes.rowCount ?? 0,
    briefing,
  }
}

export async function processSignal(
  db: Pool | DbQueryable,
  signalId: string,
  ownerId: string,
): Promise<{ processed: boolean; briefing: ProactiveBriefing | null }> {
  const {
    rows: [row],
  } = await db.query<{
    id: string
    owner_id: string
    domain: string
    signal_type: string
    entity_id: string | null
    severity: string
    payload: Record<string, unknown>
    dedupe_key: string
    created_at: Date
    expires_at: Date | null
    consumed_at: Date | null
  }>(
    `SELECT id, owner_id, domain, signal_type, entity_id, severity, payload,
       dedupe_key, created_at, expires_at, consumed_at
     FROM life_signals
     WHERE id = $1::uuid AND owner_id = $2`,
    [signalId, ownerId],
  )

  if (!row) return { processed: false, briefing: null }
  const signal = mapSignalRow(row)

  const st = signal.signalType
  if (
    st === 'wallet.updated' ||
    st === 'wallet.shortfall_check' ||
    st === 'shopping.cart_updated' ||
    st === 'shopping.restocked' ||
    st === 'workshop.interested' ||
    st === 'workshop.profile_updated' ||
    st === 'workshop.watch_updated'
  ) {
    await runWalletShoppingWorkshopRipple(db, ownerId, signal)
  } else if (
    st === 'calendar.updated' ||
    st === 'calendar.event_updated' ||
    st === 'calendar.rain_risk' ||
    st === 'appointment.weather_alert' ||
    st === 'appointment.departure_check'
  ) {
    await runCalendarCommuteRainCascade(db, ownerId, signal)
  } else if (st === 'repayment.cleared' || st === 'wallet.repayment_received') {
    await runRepaymentLiquidityUnlock(db, ownerId, signal)
  } else if (st === 'memory.preference_updated' || st === 'memory.learned') {
    await runMemoryCascade(db, ownerId, signal)
  } else if (st === 'memory.disabled') {
    await purgeMemoryDerivedData(db, ownerId)
  }

  await db.query(
    'UPDATE life_signals SET consumed_at = now() WHERE id = $1::uuid AND owner_id = $2',
    [signalId, ownerId],
  )

  const briefing = await synthesizeBriefing(db, ownerId)
  await notifyOwnerEvent(db, ownerId, 'briefing', {
    ambientState: briefing.ambientState,
    summary: briefing.summary,
    payload: {
      signalId: signal.id,
      pendingDecisions: briefing.pulse.pendingDecisions,
    },
  })

  return { processed: true, briefing }
}
