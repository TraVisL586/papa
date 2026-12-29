import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { cancelRuns, recordRun, updateRun } from '../../platform/jobs/repository.js'
import {
  decideDelegatedAppointment,
  interpretAppointmentTurn,
} from '../agent/subagents/personal/appointment-turn.mjs'
import {
  calendarWriteIntent,
  clarifyAppointmentIntent,
  routeAgentChat,
} from '../agent/routing/scope.js'
import {
  buildPlan,
  callLeadMinutes,
  createLocationRateLimiter,
  destinationFromCalendar,
  isLocalLocationQuery,
  point,
  reverseLocation,
  sampleOrigin,
  searchLocations,
} from './travel.mjs'
import { dailyVoiceLimit, openVoiceSession, voiceConfigured } from './voice.mjs'
import { agentTrace } from '../agent/harness/trace.mjs'
import { appointmentWidgets } from './appointment-widgets.js'
import { fastDemoPolling } from '../../platform/demo-mode.ts'
import { hasCurrentPolicy } from '../../platform/auth/privacy.ts'

const refreshQueue = 'appointments-refresh'
const remindersQueue = 'appointments-reminders'
const reminderKind = 'appointment-reminder'
const planFreshnessMs = 10 * 60_000
const pathFor = (id) => `/ca-nhan/cuoc-hen/${id}`
const idSchema = z.string().uuid()
const versionSchema = z.number().int().positive()
const eligibleStatuses = new Set(['in-person', 'online', 'missing-location'])
const eligibleForVoice = (row) => eligibleStatuses.has(row.event?.status)
const isClosedAppointment = (row) =>
  !eligibleForVoice(row) || !(Date.parse(row.event?.startAt) > Date.now())
const planInput = z.object({
  version: versionSchema,
  origin: point,
  destination: point,
  rememberOrigin: z.boolean().optional(),
})
const decisionInput = z
  .object({
    version: versionSchema,
    action: z.enum(['self', 'ride', 'acknowledge', 'other', 'cancel']),
    detail: z.string().trim().max(500).optional(),
    via: z.enum(['card', 'voice']).default('card'),
    replace: z.literal(true).optional(),
    confirmationId: idSchema.optional(),
  })
  .refine(
    (input) =>
      (input.action !== 'other' || input.detail) &&
      (input.via === 'voice'
        ? ['acknowledge', 'ride'].includes(input.action) && Boolean(input.confirmationId)
        : !input.confirmationId),
  )
const chatInput = z.object({
  message: z.string().trim().min(1).max(600),
  focusedId: idSchema.optional(),
  previousTurn: z.object({ message: z.string().max(600), answer: z.string().max(600) }).optional(),
})
const plain = (text) =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
const ringMs = 30_000
const nonTravelUrgentLeadMs = 10 * 60_000
const departureAt = (row) => (row.plan?.kind === 'travel' ? Date.parse(row.plan.leaveAt) : NaN)
const hasDeparted = (row) => departureAt(row) <= Date.now()
const voiceLink = (id) =>
  id ? createHash('sha256').update(id).digest('base64url').slice(0, 20) : undefined
const callEnds = (row) => {
  if (!row.urgent_at) return NaN
  const ringLimit = new Date(row.urgent_at).getTime() + ringMs
  const dep = departureAt(row)
  const cutoff = Number.isFinite(dep) ? dep : Date.parse(row.event?.startAt)
  return Number.isFinite(cutoff) ? Math.min(ringLimit, cutoff) : ringLimit
}
const scheduleChangedSql = `(appointment_cases.event->>'startAt', appointment_cases.event->>'endAt',
  appointment_cases.event->>'location', appointment_cases.event->>'status') IS DISTINCT FROM
  (EXCLUDED.event->>'startAt', EXCLUDED.event->>'endAt', EXCLUDED.event->>'location', EXCLUDED.event->>'status')`
const scheduleChanged = (left, right) =>
  ['startAt', 'endAt', 'location', 'status'].some((key) => left[key] !== right[key])

function normalizeEvent(event) {
  if (!event?.practice) return event
  return {
    ...event,
    organizedHere: true,
    etag: typeof event.etag === 'string' && event.etag ? event.etag : 'practice-v1',
  }
}

function nextPracticeEtag(current) {
  const match = /^practice-v(\d+)$/.exec(current ?? '')
  return `practice-v${match ? Number(match[1]) + 1 : 2}`
}

function startOfVietnamDay(now) {
  const dayText = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
  return new Date(`${dayText}T00:00:00+07:00`)
}

function view(row, fallbackOrigin) {
  const event = normalizeEvent(row.event)
  const ringUntil = callEnds(row)
  const expires = departureAt(row)
  const current = {
    id: row.id,
    path: pathFor(row.id),
    version: row.version,
    event,
    origin:
      row.origin ??
      fallbackOrigin ??
      (row.source === 'sample' && !event.practice ? sampleOrigin : null),
    destination: row.destination ?? destinationFromCalendar(event.location ?? ''),
    plan: row.plan,
    decision:
      row.decision &&
      Object.fromEntries(Object.entries(row.decision).filter(([key]) => key !== 'confirmationId')),
    remindEnabled: row.remind_enabled,
    remindedAt: row.reminded_at,
    urgentAt: row.urgent_at,
    noticeTitle: row.notice_title ?? null,
    noticeBody: row.notice_body ?? null,
    callStatus: row.call_status,
    callStatusAt: row.call_status_at,
    departureNoticeAt: row.departure_notice_at,
    ringUntil: Number.isFinite(ringUntil) ? new Date(ringUntil).toISOString() : null,
    choiceExpiresAt: Number.isFinite(expires) ? new Date(expires).toISOString() : null,
    voiceAvailable: eligibleStatuses.has(event.status) && voiceConfigured(),
  }
  const widgets = appointmentWidgets(current)
  return widgets.length ? { ...current, widgets } : current
}

