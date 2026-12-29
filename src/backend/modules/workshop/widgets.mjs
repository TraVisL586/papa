import {
  computeAvailableWalletVnd,
  evaluateEventAgainstCalendarAndTravel,
  matchesWorkshopPreference,
  normalizeText,
} from './proactive.mjs'
import { readWallet } from '../wallet/routes.mjs'
import { buildFinanceBudgetBarWidget } from '../agent/tools/check-wallet-budget.mjs'
import {
  buildCalendarDiffWidget,
  proposeCalendarEventDraft,
} from '../agent/tools/propose-calendar-event.mjs'

export { buildFinanceBudgetBarWidget }

const DEFAULT_DURATION_MS = 2 * 60 * 60 * 1000

const vietnamShortFmt = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
})

function formatVnd(amount) {
  return `${new Intl.NumberFormat('vi-VN').format(amount)} ₫`
}

function addTwoHoursIso(startsAt) {
  const ms = Date.parse(startsAt)
  return Number.isFinite(ms)
    ? new Date(ms + DEFAULT_DURATION_MS).toISOString()
    : new Date(Date.now() + DEFAULT_DURATION_MS).toISOString()
}

const ISO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

function safeIso(value, fallback = new Date().toISOString()) {
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? value.toISOString() : fallback
  }
  if (typeof value !== 'string' || !value.trim()) return fallback
  const trimmed = value.trim()
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return fallback
  return ISO_OFFSET_RE.test(trimmed) ? trimmed : new Date(ms).toISOString()
}

function sanitizeIdPart(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[^A-Za-z0-9_:-]/g, '_')
    .slice(0, 48)
  return cleaned || 'item'
}

/**
 * @param {any} pool
 * @param {string | null | undefined} ownerId
 * @returns {Promise<boolean>}
 */
export async function readCalendarWriteCapability(pool, ownerId) {
  if (!pool || !ownerId) return false
  try {
    const res = await pool.query(
      'SELECT can_write FROM appointment_calendar_connections WHERE recipient = $1 LIMIT 1',
      [ownerId],
    )
    return Boolean(res?.rows?.[0]?.can_write)
  } catch {
    return false
  }
}

function workshopDiffParams({
  operation = 'create',
  caseId = null,
  etag = null,
  canWriteCalendar = false,
  linkedRegistrationId,
  before = null,
  after,
  requestId,
}) {
  return {
    id: `w_cal_diff_${sanitizeIdPart(linkedRegistrationId ?? caseId ?? 'draft')}`,
    operation,
    caseId,
    etag,
    canWriteCalendar,
    linkedRegistrationId,
    before,
    after,
    requestId,
    confirmActionId: 'cal-confirm-write',
    confirmLabel:
      operation === 'cancel'
        ? 'Xác nhận hủy trên Google Calendar'
        : operation === 'create'
          ? 'Ghi lên Google Calendar'
          : 'Xác nhận cập nhật lịch',
    confirmPrompt:
      operation === 'cancel'
        ? {
            title: 'Xác nhận hủy sự kiện trên Google Calendar?',
            body: 'Sự kiện sẽ bị hủy khỏi lịch Google cá nhân của bạn.',
            confirmLabel: 'Hủy trên Google Calendar',
            cancelLabel: 'Để sau',
          }
        : {
            title: 'Xác nhận ghi lên Google Calendar?',
            body: 'Sự kiện sẽ được lưu vào lịch Google cá nhân để nhắc giờ xuất phát.',
            confirmLabel: 'Lưu lên Google Calendar',
            cancelLabel: 'Để sau',
          },
    title:
      operation === 'create'
        ? 'Ghi lịch sự kiện vào Google Calendar'
        : 'Xem trước thay đổi Google Calendar',
    subtitle: canWriteCalendar
      ? 'Đã sẵn sàng ghi lên lịch cá nhân'
      : 'Cần cấp quyền ghi trước khi lưu',
    onSuccess: {
      kind: 'patch_widget',
      successMessage: 'Đã ghi sự kiện vào Google Calendar.',
    },
  }
}

export function buildPersonalCalendarDiffWidget(params) {
  return buildCalendarDiffWidget(workshopDiffParams(params))
}

