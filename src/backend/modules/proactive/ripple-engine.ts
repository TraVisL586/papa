import type { Pool } from 'pg'
import type { ActionLedgerItem, LifeSignal, ProactiveBriefing } from '../../../shared/proactive.ts'
import { computeExpenseSummary } from '../expenses/service.ts'
import { evaluateAttentionGate } from './attention-gate.ts'
import { applyL2AutoAction, createPreparedAction, getPolicy } from './autonomy.ts'
import { synthesizeBriefing } from './briefing.ts'
import { dispatchOutboundAlerts } from './outbound-delivery.ts'
import { isPool, isUuid, mapSignalRow, notifyOwnerEvent, type DbQueryable } from './signal-bus.ts'

function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')}đ`
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null
}

function resolveSourceLabel(payload: Record<string, unknown>): string {
  const raw = typeof payload.sourceLabel === 'string' ? payload.sourceLabel.trim() : ''
  return raw || 'Thật'
}

async function findNextFreeCalendarWindow(
  db: DbQueryable,
  ownerId: string,
  dueAtIso: string,
): Promise<{ startAt: string; endAt: string; label: string } | null> {
  if (!isUuid(ownerId)) return null
  const dueMs = Date.parse(dueAtIso)
  if (!Number.isFinite(dueMs)) return null

  const {
    rows: [table],
  } = await db.query<{ present: boolean }>(
    "SELECT to_regclass('public.appointment_cases') IS NOT NULL AS present",
  )
  const busy: Array<{ start: number; end: number }> = []
  if (table?.present) {
    const { rows } = await db.query<{ event: Record<string, unknown> }>(
      'SELECT event FROM appointment_cases WHERE recipient = $1::uuid LIMIT 40',
      [ownerId],
    )
    for (const row of rows) {
      const ev = row.event ?? {}
      if (ev.status === 'cancelled') continue
      const s = typeof ev.startAt === 'string' ? Date.parse(ev.startAt) : NaN
      const e = typeof ev.endAt === 'string' ? Date.parse(ev.endAt) : NaN
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
        busy.push({ start: s, end: e })
      }
    }
  }
  busy.sort((a, b) => a.start - b.start)

  const now = Date.now()
  let cursor = Math.ceil((now + 30 * 60_000) / (30 * 60_000)) * 30 * 60_000
  const blockMs = 90 * 60_000
  while (cursor + blockMs <= dueMs - 15 * 60_000 && cursor - now < 72 * 3_600_000) {
    const end = cursor + blockMs
    const overlaps = busy.some((b) => cursor < b.end && end > b.start)
    if (!overlaps) {
      const fmt = new Intl.DateTimeFormat('vi-VN', {
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Ho_Chi_Minh',
      })
      return {
        startAt: new Date(cursor).toISOString(),
        endAt: new Date(end).toISOString(),
        label: `${fmt.format(new Date(cursor))} – ${new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(end))}`,
      }
    }
    cursor += 30 * 60_000
  }
  return null
}

