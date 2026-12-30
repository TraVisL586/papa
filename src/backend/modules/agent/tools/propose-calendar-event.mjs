import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { checkCalendarFit } from './check-calendar-fit.mjs'

const DATE_TIME_NO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/

function safeIso(value, fallback = null) {
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? value.toISOString() : fallback
  }
  if (typeof value !== 'string' || !value.trim()) return fallback
  const trimmed = value.trim()
  const parseInput = DATE_TIME_NO_OFFSET_RE.test(trimmed) ? `${trimmed}+07:00` : trimmed
  const ms = Date.parse(parseInput)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallback
}

function sanitizeIdPart(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[^A-Za-z0-9_:-]/g, '_')
    .slice(0, 48)
  return cleaned || 'item'
}

function clip(text, max) {
  const value = String(text ?? '').trim()
  return value.length <= max ? value : value.slice(0, max - 1).trimEnd() + '…'
}

function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null
  const title =
    typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 300) : null
  const startAt = safeIso(raw.startAt ?? raw.start ?? raw.startsAt)
  const endAt = safeIso(raw.endAt ?? raw.end ?? raw.endsAt)
  const location = typeof raw.location === 'string' ? raw.location.trim().slice(0, 1000) : ''
  const hasExplicitOnline = typeof raw.online === 'boolean' || raw.status === 'online'
  const online =
    typeof raw.online === 'boolean' ? raw.online : raw.status === 'online' ? true : undefined
  if (!title || !startAt || !endAt) return null
  return { title, startAt, endAt, location, ...(hasExplicitOnline ? { online } : {}) }
}

const OperationSchema = z.enum(['create', 'update', 'cancel'])

/**
 * Pure synchronous builder for `personal.calendar_diff` widgets shared across
 * Personal (`calendar-widget.ts`) and Workshop (`workshop/widgets.mjs`).
 * Ensures HITL action bodies match `/api/appointments/calendar/change` and `/practice` strictly.
 * @param {{
 *   id?: string | null,
 *   operation?: 'create' | 'update' | 'cancel',
 *   caseId?: string | null,
 *   version?: number,
 *   etag?: string | null,
 *   canWriteCalendar?: boolean,
 *   usePractice?: boolean,
 *   online?: boolean,
 *   linkedRegistrationId?: string,
 *   before?: Record<string, any> | null,
 *   after?: Record<string, any> | null,
 *   event?: Record<string, any> | null,
 *   draft?: Record<string, any> | null,
 *   requestId?: string,
 *   externalEvents?: any[],
 *   title?: string,
 *   subtitle?: string,
 *   proactive?: Record<string, any>,
 *   onSuccess?: Record<string, any>,
 *   confirmActionId?: string,
 *   confirmLabel?: string,
 *   confirmPrompt?: Record<string, any>,
 * }} [params]
 */
