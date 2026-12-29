import {
  AttentionDecisionSchema,
  DEFAULT_QUIET_HOURS,
  LifeDomainSchema,
  QuietHoursSchema,
  type AttentionDecision,
  type LifeDomain,
  type QuietHours,
  type SignalSeverity,
  type SilentLogEntry,
} from '../../../shared/proactive.ts'
import { isPool, isUuid, notifyOwnerEvent, type DbQueryable } from './signal-bus.ts'

export const DEFAULT_POLICY_SENTINEL = '__default__'
export const DEFAULT_DAILY_PUSH_CAP = 5

function parseHhmmMinutes(hhmm: string): number {
  const [hoursStr, minutesStr] = hhmm.split(':')
  const hours = Number(hoursStr)
  const minutes = Number(minutesStr)
  return hours * 60 + minutes
}

export function getZonedClockMinutes(now: Date, tz: string): number {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const parts = formatter.formatToParts(now)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0')
  return hour * 60 + minute
}

export function isWithinQuietHours(now: Date, quietHours: QuietHours): boolean {
  if (!quietHours.enabled) return false
  let currentMinutes: number
  try {
    currentMinutes = getZonedClockMinutes(now, quietHours.tz)
  } catch {
    currentMinutes = getZonedClockMinutes(now, DEFAULT_QUIET_HOURS.tz)
  }
  const startMinutes = parseHhmmMinutes(quietHours.start)
  const endMinutes = parseHhmmMinutes(quietHours.end)
  if (startMinutes === endMinutes) return false
  if (startMinutes > endMinutes) {
    // Overnight window, e.g. 22:00 -> 07:00
    return currentMinutes >= startMinutes || currentMinutes < endMinutes
  }
  // Same-day window, e.g. 13:00 -> 14:30
  return currentMinutes >= startMinutes && currentMinutes < endMinutes
}

export async function readOwnerAttentionConfig(
  db: DbQueryable,
  ownerId: string,
  actionClass?: string,
): Promise<{ quietHours: QuietHours; dailyPushCap: number }> {
  const keys = [actionClass, DEFAULT_POLICY_SENTINEL].filter((v): v is string => Boolean(v))
  const { rows } = await db.query<{
    action_class: string
    quiet_hours: unknown
    daily_push_cap: number
  }>(
    `SELECT action_class, quiet_hours, daily_push_cap
     FROM autonomy_policies
     WHERE owner_id = $1 AND (action_class = ANY($2::text[]) OR true)
     ORDER BY
       CASE
         WHEN action_class = $3 THEN 0
         WHEN action_class = $4 THEN 1
         ELSE 2
       END,
       updated_at DESC
     LIMIT 1`,
    [ownerId, keys, actionClass ?? '', DEFAULT_POLICY_SENTINEL],
  )
  const row = rows[0]
  if (!row) {
    return { quietHours: { ...DEFAULT_QUIET_HOURS }, dailyPushCap: DEFAULT_DAILY_PUSH_CAP }
  }
  const parsedQuiet = QuietHoursSchema.safeParse(row.quiet_hours)
  return {
    quietHours: parsedQuiet.success ? parsedQuiet.data : { ...DEFAULT_QUIET_HOURS },
    dailyPushCap:
      Number.isInteger(row.daily_push_cap) && row.daily_push_cap >= 0
        ? row.daily_push_cap
        : DEFAULT_DAILY_PUSH_CAP,
  }
}

