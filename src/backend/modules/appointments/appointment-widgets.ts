import {
  PersonalEventDetailWidgetSchema,
  PersonalRideProgressWidgetSchema,
  PersonalScheduleOverviewWidgetSchema,
  type HitlAction,
  type PersonalCalendarSource,
  type PersonalEventDetailWidget,
  type PersonalEventStatus,
  type PersonalRideProgressWidget,
  type PersonalScheduleOverviewWidget,
} from '../../../shared/generative-ui.ts'
import { rideSteps, simulatedRideProgress } from '../../../shared/simulated-ride.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CASE_PATH_RE = /^\/(?!\/)[a-z0-9/_-]+$/
const EVENT_STATUSES = new Set<PersonalEventStatus>([
  'in-person',
  'online',
  'missing-location',
  'not-travel',
  'cancelled',
])
const timeFormatter = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
})

type EventLike = {
  id?: string
  title: string
  status?: string
  source?: string
  practice?: boolean
  organizedHere?: boolean
  etag?: string | null
  startAt?: string | null
  endAt?: string | null
  allDayDate?: string | null
  location?: string | null
  casePath?: string | null
  preparation?: { notes?: string | null; joinUrl?: string | null } | null
}

type PlanLike = {
  kind: string
  choices?: string[]
  leaveAt?: string
  etaMinutes?: number
  bufferMinutes?: number
  directionsUrl?: string
  ride?: { label?: string; pickupMinutes?: number } | null
} | null

type DecisionLike = {
  action: string
  detail?: string
  decidedAt?: string
  rideStatus?: string
  by?: string
} | null

type CaseView = {
  id: string
  path?: string
  version?: number
  remindEnabled?: boolean
  remindedAt?: string | null
  urgentAt?: string | Date | null
  callStatus?: string | null
  choiceExpiresAt?: string | null
  departureNoticeAt?: string | null
  voiceAvailable?: boolean
  noticeTitle?: string | null
  noticeBody?: string | null
  editable?: boolean
  origin?: { label?: string } | null
  destination?: { label?: string } | null
  plan?: PlanLike
  decision?: DecisionLike
  event: EventLike
}

function clip(text: string | null | undefined, max: number): string {
  const value = String(text ?? '').trim()
  return value.length <= max ? value : value.slice(0, max - 1).trimEnd() + '…'
}

function safeIso(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

function safeHttpsUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || !url.trim()) return null
  try {
    const parsed = new URL(url.trim())
    return parsed.protocol === 'https:' ? parsed.toString().slice(0, 1000) : null
  } catch {
    return null
  }
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 48) || 'item'
}

function resolveCalendarSource(event: EventLike): PersonalCalendarSource {
  if (event.source === 'google') return 'google'
  if (event.practice === true) return 'local'
  return 'sample'
}

function resolveEnvelopeSource(calendarSource: PersonalCalendarSource): {
  source: 'live' | 'sandbox'
  sourceDetail: string
} {
  if (calendarSource === 'google') return { source: 'live', sourceDetail: 'Google Calendar' }
  if (calendarSource === 'local') return { source: 'live', sourceDetail: 'Lịch PAPA' }
  return { source: 'sandbox', sourceDetail: 'Lịch mẫu' }
}

function normalizeStatus(raw: string | undefined): PersonalEventStatus {
  if (raw && EVENT_STATUSES.has(raw as PersonalEventStatus)) {
    return raw as PersonalEventStatus
  }
  return 'missing-location'
}

function isEventEditable(event: EventLike, override?: boolean): boolean {
  if (typeof override === 'boolean') return override
  if (event.status === 'cancelled' || !event.startAt || !event.endAt || !event.etag) return false
  if (event.source === 'google') return event.organizedHere === true
  if (event.practice === true) return event.organizedHere !== false
  return false
}

function normalizeLocation(event: EventLike): string | null {
  const raw = typeof event.location === 'string' ? event.location.trim() : ''
  if (!raw) return null
  return raw.slice(0, 300)
}