/**
 * @param {{ events?: any[], wallet?: any, pool?: any, ownerId?: string | null, query?: string, fromDate?: string, toDate?: string, cachedAt?: string, loadLiveCalendar?: any }} params
 */
export async function hydrateWorkshopEventSuggestions({
  events = [],
  wallet = null,
  pool = null,
  ownerId = null,
  query,
  fromDate,
  toDate,
  cachedAt,
  loadLiveCalendar = null,
}) {
  const now = new Date()
  const walletCheck = computeAvailableWalletVnd(wallet, now)
  const totalMatched = events.length
  const slice = events.slice(0, 6)
  const profile =
    pool && ownerId
      ? await pool
          .query(
            'SELECT preferred_keywords, max_budget_vnd FROM workshop_profiles WHERE recipient = $1 LIMIT 1',
            [ownerId],
          )
          .then((res) => res?.rows?.[0] ?? null)
          .catch(() => null)
      : null

  const evaluated = await Promise.all(
    slice.map(async (event) => {
      const cal =
        pool && ownerId
          ? await evaluateEventAgainstCalendarAndTravel(pool, ownerId, event, now, {
              loadLiveCalendar,
            }).catch(() => ({ status: 'clear', rainProbability: null }))
          : { status: 'clear', rainProbability: null }

      const calStatus =
        cal.status === 'overlap'
          ? 'conflict'
          : cal.status === 'tight_transfer'
            ? 'tight'
            : pool && ownerId
              ? 'free'
              : 'unknown'

      const price = typeof event.defaultPriceVnd === 'number' ? event.defaultPriceVnd : null
      let walletFit = 'unknown'
      if (price === 0) walletFit = 'enough'
      else if (price !== null && walletCheck.availableVnd !== null) {
        if (price > walletCheck.availableVnd) walletFit = 'short'
        else if (walletCheck.availableVnd - price < 100_000) walletFit = 'tight'
        else walletFit = 'enough'
      }

      const prefMatch = profile
        ? matchesWorkshopPreference(event, profile)
        : { matched: false, matchedKeywords: [] }
      const announcement =
        typeof event.announcement === 'string' && event.announcement.trim()
          ? event.announcement.trim().slice(0, 320)
          : null
      const calReason =
        'reason' in cal && typeof cal.reason === 'string' && cal.reason.trim()
          ? cal.reason.trim().slice(0, 160)
          : null
      const rainProbability =
        pool &&
        ownerId &&
        typeof cal.rainProbability === 'number' &&
        Number.isFinite(cal.rainProbability)
          ? Math.max(0, Math.min(100, Math.round(cal.rainProbability)))
          : null

      return {
        slug: String(event.slug),
        name: String(event.name || event.slug).slice(0, 200),
        location: event.location ? String(event.location).slice(0, 300) : null,
        startsAt: event.startsAt ? safeIso(event.startsAt) : null,
        endsAt: event.endsAt ? safeIso(event.endsAt) : null,
        defaultPriceVnd: price,
        currency: 'VND',
        available: Boolean(event.available),
        availableNumber: typeof event.availableNumber === 'number' ? event.availableNumber : null,
        registrable: Boolean(event.registrable ?? event.available),
        calendarFit: {
          status: calStatus,
          conflictTitle: cal.appointment?.title
            ? String(cal.appointment.title).slice(0, 200)
            : null,
          freeWindowText: calReason ?? (calStatus === 'free' ? 'Không trùng lịch cá nhân' : null),
          calendarSource: pool && ownerId ? 'live' : 'none',
          ...(rainProbability !== null ? { rainProbability } : {}),
        },
        walletFit,
        ...(announcement ? { announcement } : {}),
        ...(prefMatch.matchedKeywords.length
          ? { matchedPreferences: prefMatch.matchedKeywords.slice(0, 6) }
          : {}),
      }
    }),
  )

  const hitlActions = []
  const registrableEvents = evaluated.filter((e) => e.registrable)
  const scarceEvent = registrableEvents.find(
    (e) => e.availableNumber !== null && e.availableNumber <= 2,
  )
  const announcedSource = slice.find(
    (event) => typeof event?.announcement === 'string' && event.announcement.trim(),
  )

  for (const evt of registrableEvents.slice(0, 2)) {
    hitlActions.push({
      id: `ws-select-${sanitizeIdPart(evt.slug)}`.slice(0, 80),
      kind: 'chat_prompt',
      label: `Chốt vé · ${evt.name.slice(0, 42)}`,
      variant: 'secondary',
      icon: 'ticket',
      disabled: false,
      prompt: `Chốt vé sự kiện ${evt.slug}`,
      mode: 'send',
    })
  }

  if (registrableEvents.length === 0 && evaluated.length > 0) {
    hitlActions.push({
      id: 'ws-select-sold-out',
      kind: 'chat_prompt',
      label: `Chốt vé · ${evaluated[0].name.slice(0, 42)}`,
      variant: 'secondary',
      icon: 'ticket',
      disabled: true,
      guardCode: 'QUOTA_EXHAUSTED',
      disabledReason: 'Các sự kiện khớp điều kiện hiện đã hết chỗ trên Pretix.',
      prompt: `Chốt vé sự kiện ${evaluated[0].slug}`,
      mode: 'send',
    })
  }

  const hasMore = totalMatched > evaluated.length

  hitlActions.push({
    id: 'ws-open-page',
    kind: 'navigate',
    label: hasMore ? `Xem đủ ${totalMatched} sự kiện` : 'Mở trang Sự kiện',
    variant: 'ghost',
    icon: 'external',
    disabled: false,
    href: '/workshop',
    external: false,
  })

  const idSeed =
    [query?.trim(), fromDate?.trim(), toDate?.trim()].filter(Boolean).join('_') || 'all'
  const dateLabel = fromDate || toDate ? `${fromDate ?? '…'} → ${toDate ?? '…'}` : ''
  const querySummaryText = [query?.trim(), dateLabel].filter(Boolean).join(' · ')
  const countText = hasMore
    ? `Hiển thị ${evaluated.length}/${totalMatched} sự kiện`
    : `${evaluated.length} sự kiện`

  const suggestionWidget = {
    id: `w_ws_suggestions_${sanitizeIdPart(idSeed)}`,
    type: 'workshop.event_suggestions',
    domain: 'workshop',
    source: 'sandbox',
    sourceDetail: 'Pretix',
    version: 1,
    title: 'Danh sách sự kiện đang mở',
    subtitle:
      `${countText}${scarceEvent ? ` · ${scarceEvent.name} còn ${scarceEvent.availableNumber} chỗ` : ''}`.slice(
        0,
        160,
      ),
    ...(scarceEvent || announcedSource
      ? {
          proactive: {
            whyNow: [
              scarceEvent
                ? `${scarceEvent.name} chỉ còn ${scarceEvent.availableNumber} chỗ cuối.`
                : '',
              announcedSource
                ? `BTC (${announcedSource.name}): ${String(announcedSource.announcement).trim()}`
                : '',
            ]
              .filter(Boolean)
              .join(' · ')
              .slice(0, 240),
            urgency: scarceEvent ? 'attention' : 'calm',
            trigger: scarceEvent ? 'stock_watch' : 'webhook_event',
            expiresAt:
              scarceEvent?.startsAt ??
              (announcedSource?.startsAt ? safeIso(announcedSource.startsAt) : null),
          },
        }
      : {}),
    data: {
      cachedAt: safeIso(cachedAt),
      ...(querySummaryText ? { querySummary: querySummaryText.slice(0, 160) } : {}),
      events: evaluated,
    },
    hitlActions: hitlActions.slice(0, 4),
  }

  const widgets = [suggestionWidget]

  const tightPaidEvent = evaluated.find(
    (e) =>
      e.registrable &&
      (e.defaultPriceVnd ?? 0) > 0 &&
      (e.walletFit === 'short' || e.walletFit === 'tight'),
  )
  if (tightPaidEvent && wallet) {
    widgets.push(
      buildFinanceBudgetBarWidget({
        subjectKind: 'workshop_ticket',
        subjectLabel: tightPaidEvent.name,
        itemCostVnd: tightPaidEvent.defaultPriceVnd,
        wallet,
      }),
    )
  }

  const moreNote = hasMore
    ? ` (hiển thị ${evaluated.length}/${totalMatched} sự kiện khớp; còn ${totalMatched - evaluated.length} sự kiện khác trên trang Sự kiện)`
    : ''
  const factsSummary = evaluated.length
    ? evaluated
        .map((e, idx) => {
          const notice = slice[idx]?.announcement
            ? `, thông báo BTC="${String(slice[idx].announcement).slice(0, 120)}"`
            : ''
          return `${e.name} (${e.slug}): ${e.defaultPriceVnd === 0 ? '0 ₫ (miễn phí)' : e.defaultPriceVnd !== null ? formatVnd(e.defaultPriceVnd) : 'chưa có giá'}, ${e.available ? `còn ${e.availableNumber ?? 'nhiều'} chỗ` : 'hết chỗ'}, lịch=${e.calendarFit.status}, ví=${e.walletFit}${notice}`
        })
        .join(' | ') + moreNote
    : 'Không tìm thấy sự kiện khớp yêu cầu trên Pretix Test Mode.'

  return { widgets, factsSummary }
}