export async function runStudyDeadlineRipple(
  db: DbQueryable,
  ownerId: string,
  signal: Pick<LifeSignal, 'id' | 'signalType' | 'payload'>,
): Promise<{ action: ActionLedgerItem | null; gateAllowed: boolean }> {
  const payload = signal.payload ?? {}
  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : 'Bài tập sắp đến hạn'
  const courseName = typeof payload.courseName === 'string' ? payload.courseName : 'Học tập'
  const dueAt =
    typeof payload.dueAt === 'string'
      ? payload.dueAt
      : new Date(Date.now() + 24 * 3_600_000).toISOString()
  const hoursLeft =
    readNumber(payload.hoursLeft) ??
    Math.max(1, Math.round((Date.parse(dueAt) - Date.now()) / 3_600_000))

  const freeSlot = await findNextFreeCalendarWindow(db, ownerId, dueAt)
  const severity = hoursLeft <= 6 ? 'urgent' : 'attention'

  const gate = await evaluateAttentionGate(db, ownerId, {
    signalId: signal.id,
    signalType: signal.signalType,
    domain: 'study',
    severity,
    actionClass: 'study_block_plan',
    title: `Deadline ${courseName}: ${title}`,
  })

  const slotHint = freeSlot
    ? ` Khung giờ trống gần nhất trên lịch: ${freeSlot.label}.`
    : ' Hãy mở tab Học tập để sắp xếp thời gian làm bài.'

  const action = await createPreparedAction(db, {
    ownerId,
    signalId: signal.id,
    actionClass: 'study_block_plan',
    tier: 'L1',
    riskLevel: hoursLeft <= 6 ? 'high' : 'medium',
    title: `[${courseName}] ${title} (còn ~${hoursLeft}h)`,
    summary: `Đồng bộ lịch học .ics phát hiện deadline "${title}" hạn ${new Date(dueAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}.${slotHint}`,
    whyNow: `Chỉ còn khoảng ${hoursLeft} giờ trước hạn nộp và đã đối chiếu lịch trống cá nhân.`,
    sourceLabel: resolveSourceLabel(payload),
    targetRoute: '/hoc-tap',
    replaceExistingClass: false,
    forwardPayload: {
      domain: 'study',
      signalType: signal.signalType,
      deadlineId: payload.deadlineId ?? null,
      courseName,
      title,
      dueAt,
      freeSlot,
    },
  })
  return { action, gateAllowed: gate.allowed }
}

export async function runExpenseBudgetRipple(
  db: DbQueryable,
  ownerId: string,
  signal: Pick<LifeSignal, 'id' | 'signalType' | 'payload'>,
): Promise<{ action: ActionLedgerItem | null; gateAllowed: boolean }> {
  const payload = signal.payload ?? {}
  if (signal.signalType === 'bill.due_soon') {
    const label = typeof payload.label === 'string' ? payload.label : 'Hóa đơn định kỳ'
    const amountVnd = readNumber(payload.amountVnd) ?? 0
    const dueDate = typeof payload.dueDate === 'string' ? payload.dueDate : ''
    const gate = await evaluateAttentionGate(db, ownerId, {
      signalId: signal.id,
      signalType: signal.signalType,
      domain: 'finance',
      severity: 'attention',
      actionClass: 'bill_reminder',
      title: `Sắp đến hạn: ${label}`,
    })
    const action = await createPreparedAction(db, {
      ownerId,
      signalId: signal.id,
      actionClass: 'bill_reminder',
      tier: 'L1',
      riskLevel: 'medium',
      title: `Sắp đến hạn: ${label} (${formatVnd(amountVnd)})`,
      summary: `Hóa đơn định kỳ "${label}" đến hạn ngày ${dueDate}. Mở mục Chi tiêu để xác nhận đã thanh toán khi hoàn tất.`,
      whyNow: 'Hóa đơn định kỳ nằm trong ngưỡng nhắc 72 giờ.',
      sourceLabel: resolveSourceLabel(payload),
      targetRoute: '/chi-tieu',
      forwardPayload: {
        domain: 'finance',
        signalType: signal.signalType,
        billId: payload.billId ?? null,
        label,
        amountVnd,
        dueDate,
      },
    })
    return { action, gateAllowed: gate.allowed }
  }

  const summary = await computeExpenseSummary(db, ownerId)
  const pct =
    readNumber(payload.utilizationPct) ??
    (summary.budgetUtilizationPct !== null ? Math.round(summary.budgetUtilizationPct) : null)
  const expenseVnd = readNumber(payload.expenseVnd) ?? summary.expenseVnd
  const budgetLimitVnd = readNumber(payload.budgetLimitVnd) ?? summary.budgetLimitVnd

  if (pct === null || pct < 80) {
    return { action: null, gateAllowed: false }
  }

  const severity = pct >= 100 ? 'urgent' : 'attention'
  const gate = await evaluateAttentionGate(db, ownerId, {
    signalId: signal.id,
    signalType: signal.signalType,
    domain: 'finance',
    severity,
    actionClass: 'expense_budget_guard',
    title: `Chi tiêu tháng đạt ${pct}% ngân sách`,
  })

  const action = await createPreparedAction(db, {
    ownerId,
    signalId: signal.id,
    actionClass: 'expense_budget_guard',
    tier: 'L1',
    riskLevel: pct >= 100 ? 'high' : 'medium',
    title: `Chi tiêu tháng ${summary.monthKey} đạt ${pct}% hạn mức`,
    summary: `Bạn đã chi ${formatVnd(expenseVnd)} trên hạn mức ${formatVnd(budgetLimitVnd ?? 0)}${summary.upcomingBillsTotalVnd > 0 ? `. Ngoài ra còn ${formatVnd(summary.upcomingBillsTotalVnd)} hóa đơn sắp đến hạn.` : '.'}`,
    whyNow: `Vượt ngưỡng cảnh báo ${pct >= 100 ? '100%' : '80%'} từ sổ chi tiêu thực tế.`,
    sourceLabel: resolveSourceLabel(payload),
    targetRoute: '/chi-tieu',
    replaceExistingClass: true,
    forwardPayload: {
      domain: 'finance',
      signalType: signal.signalType,
      monthKey: summary.monthKey,
      expenseVnd,
      budgetLimitVnd,
      utilizationPct: pct,
    },
  })
  return { action, gateAllowed: gate.allowed }
}