export function buildCalendarDiffWidget({
  id = null,
  operation = 'create',
  caseId = null,
  version = 1,
  etag = null,
  canWriteCalendar = false,
  usePractice = false,
  online = false,
  linkedRegistrationId = undefined,
  before = null,
  after = null,
  event = null,
  draft = null,
  requestId = undefined,
  externalEvents = undefined,
  title = undefined,
  subtitle = undefined,
  proactive = undefined,
  onSuccess = undefined,
  confirmActionId = 'cal-confirm-write',
  confirmLabel = undefined,
  confirmPrompt = undefined,
} = {}) {
  void externalEvents
  const parsedOp = OperationSchema.parse(operation)
  const beforeSnap = normalizeSnapshot(before ?? event)
  const afterSnap = parsedOp === 'cancel' ? null : normalizeSnapshot(after ?? draft)
  const beforeOnline = beforeSnap ? Boolean(beforeSnap.online) : Boolean(event?.status === 'online')
  const effectiveOnline =
    parsedOp === 'cancel'
      ? false
      : typeof afterSnap?.online === 'boolean'
        ? afterSnap.online
        : Boolean(online)
  const onlineChanged = Boolean(beforeSnap && afterSnap && beforeOnline !== effectiveOnline)
  if (beforeSnap && (onlineChanged || beforeOnline)) beforeSnap.online = beforeOnline
  if (afterSnap && (onlineChanged || effectiveOnline)) afterSnap.online = effectiveOnline
  const changedFields =
    beforeSnap && afterSnap
      ? [
          ...['title', 'startAt', 'endAt', 'location'].filter(
            (field) => beforeSnap[field] !== afterSnap[field],
          ),
          ...(onlineChanged ? ['online'] : []),
        ]
      : afterSnap
        ? ['title', 'startAt', 'endAt', 'location', ...(effectiveOnline ? ['online'] : [])]
        : []

  const effectiveCaseId = caseId ?? null
  const effectiveEtag = typeof etag === 'string' && etag.trim() ? etag.trim().slice(0, 200) : null
  const effectiveRequestId =
    parsedOp === 'create'
      ? typeof requestId === 'string' && requestId.trim()
        ? requestId.trim()
        : randomUUID()
      : undefined
  const practiceMode = Boolean(usePractice)
  const writeDisabled = practiceMode ? false : !canWriteCalendar
  const endpoint = practiceMode
    ? '/api/appointments/calendar/practice'
    : '/api/appointments/calendar/change'

  const body = {
    action: parsedOp,
    confirm: true,
    ...(parsedOp === 'create' && effectiveRequestId ? { requestId: effectiveRequestId } : {}),
    ...(parsedOp !== 'create' && effectiveCaseId ? { caseId: effectiveCaseId } : {}),
    ...(parsedOp !== 'create' && effectiveEtag ? { etag: effectiveEtag } : {}),
    ...(afterSnap
      ? {
          title: afterSnap.title,
          startAt: afterSnap.startAt,
          endAt: afterSnap.endAt,
          location: afterSnap.location,
        }
      : {}),
    ...(practiceMode &&
    parsedOp !== 'cancel' &&
    (effectiveOnline || (beforeOnline && !effectiveOnline))
      ? { online: effectiveOnline }
      : {}),
  }

  const defaultConfirmLabel = practiceMode
    ? parsedOp === 'cancel'
      ? 'Xác nhận hủy trên Lịch PAPA'
      : parsedOp === 'update'
        ? 'Xác nhận đổi trên Lịch PAPA'
        : 'Lưu vào Lịch PAPA'
    : parsedOp === 'cancel'
      ? 'Xác nhận hủy trên Google Calendar'
      : parsedOp === 'update'
        ? 'Xác nhận đổi trên Google Calendar'
        : 'Ghi lên Google Calendar'

  const confirmAction = {
    id: confirmActionId,
    kind: 'api',
    label: confirmLabel ?? defaultConfirmLabel,
    variant: 'primary',
    icon: 'calendar',
    disabled: writeDisabled,
    ...(writeDisabled
      ? {
          guardCode: 'WRITE_PERMISSION_REQUIRED',
          disabledReason:
            'Kết nối Google Calendar hiện chưa có quyền ghi. Bạn hãy cấp quyền chỉnh sửa trước khi lưu sự kiện.',
        }
      : {}),
    request: {
      method: 'POST',
      endpoint,
      body,
      ...(parsedOp !== 'create' && effectiveEtag
        ? { versionField: 'etag', expectedVersion: effectiveEtag }
        : {}),
      sessionBound: true,
    },
    ...(confirmPrompt ? { confirmPrompt } : {}),
    onSuccess:
      onSuccess ??
      (practiceMode
        ? {
            kind: 'refresh_thread',
            successMessage:
              parsedOp === 'cancel'
                ? 'Đã hủy sự kiện trên Lịch PAPA.'
                : parsedOp === 'update'
                  ? 'Đã cập nhật sự kiện trên Lịch PAPA.'
                  : 'Đã lưu sự kiện vào Lịch PAPA.',
          }
        : parsedOp === 'create'
          ? { kind: 'patch_widget', successMessage: 'Đã ghi sự kiện vào Google Calendar.' }
          : {
              kind: 'refresh_thread',
              successMessage:
                parsedOp === 'cancel'
                  ? 'Đã hủy sự kiện trên Google Calendar.'
                  : 'Đã cập nhật sự kiện trên Google Calendar.',
            }),
    onConflict: 'prompt_review',
  }

  const hitlActions = [confirmAction]
  if (writeDisabled) {
    hitlActions.push({
      id: 'cal-grant-write',
      kind: 'oauth_connect',
      label: 'Cấp quyền ghi Google Calendar',
      variant: 'secondary',
      icon: 'calendar',
      disabled: false,
      provider: 'google_calendar',
      write: true,
      endpoint: '/api/appointments/calendar/connect',
    })
  }

  const defaultTitle =
    parsedOp === 'cancel'
      ? `Hủy “${beforeSnap?.title ?? 'cuộc hẹn'}”`
      : parsedOp === 'update'
        ? `Đổi lịch “${(afterSnap ?? beforeSnap)?.title ?? 'cuộc hẹn'}”`
        : practiceMode
          ? 'Lưu lịch vào Lịch PAPA'
          : 'Ghi lịch vào Google Calendar'

  const defaultSubtitle = practiceMode
    ? 'Lịch trong ứng dụng PAPA'
    : canWriteCalendar
      ? 'Đã sẵn sàng ghi lên Google Calendar'
      : 'Cần cấp quyền ghi Google Calendar trước khi lưu'

  const widgetId =
    id ??
    `w_cal_diff_${sanitizeIdPart(linkedRegistrationId ?? effectiveCaseId ?? effectiveRequestId ?? 'draft')}`

  return {
    id: widgetId,
    type: 'personal.calendar_diff',
    domain: 'personal',
    source: 'live',
    sourceDetail: practiceMode ? 'Lịch PAPA' : 'Google Calendar',
    version: Number.isInteger(version) && version >= 0 ? version : 1,
    title: clip(title ?? defaultTitle, 120),
    subtitle: clip(subtitle ?? defaultSubtitle, 160),
    ...(effectiveCaseId
      ? {
          caseRef: {
            caseKind: 'appointment',
            caseId: effectiveCaseId,
            path: `/ca-nhan/cuoc-hen/${effectiveCaseId}`,
          },
        }
      : {}),
    ...(proactive ? { proactive } : {}),
    data: {
      operation: parsedOp,
      caseId: effectiveCaseId,
      etag: effectiveEtag,
      canWriteCalendar: Boolean(canWriteCalendar),
      ...(linkedRegistrationId ? { linkedRegistrationId } : {}),
      before: beforeSnap,
      after: afterSnap,
      changedFields,
      notifyAttendeesWarning: !practiceMode && parsedOp !== 'create',
    },
    hitlActions,
  }
}