/**
 * @param {{ event: any, wallet?: any, pool?: any, ownerId?: string | null, attendeePrefill?: { name?: string | null, email?: string | null }, loadLiveCalendar?: any }} params
 */
export async function hydrateWorkshopTicketConfirm({
  event,
  wallet = null,
  pool = null,
  ownerId = null,
  attendeePrefill = {},
  loadLiveCalendar = null,
}) {
  const [canWriteCalendar, cal] = await Promise.all([
    readCalendarWriteCapability(pool, ownerId),
    pool && ownerId && event?.startsAt
      ? evaluateEventAgainstCalendarAndTravel(pool, ownerId, event, new Date(), {
          loadLiveCalendar,
        }).catch(() => null)
      : Promise.resolve(null),
  ])
  const items = Array.isArray(event.items) ? event.items : []
  const picked = items.find((item) => item.available) ??
    items[0] ?? {
      id: 1,
      name: 'Vé tiêu chuẩn',
      amountVnd: event.defaultPriceVnd ?? 0,
      available: Boolean(event.available),
      availableNumber: typeof event.availableNumber === 'number' ? event.availableNumber : null,
    }

  const selectedItem = {
    itemId: Number(picked.id),
    itemName: String(picked.name || 'Vé tiêu chuẩn').slice(0, 160),
    amountVnd: Number(picked.amountVnd ?? event.defaultPriceVnd ?? 0),
    currency: 'VND',
    available: Boolean(picked.available && event.available),
    availableNumber: typeof picked.availableNumber === 'number' ? picked.availableNumber : null,
  }

  const soldOut = !selectedItem.available || selectedItem.availableNumber === 0
  const idempotencyKey = `ws:${event.slug}:${selectedItem.itemId}:${Date.now().toString(36)}`
  const announcement =
    typeof event.announcement === 'string' && event.announcement.trim()
      ? event.announcement.trim().slice(0, 320)
      : null
  const calendarFit = cal
    ? {
        status:
          cal.status === 'overlap'
            ? 'conflict'
            : cal.status === 'tight_transfer'
              ? 'tight'
              : 'free',
        reason:
          'reason' in cal && typeof cal.reason === 'string' && cal.reason.trim()
            ? cal.reason.trim().slice(0, 240)
            : cal.status === 'clear'
              ? 'Không trùng lịch cá nhân'
              : null,
      }
    : undefined

  const confirmWidget = {
    id: `w_ws_confirm_${sanitizeIdPart(event.slug)}`,
    type: 'workshop.ticket_confirm',
    domain: 'workshop',
    source: 'sandbox',
    sourceDetail: 'Pretix',
    version: 1,
    title: 'Xác nhận đăng ký Sự kiện',
    subtitle:
      `${event.name} · ${soldOut ? 'Hết chỗ' : selectedItem.availableNumber !== null ? `Còn ${selectedItem.availableNumber} chỗ` : 'Đang mở'}`.slice(
        0,
        160,
      ),
    data: {
      eventSlug: String(event.slug),
      eventName: String(event.name || event.slug).slice(0, 200),
      eventLocation: event.location ? String(event.location).slice(0, 300) : null,
      startsAt: event.startsAt ? safeIso(event.startsAt) : null,
      endsAt: event.endsAt ? safeIso(event.endsAt) : null,
      selectedItem,
      availableItems: items.slice(0, 8).map((item) => ({
        itemId: Number(item.id),
        itemName: String(item.name || 'Vé').slice(0, 160),
        amountVnd: Number(item.amountVnd ?? 0),
        available: Boolean(item.available),
        availableNumber: typeof item.availableNumber === 'number' ? item.availableNumber : null,
      })),
      attendeePrefill: {
        name: attendeePrefill?.name ? String(attendeePrefill.name).slice(0, 120) : null,
        email: attendeePrefill?.email ? String(attendeePrefill.email).slice(0, 160) : null,
      },
      calendarWriteEligible: canWriteCalendar,
      stripeRequired: selectedItem.amountVnd > 0,
      ...(announcement ? { announcement } : {}),
      ...(calendarFit ? { calendarFit } : {}),
    },
    hitlActions: [
      {
        id: 'ws-confirm-register',
        kind: 'api',
        label: soldOut ? 'Hết chỗ' : 'Xác nhận giữ chỗ',
        variant: 'primary',
        icon: 'ticket',
        disabled: soldOut,
        ...(soldOut
          ? {
              guardCode: 'QUOTA_EXHAUSTED',
              disabledReason: 'Hạng vé này hiện đã hết chỗ trên Pretix.',
            }
          : {}),
        request: {
          method: 'POST',
          endpoint: '/api/workshop/registrations',
          body: {
            eventSlug: String(event.slug),
            itemId: selectedItem.itemId,
          },
          inputFields: [
            {
              name: 'attendeeName',
              label: 'Họ và tên tham dự',
              inputType: 'text',
              required: true,
              placeholder: 'Nguyễn Minh Anh',
              defaultValue: attendeePrefill?.name ?? null,
              maxLength: 120,
            },
            {
              name: 'attendeeEmail',
              label: 'Email nhận vé',
              inputType: 'email',
              required: true,
              placeholder: 'ban@example.org',
              defaultValue: attendeePrefill?.email ?? null,
              maxLength: 160,
            },
          ],
          idempotencyKey,
          sessionBound: true,
        },
        onSuccess: {
          kind: 'navigate',
          targetPath: '/workshop',
          successMessage: 'Đã tạo đơn đăng ký sự kiện trên Pretix.',
        },
        onConflict: 'reload_widget',
      },
      {
        id: 'ws-open-list',
        kind: 'navigate',
        label: 'Mở trang Sự kiện',
        variant: 'ghost',
        icon: 'external',
        disabled: false,
        href: '/workshop',
        external: false,
      },
    ],
  }

  const widgets = [confirmWidget]
  let walletSummary = ''
  if (selectedItem.amountVnd > 0) {
    const resolvedWallet =
      wallet ?? (pool && ownerId ? await readWallet(pool, ownerId).catch(() => null) : null)
    const walletCheck = computeAvailableWalletVnd(resolvedWallet)
    if (
      resolvedWallet &&
      (walletCheck.availableVnd === null ||
        selectedItem.amountVnd > walletCheck.availableVnd ||
        walletCheck.availableVnd - selectedItem.amountVnd < 150_000 ||
        walletCheck.bills7dVnd > 0)
    ) {
      const budgetWidget = buildFinanceBudgetBarWidget({
        subjectKind: 'workshop_ticket',
        subjectLabel: event.name,
        itemCostVnd: selectedItem.amountVnd,
        wallet: resolvedWallet,
      })
      widgets.push(budgetWidget)
      walletSummary = ` · Đối chiếu ví: ${budgetWidget.data.verdict}${budgetWidget.data.shortfallVnd ? ` (thiếu ${formatVnd(budgetWidget.data.shortfallVnd)})` : ''}`
    }
  }

  const factsSummary = `Phiếu chốt vé ${event.name} (${selectedItem.amountVnd === 0 ? '0 ₫' : formatVnd(selectedItem.amountVnd)}, ${soldOut ? 'hết chỗ' : `còn ${selectedItem.availableNumber ?? 'nhiều'} chỗ`})${walletSummary}.`
  return { widgets, factsSummary }
}