async function findActiveMeeting(
  db: DbQueryable,
  ownerId: string,
  now: Date,
): Promise<{ title: string; startAt: string; endAt: string | null } | null> {
  if (!isUuid(ownerId)) return null
  const {
    rows: [table],
  } = await db.query<{ present: boolean }>(
    "SELECT to_regclass('public.appointment_cases') IS NOT NULL AS present",
  )
  if (!table?.present) return null

  const { rows } = await db.query<{ event: Record<string, unknown> }>(
    `SELECT event
     FROM appointment_cases
     WHERE recipient = $1::uuid
     ORDER BY updated_at DESC
     LIMIT 25`,
    [ownerId],
  )
  const nowMs = now.getTime()
  for (const row of rows) {
    const event = row.event ?? {}
    if (event.status === 'cancelled') continue
    const startRaw = typeof event.startAt === 'string' ? event.startAt : null
    if (!startRaw) continue
    const startMs = Date.parse(startRaw)
    if (!Number.isFinite(startMs)) continue
    const endRaw = typeof event.endAt === 'string' ? event.endAt : null
    const endMs =
      endRaw && Number.isFinite(Date.parse(endRaw)) ? Date.parse(endRaw) : startMs + 60 * 60_000
    if (nowMs >= startMs && nowMs <= endMs) {
      const title =
        typeof event.title === 'string' && event.title.trim()
          ? event.title.trim()
          : 'Cuộc hẹn hiện tại'
      return { title, startAt: startRaw, endAt: endRaw }
    }
  }
  return null
}

async function countRecentDismissals(
  db: DbQueryable,
  ownerId: string,
  signalType: string,
  actionClass?: string,
): Promise<number> {
  const {
    rows: [row],
  } = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM proactive_action_ledger l
     LEFT JOIN life_signals s ON s.id = l.signal_id
     WHERE l.owner_id = $1
       AND l.status = 'dismissed'
       AND l.created_at >= now() - interval '14 days'
       AND (
         s.signal_type = $2
         OR l.forward_payload->>'signalType' = $2
         OR ($3::text IS NOT NULL AND l.action_class = $3)
       )`,
    [ownerId, signalType, actionClass ?? null],
  )
  return row?.total ?? 0
}

async function countNotifiedToday(
  db: DbQueryable,
  ownerId: string,
  now: Date,
  tz: string,
): Promise<number> {
  const safeTz = tz || DEFAULT_QUIET_HOURS.tz
  try {
    const {
      rows: [row],
    } = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM proactive_attention_log
       WHERE owner_id = $1
         AND decision = 'notified'
         AND (created_at AT TIME ZONE $2)::date = ($3::timestamptz AT TIME ZONE $2)::date`,
      [ownerId, safeTz, now.toISOString()],
    )
    return row?.total ?? 0
  } catch {
    const {
      rows: [row],
    } = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM proactive_attention_log
       WHERE owner_id = $1
         AND decision = 'notified'
         AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = ($2::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`,
      [ownerId, now.toISOString()],
    )
    return row?.total ?? 0
  }
}

export type EvaluateAttentionInput = {
  signalId?: string | null
  signalType: string
  domain: LifeDomain
  severity: SignalSeverity
  title?: string | null
  actionClass?: string
  urgentBreakthrough?: boolean
  now?: Date
  skipNotify?: boolean
}

export type AttentionGateResult = {
  allowed: boolean
  decision: AttentionDecision
  reason: string
  logId: string
}

export async function recordAttentionDecision(
  db: DbQueryable,
  ownerId: string,
  input: {
    signalId?: string | null
    signalType: string
    domain: LifeDomain
    decision: AttentionDecision
    reason: string
    title?: string | null
    skipNotify?: boolean
  },
): Promise<{ id: string }> {
  const domain = LifeDomainSchema.parse(input.domain)
  const decision = AttentionDecisionSchema.parse(input.decision)
  const {
    rows: [inserted],
  } = await db.query<{ id: string }>(
    `INSERT INTO proactive_attention_log
       (owner_id, signal_id, signal_type, domain, decision, reason, title)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      ownerId,
      input.signalId ?? null,
      input.signalType,
      domain,
      decision,
      input.reason,
      input.title ?? null,
    ],
  )
  if (decision !== 'notified' && !input.skipNotify) {
    await notifyOwnerEvent(db, ownerId, 'silent', {
      domain,
      signalType: input.signalType,
      title: input.title ?? undefined,
      summary: input.reason,
      payload: { decision, logId: inserted.id },
    })
  }
  return inserted
}