/**
 * Shared calendar write/update/cancel proposal tool (`personal.calendar_diff`).
 * Proactively calls `checkCalendarFit` for `create`/`update` operations (excluding `caseId` itself)
 * so conflicting events surface immediately before the user confirms via HITL.
 * @param {Record<string, any>} [params]
 */
export async function proposeCalendarEventDraft(params = {}) {
  const operation = OperationSchema.parse(params.operation ?? (params.caseId ? 'update' : 'create'))
  const afterSnap = operation === 'cancel' ? null : normalizeSnapshot(params.after ?? params.draft)

  let proactive = params.proactive
  const resolvedSubtitle = params.subtitle
  const canCheckFit =
    operation !== 'cancel' &&
    afterSnap &&
    ((params.pool && params.recipient) ||
      (params.recipient &&
        (params.externalEvents?.length || typeof params.loadLiveCalendar === 'function')))

  if (canCheckFit && !proactive) {
    const fit = await checkCalendarFit({
      pool: params.pool ?? null,
      recipient: params.recipient ?? null,
      event: {
        startsAt: afterSnap.startAt,
        endsAt: afterSnap.endAt,
        location: afterSnap.location,
        online: Boolean(params.online),
      },
      now: params.now ?? new Date(),
      externalEvents: params.externalEvents,
      loadLiveCalendar: params.loadLiveCalendar,
      excludeAppointmentIds: [params.caseId, params.event?.id].filter(Boolean),
      calendarSource: params.calendarSource ?? (params.usePractice ? 'sample' : 'google'),
      eventLabel: params.eventLabel ?? 'cuộc hẹn này',
    }).catch(() => null)

    if (
      fit &&
      ['overlap', 'tight_transfer', 'ok_with_rain_warning'].includes(fit.status) &&
      fit.reason
    ) {
      const urgency = fit.status === 'overlap' ? 'urgent' : 'attention'
      proactive = {
        whyNow: clip(fit.reason, 240),
        urgency,
        trigger: 'user_turn_cross_check',
      }
    }
  }

  return buildCalendarDiffWidget({
    ...params,
    operation,
    after: afterSnap,
    subtitle: resolvedSubtitle,
    proactive,
  })
}