function resolveCaseId(item: CaseView): string | null {
  if (UUID_RE.test(item.id)) return item.id
  const fromPath =
    typeof item.path === 'string'
      ? item.path.split('/').at(-1)
      : item.event.casePath?.split('/').at(-1)
  return fromPath && UUID_RE.test(fromPath) ? fromPath : null
}

function resolveCasePath(item: CaseView, caseId: string | null): string | null {
  const raw = item.path ?? item.event.casePath ?? (caseId ? `/ca-nhan/cuoc-hen/${caseId}` : null)
  if (!raw || !CASE_PATH_RE.test(raw)) return null
  return raw.slice(0, 200)
}

function formatTravelHint(plan: PlanLike | undefined): string | null {
  if (plan?.kind !== 'travel' || !plan.leaveAt) return null
  const leaveMs = Date.parse(plan.leaveAt)
  if (!Number.isFinite(leaveMs)) return null
  const leaveText = timeFormatter.format(new Date(leaveMs))
  const etaText =
    typeof plan.etaMinutes === 'number' && Number.isFinite(plan.etaMinutes)
      ? ` (dự kiến đi khoảng ${plan.etaMinutes} phút)`
      : ''
  return `Nên xuất phát khoảng ${leaveText}${etaText}.`
}

function resolveDecisionNotice(
  item: CaseView,
  now = Date.now(),
): { noticeTitle: string | null; noticeBody: string | null; urgent: boolean } {
  const explicitTitle = item.noticeTitle?.trim() ? clip(item.noticeTitle, 160) : null
  const explicitBody = item.noticeBody?.trim() ? clip(item.noticeBody, 320) : null
  const isTravel = item.plan?.kind === 'travel'
  const travelHint = formatTravelHint(item.plan)
  const leaveAtMs = item.plan?.leaveAt ? Date.parse(item.plan.leaveAt) : NaN
  const choiceExpiresMs = item.choiceExpiresAt ? Date.parse(item.choiceExpiresAt) : NaN
  const hasDeparted =
    Boolean(item.departureNoticeAt) ||
    (Number.isFinite(leaveAtMs) && leaveAtMs <= now) ||
    (Number.isFinite(choiceExpiresMs) && choiceExpiresMs <= now)

  if (item.decision && item.decision.by !== 'agent') {
    switch (item.decision.action) {
      case 'self':
        return {
          noticeTitle: 'Đã chọn Tự đi',
          noticeBody: clip(travelHint ?? 'Bạn đã chọn tự di chuyển cho cuộc hẹn này.', 320),
          urgent: false,
        }
      case 'acknowledge':
        return {
          noticeTitle: 'Đã xác nhận tham dự',
          noticeBody: clip(travelHint ?? 'Bạn đã xác nhận nắm thông tin cuộc hẹn này.', 320),
          urgent: false,
        }
      case 'cancel':
        return {
          noticeTitle:
            hasDeparted && isTravel
              ? 'Đã hủy chuyến xe · Đã quá giờ xuất phát'
              : 'Đã hủy chuyến xe',
          noticeBody:
            hasDeparted && isTravel
              ? 'Đã quá giờ xuất phát dự kiến. Bạn có thể xem tuyến đi gấp, soạn tin báo đến muộn hoặc tìm phương án khác bên dưới.'
              : 'Bạn có thể chọn Tự đi, đặt lại xe hoặc tìm phương án khác bên dưới.',
          urgent: hasDeparted && isTravel,
        }
      case 'other':
        return {
          noticeTitle: 'Phương án đã chọn',
          noticeBody: clip(
            item.decision.detail?.trim() || 'Đã ghi nhận phương án xử lý khác.',
            320,
          ),
          urgent: false,
        }
    }
  }

  if (isTravel && hasDeparted) {
    const leaveText = Number.isFinite(leaveAtMs) ? timeFormatter.format(new Date(leaveAtMs)) : null
    return {
      noticeTitle: 'Đã quá giờ nên xuất phát · Có thể đến trễ',
      noticeBody: clip(
        `Đã quá giờ đi dự kiến${leaveText ? ` (${leaveText})` : ''}. Bạn có thể soạn tin báo đến muộn, xem tuyến đi gấp hoặc nhờ PAPA tìm phương án khác (đổi giờ, họp online).`,
        320,
      ),
      urgent: true,
    }
  }

  if (item.callStatus === 'declined' || item.callStatus === 'missed') {
    return {
      noticeTitle:
        item.callStatus === 'declined'
          ? 'Đã từ chối cuộc gọi · Xử lý qua chat'
          : 'Cuộc gọi bị nhỡ · Xử lý qua chat',
      noticeBody: clip(
        isTravel
          ? `${travelHint ? `${travelHint} ` : ''}Bạn có thể chọn Tự đi, Đặt xe trên thẻ hoặc nhắn PAPA tìm phương án khác.`
          : 'Bạn có thể xác nhận tham dự, hoặc nhắn PAPA tìm phương án khác (đổi giờ, họp online, báo bận).',
        320,
      ),
      urgent: true,
    }
  }

  if (item.urgentAt && !item.decision) {
    return {
      noticeTitle: explicitTitle ?? 'Cuộc hẹn sắp bắt đầu',
      noticeBody: clip(
        explicitBody ?? travelHint ?? 'Cuộc hẹn sắp tới cần bạn xác nhận phương án.',
        320,
      ),
      urgent: true,
    }
  }

  return {
    noticeTitle: explicitTitle,
    noticeBody: explicitBody,
    urgent: false,
  }
}