export function registerAppointmentCases(
  app,
  guest,
  services,
  refreshGoogle,
  watchEnabled = false,
  policyVersion = null,
) {
  if (!services)
    return {
      available: () => false,
      syncEvents: async (_recipient, _source, events) => events,
      purgeGoogle: async () => {},
      prepareSample: async () => false,
      listPracticeEvents: async () => [],
      createPracticeEvent: async () => undefined,
      updatePracticeEvent: async () => ({ ok: false, status: 503, code: 'practice-unavailable' }),
      cancelPracticeEvent: async () => ({ ok: false, status: 503, code: 'practice-unavailable' }),
    }
  const { pool, boss, registerCaseType, publishNotice, onCalendarChanged } = services
  let ready = false

  async function owned(client, recipient, id, lock = false) {
    const {
      rows: [row],
    } = await client.query(
      `SELECT * FROM appointment_cases
      WHERE recipient = $1 AND id = $2 ${lock ? 'FOR UPDATE' : ''}`,
      [recipient, id],
    )
    return row
  }

  async function preference(recipient) {
    const {
      rows: [row],
    } = await pool.query('SELECT origin FROM appointment_preferences WHERE recipient = $1', [
      recipient,
    ])
    return row?.origin
  }

  async function originSuggestion(recipient) {
    const {
      rows: [recent],
    } = await pool.query(
      `SELECT origin FROM (
      SELECT origin FROM appointment_cases WHERE recipient = $1 AND source = 'google' AND origin IS NOT NULL
        AND decision->>'action' IN ('ride', 'self') AND decision->>'by' IS DISTINCT FROM 'agent'
        AND updated_at > now() - interval '30 days'
        AND NOT EXISTS (SELECT 1 FROM appointment_preferences WHERE recipient = $1 AND NOT origin_suggestions_enabled)
        ORDER BY updated_at DESC LIMIT 10
      ) recent GROUP BY origin HAVING count(*) >= 2 ORDER BY count(*) DESC, origin::text LIMIT 1`,
      [recipient],
    )
    return recent?.origin ?? null
  }

  const reminderRun = (row) => ({
    ownerId: row.recipient,
    kind: reminderKind,
    resourceId: row.id,
    key: `${row.id}:${row.version}:${row.reminder_at?.toISOString()}`,
  })

  async function scheduleReminder(client, row) {
    if (!row.reminder_at) return
    await recordRun(client, { ...reminderRun(row), scheduledAt: row.reminder_at })
    await scheduleCheck(
      client,
      row.reminder_at,
      `rem:${row.id}:${row.version}:${Math.floor(row.reminder_at.getTime() / 1000)}`,
    )
  }

  async function syncEvents(recipient, source, events, now = new Date(), auth) {
    if (!ready) return events
    const refs = events.map((event) => ({
      id: randomUUID(),
      ref: source === 'sample' ? `${event.id}:${event.startAt}` : event.id,
      event,
    }))
    const snapshot = await transaction(pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 11))', [recipient])
      let previous
      if (source === 'google') {
        const {
          rows: [connection],
        } = await client.query(
          `SELECT snapshot_attempt_at FROM appointment_calendar_connections
          WHERE recipient = $1 AND refresh_token_ciphertext = $2
            AND (snapshot_attempt_at IS NULL OR snapshot_attempt_at < $3) FOR UPDATE`,
          [recipient, auth.storedToken, now],
        )
        if (!connection) return null
        if (connection.snapshot_attempt_at) {
          const { rows } = await client.query(
            `SELECT event_ref, event FROM appointment_cases
            WHERE recipient = $1 AND source = 'google' AND (event_ref = ANY($2::text[])
              OR (event->>'startAt')::timestamptz BETWEEN $3 AND $4)`,
            [recipient, refs.map((row) => row.ref), now, new Date(now.getTime() + 2 * 3_600_000)],
          )
          previous = new Map(rows.map((row) => [row.event_ref, row.event]))
        }
        await client.query(
          `UPDATE appointment_calendar_connections SET refresh_token_ciphertext = $2,
          synced_at = $3, snapshot_attempt_at = $3 WHERE recipient = $1`,
          [recipient, auth.nextToken, now],
        )
      }
      await client.query(
        `INSERT INTO appointment_cases (id, recipient, source, event_ref, event)
        SELECT id, $1, $2, ref, event FROM jsonb_to_recordset($3::jsonb) AS data(id uuid, ref text, event jsonb)
        ON CONFLICT (recipient, source, event_ref) DO UPDATE SET event = EXCLUDED.event,
          destination = CASE WHEN appointment_cases.event->>'location' = EXCLUDED.event->>'location' THEN appointment_cases.destination END,
          version = appointment_cases.version + 1,
          plan = CASE WHEN NOT (${scheduleChangedSql}) THEN appointment_cases.plan END,
          decision = CASE WHEN NOT (${scheduleChangedSql}) THEN appointment_cases.decision END,
          reminder_at = CASE WHEN NOT (${scheduleChangedSql}) THEN appointment_cases.reminder_at END,
          reminded_at = CASE WHEN NOT (${scheduleChangedSql}) THEN appointment_cases.reminded_at END,
          urgent_at = CASE WHEN NOT (${scheduleChangedSql}) THEN appointment_cases.urgent_at END,
          updated_at = now(),
          call_status = CASE WHEN NOT (${scheduleChangedSql}) THEN appointment_cases.call_status END,
          call_status_at = CASE WHEN NOT (${scheduleChangedSql}) THEN appointment_cases.call_status_at END,
          departure_notice_at = CASE WHEN NOT (${scheduleChangedSql}) THEN appointment_cases.departure_notice_at END
        WHERE (appointment_cases.event - 'updatedAt') IS DISTINCT FROM (EXCLUDED.event - 'updatedAt')`,
        [recipient, source, JSON.stringify(refs)],
      )

      let cancelled = []
      if (source === 'google') {
        const result = await client.query(
          `UPDATE appointment_cases SET event = jsonb_set(jsonb_set(event, '{status}', '"cancelled"'), '{preparation}', 'null'),
          version = version + 1, plan = NULL, decision = NULL, reminder_at = NULL, reminded_at = NULL, urgent_at = NULL, updated_at = now(),
          call_status = NULL, call_status_at = NULL, departure_notice_at = NULL
          WHERE recipient = $1 AND source = 'google' AND event->>'status' <> 'cancelled'
            AND (event->>'startAt')::timestamptz >= $2 AND (event->>'startAt')::timestamptz < $3
            AND NOT (event_ref = ANY($4::text[])) RETURNING id, event_ref, event, version, remind_enabled`,
          [recipient, now, new Date(now.getTime() + 7 * 86_400_000), refs.map((row) => row.ref)],
        )
        cancelled = result.rows
      }
      const current = await client.query(
        `SELECT id, event_ref, event, version, remind_enabled FROM appointment_cases
        WHERE recipient = $1 AND source = $2 AND event_ref = ANY($3::text[])`,
        [recipient, source, refs.map((row) => row.ref)],
      )
      if (previous)
        for (const row of [...current.rows, ...cancelled]) {
          const event = row.event
          const prior = previous.get(row.event_ref)
          const until = Date.parse(event.startAt) - now.getTime()
          const changed = prior && scheduleChanged(prior, event)
          if (changed || (event.status === 'cancelled' && cancelled.includes(row))) {
            await client.query(
              `DELETE FROM actionable_inbox WHERE recipient = $1 AND case_kind = 'appointment'
            AND case_id = $2`,
              [recipient, row.id],
            )
            await cancelRuns(
              client,
              recipient,
              reminderKind,
              row.id,
              event.status === 'cancelled' ? 'appointment-cancelled' : 'appointment-changed',
            )
          }
          if (!row.remind_enabled || !(until > 0)) continue
          if (!['in-person', 'online', 'missing-location'].includes(event.status)) continue
          if (!(changed ? until <= 2 * 3_600_000 : !prior && until <= 30 * 60_000)) continue
          await publishNotice(client, {
            sessionId: recipient,
            caseKind: 'appointment',
            caseId: row.id,
            path: pathFor(row.id),
            title: changed ? 'Cuộc hẹn sắp tới vừa thay đổi' : 'Có cuộc hẹn mới sắp bắt đầu',
            body: changed
              ? 'Thời gian, hình thức hoặc địa điểm đã đổi. Mở lịch để xem thông tin mới nhất.'
              : 'Mở lịch để xem giờ và chuẩn bị cho cuộc hẹn.',
            dedupeKey: `appointment:${row.id}:${row.version}:calendar-update`,
          })
        }
      return current
    })
    if (!snapshot) return null
    try {
      await onCalendarChanged?.(recipient)
    } catch {}
    const ids = new Map(snapshot.rows.map((row) => [row.event_ref, row]))
    return refs.flatMap(({ event, ref }) => {
      const row = ids.get(ref)
      return row ? [{ ...event, casePath: pathFor(row.id), caseVersion: row.version }] : []
    })
  }

  async function savePlan(row, origin, destination, plan, rememberOrigin = false) {
    const fallbackReminderAt =
      !plan?.reminderAt &&
      ['missing-points', 'route-unavailable'].includes(plan?.kind) &&
      Number.isFinite(Date.parse(row.event?.startAt))
        ? new Date(Date.parse(row.event.startAt) - nonTravelUrgentLeadMs).toISOString()
        : null
    const storedPlan = fallbackReminderAt ? { ...plan, reminderAt: fallbackReminderAt } : plan
    return transaction(pool, async (client) => {
      const {
        rows: [saved],
      } = await client.query(
        `UPDATE appointment_cases SET origin = $4, destination = $5, plan = $6,
        reminder_at = CASE WHEN remind_enabled THEN $7::timestamptz END, reminded_at = NULL, urgent_at = NULL, plan_checked_at = now(),
        decision = NULL, version = version + 1, updated_at = now(), call_status = NULL, call_status_at = NULL, departure_notice_at = NULL
        WHERE recipient = $1 AND id = $2 AND version = $3 RETURNING *`,
        [
          row.recipient,
          row.id,
          row.version,
          origin,
          destination,
          storedPlan,
          storedPlan?.reminderAt ?? null,
        ],
      )
      if (saved && rememberOrigin && origin)
        await client.query(
          `INSERT INTO appointment_preferences (recipient, origin)
        VALUES ($1, $2) ON CONFLICT (recipient) DO UPDATE SET origin = EXCLUDED.origin`,
          [row.recipient, origin],
        )
      if (saved) {
        await cancelRuns(client, row.recipient, reminderKind, row.id, 'appointment-plan-updated')
        await scheduleReminder(client, saved)
      }
      return saved
    })
  }

  async function readAppointmentPresentations(recipient, ids) {
    const { rows } = await pool.query(
      `SELECT id, event, source, decision FROM appointment_cases
      WHERE recipient = $1 AND id = ANY($2::uuid[])`,
      [recipient, ids],
    )
    return new Map(rows.map((row) => [row.id, presentAppointment(row)]))
  }

  function presentAppointment(row) {
    if (!row.decision || row.decision.by === 'agent') return { status: 'open' }
    const messages = {
      self: 'Bạn đã chọn Tự đi cho cuộc hẹn này.',
      ride: 'Bạn đã xác nhận đặt xe cho cuộc hẹn này.',
      acknowledge: 'Bạn đã xác nhận xem nhắc hẹn.',
      other: 'Bạn đã chọn phương án khác cho cuộc hẹn này.',
      cancel: 'Bạn đã hủy phương án di chuyển cho cuộc hẹn này.',
    }
    return {
      subject: row.event.title,
      message: messages[row.decision.action] ?? 'Bạn đã xử lý nhắc hẹn.',
      source: row.source === 'sample' ? 'simulated' : 'live',
      status: 'closed',
      actionLabel: 'Xem cuộc hẹn',
    }
  }

  registerCaseType('appointment', {
    path: pathFor,
    owns: async (client, recipient, id) => Boolean(await owned(client, recipient, id)),
    async present(recipient, id) {
      return (await readAppointmentPresentations(recipient, [id])).get(id)
    },
    async presentMany(recipient, ids) {
      const presentations = await readAppointmentPresentations(recipient, ids)
      return Object.fromEntries(
        [...presentations].filter(([, presentation]) => presentation.status === 'closed'),
      )
    },
  })

  async function scheduleCheck(client, date, singletonKey) {
    const startAfter = date instanceof Date && date.getTime() > Date.now() ? date : new Date()
    await boss.send(
      remindersQueue,
      {},
      {
        startAfter,
        ...(singletonKey ? { singletonKey } : {}),
        db: { executeSql: (sql, values) => client.query(sql, values) },
      },
    )
  }

  async function publishDeparture(client, row) {
    const sent = await publishNotice(client, {
      sessionId: row.recipient,
      caseKind: 'appointment',
      caseId: row.id,
      path: pathFor(row.id),
      title: 'Đã quá giờ nên xuất phát',
      body: 'Bạn có thể đến muộn. Mở chat để xem tuyến hoặc chọn phương án khác.',
      dedupeKey: `appointment:${row.id}:${row.version}:departure`,
    })
    const {
      rows: [updated],
    } = await client.query(
      'UPDATE appointment_cases SET departure_notice_at = now(), reminder_at = NULL WHERE id = $1 RETURNING *',
      [row.id],
    )
    const noticeId = sent.created ? sent.noticeId : null
    const completedReason = noticeId ? 'appointment-departure-notified' : 'notice-already-sent'
    const runUpdate = await client.query(
      `UPDATE app_background_runs
      SET state = 'completed', reason = $4, notice_id = COALESCE(notice_id, $5), updated_at = now()
      WHERE owner_id = $1 AND kind = $2 AND resource_id = $3 AND state IN ('queued', 'running')`,
      [row.recipient, reminderKind, row.id, completedReason, noticeId],
    )
    if (!runUpdate.rowCount) {
      const depRun = {
        ownerId: row.recipient,
        kind: reminderKind,
        resourceId: row.id,
        key: `${row.id}:${row.version}:departure`,
      }
      await recordRun(client, { ...depRun, scheduledAt: new Date() })
      await updateRun(client, depRun, {
        state: 'completed',
        noticeId: noticeId ?? undefined,
        reason: completedReason,
      })
    }
    return updated
  }

  async function recordCall(client, row, status) {
    const {
      rows: [updated],
    } = await client.query(
      `UPDATE appointment_cases SET call_status = $2, call_status_at = now()
      WHERE id = $1 RETURNING *`,
      [row.id, status],
    )
    if (status !== 'answered' && !hasDeparted(row)) {
      const sent = await publishNotice(client, {
        sessionId: row.recipient,
        caseKind: 'appointment',
        caseId: row.id,
        path: pathFor(row.id),
        title: 'PAPA hỏi qua chat',
        body: 'Bạn muốn xử lý cuộc hẹn thế nào? Mở chat để trao đổi.',
        dedupeKey: `appointment:${row.id}:${row.version}:call-text`,
      })
      const callRun = {
        ownerId: row.recipient,
        kind: reminderKind,
        resourceId: row.id,
        key: `${row.id}:${row.version}:call-${status}`,
      }
      await recordRun(client, { ...callRun, scheduledAt: new Date() })
      await updateRun(client, callRun, {
        state: 'completed',
        noticeId: sent.created ? sent.noticeId : undefined,
        reason: sent.created ? 'appointment-call-fallback' : 'notice-already-sent',
      })
    }
    return updated
  }

  async function processCallTransitions() {
    const { rows } = await pool.query(`SELECT a.id, a.recipient FROM appointment_cases a
      WHERE decision IS NULL AND remind_enabled AND reminded_at IS NOT NULL
        AND (event->>'startAt')::timestamptz > now() AND event->>'status' <> 'cancelled'
        AND (a.source = 'sample' OR EXISTS (SELECT 1 FROM appointment_calendar_connections c
          WHERE c.recipient = a.recipient AND c.synced_at > now() - interval '3 minutes'))
        AND ((urgent_at IS NOT NULL AND urgent_at + interval '30 seconds' <= now() AND call_status IS NULL)
          OR (plan->>'kind' = 'travel' AND departure_notice_at IS NULL AND (plan->>'leaveAt')::timestamptz <= now())) LIMIT 50`)
    for (const entry of rows)
      await transaction(pool, async (client) => {
        let row = await owned(client, entry.recipient, entry.id, true)
        if (
          !row ||
          !row.remind_enabled ||
          !row.reminded_at ||
          row.decision ||
          row.event.status === 'cancelled' ||
          !(Date.parse(row.event.startAt) > Date.now())
        )
          return
        if (
          policyVersion &&
          row.source === 'google' &&
          !(await hasCurrentPolicy(client, row.recipient))
        )
          return
        if (row.urgent_at && !row.call_status && callEnds(row) <= Date.now())
          row = await recordCall(client, row, 'missed')
        if (!row.departure_notice_at && hasDeparted(row)) await publishDeparture(client, row)
      })
  }

  async function sendReminder(id, recipient, version, recommendation) {
    return transaction(pool, async (client) => {
      const row = await owned(client, recipient, id, true)
      if (
        !row ||
        row.version !== version ||
        !row.remind_enabled ||
        row.decision ||
        !row.reminder_at ||
        row.reminder_at > new Date() ||
        !(Date.parse(row.event.startAt) > Date.now())
      )
        return
      if (row.source === 'google') {
        if (policyVersion && !(await hasCurrentPolicy(client, recipient))) return
        const current = await client.query(
          `SELECT 1 FROM appointment_calendar_connections
          WHERE recipient = $1 AND synced_at > now() - interval '3 minutes'`,
          [recipient],
        )
        if (!current.rowCount) return
      }
      const run = reminderRun(row)
      await recordRun(client, { ...run, scheduledAt: row.reminder_at })
      const now = Date.now()
      const startAt = Date.parse(row.event.startAt)
      const isTravel = row.plan?.kind === 'travel'
      const leaveAt = departureAt(row)
      const minutes = isTravel ? Math.floor((leaveAt - now) / 60_000) : null
      const startMinutes = Math.floor((startAt - now) / 60_000)
      const {
        rows: [prefs],
      } = await client.query(
        'SELECT voice_enabled FROM appointment_preferences WHERE recipient = $1',
        [recipient],
      )
      const canInvite =
        voiceConfigured() &&
        prefs?.voice_enabled !== false &&
        eligibleForVoice(row) &&
        !row.urgent_at
      const callLead = callLeadMinutes(row.plan)
      const inCallWindow = isTravel
        ? !hasDeparted(row) && minutes !== null && minutes <= callLead
        : Number.isFinite(startAt) && startAt > now && startAt - now <= nonTravelUrgentLeadMs
      // A slot occupied on Calendar is a signal to send text first, even when this check runs late.
      const activeMeeting =
        canInvite && inCallWindow
          ? await client.query(
              `
        SELECT max((event->>'endAt')::timestamptz) AS ends_at FROM appointment_cases
        WHERE recipient = $1 AND source = $2 AND id <> $3 AND event->>'status' IN ('in-person', 'online', 'missing-location')
          AND (event->>'startAt')::timestamptz <= now() AND (event->>'endAt')::timestamptz > now()`,
              [recipient, row.source, id],
            )
          : null
      const busyUntil = activeMeeting?.rows[0]?.ends_at?.getTime()
      const urgent = Boolean(canInvite && inCallWindow && !busyUntil)
      const title = urgent
        ? 'Cuộc gọi từ PAPA'
        : (minutes !== null && minutes <= 10) || (inCallWindow && busyUntil)
          ? 'Cuộc hẹn cần bạn quyết định'
          : 'Sắp đến cuộc hẹn'
      const canStillRide =
        isTravel &&
        minutes !== null &&
        Number.isFinite(row.plan.ride?.pickupMinutes) &&
        minutes >= row.plan.ride.pickupMinutes
      const modelSuggestion =
        recommendation?.basis === 'model' &&
        recommendation.nextStep &&
        (canStillRide || !/\b(diem don|taxi|grab|xe)\b/.test(plain(recommendation.nextStep))) &&
        !/https?:|www\.|đã\s+(đặt|gửi|hủy|sửa|lưu)/iu.test(recommendation.nextStep)
          ? recommendation.nextStep
          : null
      const proposed =
        recommendation?.action === 'ride'
          ? canStillRide
            ? 'Bạn có thể xem phương án đặt xe.'
            : null
          : (modelSuggestion ??
            (recommendation?.action === 'self' ? 'Bạn có thể xem tuyến và chọn tự đi.' : null))
      const shortTitle = String(row.event.title ?? 'Cuộc hẹn').slice(0, 120)
      const shortLocation = row.event.location ? String(row.event.location).slice(0, 140) : ''
      const body =
        row.plan?.kind === 'online' || (!row.plan && row.event.status === 'online')
          ? 'Mở cuộc hẹn để xem ghi chú hoặc vào phòng họp.'
          : minutes === null
            ? `“${shortTitle}” sắp bắt đầu${startMinutes >= 0 && startMinutes <= 10 ? ` (còn khoảng ${Math.max(1, startMinutes)} phút)` : ''}. ${proposed ?? (shortLocation ? `Tại ${shortLocation}. Mở cuộc hẹn để xem chi tiết.` : 'Mở cuộc hẹn để xem giờ và bổ sung địa điểm nếu cần.')}`
            : minutes < 0
              ? 'Theo thời gian di chuyển ước tính, bạn có thể đến trễ. Xem lại phương án.'
              : `Còn khoảng ${minutes} phút trước giờ nên xuất phát. ${proposed ?? 'Xem tuyến và chọn cách đi.'}`
      const deadlineAt = isTravel ? leaveAt : startAt
      const callWindowStart = isTravel
        ? leaveAt - callLead * 60_000
        : startAt - nonTravelUrgentLeadMs
      const nextCallCheck =
        canInvite && !urgent && Number.isFinite(deadlineAt)
          ? Math.max(callWindowStart, busyUntil ?? 0)
          : NaN
      const ringExpiry = Number.isFinite(deadlineAt)
        ? Math.min(now + ringMs, deadlineAt)
        : now + ringMs
      const sent = await publishNotice(client, {
        sessionId: recipient,
        caseKind: 'appointment',
        caseId: id,
        title,
        body: body.slice(0, 580),
        path: pathFor(id),
        dedupeKey: `appointment:${id}:${version}:${urgent ? 'voice' : 'reminder'}`,
        expiresAt: urgent ? new Date(ringExpiry).toISOString() : row.event.startAt,
      })
      const {
        rows: [notified],
      } = await client.query(
        `UPDATE appointment_cases SET reminder_at = $2, reminded_at = COALESCE(reminded_at, now()),
        urgent_at = COALESCE($3::timestamptz, urgent_at) WHERE id = $1 RETURNING *`,
        [
          id,
          nextCallCheck > now && nextCallCheck < deadlineAt ? new Date(nextCallCheck) : null,
          urgent ? new Date(now) : null,
        ],
      )
      await updateRun(client, run, {
        state: 'completed',
        noticeId: sent.created ? sent.noticeId : undefined,
        reason: sent.created ? undefined : 'notice-already-sent',
      })
      await scheduleReminder(client, notified)
      if (urgent)
        await scheduleCheck(client, new Date(callEnds(notified) + 100), `call:${id}:${version}`)
      if (Number.isFinite(leaveAt)) {
        if (hasDeparted(row) && !row.departure_notice_at) await publishDeparture(client, notified)
        else if (!hasDeparted(row))
          await scheduleCheck(client, new Date(leaveAt + 100), `dep:${id}:${version}`)
      }
    })
  }

  async function refreshReminderPlan(recipient, id, version) {
    const row = await owned(pool, recipient, id)
    if (
      !row ||
      row.version !== version ||
      row.plan?.kind !== 'travel' ||
      row.decision ||
      !row.reminder_at ||
      Date.parse(row.event.startAt) <= Date.now()
    )
      return version
    if (
      Date.now() - (row.plan_checked_at?.valueOf() ?? Date.parse(row.plan.plannedAt)) <
      planFreshnessMs
    )
      return version
    const current = view(row)
    const plan = await buildPlan(row.event, current.origin, current.destination)
    const same = ['kind', 'leaveAt', 'etaMinutes', 'rainProbability'].every(
      (key) => row.plan[key] === plan?.[key],
    )
    if (same) {
      await pool.query(
        'UPDATE appointment_cases SET plan_checked_at = now() WHERE id = $1 AND recipient = $2 AND version = $3',
        [id, recipient, version],
      )
      return version
    }
    const updated = await savePlan(row, current.origin, current.destination, plan)
    return updated?.version ?? version
  }

  async function enqueueCalendarRefresh(recipient, { epoch, watchOnly, afterWatch } = {}, client) {
    const purpose = watchOnly ? 'ensure-watch' : afterWatch ? 'after-watch' : 'refresh'
    await boss.send(
      refreshQueue,
      { recipient, epoch, watchOnly },
      {
        singletonKey: `${purpose}:${recipient}:${epoch ?? ''}`,
        singletonSeconds: 5,
        singletonNextSlot: true,
        retryLimit: 3,
        retryDelay: 10,
        retryBackoff: true,
        ...(client && { db: { executeSql: (sql, values) => client.query(sql, values) } }),
      },
    )
  }

  async function refreshSchedules([job]) {
    const target = job?.data?.recipient
    if (target) {
      const refreshed = await refreshGoogle(target, {
        epoch: job.data.epoch,
        manageWatch: watchEnabled,
        watchOnly: job.data.watchOnly,
      })
      if (refreshed === undefined) return
      if (!refreshed) throw new Error('Calendar refresh unavailable')
      if (job.data.watchOnly) return
    } else {
      const { rows: connections } = await pool.query(
        `SELECT c.recipient FROM appointment_calendar_connections c
        WHERE (c.snapshot_attempt_at IS NULL OR c.snapshot_attempt_at <= now() - interval '5 minutes')
          AND (c.synced_at IS NULL OR c.synced_at <= now() - interval '5 minutes')
          AND ($2::text IS NULL OR (
            SELECT count(DISTINCT purpose)=2 FROM app_account_policy_events
            WHERE account_id=c.recipient AND version=$2 AND granted AND purpose IN ('terms','privacy')
          ))
          AND (c.synced_at IS NULL OR c.synced_at <= now() - interval '30 minutes' OR NOT EXISTS (
            SELECT 1 FROM appointment_calendar_watch_channels w
            WHERE $1::boolean AND w.recipient = c.recipient AND w.calendar_epoch = c.connected_at
              AND w.resource_id IS NOT NULL AND w.expires_at > now() + interval '2 hours'
          ))
        ORDER BY c.synced_at NULLS FIRST, c.snapshot_attempt_at NULLS FIRST LIMIT 20`,
        [watchEnabled, policyVersion],
      )
      for (let offset = 0; offset < connections.length; offset += 4) {
        await Promise.all(
          connections.slice(offset, offset + 4).map(async ({ recipient }) => {
            try {
              await refreshGoogle(recipient, { manageWatch: watchEnabled })
            } catch (error) {
              app.log.warn({ errorName: error.name }, 'Appointment calendar refresh unavailable')
            }
          }),
        )
      }
    }

    const now = new Date()
    // The Calendar normalizer and sample generator store starts as UTC ISO timestamps.
    const { rows: pending } = await pool.query(
      `SELECT a.*, p.origin AS preferred_origin FROM appointment_cases a
      LEFT JOIN appointment_preferences p ON p.recipient = a.recipient
      WHERE a.decision IS NULL AND a.event->>'status' IN ('online', 'in-person', 'missing-location')
        AND ($3::uuid IS NULL OR a.recipient = $3 AND a.source = 'google')
        AND ($4::text IS NULL OR a.source <> 'google' OR (
          SELECT count(DISTINCT purpose)=2 FROM app_account_policy_events
          WHERE account_id=a.recipient AND version=$4 AND granted AND purpose IN ('terms','privacy')
        ))
        AND (a.event->>'startAt') COLLATE "C" BETWEEN $1 AND $2
        AND (a.plan IS NULL OR (a.plan->>'kind' = 'route-unavailable' AND a.updated_at < now() - interval '5 minutes'))
      ORDER BY (a.event->>'startAt') COLLATE "C" LIMIT 25`,
      [
        now.toISOString(),
        new Date(now.getTime() + 2 * 86_400_000).toISOString(),
        target ?? null,
        policyVersion,
      ],
    )
    let prepared = false
    for (let offset = 0; offset < pending.length; offset += 4) {
      const plans = await Promise.all(
        pending.slice(offset, offset + 4).map(async (row) => {
          const current = view(row, row.preferred_origin)
          const plan = await buildPlan(row.event, current.origin, current.destination, {
            sample: row.source === 'sample' && !row.event.practice,
          })
          return plan && (await savePlan(row, current.origin, current.destination, plan))
        }),
      )
      if (plans.some(Boolean)) prepared = true
    }
    if (prepared) await boss.send(remindersQueue)
  }

  async function dispatchDueReminders() {
    await processCallTransitions()
    await pool.query(
      `UPDATE app_background_runs r SET
      state = CASE WHEN r.reason IN ('appointment-retry', 'calendar-unavailable') THEN 'failed' ELSE 'completed' END,
      reason = CASE WHEN r.reason IN ('appointment-retry', 'calendar-unavailable') THEN 'worker-failed' ELSE 'appointment-expired' END,
      updated_at = now()
      FROM appointment_cases c WHERE r.owner_id = c.recipient AND r.resource_id = c.id AND r.kind = $1
        AND r.state IN ('queued', 'running') AND (c.event->>'startAt')::timestamptz <= now()`,
      [reminderKind],
    )
    const { rows: due } =
      await pool.query(`SELECT id, recipient, version, source, event, plan FROM appointment_cases
      WHERE reminder_at <= now() AND remind_enabled AND decision IS NULL AND (event->>'startAt')::timestamptz > now()
      ORDER BY reminder_at LIMIT 50`)
    const byRecipient = new Map()
    for (const row of due) {
      if (row.source === 'sample') {
        const proposal =
          process.env.PAPA_AI === '1' && row.plan && (row.event.practice || row.event.reminderTrial)
            ? await decideDelegatedAppointment({
                row,
                cause: 'reminder',
                trace: agentTrace(app.log),
              })
            : undefined
        await sendReminder(row.id, row.recipient, row.version, proposal)
      } else {
        const group = byRecipient.get(row.recipient) ?? []
        group.push(row)
        byRecipient.set(row.recipient, group)
      }
    }
    const groups = [...byRecipient]
    for (let offset = 0; offset < groups.length; offset += 4) {
      await Promise.all(
        groups.slice(offset, offset + 4).map(async ([recipient, rows]) => {
          // Check Calendar on this delivery attempt, even if an earlier sync succeeded.
          const calendarReady = await refreshGoogle(recipient)
          for (const row of rows) {
            const current = await owned(pool, recipient, row.id)
            if (!current || current.version !== row.version || !current.reminder_at) continue
            const run = reminderRun(current)
            await recordRun(pool, { ...run, scheduledAt: current.reminder_at })
            if (!calendarReady) {
              await updateRun(pool, run, { state: 'queued', reason: 'calendar-unavailable' })
              await scheduleCheck(
                pool,
                new Date(Date.now() + 60_000),
                `retry:${row.id}:${row.version}`,
              )
              continue
            }
            await updateRun(pool, run, { state: 'running' })
            try {
              const version = await refreshReminderPlan(recipient, row.id, row.version)
              const fresh = await owned(pool, recipient, row.id)
              const minutesLeft = (departureAt(fresh ?? {}) - Date.now()) / 60_000
              const recommendation =
                process.env.PAPA_AI === '1' &&
                fresh?.version === version &&
                !fresh.decision &&
                fresh.reminder_at &&
                fresh.reminder_at <= new Date() &&
                minutesLeft >= 0 &&
                minutesLeft <= 10
                  ? await decideDelegatedAppointment({
                      row: fresh,
                      cause: 'reminder',
                      trace: agentTrace(app.log),
                    })
                  : undefined
              await sendReminder(row.id, recipient, version, recommendation)
            } catch (error) {
              await updateRun(pool, run, { state: 'queued', reason: 'appointment-retry' })
              throw error
            }
          }
        }),
      )
    }
  }

  app.addHook('onReady', async () => {
    const {
      rows: [schema],
    } = await pool.query("SELECT to_regclass('appointment_cases') IS NOT NULL AS available")
    if (!schema.available) return
    ready = true
    await boss.createQueue(refreshQueue)
    await boss.createQueue(remindersQueue)
    if (process.env.PAPA_WORKER === '0') return
    const pollingIntervalSeconds =
      process.env.NODE_ENV === 'production' ? (fastDemoPolling() ? 2 : 15) : 1
    await boss.work(refreshQueue, { pollingIntervalSeconds }, refreshSchedules)
    await boss.work(remindersQueue, { pollingIntervalSeconds }, dispatchDueReminders)
    await boss.schedule(refreshQueue, '*/5 * * * *')
    await boss.unschedule(remindersQueue).catch(() => {})
    await boss.send(remindersQueue)
  })

  app.get('/api/appointments/cases/:id', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = idSchema.safeParse(request.params.id)
    const row = ready && id.success && (await owned(pool, recipient, id.data))
    if (!row) return reply.code(404).send()
    const current = view(row, await preference(recipient))
    const suggestion =
      !current.origin && ['in-person', 'missing-location'].includes(current.event.status)
        ? await originSuggestion(recipient)
        : null
    return { ...current, originSuggestion: suggestion }
  })

  app.get('/api/appointments/attention', async (request, reply) => {
    const recipient = guest(request, reply)
    const trial = idSchema.optional().safeParse(request.query?.trialId)
    if (!trial.success) return reply.code(400).send({ error: 'invalid-reminder-trial' })
    if (!ready) return { items: [], nextCheckMs: 60_000 }
    const scope = trial.data
      ? "a.id = $2 AND a.event->>'reminderTrial' = 'true'"
      : "a.event->>'reminderTrial' IS DISTINCT FROM 'true'"
    const params = trial.data ? [recipient, trial.data] : [recipient]
    const [
      { rows },
      {
        rows: [next],
      },
    ] = await Promise.all([
      pool.query(
        `SELECT a.*, latest_notice.title AS notice_title, latest_notice.body AS notice_body,
          GREATEST(latest_notice.created_at, a.urgent_at, a.reminded_at, a.call_status_at, a.departure_notice_at, (a.decision->>'decidedAt')::timestamptz) AS notice_at FROM appointment_cases a
        LEFT JOIN LATERAL (
          SELECT title, body, created_at FROM actionable_inbox WHERE recipient = a.recipient AND case_kind = 'appointment' AND case_id = a.id
            AND (dedupe_key LIKE 'appointment:' || a.id::text || ':%:calendar-update' OR
                 dedupe_key = 'appointment:' || a.id::text || ':' || a.version::text || ':reminder' OR
                 dedupe_key = 'appointment:' || a.id::text || ':' || a.version::text || ':voice' OR
                 dedupe_key = 'appointment:' || a.id::text || ':' || a.version::text || ':departure')
            AND created_at > now() - interval '2 hours' ORDER BY created_at DESC LIMIT 1
        ) latest_notice ON true
        WHERE a.recipient = $1 AND ${scope} AND (event->>'startAt')::timestamptz > now() - interval '2 hours'
          AND (event->>'status' <> 'cancelled' OR latest_notice.title IS NOT NULL)
          AND (reminded_at IS NOT NULL OR latest_notice.title IS NOT NULL OR decision->>'by' = 'agent' OR departure_notice_at IS NOT NULL)
        ORDER BY (urgent_at IS NOT NULL AND remind_enabled AND call_status IS NULL AND decision IS NULL) DESC,
          (departure_notice_at IS NOT NULL AND decision IS NULL) DESC,
          notice_at DESC LIMIT 12`,
        params,
      ),
      pool.query(
        `SELECT min(reminder_at) AS next_reminder FROM appointment_cases a
        WHERE recipient = $1 AND ${scope} AND remind_enabled AND decision IS NULL AND (reminded_at IS NULL OR urgent_at IS NULL)
          AND event->>'status' <> 'cancelled' AND (event->>'startAt')::timestamptz > now()
          AND reminder_at IS NOT NULL`,
        params,
      ),
    ])
    const items = rows.map((row) => ({
      ...view(row),
      noticeTitle: row.notice_title,
      noticeBody: row.notice_body,
      noticeAt: row.notice_at,
    }))
    const now = Date.now()
    const hasFastState = items.some((item) => {
      if (item.decision || !item.remindEnabled || item.event.status === 'cancelled') return false
      if (item.urgentAt && !item.callStatus && item.ringUntil && Date.parse(item.ringUntil) > now)
        return true
      const leaveAt = item.plan?.leaveAt ? Date.parse(item.plan.leaveAt) : NaN
      if (Number.isFinite(leaveAt) && !item.departureNoticeAt && leaveAt - now <= 60_000)
        return true
      return false
    })
    let nextCheckMs = 60_000
    if (hasFastState) {
      nextCheckMs = 2_000
    } else {
      const nextReminderMs = next?.next_reminder ? Date.parse(next.next_reminder) - now : NaN
      if (Number.isFinite(nextReminderMs)) {
        if (nextReminderMs <= 30_000) nextCheckMs = 2_000
        else if (nextReminderMs <= 5 * 60_000)
          nextCheckMs = Math.max(2_000, Math.min(15_000, Math.ceil(nextReminderMs / 2)))
      } else if (
        items.some(
          (item) =>
            !item.decision &&
            item.remindEnabled &&
            item.event.status !== 'cancelled' &&
            item.event.startAt &&
            Date.parse(item.event.startAt) > now,
        )
      ) {
        nextCheckMs = 15_000
      }
    }
    return { items, nextCheckMs }
  })

  app.get('/api/appointments/origin', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!ready) return { available: false }
    const {
      rows: [settings],
    } = await pool.query(
      'SELECT origin, origin_suggestions_enabled FROM appointment_preferences WHERE recipient = $1',
      [recipient],
    )
    const origin = settings?.origin ?? null
    const suggestionsEnabled = settings?.origin_suggestions_enabled ?? true
    return {
      available: true,
      origin,
      suggestionsEnabled,
      suggestion: !origin && suggestionsEnabled ? await originSuggestion(recipient) : null,
    }
  })

  app.post('/api/appointments/origin', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!ready) return reply.code(503).send()
    const input = z.object({ origin: point.nullable() }).strict().safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    await pool.query(
      `INSERT INTO appointment_preferences (recipient, origin) VALUES ($1, $2)
      ON CONFLICT (recipient) DO UPDATE SET origin = EXCLUDED.origin`,
      [recipient, input.data.origin],
    )
    return { available: true, origin: input.data.origin }
  })

  app.post('/api/appointments/origin/suggestions', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!ready) return reply.code(503).send()
    const input = z.object({ enabled: z.boolean() }).strict().safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    await pool.query(
      `INSERT INTO appointment_preferences (recipient, origin_suggestions_enabled) VALUES ($1, $2)
      ON CONFLICT (recipient) DO UPDATE SET origin_suggestions_enabled = EXCLUDED.origin_suggestions_enabled`,
      [recipient, input.data.enabled],
    )
    return {
      suggestionsEnabled: input.data.enabled,
      suggestion: input.data.enabled ? await originSuggestion(recipient) : null,
    }
  })

  const takeLocationRateSlot = createLocationRateLimiter({ windowMs: 60_000, maxRequests: 30 })

  app.post('/api/appointments/locations', async (request, reply) => {
    const recipient = guest(request, reply)
    const query = z.string().trim().min(2).max(500).safeParse(request.body?.query)
    if (!query.success) return reply.code(400).send()
    if (!isLocalLocationQuery(query.data)) {
      const slot = takeLocationRateSlot(recipient)
      if (!slot.allowed) {
        reply.header('Retry-After', String(slot.retryAfter))
        return reply.code(429).send({ code: 'rate-limited' })
      }
    }
    const result = await searchLocations(query.data)
    return result.ok ? result.data : reply.code(result.status).send({ code: result.code })
  })

  app.post('/api/appointments/locations/reverse', async (request, reply) => {
    const recipient = guest(request, reply)
    const coords = z
      .object({
        latitude: z.number().finite().min(-90).max(90),
        longitude: z.number().finite().min(-180).max(180),
      })
      .strict()
      .safeParse(request.body)
    if (!coords.success) return reply.code(400).send()
    if (!isLocalLocationQuery('reverse')) {
      const slot = takeLocationRateSlot(recipient)
      if (!slot.allowed) {
        reply.header('Retry-After', String(slot.retryAfter))
        return reply.code(429).send({ code: 'rate-limited' })
      }
    }
    const result = await reverseLocation(coords.data.latitude, coords.data.longitude)
    return result.ok ? result.data : reply.code(result.status).send({ code: result.code })
  })

  app.get('/api/appointments/preferences', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!ready || !voiceConfigured()) return { voiceAvailable: false, voiceEnabled: false }
    const {
      rows: [row],
    } = await pool.query('SELECT voice_enabled FROM appointment_preferences WHERE recipient = $1', [
      recipient,
    ])
    return { voiceAvailable: true, voiceEnabled: row?.voice_enabled ?? true }
  })

  app.post('/api/appointments/preferences', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!ready || !voiceConfigured()) return reply.code(503).send()
    const enabled = z.boolean().safeParse(request.body?.voiceEnabled)
    if (!enabled.success) return reply.code(400).send()
    await pool.query(
      `INSERT INTO appointment_preferences (recipient, voice_enabled) VALUES ($1, $2)
      ON CONFLICT (recipient) DO UPDATE SET voice_enabled = EXCLUDED.voice_enabled`,
      [recipient, enabled.data],
    )
    return { voiceAvailable: true, voiceEnabled: enabled.data }
  })

  app.post('/api/appointments/cases/:id/voice', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = idSchema.safeParse(request.params.id)
    const trace = agentTrace(request.log)
    reply.header('X-Agent-Trace', trace.id)
    let row = ready && id.success && (await owned(pool, recipient, id.data))
    if (!row) return reply.code(404).send()
    if (!voiceConfigured()) return reply.code(503).send()
    if (
      row.version !== request.body?.version ||
      row.decision ||
      hasDeparted(row) ||
      isClosedAppointment(row)
    ) {
      return reply.code(409).send(view(row))
    }
    const invitation = request.body?.invitation === true
    if (invitation && (row.call_status || !row.remind_enabled || !(callEnds(row) > Date.now())))
      return reply.code(409).send(view(row))
    if (row.source === 'google') {
      if (!(await refreshGoogle(recipient))) return reply.code(409).send()
      row = await owned(pool, recipient, row.id)
      if (!row || row.version !== request.body?.version) return reply.code(409).send()
    }
    const allowed = await transaction(pool, async (client) => {
      const sessionUse = await client.query(
        `INSERT INTO appointment_preferences (recipient, last_voice_at) VALUES ($1, now())
        ON CONFLICT (recipient) DO UPDATE SET last_voice_at = now() WHERE appointment_preferences.last_voice_at IS NULL
          OR appointment_preferences.last_voice_at < now() - interval '15 seconds' RETURNING recipient`,
        [recipient],
      )
      if (!sessionUse.rowCount) return false
      const quota = await client.query(
        `INSERT INTO appointment_voice_quota (day, started) VALUES ((now() AT TIME ZONE 'UTC')::date, 1)
        ON CONFLICT (day) DO UPDATE SET started = appointment_voice_quota.started + 1 WHERE appointment_voice_quota.started < $1
        RETURNING started`,
        [dailyVoiceLimit()],
      )
      return Boolean(quota.rowCount)
    })
    if (!allowed) return reply.code(429).send()
    let session
    try {
      const { rows } = await pool.query(
        `SELECT response->'focusFields' AS fields FROM agent_chat_turns WHERE recipient = $1
        AND created_at > now() - interval '30 minutes' AND response->'calendarBasis' @> $2::jsonb
        AND jsonb_typeof(response->'focusFields') = 'array' ORDER BY created_at DESC LIMIT 2`,
        [recipient, JSON.stringify([{ id: row.id, version: row.version }])],
      )
      const topics = [...new Set(rows.flatMap((item) => item.fields))].filter((field) =>
        ['start', 'location', 'meeting', 'departure', 'travel', 'rain', 'notes', 'trip'].includes(
          field,
        ),
      )
      session = await openVoiceSession(row, trace, topics)
    } catch {
      return reply.code(503).send()
    }
    return transaction(pool, async (client) => {
      const current = await owned(client, recipient, row.id, true)
      if (
        !current ||
        current.version !== row.version ||
        current.decision ||
        hasDeparted(current) ||
        isClosedAppointment(current) ||
        (invitation &&
          (current.call_status || !current.remind_enabled || !(callEnds(current) > Date.now())))
      )
        return reply.code(409).send()
      const confirmationId = randomUUID()
      const dep = departureAt(current)
      const expiresAt = new Date(
        Math.min(
          Date.now() + 170_000,
          Number.isFinite(dep) ? dep : Infinity,
          Date.parse(current.event.startAt),
        ),
      )
      await client.query(
        `UPDATE appointment_cases SET voice_confirmation_id = $2, voice_confirmation_version = $3,
        voice_confirmation_expires_at = $4 WHERE id = $1`,
        [current.id, confirmationId, current.version, expiresAt],
      )
      trace.event('voice.granted', {
        source: current.source,
        version: current.version,
        invitation,
        voiceLink: voiceLink(confirmationId),
      })
      const updated = invitation ? await recordCall(client, current, 'answered') : current
      return { ...session, confirmationId, appointment: view(updated) }
    })
  })

  app.post('/api/appointments/cases/:id/call-response', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = idSchema.safeParse(request.params.id)
    if (!ready || !id.success) return reply.code(404).send()
    const input = z
      .object({ version: versionSchema, status: z.literal('declined') })
      .safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    return transaction(pool, async (client) => {
      const row = await owned(client, recipient, id.data, true)
      if (!row) return reply.code(404).send()
      if (row.call_status === 'declined' && row.version === input.data.version) return view(row)
      if (
        row.version !== input.data.version ||
        row.decision ||
        row.call_status ||
        !row.remind_enabled ||
        !(callEnds(row) > Date.now())
      )
        return reply.code(409).send(view(row))
      return view(await recordCall(client, row, input.data.status))
    })
  })

  app.post('/api/appointments/chat', async (request, reply) => {
    const recipient = guest(request, reply)
    const input = chatInput.safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    const route = routeAgentChat(
      input.data.message,
      Boolean(input.data.focusedId || input.data.previousTurn),
    )
    if (route.kind !== 'personal')
      return {
        answer:
          route.kind === 'unsupported'
            ? route.answer
            : 'Bạn có thể quay về Tổng quan và hỏi ở luồng tương ứng.',
        items: [],
        responseSource: 'fallback',
      }
    if (!ready) return { answer: 'Bạn có thể mở Cá nhân để xem lịch mẫu.', items: [] }
    const { message, previousTurn, focusedId } = input.data
    if (calendarWriteIntent(message))
      return {
        answer:
          'Bạn có thể mở Chat Home để chọn sự kiện và xác nhận thay đổi trên Google Calendar.',
        items: [],
        responseSource: 'fallback',
      }
    const clarification = clarifyAppointmentIntent(message)
    if (clarification) return { answer: clarification, items: [], responseSource: 'fallback' }
    const connection = await pool.query(
      'SELECT 1 FROM appointment_calendar_connections WHERE recipient = $1',
      [recipient],
    )
    if (connection.rowCount && !(await refreshGoogle(recipient))) {
      return {
        answer:
          'Mình chưa đọc được Google Calendar lúc này. Bạn có thể mở Cá nhân để kiểm tra kết nối.',
        items: [],
        responseSource: 'fallback',
      }
    }
    const available = (await readChatCases(recipient, focusedId)).slice(0, 5)
    const validFocus = available.some((row) => row.id === focusedId) ? focusedId : undefined
    if (!available.length)
      return {
        answer: 'Mình chưa có cuộc hẹn sắp tới để đối chiếu. Bạn có thể mở Cá nhân để tải lịch.',
        items: [],
      }
    const query = plain(message)
    const matches = available.filter((row) =>
      plain(`${row.event.title} ${row.event.location}`)
        .split(/[^a-z0-9]+/)
        .some(
          (word) =>
            word.length >= 4 &&
            !['cuoc', 'cuoi', 'online', 'truc', 'tiep', 'calendar'].includes(word) &&
            new RegExp(`\\b${word}\\b`).test(query),
        ),
    )
    if (process.env.PAPA_AI === '1') {
      try {
        const selected = await interpretAppointmentTurn({
          message,
          previousTurn,
          candidates: available,
          focusedId: validFocus,
          trace: agentTrace(request.log),
        })
        const basis = selected.selection !== null && available[selected.selection - 1]
        if (basis) {
          const current = await owned(pool, recipient, basis.id)
          if (!current || current.version !== basis.version)
            return {
              answer: 'Lịch vừa thay đổi. Bạn có thể mở Cá nhân để xem lại.',
              items: [],
              responseSource: 'fallback',
            }
        }
        return {
          answer: selected.answer,
          items: basis ? [view(basis)] : [],
          responseSource: 'model',
          presentation: basis ? selected.presentation : undefined,
        }
      } catch (error) {
        app.log.warn({ errorName: error.name }, 'Appointment model turn unavailable')
      }
    }
    const candidates = matches.length
      ? matches
      : validFocus
        ? available.filter((row) => row.id === validFocus)
        : available
    if (candidates.length === 1) {
      const row = candidates[0]
      return {
        answer:
          row.plan?.kind === 'travel'
            ? 'Mình đã có giờ đi và phương án cho cuộc hẹn này.'
            : row.event.status === 'online'
              ? 'Đây là cuộc họp online mình tìm thấy.'
              : 'Mình tìm thấy cuộc hẹn này. Xác nhận điểm đi để tính tuyến.',
        items: [view(row)],
        responseSource: 'fallback',
      }
    }
    return {
      answer: 'Mình tìm thấy vài cuộc hẹn có thể phù hợp. Bạn muốn xem cuộc hẹn nào?',
      items: candidates.map((row) => view(row)),
      responseSource: 'fallback',
    }
  })

  // The personal agent may prepare a route, but only a user decision may book a ride.
  async function prepareChatPlan(recipient, id, version) {
    if (!ready || !idSchema.safeParse(id).success) return null
    const row = await owned(pool, recipient, id)
    if (
      !row ||
      row.version !== version ||
      row.decision ||
      !['in-person', 'missing-location'].includes(row.event.status) ||
      Date.parse(row.event.startAt) <= Date.now()
    )
      return null
    const current = view(row, await preference(recipient))
    if (current.plan?.kind === 'travel' || !current.origin || !current.destination) return current
    const plan = await buildPlan(row.event, current.origin, current.destination, {
      sample: row.source === 'sample' && !row.event.practice,
    })
    const saved = await savePlan(row, current.origin, current.destination, plan)
    if (saved) return view(saved)
    const latest = await owned(pool, recipient, id)
    return latest && !scheduleChanged(latest.event, row.event) ? view(latest) : null
  }

  async function recommendChatPlan(recipient, id, version, trace, signal) {
    if (!ready || !idSchema.safeParse(id).success) return
    const row = await owned(pool, recipient, id)
    if (
      !row ||
      row.version !== version ||
      row.decision ||
      !['travel', 'online'].includes(row.plan?.kind) ||
      Date.parse(row.event.startAt) <= Date.now()
    )
      return
    return decideDelegatedAppointment({ row, cause: 'explicit', trace, signal })
  }

  app.post('/api/appointments/cases/:id/prepare', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = idSchema.safeParse(request.params.id)
    const version = versionSchema.safeParse(request.body?.version)
    if (!ready || !id.success) return reply.code(404).send()
    if (!version.success) return reply.code(400).send()
    const row = await owned(pool, recipient, id.data)
    if (!row) return reply.code(404).send()
    if (row.source === 'google' && !(await refreshGoogle(recipient))) return reply.code(409).send()
    const prepared = await prepareChatPlan(recipient, id.data, version.data)
    if (prepared) return prepared
    return reply.code(409).send()
  })

  async function isSampleCase(recipient, id) {
    if (!ready || !idSchema.safeParse(id).success) return false
    return (await owned(pool, recipient, id))?.source === 'sample'
  }

  async function readChatCases(recipient, focusedId, source = null) {
    if (!ready) return []
    const validFocusId = idSchema.safeParse(focusedId).success ? focusedId : null
    const { rows } = await pool.query(
      `SELECT a.* FROM appointment_cases a WHERE recipient = $1
      AND (event->>'startAt')::timestamptz > now() AND event->>'status' NOT IN ('cancelled', 'not-travel')
      AND (
        ($3::uuid IS NOT NULL AND a.id = $3)
        OR (CASE WHEN $2::text IS NOT NULL THEN source = $2 ELSE source = 'google' OR NOT EXISTS (SELECT 1 FROM appointment_calendar_connections c WHERE c.recipient = a.recipient) END)
      )
      ORDER BY (event->>'startAt')::timestamptz LIMIT 30`,
      [recipient, source, validFocusId],
    )
    const normalized = rows.map((row) => ({ ...row, event: normalizeEvent(row.event) }))
    const focused = validFocusId ? normalized.find((row) => row.id === validFocusId) : null
    return focused ? [focused, ...normalized.filter((row) => row.id !== focused.id)] : normalized
  }

  app.post('/api/appointments/cases/:id/plan', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = idSchema.safeParse(request.params.id)
    let row = ready && id.success && (await owned(pool, recipient, id.data))
    if (!row) return reply.code(404).send()
    const input = planInput.safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    if (row.source === 'google' && row.version === input.data.version) {
      if (!(await refreshGoogle(recipient))) return reply.code(409).send()
      row = await owned(pool, recipient, id.data)
      if (!row) return reply.code(409).send()
    }
    if (
      row.decision ||
      row.version !== input.data.version ||
      !['in-person', 'missing-location'].includes(row.event.status) ||
      Date.parse(row.event.startAt) <= Date.now()
    )
      return reply.code(409).send(view(row, await preference(recipient)))
    const { origin, destination, rememberOrigin } = input.data
    const plan = await buildPlan(row.event, origin, destination, {
      sample: row.source === 'sample' && !row.event.practice,
    })
    const saved = await savePlan(row, origin, destination, plan, rememberOrigin)
    if (!saved) return reply.code(409).send(view(await owned(pool, recipient, row.id)))
    return view(saved)
  })

  app.post('/api/appointments/cases/:id/delegate', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = idSchema.safeParse(request.params.id)
    if (!ready || !id.success) return reply.code(404).send()
    const input = z
      .object({
        version: versionSchema,
        cause: z.enum(['unclear', 'no-choice', 'silence', 'manual']),
      })
      .safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    const { version, cause } = input.data
    const row = await owned(pool, recipient, id.data)
    if (!row) return reply.code(404).send()
    if (
      row.decision ||
      row.version !== version ||
      !['travel', 'online'].includes(row.plan?.kind) ||
      row.event.status === 'cancelled' ||
      hasDeparted(row) ||
      Date.parse(row.event.startAt) <= Date.now()
    )
      return reply.code(409).send(view(row))
    if (cause === 'silence' || cause === 'unclear')
      return { version, recommendation: null, reason: 'confirmation-required' }
    if (row.source === 'google' && !(await refreshGoogle(recipient))) return reply.code(409).send()
    const advice = await decideDelegatedAppointment({ row, cause, trace: agentTrace(request.log) })
    const current = await owned(pool, recipient, row.id)
    if (!current) return reply.code(404).send()
    if (current.version !== version || hasDeparted(current))
      return reply.code(409).send(view(current))
    return { version, recommendation: advice, reason: 'confirmation-required' }
  })

  app.post('/api/appointments/cases/:id/decision', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = idSchema.safeParse(request.params.id)
    if (!ready || !id.success) return reply.code(404).send()
    const input = decisionInput.safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    const { version, action, detail = '', via, confirmationId } = input.data
    const trace = agentTrace(request.log)
    reply.header('X-Agent-Trace', trace.id)
    const sameDecision = (row) =>
      row.decision?.version === version &&
      row.decision.action === action &&
      row.decision.detail === detail &&
      (row.decision.via ?? 'card') === via &&
      row.decision.confirmationId === confirmationId
    const before = await owned(pool, recipient, id.data)
    if (!before) return reply.code(404).send()
    if (!sameDecision(before)) {
      if (
        before.version !== version ||
        (via === 'voice' && before.voice_confirmation_id !== confirmationId)
      )
        return reply.code(409).send(view(before))
      if (before.source === 'google' && !(await refreshGoogle(recipient)))
        return reply.code(409).send()
    }
    return transaction(pool, async (client) => {
      const row = await owned(client, recipient, id.data, true)
      if (!row) return reply.code(404).send()
      if (sameDecision(row)) {
        trace.event('appointment.decision.replay', {
          action,
          via,
          version,
          voiceLink: voiceLink(confirmationId),
        })
        return view(row)
      }
      if (
        via === 'voice' &&
        (row.voice_confirmation_id !== confirmationId ||
          row.voice_confirmation_version !== version ||
          !(Date.parse(row.voice_confirmation_expires_at) > Date.now()))
      ) {
        trace.event('appointment.decision.blocked', {
          action,
          via,
          reason: 'voice-confirmation',
          version,
        })
        return reply.code(409).send(view(row))
      }
      const canReplaceAfterDeparture =
        hasDeparted(row) && row.decision?.action === 'cancel' && action === 'other'
      const replacing = Boolean(
        input.data.replace &&
        via === 'card' &&
        row.decision &&
        (!hasDeparted(row) || canReplaceAfterDeparture),
      )
      if (
        (row.decision && row.decision.by !== 'agent' && !replacing) ||
        row.version !== version ||
        isClosedAppointment(row) ||
        (hasDeparted(row) && ['ride', 'self'].includes(action)) ||
        (action !== 'acknowledge' &&
          action !== 'cancel' &&
          action !== 'other' &&
          !row.plan?.choices?.includes(action))
      ) {
        return reply.code(409).send(view(row))
      }
      const decision = {
        action,
        detail,
        version,
        via,
        confirmationId,
        decidedAt: new Date().toISOString(),
        ...(action === 'ride' ? { rideStatus: 'confirmed-simulation' } : {}),
      }
      const {
        rows: [saved],
      } = await client.query(
        `UPDATE appointment_cases SET decision = $3, reminder_at = NULL,
        voice_confirmation_id = NULL, voice_confirmation_version = NULL, voice_confirmation_expires_at = NULL,
        version = version + 1, updated_at = now() WHERE recipient = $1 AND id = $2 RETURNING *`,
        [recipient, row.id, decision],
      )
      await cancelRuns(client, recipient, reminderKind, row.id, 'appointment-decision-saved')
      trace.event('appointment.decision.saved', {
        action,
        via,
        version,
        source: row.source,
        voiceLink: voiceLink(confirmationId),
      })
      return view(saved)
    })
  })

  app.post('/api/appointments/cases/:id/reminder', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = idSchema.safeParse(request.params.id)
    if (!ready || !id.success) return reply.code(404).send()
    const parsed = z
      .object({ version: versionSchema, enabled: z.boolean() })
      .safeParse(request.body)
    if (!parsed.success) return reply.code(400).send()
    const { enabled, version } = parsed.data
    const saved = await transaction(pool, async (client) => {
      const {
        rows: [updated],
      } = await client.query(
        `UPDATE appointment_cases SET remind_enabled = $4, version = version + 1,
        reminder_at = CASE WHEN $4 AND reminded_at IS NULL AND decision IS NULL THEN (plan->>'reminderAt')::timestamptz END
        WHERE recipient = $1 AND id = $2 AND version = $3 RETURNING *`,
        [recipient, id.data, version, enabled],
      )
      if (updated) {
        await cancelRuns(
          client,
          recipient,
          reminderKind,
          updated.id,
          'appointment-reminder-changed',
        )
        await scheduleReminder(client, updated)
      }
      return updated
    })
    if (saved) return view(saved)
    const row = await owned(pool, recipient, id.data)
    return row ? reply.code(409).send(view(row)) : reply.code(404).send()
  })

  async function purgeGoogle(recipient, client = pool) {
    if (!ready) return
    await client.query(
      `WITH removed AS (
      DELETE FROM appointment_cases WHERE recipient = $1 AND source = 'google' RETURNING id
    ), notices AS (
      DELETE FROM actionable_inbox WHERE recipient = $1 AND case_kind = 'appointment' AND case_id IN (SELECT id FROM removed)
    ) UPDATE app_background_runs SET state = 'cancelled', reason = 'calendar-disconnected', updated_at = now()
      WHERE owner_id = $1 AND kind = $2 AND state IN ('queued', 'running') AND resource_id IN (SELECT id FROM removed)`,
      [recipient, reminderKind],
    )
    const {
      rows: [schema],
    } = await client.query("SELECT to_regclass('agent_chat_turns') IS NOT NULL AS present")
    if (schema.present) {
      await client.query(
        "DELETE FROM agent_chat_turns WHERE recipient = $1 AND response ?| ARRAY['calendarEpoch','calendarBasis']",
        [recipient],
      )
      await client.query('DELETE FROM agent_conversation_summaries WHERE recipient=$1', [recipient])
    }
  }

  async function prepareSample(recipient, event, now, noticeAt, options = {}) {
    const [saved] = await syncEvents(recipient, 'sample', [event], now)
    if (!saved?.casePath) return false
    const caseId = saved.casePath.split('/').at(-1)
    const row = await owned(pool, recipient, caseId)
    let activeRow = row
    if (!row.plan) {
      const current = view(row)
      const builtPlan = await buildPlan(row.event, current.origin, current.destination, {
        sample: true,
      })
      const finalPlan =
        options.overdue && builtPlan
          ? {
              ...builtPlan,
              leaveAt: new Date(now.getTime() - 10 * 60_000).toISOString(),
              reminderAt: now.toISOString(),
            }
          : noticeAt && builtPlan
            ? { ...builtPlan, reminderAt: noticeAt }
            : builtPlan
      activeRow = (await savePlan(row, current.origin, current.destination, finalPlan)) ?? row
    }
    if (options.overdue && activeRow) {
      await transaction(pool, async (client) => {
        const current = await owned(client, recipient, activeRow.id, true)
        if (!current) return
        const {
          rows: [updated],
        } = await client.query(
          `UPDATE appointment_cases SET reminded_at = COALESCE(reminded_at, now()), reminder_at = NULL WHERE id = $1 RETURNING *`,
          [current.id],
        )
        await publishDeparture(client, updated)
      })
    }
    return saved.casePath
  }

  async function listPracticeEvents(recipient, now) {
    if (!ready) return []
    const from = startOfVietnamDay(now)
    const to = new Date(now.getTime() + 30 * 86_400_000)
    const { rows } = await pool.query(
      `SELECT id, event, version FROM appointment_cases
      WHERE recipient = $1 AND source = 'sample' AND event_ref LIKE 'practice:%'
        AND (event->>'startAt')::timestamptz >= $2 AND (event->>'startAt')::timestamptz < $3
      ORDER BY (event->>'startAt')::timestamptz LIMIT 100`,
      [recipient, from, to],
    )
    return rows.map((row) => ({
      ...normalizeEvent(row.event),
      casePath: pathFor(row.id),
      caseVersion: row.version,
    }))
  }

  async function createPracticeEvent(recipient, event) {
    if (!ready) return
    const normalized = normalizeEvent(event)
    // Store the event, its initial reminder and the queue job in the same transaction.
    const created = await transaction(pool, async (client) => {
      const ref = 'practice:' + normalized.id
      const reminderAt = new Date(
        Math.max(Date.now(), Date.parse(normalized.startAt) - 10 * 60_000),
      ).toISOString()
      const plan = {
        kind: normalized.status === 'online' ? 'online' : 'missing-points',
        reminderAt,
        choices: ['acknowledge', 'other'],
      }
      const {
        rows: [row],
      } = await client.query(
        `INSERT INTO appointment_cases
        (id, recipient, source, event_ref, event, plan, reminder_at)
        VALUES ($1, $2, 'sample', $3, $4, $5, CASE WHEN $6::timestamptz > now() THEN $7::timestamptz END)
        ON CONFLICT (recipient, source, event_ref) DO NOTHING RETURNING *`,
        [randomUUID(), recipient, ref, normalized, plan, normalized.startAt, reminderAt],
      )
      if (row) {
        await scheduleReminder(client, row)
        return { path: pathFor(row.id), caseId: row.id, etag: normalized.etag }
      }
      const {
        rows: [saved],
      } = await client.query(
        `SELECT id, event FROM appointment_cases
        WHERE recipient = $1 AND source = 'sample' AND event_ref = $2 AND event = $3::jsonb`,
        [recipient, ref, normalized],
      )
      return saved
        ? { path: pathFor(saved.id), caseId: saved.id, etag: normalizeEvent(saved.event).etag }
        : undefined
    })
    if (created?.caseId) {
      try {
        await onCalendarChanged?.(recipient)
      } catch {}
    }
    return created
  }

  async function updatePracticeEvent(
    recipient,
    { caseId, etag, title, location, startAt, endAt, online },
  ) {
    if (!ready) return { ok: false, status: 503, code: 'practice-unavailable' }
    const result = await transaction(pool, async (client) => {
      const row = await owned(client, recipient, caseId, true)
      if (!row || row.source !== 'sample' || !row.event?.practice) {
        return { ok: false, status: 404, code: 'appointment-unavailable' }
      }
      const currentEvent = normalizeEvent(row.event)
      if (currentEvent.status === 'cancelled' || currentEvent.etag !== etag) {
        return { ok: false, status: 409, code: 'event-changed' }
      }
      const keepOnline =
        online === undefined &&
        currentEvent.status === 'online' &&
        (!location || location === (currentEvent.location ?? '') || /^https?:/i.test(location))
      const nextStatus =
        online === true || keepOnline ? 'online' : location ? 'in-person' : 'missing-location'
      const nextEtag = nextPracticeEtag(currentEvent.etag)
      const nextEvent = {
        ...currentEvent,
        title,
        location,
        startAt,
        endAt,
        status: nextStatus,
        organizedHere: true,
        practice: true,
        etag: nextEtag,
        updatedAt: new Date().toISOString(),
      }
      const changedSchedule = scheduleChanged(currentEvent, nextEvent)
      const locationChanged = currentEvent.location !== nextEvent.location
      const reminderAt = new Date(
        Math.max(Date.now(), Date.parse(nextEvent.startAt) - 10 * 60_000),
      ).toISOString()
      const nextPlan = changedSchedule
        ? {
            kind: nextStatus === 'online' ? 'online' : 'missing-points',
            reminderAt,
            choices: ['acknowledge', 'other'],
          }
        : row.plan
      const nextReminderAt = changedSchedule
        ? row.remind_enabled && Date.parse(nextEvent.startAt) > Date.now()
          ? reminderAt
          : null
        : row.reminder_at
      const {
        rows: [updated],
      } = await client.query(
        `UPDATE appointment_cases SET
          event = $3,
          destination = CASE WHEN $4::boolean THEN NULL ELSE destination END,
          plan = $5,
          decision = CASE WHEN $6::boolean THEN NULL ELSE decision END,
          reminder_at = $7::timestamptz,
          reminded_at = CASE WHEN $6::boolean THEN NULL ELSE reminded_at END,
          urgent_at = CASE WHEN $6::boolean THEN NULL ELSE urgent_at END,
          call_status = CASE WHEN $6::boolean THEN NULL ELSE call_status END,
          call_status_at = CASE WHEN $6::boolean THEN NULL ELSE call_status_at END,
          departure_notice_at = CASE WHEN $6::boolean THEN NULL ELSE departure_notice_at END,
          version = version + 1,
          updated_at = now()
        WHERE recipient = $1 AND id = $2 RETURNING *`,
        [recipient, row.id, nextEvent, locationChanged, nextPlan, changedSchedule, nextReminderAt],
      )
      if (changedSchedule) {
        await client.query(
          `DELETE FROM actionable_inbox WHERE recipient = $1 AND case_kind = 'appointment' AND case_id = $2`,
          [recipient, row.id],
        )
        await cancelRuns(client, recipient, reminderKind, row.id, 'appointment-changed')
        await scheduleReminder(client, updated)
      }
      return {
        ok: true,
        data: {
          path: pathFor(updated.id),
          caseId: updated.id,
          etag: nextEtag,
          version: updated.version,
        },
      }
    })
    if (result?.ok) {
      try {
        await onCalendarChanged?.(recipient)
      } catch {}
    }
    return result
  }

  async function cancelPracticeEvent(recipient, { caseId, etag }) {
    if (!ready) return { ok: false, status: 503, code: 'practice-unavailable' }
    const result = await transaction(pool, async (client) => {
      const row = await owned(client, recipient, caseId, true)
      if (!row || row.source !== 'sample' || !row.event?.practice) {
        return { ok: false, status: 404, code: 'appointment-unavailable' }
      }
      const currentEvent = normalizeEvent(row.event)
      if (currentEvent.status === 'cancelled' || currentEvent.etag !== etag) {
        return { ok: false, status: 409, code: 'event-changed' }
      }
      const nextEtag = nextPracticeEtag(currentEvent.etag)
      const nextEvent = {
        ...currentEvent,
        status: 'cancelled',
        preparation: null,
        organizedHere: true,
        practice: true,
        etag: nextEtag,
        updatedAt: new Date().toISOString(),
      }
      const {
        rows: [updated],
      } = await client.query(
        `UPDATE appointment_cases SET
          event = $3,
          plan = NULL,
          decision = NULL,
          reminder_at = NULL,
          reminded_at = NULL,
          urgent_at = NULL,
          call_status = NULL,
          call_status_at = NULL,
          departure_notice_at = NULL,
          version = version + 1,
          updated_at = now()
        WHERE recipient = $1 AND id = $2 RETURNING *`,
        [recipient, row.id, nextEvent],
      )
      await client.query(
        `DELETE FROM actionable_inbox WHERE recipient = $1 AND case_kind = 'appointment' AND case_id = $2`,
        [recipient, row.id],
      )
      await cancelRuns(client, recipient, reminderKind, row.id, 'appointment-cancelled')
      return {
        ok: true,
        data: {
          path: pathFor(updated.id),
          caseId: updated.id,
          etag: nextEtag,
          version: updated.version,
        },
      }
    })
    if (result?.ok) {
      try {
        await onCalendarChanged?.(recipient)
      } catch {}
    }
    return result
  }

  return {
    available: () => ready,
    isSampleCase,
    prepareChatPlan,
    recommendChatPlan,
    syncEvents,
    purgeGoogle,
    enqueueCalendarRefresh,
    prepareSample,
    listPracticeEvents,
    createPracticeEvent,
    updatePracticeEvent,
    cancelPracticeEvent,
    readChatCases,
  }
}