export async function evaluateAttentionGate(
  db: DbQueryable,
  ownerId: string,
  input: EvaluateAttentionInput,
): Promise<AttentionGateResult> {
  const now = input.now ?? new Date()
  let decision: AttentionDecision = 'notified'
  let reason = 'Phù hợp ngân sách chú ý; gửi thông báo tức thời.'

  if (input.severity === 'urgent' && input.urgentBreakthrough === true) {
    decision = 'notified'
    reason = 'Cảnh báo khẩn cấp được phép vượt qua chế độ yên lặng.'
  } else {
    const config = await readOwnerAttentionConfig(db, ownerId, input.actionClass)
    if (config.quietHours.enabled && isWithinQuietHours(now, config.quietHours)) {
      decision = 'deferred_quiet_hours'
      reason = `Đang trong giờ yên lặng (${config.quietHours.start}–${config.quietHours.end} ${config.quietHours.tz}); đã gộp vào Bản tin.`
    } else {
      const activeMeeting = await findActiveMeeting(db, ownerId, now)
      if (activeMeeting) {
        decision = 'deferred_meeting'
        reason = `Đang có lịch "${activeMeeting.title}"; tạm hoãn thông báo không khẩn cấp.`
      } else {
        const dismissals = await countRecentDismissals(
          db,
          ownerId,
          input.signalType,
          input.actionClass,
        )
        if (dismissals >= 3) {
          decision = 'cooldown_briefing_only'
          reason = `Đã tự hạ về chỉ hiện trong Bản tin sau ${dismissals} lần bỏ qua trong 14 ngày qua.`
        } else {
          const notifiedToday = await countNotifiedToday(db, ownerId, now, config.quietHours.tz)
          if (notifiedToday >= config.dailyPushCap) {
            decision = 'capped_daily_budget'
            reason = `Đã đạt giới hạn ${config.dailyPushCap} thông báo chủ động hôm nay; gộp vào Bản tin.`
          }
        }
      }
    }
  }

  const inserted = await recordAttentionDecision(db, ownerId, {
    signalId: input.signalId ?? null,
    signalType: input.signalType,
    domain: input.domain,
    decision,
    reason,
    title: input.title ?? null,
    skipNotify: input.skipNotify,
  })

  return {
    allowed: decision === 'notified',
    decision,
    reason,
    logId: inserted.id,
  }
}

type AttentionLogRow = {
  id: string
  signal_id: string | null
  signal_type: string
  domain: string
  decision: string
  reason: string
  title: string | null
  created_at: Date
}

export async function listSilentLog(
  db: DbQueryable,
  ownerId: string,
  limit = 30,
): Promise<{
  entries: SilentLogEntry[]
  summary: { total: number; preventedToday: number; notifiedToday: number }
}> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)))
  const queryEntries = () =>
    db.query<AttentionLogRow>(
      `SELECT id, signal_id, signal_type, domain, decision, reason, title, created_at
       FROM proactive_attention_log
       WHERE owner_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2`,
      [ownerId, safeLimit],
    )
  const queryCounts = () =>
    db.query<{ total: number; prevented_today: number; notified_today: number }>(
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (
           WHERE decision <> 'notified'
             AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
         )::int AS prevented_today,
         count(*) FILTER (
           WHERE decision = 'notified'
             AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
         )::int AS notified_today
       FROM proactive_attention_log
       WHERE owner_id = $1`,
      [ownerId],
    )

  const [listResult, countsResult] = isPool(db)
    ? await Promise.all([queryEntries(), queryCounts()])
    : [await queryEntries(), await queryCounts()]

  const entries: SilentLogEntry[] = listResult.rows.map((row) => {
    const parsedDomain = LifeDomainSchema.safeParse(row.domain)
    const parsedDecision = AttentionDecisionSchema.safeParse(row.decision)
    return {
      id: row.id,
      signalId: row.signal_id,
      signalType: row.signal_type,
      domain: parsedDomain.success ? parsedDomain.data : 'system',
      decision: parsedDecision.success ? parsedDecision.data : 'silent',
      reason: row.reason,
      title: row.title,
      createdAt: row.created_at.toISOString(),
    }
  })

  const stats = countsResult.rows[0]
  return {
    entries,
    summary: {
      total: stats?.total ?? 0,
      preventedToday: stats?.prevented_today ?? 0,
      notifiedToday: stats?.notified_today ?? 0,
    },
  }
}