export function rideProgressWidget(
  item: CaseView,
  now = Date.now(),
): PersonalRideProgressWidget | undefined {
  const caseId = resolveCaseId(item)
  if (!caseId) return undefined
  const decision = item.decision
  if (decision?.action !== 'ride' || decision.by === 'agent') return undefined

  const version =
    typeof item.version === 'number' && Number.isInteger(item.version) && item.version >= 1
      ? item.version
      : 1
  const eventTitle = clip(item.event.title || 'Cuộc hẹn', 300)
  const originLabel = clip(item.origin?.label || 'Điểm xuất phát đã chọn', 240)
  const destinationLabel = clip(item.destination?.label || item.event.location || eventTitle, 240)
  const pickupMinutes =
    typeof item.plan?.ride?.pickupMinutes === 'number' &&
    Number.isSafeInteger(item.plan.ride.pickupMinutes)
      ? item.plan.ride.pickupMinutes
      : null
  const directionsUrl = safeHttpsUrl(item.plan?.directionsUrl)
  const decidedAt = safeIso(decision.decidedAt) ?? new Date(now).toISOString()
  const isCancelled = decision.rideStatus === 'cancelled'
  const { index } = simulatedRideProgress(decidedAt, pickupMinutes, now)
  const casePath = resolveCasePath(item, caseId)
  const editable = isEventEditable(item.event, item.editable)
  const choiceExpiresMs = item.choiceExpiresAt ? Date.parse(item.choiceExpiresAt) : NaN
  const startAtMs = item.event.startAt ? Date.parse(item.event.startAt) : NaN
  const canSwitch =
    !isCancelled &&
    (Number.isFinite(choiceExpiresMs)
      ? choiceExpiresMs > now
      : !Number.isFinite(startAtMs) || startAtMs > now)

  const hitlActions: HitlAction[] = []
  if (canSwitch) {
    hitlActions.push({
      id: 'ride-switch-self',
      kind: 'api',
      label: 'Đổi sang Tự đi',
      variant: 'secondary',
      icon: 'check',
      disabled: false,
      request: {
        method: 'POST',
        endpoint: `/api/appointments/cases/${caseId}/decision`,
        body: { action: 'self', replace: true },
        versionField: 'version',
        expectedVersion: version,
        sessionBound: true,
      },
      onSuccess: {
        kind: 'replace_widget',
        successMessage: 'Đã chuyển sang phương án Tự đi.',
      },
      onConflict: 'reload_widget',
    })
    hitlActions.push({
      id: 'ride-cancel',
      kind: 'api',
      label: 'Hủy chuyến xe',
      variant: 'danger',
      icon: 'alert',
      disabled: false,
      request: {
        method: 'POST',
        endpoint: `/api/appointments/cases/${caseId}/decision`,
        body: { action: 'cancel', replace: true },
        versionField: 'version',
        expectedVersion: version,
        sessionBound: true,
      },
      onSuccess: {
        kind: 'replace_widget',
        successMessage: 'Đã hủy chuyến xe.',
      },
      onConflict: 'reload_widget',
    })
  }
  if (directionsUrl && hitlActions.length < 4) {
    hitlActions.push({
      id: 'ride-directions',
      kind: 'navigate',
      label: 'Xem tuyến',
      variant: 'secondary',
      icon: 'external',
      disabled: false,
      href: directionsUrl,
      external: true,
    })
  }
  if (hitlActions.length < 4) {
    if (editable) {
      hitlActions.push({
        id: 'ride-reschedule',
        kind: 'chat_prompt',
        label: 'Đổi giờ',
        variant: 'ghost',
        icon: 'clock',
        disabled: false,
        prompt: `Đổi giờ cuộc hẹn “${clip(eventTitle, 80)}” sang `,
        mode: 'prefill',
        focusId: caseId,
      })
    } else {
      hitlActions.push({
        id: 'ride-other-plan',
        kind: 'chat_prompt',
        label: 'Tìm phương án khác',
        variant: 'ghost',
        icon: 'arrow',
        disabled: false,
        prompt: 'Mình muốn đổi phương án cho cuộc hẹn này, gợi ý giúp mình',
        mode: 'send',
        focusId: caseId,
      })
    }
  }

  const result = PersonalRideProgressWidgetSchema.safeParse({
    id: `personal:ride:${sanitizeId(caseId)}`,
    type: 'personal.ride_progress',
    domain: 'personal',
    source: 'sandbox',
    sourceDetail: 'Đặt xe',
    version,
    title: 'Chuyến xe của bạn',
    subtitle: eventTitle,
    ...(casePath ? { caseRef: { caseKind: 'appointment', caseId, path: casePath } } : {}),
    data: {
      caseId,
      eventTitle,
      rideStatus: isCancelled ? 'cancelled' : rideSteps[index].status,
      decidedAt,
      pickupMinutes,
      originLabel,
      destinationLabel,
      directionsUrl,
      steps: rideSteps.map(({ key, label }, step) => ({
        key,
        label,
        state: isCancelled
          ? 'upcoming'
          : step < index
            ? 'done'
            : step === index
              ? 'current'
              : 'upcoming',
      })),
      trialDisclaimer: 'Thời gian đón và tiến trình chuyến xe được cập nhật trực tiếp trên PAPA.',
    },
    hitlActions: hitlActions.slice(0, 4),
  })
  return result.success ? result.data : undefined
}