/**
 * @param {{ registration: any, pool?: any, ownerId?: string | null }} params
 */
export async function hydrateWorkshopRegistrationResult({
  registration,
  pool = null,
  ownerId = null,
}) {
  const regId = String(registration.id)
  const status = String(registration.status || 'pending')
  const amountVnd = Number(registration.amountVnd ?? 0)
  const needsStripe = amountVnd > 0 && ['pending', 'pending_payment', 'reserved'].includes(status)
  const canCancel = !['cancelled', 'canceled', 'expired'].includes(status)
  const canWriteCalendar = await readCalendarWriteCapability(pool, ownerId)

  const hitlActions = []
  if (needsStripe) {
    hitlActions.push({
      id: 'ws-pay-stripe',
      kind: 'api',
      label: `Thanh toán thử ${formatVnd(amountVnd)}`,
      variant: 'primary',
      icon: 'wallet',
      disabled: false,
      request: {
        method: 'POST',
        endpoint: '/api/payments/checkout',
        body: {
          mode: 'workshop',
          registrationId: regId,
        },
        idempotencyKey: `pay_ws_${regId}`,
        sessionBound: true,
      },
      onSuccess: {
        kind: 'redirect_external',
        successMessage: 'Đang mở cổng thanh toán Stripe…',
      },
      onConflict: 'reload_widget',
    })
  }

  if (canCancel) {
    hitlActions.push({
      id: 'ws-cancel-reg',
      kind: 'api',
      label: 'Hủy đơn',
      variant: 'danger',
      icon: 'alert',
      disabled: false,
      request: {
        method: 'POST',
        endpoint: `/api/workshop/registrations/${regId.toLowerCase()}/cancel`,
        body: {},
        idempotencyKey: `cancel_ws_${regId}`,
        sessionBound: true,
      },
      confirmPrompt: {
        title: 'Xác nhận hủy đơn sự kiện?',
        body: 'PAPA sẽ đánh dấu hồ sơ đăng ký này là đã hủy.',
        confirmLabel: 'Hủy đơn',
        cancelLabel: 'Giữ lại',
      },
      onSuccess: {
        kind: 'refresh_thread',
        successMessage: 'Đã hủy đơn sự kiện.',
      },
      onConflict: 'reload_widget',
    })
  }

  hitlActions.push({
    id: 'ws-open-detail',
    kind: 'navigate',
    label: 'Mở hồ sơ sự kiện',
    variant: 'ghost',
    icon: 'ticket',
    disabled: false,
    href: `/workshop/${regId}`,
    external: false,
  })

  const regWidget = {
    id: `w_ws_reg_${sanitizeIdPart(regId)}`,
    type: 'workshop.registration_result',
    domain: 'workshop',
    source: 'sandbox',
    sourceDetail: 'Pretix',
    version: 1,
    title: status === 'confirmed' ? 'Hồ sơ Sự kiện đã xác nhận' : 'Hồ sơ đăng ký Sự kiện',
    subtitle:
      `${registration.eventName}${registration.pretixOrderCode ? ` · Mã ${registration.pretixOrderCode}` : ''}`.slice(
        0,
        160,
      ),
    caseRef: {
      caseKind: 'workshop',
      caseId: regId,
      path: `/workshop/${regId}`,
    },
    data: {
      registrationId: regId,
      eventSlug: String(registration.eventSlug),
      eventName: String(registration.eventName).slice(0, 200),
      eventLocation: registration.eventLocation
        ? String(registration.eventLocation).slice(0, 300)
        : null,
      startsAt: registration.startsAt ? safeIso(registration.startsAt) : null,
      endsAt: registration.endsAt ? safeIso(registration.endsAt) : null,
      itemName: registration.itemName ? String(registration.itemName).slice(0, 160) : null,
      amountVnd,
      currency: 'VND',
      pretixOrderCode: registration.pretixOrderCode ? String(registration.pretixOrderCode) : null,
      pretixStatus: registration.pretixStatus ? String(registration.pretixStatus) : null,
      status,
      attendeeName: registration.attendeeName
        ? String(registration.attendeeName).slice(0, 120)
        : null,
      attendeeEmail: null,
      calendarSynced: Boolean(registration.calendarSyncedAt),
      createdAt: safeIso(registration.createdAt),
    },
    hitlActions: hitlActions.slice(0, 4),
  }

  const widgets = [regWidget]
  if (status === 'confirmed' && !registration.calendarSyncedAt && registration.startsAt) {
    widgets.push(
      await proposeCalendarEventDraft({
        ...workshopDiffParams({
          operation: 'create',
          canWriteCalendar,
          linkedRegistrationId: regId,
          requestId: regId,
          after: {
            title: String(registration.eventName).slice(0, 300),
            startAt: safeIso(registration.startsAt),
            endAt: registration.endsAt
              ? safeIso(registration.endsAt)
              : addTwoHoursIso(registration.startsAt),
            location: registration.eventLocation
              ? String(registration.eventLocation).slice(0, 1000)
              : '',
          },
        }),
        pool,
        recipient: ownerId,
      }),
    )
  }

  const factsSummary = `${registration.eventName} (mã ${registration.pretixOrderCode ?? 'chưa cấp'}, trạng thái ${status}, ${amountVnd === 0 ? '0 ₫' : formatVnd(amountVnd)}).`
  return { widgets, factsSummary }
}