export async function runCalendarCommuteRainCascade(
  db: DbQueryable,
  ownerId: string,
  signal: Pick<LifeSignal, 'id' | 'signalType' | 'payload'>,
): Promise<{ actions: ActionLedgerItem[]; gateAllowed: boolean }> {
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
      }>(
        'SELECT plan, reminder_at FROM appointment_cases WHERE id = $1::uuid AND recipient = $2::uuid',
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
        sourceLabel: resolveSourceLabel(payload),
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
        sourceLabel: resolveSourceLabel(payload),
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
        : new Date(Date.now() + 2 * 3_600_000).toISOString()
    const l3Action = await createPreparedAction(db, {
      ownerId,
      signalId: signal.id,
      actionClass: 'calendar_external_write',
      tier: 'L3',
      riskLevel: 'high',
      title: `Cập nhật giờ hẹn trên Google Calendar (${eventTitle})`,
      summary: `Đề xuất dời lịch "${eventTitle}" và gửi cập nhật tới người tham dự. Hành động mức L3 luôn yêu cầu bạn xác nhận trực tiếp.`,
      whyNow: 'Thay đổi lịch ngoài hệ thống ảnh hưởng tới người tham dự (khóa cứng L3).',
      sourceLabel: resolveSourceLabel(payload),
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

  let gateAllowed = false
  if (actions.length > 0) {
    const gate = await evaluateAttentionGate(db, ownerId, {
      signalId: signal.id,
      signalType: signal.signalType,
      domain: 'personal',
      severity: rainLikely ? 'urgent' : 'attention',
      actionClass: actions[0].actionClass,
      title: actions[0].title,
    })
    gateAllowed = gate.allowed
  }
  return { actions, gateAllowed }
}

export async function runWatcherTriggeredRipple(
  db: DbQueryable,
  ownerId: string,
  signal: Pick<LifeSignal, 'id' | 'signalType' | 'payload'>,
): Promise<{ action: ActionLedgerItem | null; gateAllowed: boolean }> {
  const payload = signal.payload ?? {}
  const watcherName =
    typeof payload.watcherName === 'string' && payload.watcherName.trim()
      ? payload.watcherName.trim()
      : 'Proactive Watcher'
  const summary =
    typeof payload.summary === 'string' && payload.summary.trim()
      ? payload.summary.trim()
      : 'Watcher phát hiện thay đổi mới.'
  const sourceKind = typeof payload.sourceKind === 'string' ? payload.sourceKind : 'system'
  const targetRoute =
    sourceKind === 'study_ics'
      ? '/hoc-tap'
      : sourceKind === 'expenses'
        ? '/chi-tieu'
        : sourceKind === 'calendar'
          ? '/ca-nhan'
          : '/hoat-dong-nen'

  const gate = await evaluateAttentionGate(db, ownerId, {
    signalId: signal.id,
    signalType: signal.signalType,
    domain: sourceKind === 'study_ics' ? 'study' : sourceKind === 'expenses' ? 'finance' : 'system',
    severity: 'attention',
    actionClass: 'watcher_alert',
    title: watcherName,
  })

  const action = await createPreparedAction(db, {
    ownerId,
    signalId: signal.id,
    actionClass: 'watcher_alert',
    tier: 'L1',
    riskLevel: 'low',
    title: `Watcher: ${watcherName}`,
    summary,
    whyNow: 'Phát hiện thay đổi mới từ bộ theo dõi tự động của bạn.',
    sourceLabel: sourceKind === 'mcp_tool' ? 'MCP' : 'Thật',
    targetRoute,
    forwardPayload: {
      domain:
        sourceKind === 'study_ics' ? 'study' : sourceKind === 'expenses' ? 'finance' : 'system',
      watcherId: payload.watcherId ?? null,
      watcherName,
      sourceKind,
    },
  })
  return { action, gateAllowed: gate.allowed }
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
  if (!allowed) return { action: null, skipped: true }

  const payload = signal.payload ?? {}
  let preferenceValue =
    typeof payload.preferenceValue === 'string' && payload.preferenceValue.trim()
      ? payload.preferenceValue.trim()
      : null

  if (isUuid(ownerId) && !preferenceValue) {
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

  const prefLabel = preferenceValue ?? 'sở thích bạn vừa cập nhật'
  const action = await createPreparedAction(db, {
    ownerId,
    signalId: signal.id,
    actionClass: 'memory_derived_match',
    tier: 'L1',
    riskLevel: 'low',
    title: `Gợi ý cá nhân hóa từ bộ nhớ: ${prefLabel.slice(0, 60)}`,
    summary: `PAPA đã ghi nhận sở thích "${prefLabel}" để ưu tiên nhắc việc và sắp xếp lịch phù hợp hơn. Bạn có thể tắt AI Memory bất kỳ lúc nào để xóa sạch.`,
    whyNow: `Suy diễn từ bộ nhớ hội thoại "${prefLabel}".`,
    sourceLabel: resolveSourceLabel(payload),
    targetRoute: '/tai-khoan',
    replaceExistingClass: true,
    forwardPayload: {
      domain: 'memory',
      signalType: signal.signalType,
      preferenceValue: prefLabel,
    },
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
  const actionsRes = await db.query<{ id: string }>(
    `DELETE FROM proactive_action_ledger
     WHERE owner_id = $1
       AND (
         action_class IN ('memory_derived_match', 'memory_cascade')
         OR forward_payload->>'domain' = 'memory'
       )
     RETURNING id`,
    [ownerId],
  )
  const deletedActionIds = new Set(actionsRes.rows.map((r) => r.id))
  const logsRes = await db.query(
    `DELETE FROM proactive_attention_log
     WHERE owner_id = $1 AND (domain = 'memory' OR signal_type LIKE 'memory.%')`,
    [ownerId],
  )
  const signalsRes = await db.query<{ id: string }>(
    `DELETE FROM life_signals
     WHERE owner_id = $1 AND (domain = 'memory' OR signal_type LIKE 'memory.%')
     RETURNING id`,
    [ownerId],
  )
  const deletedSignalIds = new Set(signalsRes.rows.map((r) => r.id))

  // Strip memory-derived items & signal IDs from ALL historical proactive_briefings rows.
  const briefingRows = await db.query<{
    id: string
    items: unknown
    signal_ids: string[] | null
    pulse: Record<string, unknown> | null
    summary: string
  }>(
    `SELECT id, items, signal_ids, pulse, summary
     FROM proactive_briefings
     WHERE owner_id = $1`,
    [ownerId],
  )
  for (const row of briefingRows.rows) {
    const rawItems = Array.isArray(row.items) ? row.items : []
    const nextItems = rawItems.filter((entry) => {
      if (!entry || typeof entry !== 'object') return false
      const item = entry as Record<string, unknown>
      if (typeof item.id === 'string' && deletedActionIds.has(item.id)) return false
      if (
        item.actionClass === 'memory_derived_match' ||
        item.actionClass === 'memory_cascade' ||
        item.domain === 'memory'
      ) {
        return false
      }
      return true
    })
    const rawSignalIds = Array.isArray(row.signal_ids) ? row.signal_ids : []
    const nextSignalIds = rawSignalIds.filter((sid) => !deletedSignalIds.has(sid))
    const itemsRemoved = rawItems.length - nextItems.length
    const signalsRemoved = rawSignalIds.length - nextSignalIds.length
    if (itemsRemoved > 0 || signalsRemoved > 0) {
      const pendingCount = nextItems.filter((item) =>
        !item || typeof item !== 'object'
          ? false
          : (item as Record<string, unknown>).status === 'prepared' ||
            (item as Record<string, unknown>).status === undefined,
      ).length
      const nextPulse =
        row.pulse && typeof row.pulse === 'object'
          ? {
              ...row.pulse,
              pendingDecisions: pendingCount,
            }
          : row.pulse
      const nextSummary =
        itemsRemoved > 0
          ? nextItems.length === 0
            ? 'Không còn đề xuất nào đang chờ xử lý.'
            : `Có ${nextItems.length} đề xuất sẵn sàng.`
          : row.summary
      await db.query(
        `UPDATE proactive_briefings
         SET items = $3::jsonb,
             signal_ids = $4::uuid[],
             pulse = $5::jsonb,
             summary = $6
         WHERE id = $1::uuid AND owner_id = $2`,
        [
          row.id,
          ownerId,
          JSON.stringify(nextItems),
          nextSignalIds,
          JSON.stringify(nextPulse ?? {}),
          nextSummary,
        ],
      )
    }
  }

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
  const createdActions: ActionLedgerItem[] = []
  let gateAllowed = false
  if (st === 'study.deadline_upcoming') {
    const res = await runStudyDeadlineRipple(db, ownerId, signal)
    if (res.action) createdActions.push(res.action)
    gateAllowed = res.gateAllowed
  } else if (st === 'expense.budget_threshold' || st === 'bill.due_soon') {
    const res = await runExpenseBudgetRipple(db, ownerId, signal)
    if (res.action) createdActions.push(res.action)
    gateAllowed = res.gateAllowed
  } else if (
    st === 'calendar.updated' ||
    st === 'calendar.event_updated' ||
    st === 'calendar.rain_risk' ||
    st === 'appointment.weather_alert' ||
    st === 'appointment.departure_check'
  ) {
    const res = await runCalendarCommuteRainCascade(db, ownerId, signal)
    createdActions.push(...res.actions)
    gateAllowed = res.gateAllowed
  } else if (st === 'watcher.triggered') {
    const res = await runWatcherTriggeredRipple(db, ownerId, signal)
    if (res.action) createdActions.push(res.action)
    gateAllowed = res.gateAllowed
  } else if (st === 'memory.preference_updated' || st === 'memory.learned') {
    const res = await runMemoryCascade(db, ownerId, signal)
    if (res.action) createdActions.push(res.action)
  } else if (st === 'memory.disabled') {
    await purgeMemoryDerivedData(db, ownerId)
  }

  await db.query(
    'UPDATE life_signals SET consumed_at = now() WHERE id = $1::uuid AND owner_id = $2',
    [signalId, ownerId],
  )

  const briefing = await synthesizeBriefing(db, ownerId)
  await notifyOwnerEvent(db, ownerId, 'briefing', {
    domain: signal.domain,
    signalType: signal.signalType,
    ambientState: briefing.ambientState,
    summary: briefing.summary,
    payload: { pendingDecisions: briefing.pulse.pendingDecisions },
  })

  if (isPool(db) && gateAllowed && createdActions.length > 0 && st !== 'memory.disabled') {
    const topAction = createdActions[0]
    await dispatchOutboundAlerts(db, ownerId, {
      title: topAction.title,
      summary: topAction.summary,
      severity: signal.severity,
      deepLink: topAction.targetRoute ?? '/',
    }).catch(() => {})
  }

  return { processed: true, briefing }
}