export function eventDetailWidget(
  item: CaseView,
  options: {
    editable?: boolean
    focusId?: string
    id?: string
    title?: string
    subtitle?: string
    now?: number
  } = {},
): PersonalEventDetailWidget | undefined {
  const now = options.now ?? Date.now()
  const { event } = item
  const title = clip(event.title || 'Cuộc hẹn', 300)
  const calendarSource = resolveCalendarSource(event)
  const { source, sourceDetail } = resolveEnvelopeSource(calendarSource)
  const eventStatus = normalizeStatus(event.status)
  const caseId = resolveCaseId(item)
  const casePath = resolveCasePath(item, caseId)
  const editable = isEventEditable(event, options.editable ?? item.editable)
  const joinUrl = safeHttpsUrl(event.preparation?.joinUrl)
  const notes = event.preparation?.notes?.trim()
    ? event.preparation.notes.trim().slice(0, 1200)
    : null
  const location = normalizeLocation(event)
  const focusId =
    options.focusId && /^[A-Za-z0-9_-]{1,128}$/.test(options.focusId)
      ? options.focusId
      : (caseId ?? undefined)
  const version =
    typeof item.version === 'number' && Number.isInteger(item.version) && item.version >= 1
      ? item.version
      : 1
  const isTravel = item.plan?.kind === 'travel'
  const leaveAtMs = item.plan?.leaveAt ? Date.parse(item.plan.leaveAt) : NaN
  const choiceExpiresMs = item.choiceExpiresAt ? Date.parse(item.choiceExpiresAt) : NaN
  const startAtMs = event.startAt ? Date.parse(event.startAt) : NaN
  const hasDeparted =
    Boolean(item.departureNoticeAt) ||
    (Number.isFinite(leaveAtMs) && leaveAtMs <= now) ||
    (Number.isFinite(choiceExpiresMs) && choiceExpiresMs <= now)
  const isUpcoming = eventStatus !== 'cancelled' && (!Number.isFinite(startAtMs) || startAtMs > now)
  const directionsUrl = safeHttpsUrl(item.plan?.directionsUrl)
  const hasUserDecision = Boolean(item.decision && item.decision.by !== 'agent')
  const replaceFlag = item.decision ? { replace: true } : {}

  const hitlActions: HitlAction[] = []
  if (joinUrl && eventStatus !== 'cancelled') {
    hitlActions.push({
      id: 'event-join-meeting',
      kind: 'navigate',
      label: 'Vào phòng họp',
      variant: 'primary',
      icon: 'external',
      disabled: false,
      href: joinUrl,
      external: true,
    })
  }

  if (caseId && isUpcoming) {
    if (isTravel && !hasDeparted && (!hasUserDecision || item.decision?.action === 'cancel')) {
      hitlActions.push({
        id: 'event-book-ride',
        kind: 'api',
        label: 'Đặt xe',
        variant: 'primary',
        icon: 'car',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: `/api/appointments/cases/${caseId}/decision`,
          body: { action: 'ride', ...replaceFlag },
          versionField: 'version',
          expectedVersion: version,
          sessionBound: true,
        },
        onSuccess: {
          kind: 'replace_widget',
          successMessage: 'Đã xác nhận đặt xe.',
        },
        onConflict: 'reload_widget',
      })
      hitlActions.push({
        id: 'event-choose-self',
        kind: 'api',
        label: 'Tự đi',
        variant: 'secondary',
        icon: 'check',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: `/api/appointments/cases/${caseId}/decision`,
          body: { action: 'self', ...replaceFlag },
          versionField: 'version',
          expectedVersion: version,
          sessionBound: true,
        },
        onSuccess: {
          kind: 'replace_widget',
          successMessage: 'Đã ghi nhận bạn chọn Tự đi.',
        },
        onConflict: 'reload_widget',
      })
      hitlActions.push({
        id: 'event-find-alternative',
        kind: 'chat_prompt',
        label: 'Tìm phương án khác',
        variant: 'secondary',
        icon: 'arrow',
        disabled: false,
        prompt: 'Mình không đặt xe cho cuộc hẹn này, gợi ý phương án khác giúp mình',
        mode: 'send',
        ...(focusId ? { focusId } : {}),
      })
      if (directionsUrl && hitlActions.length < 4) {
        hitlActions.push({
          id: 'event-directions',
          kind: 'navigate',
          label: 'Xem tuyến',
          variant: 'ghost',
          icon: 'external',
          disabled: false,
          href: directionsUrl,
          external: true,
        })
      }
    } else if (
      isTravel &&
      hasDeparted &&
      (!hasUserDecision || item.decision?.action === 'cancel')
    ) {
      hitlActions.push({
        id: 'event-late-message',
        kind: 'chat_prompt',
        label: 'Soạn tin báo đến muộn',
        variant: 'primary',
        icon: 'clock',
        disabled: false,
        prompt:
          'Mình bị trễ giờ đi cuộc hẹn này, soạn giúp lời nhắn báo đến muộn và gợi ý phương án xử lý',
        mode: 'send',
        ...(focusId ? { focusId } : {}),
      })
      hitlActions.push({
        id: 'event-find-alternative',
        kind: 'chat_prompt',
        label: 'Tìm phương án khác',
        variant: 'secondary',
        icon: 'arrow',
        disabled: false,
        prompt:
          'Đã quá giờ xuất phát cho cuộc hẹn này, gợi ý phương án khác (đổi giờ, họp online hoặc tự đi gấp)',
        mode: 'send',
        ...(focusId ? { focusId } : {}),
      })
      if (directionsUrl && hitlActions.length < 4) {
        hitlActions.push({
          id: 'event-directions',
          kind: 'navigate',
          label: 'Xem tuyến đi gấp',
          variant: 'secondary',
          icon: 'external',
          disabled: false,
          href: directionsUrl,
          external: true,
        })
      }
      if (hitlActions.length < 4) {
        hitlActions.push({
          id: 'event-self-handle-late',
          kind: 'api',
          label: 'Đã tự xử lý',
          variant: 'ghost',
          icon: 'check',
          disabled: false,
          request: {
            method: 'POST',
            endpoint: `/api/appointments/cases/${caseId}/decision`,
            body: { action: 'other', detail: 'Tự xử lý khi trễ giờ', ...replaceFlag },
            versionField: 'version',
            expectedVersion: version,
            sessionBound: true,
          },
          onSuccess: {
            kind: 'replace_widget',
            successMessage: 'Đã ghi nhận bạn tự xử lý cuộc hẹn này.',
          },
          onConflict: 'reload_widget',
        })
      }
    } else if (item.decision?.action === 'self' && item.decision.by !== 'agent') {
      if (isTravel && !hasDeparted) {
        hitlActions.push({
          id: 'event-switch-ride',
          kind: 'api',
          label: 'Đổi sang đặt xe',
          variant: 'secondary',
          icon: 'car',
          disabled: false,
          request: {
            method: 'POST',
            endpoint: `/api/appointments/cases/${caseId}/decision`,
            body: { action: 'ride', replace: true },
            versionField: 'version',
            expectedVersion: version,
            sessionBound: true,
          },
          onSuccess: {
            kind: 'replace_widget',
            successMessage: 'Đã chuyển sang đặt xe.',
          },
          onConflict: 'reload_widget',
        })
      }
      hitlActions.push({
        id: 'event-find-alternative',
        kind: 'chat_prompt',
        label: 'Tìm phương án khác',
        variant: 'secondary',
        icon: 'arrow',
        disabled: false,
        prompt: 'Gợi ý thêm phương án khác cho cuộc hẹn này',
        mode: 'send',
        ...(focusId ? { focusId } : {}),
      })
      if (directionsUrl && hitlActions.length < 4) {
        hitlActions.push({
          id: 'event-directions',
          kind: 'navigate',
          label: 'Xem tuyến',
          variant: 'ghost',
          icon: 'external',
          disabled: false,
          href: directionsUrl,
          external: true,
        })
      }
    } else if (
      !isTravel &&
      (item.callStatus === 'declined' ||
        item.callStatus === 'missed' ||
        (item.urgentAt && !hasUserDecision))
    ) {
      hitlActions.push({
        id: 'event-acknowledge',
        kind: 'api',
        label: 'Xác nhận tham dự',
        variant: joinUrl ? 'secondary' : 'primary',
        icon: 'check',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: `/api/appointments/cases/${caseId}/decision`,
          body: { action: 'acknowledge' },
          versionField: 'version',
          expectedVersion: version,
          sessionBound: true,
        },
        onSuccess: {
          kind: 'replace_widget',
          successMessage: 'Đã xác nhận tham dự cuộc hẹn.',
        },
        onConflict: 'reload_widget',
      })
      hitlActions.push({
        id: 'event-find-alternative',
        kind: 'chat_prompt',
        label: 'Tìm phương án khác',
        variant: 'secondary',
        icon: 'arrow',
        disabled: false,
        prompt: 'Mình cần phương án khác cho cuộc hẹn này (đổi giờ, họp online hoặc báo bận)',
        mode: 'send',
        ...(focusId ? { focusId } : {}),
      })
    }
  }

  if (editable && eventStatus !== 'cancelled') {
    if (hitlActions.length < 4) {
      hitlActions.push({
        id: 'event-reschedule',
        kind: 'chat_prompt',
        label: 'Đổi giờ',
        variant: hitlActions.length === 0 ? 'primary' : 'secondary',
        icon: 'clock',
        disabled: false,
        prompt: `Đổi giờ cuộc hẹn “${clip(title, 80)}” sang `,
        mode: 'prefill',
        ...(focusId ? { focusId } : {}),
      })
    }
    if (hitlActions.length < 4) {
      hitlActions.push({
        id: 'event-cancel',
        kind: 'chat_prompt',
        label: 'Hủy lịch',
        variant: 'secondary',
        icon: 'alert',
        disabled: false,
        prompt: `Hủy cuộc hẹn “${clip(title, 80)}”`,
        mode: 'send',
        ...(focusId ? { focusId } : {}),
      })
    }
  }
  if (hitlActions.length < 4) {
    hitlActions.push({
      id: 'event-open-calendar',
      kind: 'navigate',
      label: 'Mở lịch Cá nhân',
      variant: hitlActions.length === 0 ? 'primary' : 'ghost',
      icon: 'calendar',
      disabled: false,
      href: '/ca-nhan',
      external: false,
    })
  }

  const { noticeTitle, noticeBody, urgent } = resolveDecisionNotice(item, now)
  const hasNotice = Boolean(noticeTitle || noticeBody || item.remindedAt || urgent)

  const result = PersonalEventDetailWidgetSchema.safeParse({
    id: options.id ?? `personal:event:${sanitizeId(caseId ?? item.id)}`,
    type: 'personal.event_detail',
    domain: 'personal',
    source,
    sourceDetail,
    version,
    title: clip(options.title ?? title, 120),
    subtitle: clip(
      options.subtitle ?? (eventStatus === 'cancelled' ? 'Sự kiện đã hủy' : sourceDetail),
      160,
    ),
    ...(caseId && casePath ? { caseRef: { caseKind: 'appointment', caseId, path: casePath } } : {}),
    ...(hasNotice
      ? {
          proactive: {
            whyNow: clip(noticeBody || noticeTitle || 'Cuộc hẹn sắp tới cần bạn xem lại.', 240),
            urgency: urgent ? 'urgent' : 'attention',
            trigger: 'worker_schedule',
          },
        }
      : {}),
    data: {
      ...(caseId ? { caseId } : {}),
      eventTitle: title,
      eventStatus,
      calendarSource,
      startAt: safeIso(event.startAt),
      endAt: safeIso(event.endAt),
      ...(event.allDayDate ? { allDayDate: event.allDayDate } : {}),
      location,
      ...(joinUrl ? { joinUrl } : {}),
      ...(notes ? { notes } : {}),
      ...(typeof item.remindEnabled === 'boolean' ? { remindEnabled: item.remindEnabled } : {}),
      editable,
      ...(noticeTitle ? { noticeTitle } : {}),
      ...(noticeBody ? { noticeBody } : {}),
    },
    hitlActions: hitlActions.slice(0, 4),
  })
  return result.success ? result.data : undefined
}