/**
 * @param {{ registration: any, conflict: any, previousSchedule: { startsAt: string, endsAt: string }, newSchedule: { startsAt: string, endsAt: string }, pool?: any, ownerId?: string | null }} params
 */
export async function hydrateWorkshopScheduleChange({
  registration,
  conflict,
  previousSchedule,
  newSchedule,
  pool = null,
  ownerId = null,
}) {
  const regId = String(registration.id)
  const canWriteCalendar = await readCalendarWriteCapability(pool, ownerId)
  const appt = conflict?.appointment ?? null
  const overlapMinutes =
    appt && newSchedule
      ? Math.max(
          0,
          Math.round(
            (Math.min(Date.parse(newSchedule.endsAt), Date.parse(appt.endAt)) -
              Math.max(Date.parse(newSchedule.startsAt), Date.parse(appt.startAt))) /
              60_000,
          ),
        )
      : null

  const schedWidget = {
    id: `w_ws_sched_${sanitizeIdPart(regId)}`,
    type: 'workshop.schedule_change',
    domain: 'workshop',
    source: 'sandbox',
    sourceDetail: 'Pretix',
    version: 1,
    title: appt
      ? `Trùng lịch Sự kiện · ${appt.title}`.slice(0, 120)
      : 'Cảnh báo trùng lịch Sự kiện',
    subtitle:
      `${registration.eventSlug}${registration.pretixOrderCode ? ` · Đơn ${registration.pretixOrderCode}` : ''}`.slice(
        0,
        160,
      ),
    caseRef: {
      caseKind: 'workshop',
      caseId: regId,
      path: `/workshop/${regId}`,
    },
    proactive: {
      whyNow: (
        conflict?.reason || 'Lịch cá nhân vừa có thay đổi đè lên khung giờ sự kiện đã đăng ký.'
      ).slice(0, 240),
      urgency: 'urgent',
      trigger: 'calendar_sync',
      expiresAt: newSchedule?.startsAt ?? null,
    },
    data: {
      registrationId: regId,
      eventSlug: String(registration.eventSlug),
      eventName: String(registration.eventName).slice(0, 200),
      pretixOrderCode: registration.pretixOrderCode ? String(registration.pretixOrderCode) : null,
      location: registration.eventLocation
        ? String(registration.eventLocation).slice(0, 300)
        : null,
      previousSchedule,
      newSchedule,
      changedAt: new Date().toISOString(),
      changeSummary: (newSchedule?.startsAt && newSchedule?.endsAt
        ? `Khung giờ: ${vietnamShortFmt.format(new Date(newSchedule.startsAt))} – ${vietnamShortFmt.format(new Date(newSchedule.endsAt))}`
        : 'Khung giờ sự kiện đang trùng hoặc sát lịch cá nhân.'
      ).slice(0, 240),
      calendarConflict: {
        hasConflict: Boolean(appt),
        severity:
          conflict?.status === 'overlap'
            ? 'overlap'
            : conflict?.status === 'tight_transfer'
              ? 'tight_buffer'
              : 'none',
        conflictingEvent: appt
          ? {
              caseId: String(appt.id),
              title: String(appt.title).slice(0, 300),
              startsAt: safeIso(appt.startAt),
              endsAt: safeIso(appt.endAt),
              location: appt.location ? String(appt.location).slice(0, 300) : null,
              source: 'live',
            }
          : null,
        overlapMinutes,
      },
      suggestedAlternatives: [
        ...(appt
          ? [
              {
                kind: 'reschedule_calendar',
                label: 'Dời cuộc hẹn sang sau giờ sự kiện',
                detail: `Xem trước đề xuất chuyển "${String(appt.title).slice(0, 80)}" sang khung giờ trống ngay sau sự kiện.`,
              },
            ]
          : []),
        {
          kind: 'view_workshop',
          label: 'Mở hồ sơ để đổi suất hoặc hủy đơn',
          detail: 'Xem suất thay thế không trùng lịch hoặc sao chép lời nhắn báo bận.',
        },
      ],
    },
    hitlActions: [
      {
        id: 'ws-open-reg-case',
        kind: 'navigate',
        label: 'Mở hồ sơ sự kiện',
        variant: 'secondary',
        icon: 'ticket',
        disabled: false,
        href: `/workshop/${regId}`,
        external: false,
      },
      ...(appt
        ? [
            {
              id: 'appt-open-conflict',
              kind: 'navigate',
              label: 'Xem cuộc hẹn trùng',
              variant: 'secondary',
              icon: 'calendar',
              disabled: false,
              href: `/ca-nhan/cuoc-hen/${appt.id}`,
              external: false,
            },
          ]
        : []),
    ],
  }

  const widgets = [schedWidget]
  if (appt) {
    widgets.push(
      await proposeCalendarEventDraft({
        ...workshopDiffParams({
          operation: 'update',
          caseId: String(appt.id),
          canWriteCalendar,
          linkedRegistrationId: regId,
          before: {
            title: String(appt.title).slice(0, 300),
            startAt: safeIso(appt.startAt),
            endAt: safeIso(appt.endAt),
            location: appt.location ? String(appt.location).slice(0, 1000) : '',
          },
          after: {
            title: String(appt.title).slice(0, 300),
            startAt: safeIso(newSchedule.endsAt),
            endAt: addTwoHoursIso(newSchedule.endsAt),
            location: appt.location ? String(appt.location).slice(0, 1000) : '',
          },
        }),
        pool,
        recipient: ownerId,
      }),
    )
  }

  return {
    widgets,
    factsSummary: `Cảnh báo lịch sự kiện ${registration.eventName}: ${conflict?.reason || 'có xung đột lịch'}.`,
  }
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Parse a YYYY-MM-DD (Vietnam +07:00) or ISO timestamp boundary into epoch ms.
 * @param {string | undefined | null} value
 * @param {'start' | 'end'} boundary
 */
function parseDateBoundaryMs(value, boundary) {
  if (typeof value !== 'string' || !value.trim()) return null
  const raw = value.trim()
  if (DATE_ONLY_RE.test(raw)) {
    const ms = Date.parse(`${raw}T${boundary === 'start' ? '00:00:00.000' : '23:59:59.999'}+07:00`)
    return Number.isFinite(ms) ? ms : null
  }
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : null
}

/**
 * @param {any[]} events
 * @param {{ query?: string, maxPriceVnd?: number, onlyAvailable?: boolean, fromDate?: string, toDate?: string }} [filters]
 */
export function filterWorkshopEvents(
  events,
  { query, maxPriceVnd, onlyAvailable, fromDate, toDate } = {},
) {
  const normalizedQuery = query ? normalizeText(query) : ''
  const fromMs = parseDateBoundaryMs(fromDate, 'start')
  const toMs = parseDateBoundaryMs(toDate, 'end')
  return (events ?? []).filter((event) => {
    if (onlyAvailable && !event.available) return false
    if (
      maxPriceVnd !== undefined &&
      event.defaultPriceVnd !== null &&
      event.defaultPriceVnd > maxPriceVnd
    )
      return false
    if (fromMs !== null || toMs !== null) {
      const startMs = event.startsAt ? Date.parse(event.startsAt) : NaN
      if (!Number.isFinite(startMs)) return false
      const parsedEnd = event.endsAt ? Date.parse(event.endsAt) : NaN
      const endMs = Number.isFinite(parsedEnd) ? parsedEnd : startMs
      if (fromMs !== null && endMs < fromMs) return false
      if (toMs !== null && startMs > toMs) return false
    }
    if (normalizedQuery) {
      const hay = normalizeText(`${event.name} ${event.slug} ${event.location ?? ''}`)
      if (!hay.includes(normalizedQuery)) return false
    }
    return true
  })
}