export function scheduleOverviewWidget(params: {
  id?: string
  title?: string
  subtitle?: string
  rangeLabel: string
  calendarSource: PersonalCalendarSource
  events: CaseView[]
  freeSummary?: string | null
  canConnect?: boolean
  version?: number
}): PersonalScheduleOverviewWidget | undefined {
  const { source, sourceDetail } = resolveEnvelopeSource(params.calendarSource)
  const items = params.events.slice(0, 12).map((row) => {
    const { event } = row
    const caseId = resolveCaseId(row)
    const casePath = resolveCasePath(row, caseId)
    const joinUrl = safeHttpsUrl(event.preparation?.joinUrl)
    const itemSource =
      event.source === 'google' ? 'google' : event.practice === true ? 'practice' : 'sample'
    return {
      id: clip(row.id || event.id || 'event', 120),
      ...(caseId ? { caseId } : {}),
      title: clip(event.title || 'Cuộc hẹn', 300),
      status: normalizeStatus(event.status),
      source: itemSource,
      startAt: safeIso(event.startAt),
      endAt: safeIso(event.endAt),
      ...(event.allDayDate ? { allDayDate: event.allDayDate } : {}),
      location: normalizeLocation(event),
      ...(joinUrl ? { joinUrl } : {}),
      editable: isEventEditable(event, row.editable),
      ...(casePath ? { casePath } : {}),
    }
  })

  const hasEditable = items.some((item) => item.editable)
  const hitlActions: HitlAction[] = [
    {
      id: 'schedule-create-event',
      kind: 'chat_prompt',
      label: 'Tạo lịch mới',
      variant: 'primary',
      icon: 'calendar',
      disabled: false,
      prompt: 'Tạo lịch ',
      mode: 'prefill',
    },
  ]
  if (hasEditable) {
    hitlActions.push({
      id: 'schedule-edit-event',
      kind: 'chat_prompt',
      label: 'Sửa hoặc hủy lịch',
      variant: 'secondary',
      icon: 'clock',
      disabled: false,
      prompt: 'Mình muốn đổi hoặc hủy lịch ',
      mode: 'prefill',
    })
  } else if (params.canConnect) {
    hitlActions.push({
      id: 'schedule-connect-google',
      kind: 'oauth_connect',
      label: 'Kết nối Google Calendar',
      variant: 'secondary',
      icon: 'calendar',
      disabled: false,
      provider: 'google_calendar',
      write: false,
      endpoint: '/api/appointments/calendar/connect',
    })
  }
  hitlActions.push({
    id: 'schedule-open-calendar',
    kind: 'navigate',
    label: 'Mở lịch Cá nhân',
    variant: 'ghost',
    icon: 'arrow',
    disabled: false,
    href: '/ca-nhan',
    external: false,
  })

  const countText =
    items.length === 0 ? 'Chưa có sự kiện trong khoảng thời gian này' : `${items.length} sự kiện`

  const result = PersonalScheduleOverviewWidgetSchema.safeParse({
    id: params.id ?? `personal:schedule:${sanitizeId(params.rangeLabel)}`,
    type: 'personal.schedule_overview',
    domain: 'personal',
    source,
    sourceDetail,
    version:
      typeof params.version === 'number' && Number.isInteger(params.version) && params.version >= 0
        ? params.version
        : 1,
    title: clip(params.title ?? `Lịch trình · ${params.rangeLabel}`, 120),
    subtitle: clip(params.subtitle ?? `${countText} · ${sourceDetail}`, 160),
    data: {
      rangeLabel: clip(params.rangeLabel, 120),
      calendarSource: params.calendarSource,
      totalCount: params.events.length,
      ...(params.freeSummary?.trim() ? { freeSummary: clip(params.freeSummary, 240) } : {}),
      events: items,
    },
    hitlActions: hitlActions.slice(0, 4),
  })
  return result.success ? result.data : undefined
}

export function appointmentWidgets(
  item: CaseView,
  now = Date.now(),
): (PersonalRideProgressWidget | PersonalEventDetailWidget)[] {
  if (item.decision?.action === 'ride' && item.decision.by !== 'agent') {
    const ride = rideProgressWidget(item, now)
    if (ride) return [ride]
  }
  const detail = eventDetailWidget(item, { now })
  return detail ? [detail] : []
}
