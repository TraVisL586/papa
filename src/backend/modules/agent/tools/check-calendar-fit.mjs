import { z } from 'zod'
import { buildPlan, destinationFromCalendar } from '../../appointments/travel.mjs'

export const checkCalendarFitInputSchema = z
  .object({
    pool: z.unknown().nullable().optional(),
    recipient: z.string().min(1).nullable().optional(),
    event: z.record(z.unknown()).nullable().optional(),
    detourMinutes: z.number().finite().nonnegative().max(480).default(25),
    now: z.instanceof(Date).optional(),
    externalEvents: z.array(z.unknown()).optional(),
    loadLiveCalendar: z.function().nullable().optional(),
    excludeAppointmentIds: z
      .union([z.string(), z.array(z.string())])
      .nullable()
      .optional(),
    calendarSource: z.string().nullable().optional(),
    eventLabel: z.string().min(1).max(80).default('workshop'),
  })
  .passthrough()

const VIETNAM_TZ = 'Asia/Ho_Chi_Minh'
const DATE_TIME_NO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/
const DEFAULT_DURATION_MS = 2 * 60 * 60 * 1000
const TIGHT_WINDOW_MS = 90 * 60 * 1000
const DEFAULT_TRANSFER_MINUTES = 30
const DEFAULT_BUFFER_MINUTES = 10

function parseTimestampMs(value) {
  if (typeof value !== 'string' || !value.trim()) return NaN
  const trimmed = value.trim()
  return Date.parse(DATE_TIME_NO_OFFSET_RE.test(trimmed) ? `${trimmed}+07:00` : trimmed)
}

const calendarLoaders = new WeakMap()

/**
 * Bind a session-scoped live calendar reader (`recipient => CalendarResult`) to a Fastify app instance.
 * @param {any} app
 * @param {(recipient: string, signal?: AbortSignal) => Promise<any>} loader
 */
export function registerCalendarLoader(app, loader) {
  if (app && typeof app === 'object' && typeof loader === 'function') {
    calendarLoaders.set(app, loader)
  }
}

/**
 * Retrieve the live calendar reader registered for a Fastify app instance, if any.
 * @param {any} app
 * @returns {((recipient: string, signal?: AbortSignal) => Promise<any>) | null}
 */
export function getCalendarLoader(app) {
  return app && typeof app === 'object' ? (calendarLoaders.get(app) ?? null) : null
}

const vietnamTime = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: VIETNAM_TZ,
})

const vietnamDate = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: VIETNAM_TZ,
})

/**
 * All-day events (`allDayDate`) represent non-travel day banners rather than fixed hourly slots,
 * so they do not hard-block timed appointments and are surfaced separately via `allDayEvents`.
 */
function isBlockingAppointment(row) {
  const evt = row?.event
  if (!evt || typeof evt !== 'object') return false
  if (evt.status === 'cancelled') return false
  if (evt.allDayDate) return false
  if (!evt.startAt || !evt.endAt) return false
  const startMs = Date.parse(evt.startAt)
  const endMs = Date.parse(evt.endAt)
  return Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
}

function caseIdFromPath(casePath) {
  if (typeof casePath !== 'string' || !casePath.includes('/')) return null
  const tail = casePath.split('/').at(-1)?.trim()
  return tail || null
}

function toAppointmentRow(item) {
  if (!item || typeof item !== 'object') return null
  if (item.event && typeof item.event === 'object') {
    const evt = item.event
    const id = item.id ?? caseIdFromPath(evt.casePath) ?? evt.id ?? null
    if (!id) return null
    return {
      id: String(id),
      version: Number(item.version ?? evt.caseVersion ?? 1),
      source: item.source ?? evt.source ?? 'google',
      event: evt,
      origin: item.origin ?? null,
      destination: item.destination ?? null,
      plan: item.plan ?? null,
    }
  }
  const caseId = caseIdFromPath(item.casePath)
  const id = caseId ?? (typeof item.id === 'string' && item.id.trim() ? item.id.trim() : null)
  if (!id) return null
  return {
    id,
    version: Number(item.caseVersion ?? item.version ?? 1),
    source: item.source ?? 'google',
    event: item,
    origin: null,
    destination: null,
    plan: null,
  }
}

function sameSchedule(a, b) {
  return (
    (a?.startAt ?? null) === (b?.startAt ?? null) &&
    (a?.endAt ?? null) === (b?.endAt ?? null) &&
    (a?.location ?? '') === (b?.location ?? '') &&
    (a?.status ?? '') === (b?.status ?? '')
  )
}

function mergeCalendarRows(dbRows, liveItems) {
  if (!liveItems.length) return dbRows
  const merged = dbRows.map((row) => ({ ...row }))
  const byCaseId = new Map()
  const byCasePath = new Map()
  const byEventId = new Map()

  const indexRow = (row, idx) => {
    if (row.id) byCaseId.set(String(row.id), idx)
    if (row.event?.casePath) byCasePath.set(row.event.casePath, idx)
    if (row.event?.id) byEventId.set(String(row.event.id), idx)
  }

  merged.forEach(indexRow)

  for (const rawItem of liveItems) {
    const live = toAppointmentRow(rawItem)
    if (!live) continue
    const liveCasePath = live.event?.casePath
    const liveEventId = live.event?.id ? String(live.event.id) : null
    const existingIdx =
      byCaseId.get(String(live.id)) ??
      (liveCasePath ? byCasePath.get(liveCasePath) : undefined) ??
      (liveEventId ? byEventId.get(liveEventId) : undefined)

    if (existingIdx !== undefined) {
      const existing = merged[existingIdx]
      const keepPlan = sameSchedule(existing.event, live.event)
      const updated = {
        ...existing,
        version: Math.max(Number(existing.version ?? 1), Number(live.version ?? 1)),
        source: existing.source ?? live.source,
        event: { ...existing.event, ...live.event },
        plan: keepPlan ? (existing.plan ?? live.plan ?? null) : (live.plan ?? null),
      }
      merged[existingIdx] = updated
      indexRow(updated, existingIdx)
    } else {
      const nextIdx = merged.length
      merged.push(live)
      indexRow(live, nextIdx)
    }
  }

  return merged
}

async function resolveLiveEvents({ recipient, externalEvents, loadLiveCalendar }) {
  const collected = Array.isArray(externalEvents) ? [...externalEvents] : []
  if (typeof loadLiveCalendar === 'function' && recipient) {
    try {
      const loaded = await loadLiveCalendar(recipient)
      if (Array.isArray(loaded)) {
        collected.push(...loaded)
      } else if (loaded && typeof loaded === 'object' && Array.isArray(loaded.events)) {
        const isLivePayload =
          loaded.status === 'connected' ||
          loaded.source === 'google' ||
          (!loaded.status && !loaded.source)
        if (isLivePayload) {
          collected.push(...loaded.events)
        } else {
          // Include user-created in-app (`practice`) events while keeping static demo fixtures out of live cross-checks.
          collected.push(
            ...loaded.events.filter(
              (evt) => evt && typeof evt === 'object' && evt.practice === true,
            ),
          )
        }
      }
    } catch {
      // Silently fall back to cached appointment_cases when Google Calendar is unavailable.
    }
  }
  return collected
}

async function loadCandidateCalendarRows({
  pool,
  recipient,
  externalEvents,
  loadLiveCalendar,
  includePreferences = false,
  calendarSource = null,
}) {
  const dbPromise =
    pool && recipient
      ? Promise.all([
          pool.query(
            'SELECT id, version, source, event, origin, destination, plan FROM appointment_cases WHERE recipient = $1',
            [recipient],
          ),
          includePreferences
            ? pool
                .query('SELECT origin FROM appointment_preferences WHERE recipient = $1', [
                  recipient,
                ])
                .catch(() => ({ rows: [] }))
            : Promise.resolve({ rows: [] }),
        ]).catch((error) => {
          if (error?.code === '42P01') return 'table-missing'
          throw error
        })
      : Promise.resolve([{ rows: [] }, { rows: [] }])

  const [dbResult, liveEvents] = await Promise.all([
    dbPromise,
    resolveLiveEvents({ recipient, externalEvents, loadLiveCalendar }),
  ])

  if (dbResult === 'table-missing') {
    if (!liveEvents.length) return { tableMissing: true, rows: [], prefOrigin: null }
    return { tableMissing: false, rows: mergeCalendarRows([], liveEvents), prefOrigin: null }
  }

  const [casesRes, prefRes] = dbResult
  const dbRows =
    calendarSource === 'google'
      ? casesRes.rows.filter((row) => row?.source !== 'sample' || row?.event?.practice === true)
      : casesRes.rows
  const mergedRows = mergeCalendarRows(dbRows, liveEvents)
  return {
    tableMissing: false,
    rows: mergedRows,
    prefOrigin: prefRes.rows[0]?.origin ?? null,
  }
}

function filterExcludedRows(rows, excludeAppointmentIds) {
  if (!excludeAppointmentIds) return rows
  const excluded = new Set(
    (Array.isArray(excludeAppointmentIds) ? excludeAppointmentIds : [excludeAppointmentIds])
      .filter(Boolean)
      .map((value) => String(value)),
  )
  if (!excluded.size) return rows
  return rows.filter((row) => {
    if (excluded.has(String(row.id))) return false
    if (row.event?.id && excluded.has(String(row.event.id))) return false
    const pathId = caseIdFromPath(row.event?.casePath)
    if (pathId && excluded.has(pathId)) return false
    return true
  })
}

function collectSameDayAllDayEvents(rows, targetMs) {
  if (!Number.isFinite(targetMs)) return []
  const targetDay = vietnamDate.format(new Date(targetMs))
  const seen = new Set()
  const notes = []
  for (const row of rows) {
    const evt = row?.event
    if (!evt || evt.status === 'cancelled' || evt.allDayDate !== targetDay) continue
    const key = `${evt.allDayDate}:${evt.title ?? row.id}`
    if (seen.has(key)) continue
    seen.add(key)
    notes.push({
      id: row.id,
      title: evt.title || 'Sự kiện cả ngày',
      allDayDate: evt.allDayDate,
      source: (row.source ?? evt.source) === 'google' ? 'live' : 'simulated',
    })
  }
  return notes
}

export async function evaluateEventAgainstCalendarAndTravel(
  pool,
  recipient,
  event,
  now = new Date(),
  options = {},
) {
  const {
    externalEvents,
    loadLiveCalendar,
    excludeAppointmentIds,
    calendarSource = null,
    eventLabel = 'workshop',
  } = options ?? {}
  if (
    (!pool && !externalEvents?.length && typeof loadLiveCalendar !== 'function') ||
    !recipient ||
    !event?.startsAt
  ) {
    return { status: 'clear', rainProbability: null }
  }
  const wsStartMs = parseTimestampMs(event.startsAt)
  if (!Number.isFinite(wsStartMs)) {
    return { status: 'clear', rainProbability: null }
  }
  const parsedEndMs = event.endsAt ? parseTimestampMs(event.endsAt) : NaN
  const wsEndMs =
    Number.isFinite(parsedEndMs) && parsedEndMs > wsStartMs
      ? parsedEndMs
      : wsStartMs + DEFAULT_DURATION_MS
  const targetLabel =
    typeof event?.label === 'string' && event.label.trim() ? event.label.trim() : eventLabel
  const targetOnline = event?.online === true || event?.status === 'online'

  const { tableMissing, rows, prefOrigin } = await loadCandidateCalendarRows({
    pool,
    recipient,
    externalEvents,
    loadLiveCalendar,
    includePreferences: true,
    calendarSource,
  })
  if (tableMissing) {
    return { status: 'clear', rainProbability: null }
  }

  const candidateRows = filterExcludedRows(rows, excludeAppointmentIds)
  const allDayEvents = collectSameDayAllDayEvents(candidateRows, wsStartMs)
  const extra = allDayEvents.length ? { allDayEvents } : {}
  const blocking = candidateRows
    .filter(isBlockingAppointment)
    .sort((a, b) => Date.parse(a.event.startAt) - Date.parse(b.event.startAt))

  for (const row of blocking) {
    const apptStartMs = Date.parse(row.event.startAt)
    const apptEndMs = Date.parse(row.event.endAt)
    if (apptStartMs < wsEndMs && apptEndMs > wsStartMs) {
      return {
        status: 'overlap',
        conflictKind: 'overlap',
        appointment: {
          id: row.id,
          version: Number(row.version ?? 1),
          title: row.event.title || 'Cuộc hẹn trên lịch',
          startAt: row.event.startAt,
          endAt: row.event.endAt,
          location: row.event.location || null,
        },
        reason: `Trùng giờ trực tiếp với lịch "${row.event.title || 'Cuộc hẹn'}" (${vietnamTime.format(new Date(apptStartMs))} – ${vietnamTime.format(new Date(apptEndMs))}).`,
        rainProbability: null,
        ...extra,
      }
    }
  }

  const physicalBlocking = targetOnline
    ? []
    : blocking.filter((row) => row.event.status !== 'online')

  const preceding = physicalBlocking
    .filter((row) => {
      const apptEndMs = Date.parse(row.event.endAt)
      return apptEndMs <= wsStartMs && wsStartMs - apptEndMs <= TIGHT_WINDOW_MS
    })
    .sort((a, b) => Date.parse(b.event.endAt) - Date.parse(a.event.endAt))[0]

  if (preceding) {
    const apptEndMs = Date.parse(preceding.event.endAt)
    const gapMinutes = Math.max(0, Math.floor((wsStartMs - apptEndMs) / 60_000))
    const wsDest = event.location ? destinationFromCalendar(event.location) : null
    const apptOrigin =
      preceding.destination ??
      (preceding.event.location ? destinationFromCalendar(preceding.event.location) : null) ??
      prefOrigin

    let neededMinutes = DEFAULT_TRANSFER_MINUTES + DEFAULT_BUFFER_MINUTES
    let rainProbability = null
    let etaMinutes = null
    let bufferMinutes = null

    if (wsDest && apptOrigin) {
      try {
        const plan = await buildPlan(
          {
            startAt: new Date(wsStartMs).toISOString(),
            status: 'in-person',
            location: event.location || '',
          },
          apptOrigin,
          wsDest,
          { now: now.getTime(), sample: preceding.source === 'sample' },
        )
        if (plan?.kind === 'travel') {
          etaMinutes = plan.etaMinutes
          bufferMinutes = plan.bufferMinutes
          rainProbability = plan.rainProbability ?? null
          neededMinutes = etaMinutes + bufferMinutes
        }
      } catch {
        // Fallback to conservative travel estimate when route source is temporarily unavailable.
      }
    }

    if (gapMinutes < neededMinutes) {
      const rainNote =
        rainProbability !== null && rainProbability >= 40
          ? ` Dự báo có ${rainProbability}% khả năng mưa.`
          : ''
      return {
        status: 'tight_transfer',
        conflictKind: 'tight_transfer',
        gapMinutes,
        neededMinutes,
        etaMinutes,
        bufferMinutes,
        rainProbability,
        appointment: {
          id: preceding.id,
          version: Number(preceding.version ?? 1),
          title: preceding.event.title || 'Cuộc hẹn liền kề',
          startAt: preceding.event.startAt,
          endAt: preceding.event.endAt,
          location: preceding.event.location || null,
        },
        reason: `Lịch "${preceding.event.title || 'Cuộc hẹn'}" kết thúc chỉ trước giờ ${targetLabel} ${gapMinutes} phút (cần khoảng ${neededMinutes} phút di chuyển + dự phòng).${rainNote}`,
        ...extra,
      }
    }

    if (rainProbability !== null && rainProbability >= 40) {
      return {
        status: 'ok_with_rain_warning',
        gapMinutes,
        neededMinutes,
        etaMinutes,
        bufferMinutes,
        rainProbability,
        reason: `Có ${rainProbability}% khả năng mưa vào giờ bắt đầu ${targetLabel}.`,
        ...extra,
      }
    }
  }

  const following = physicalBlocking
    .filter((row) => {
      const apptStartMs = Date.parse(row.event.startAt)
      return apptStartMs >= wsEndMs && apptStartMs - wsEndMs <= TIGHT_WINDOW_MS
    })
    .sort((a, b) => Date.parse(a.event.startAt) - Date.parse(b.event.startAt))[0]

  if (following) {
    const apptStartMs = Date.parse(following.event.startAt)
    const gapMinutes = Math.max(0, Math.floor((apptStartMs - wsEndMs) / 60_000))
    const origin = (event.location ? destinationFromCalendar(event.location) : null) ?? prefOrigin
    const dest =
      following.destination ??
      (following.event.location ? destinationFromCalendar(following.event.location) : null)
    let neededMinutes = DEFAULT_TRANSFER_MINUTES + DEFAULT_BUFFER_MINUTES
    let rainProbability = null
    let etaMinutes = null
    let bufferMinutes = null

    if (origin && dest) {
      try {
        const plan = await buildPlan(
          {
            startAt: following.event.startAt,
            status: 'in-person',
            location: following.event.location || '',
          },
          origin,
          dest,
          { now: now.getTime(), sample: following.source === 'sample' },
        )
        if (plan?.kind === 'travel') {
          etaMinutes = plan.etaMinutes
          bufferMinutes = plan.bufferMinutes
          rainProbability = plan.rainProbability ?? null
          neededMinutes = etaMinutes + bufferMinutes
        }
      } catch {
        // Fallback to conservative travel estimate when route source is temporarily unavailable.
      }
    }

    if (gapMinutes < neededMinutes) {
      const rainNote =
        rainProbability !== null && rainProbability >= 40
          ? ` Dự báo có ${rainProbability}% khả năng mưa.`
          : ''
      return {
        status: 'tight_transfer',
        conflictKind: 'tight_transfer',
        gapMinutes,
        neededMinutes,
        etaMinutes,
        bufferMinutes,
        rainProbability,
        appointment: {
          id: following.id,
          version: Number(following.version ?? 1),
          title: following.event.title || 'Cuộc hẹn kế tiếp',
          startAt: following.event.startAt,
          endAt: following.event.endAt,
          location: following.event.location || null,
        },
        reason: `Lịch "${following.event.title || 'Cuộc hẹn'}" bắt đầu chỉ sau khi ${targetLabel} kết thúc ${gapMinutes} phút (cần khoảng ${neededMinutes} phút di chuyển + dự phòng).${rainNote}`,
        ...extra,
      }
    }
  }

  return { status: 'clear', rainProbability: null, ...extra }
}

/**
 * Shared calendar-fit check for Workshop, Shopping detours, Calendar proposals, and Finance cross-checks.
 * Merges cached `appointment_cases` with optional live Google Calendar events (`externalEvents` or `loadLiveCalendar`),
 * deduplicating by case/event ID and falling back silently to `appointment_cases` on calendar errors.
 * When `event` is omitted, inspects the nearest upcoming timed appointment against `detourMinutes`.
 * @param {{
 *   pool?: any,
 *   recipient?: string | null,
 *   event?: any,
 *   detourMinutes?: number,
 *   now?: Date,
 *   externalEvents?: any[],
 *   loadLiveCalendar?: ((recipient: string) => Promise<any>) | null,
 *   excludeAppointmentIds?: string | string[] | null,
 * }} [params]
 */
export async function checkCalendarFit(rawParams = {}) {
  const parsed = checkCalendarFitInputSchema.safeParse(rawParams ?? {})
  const {
    pool = null,
    recipient = null,
    event = null,
    detourMinutes = 25,
    now = new Date(),
    externalEvents = undefined,
    loadLiveCalendar = undefined,
    excludeAppointmentIds = undefined,
    calendarSource = null,
    eventLabel = 'workshop',
  } = parsed.success ? parsed.data : {}
  if (!parsed.success) {
    return {
      available: false,
      status: 'unknown',
      reason: 'Tham số kiểm tra lịch chưa hợp lệ.',
      rainProbability: null,
    }
  }
  const hasLiveSource =
    (Array.isArray(externalEvents) && externalEvents.length > 0) ||
    typeof loadLiveCalendar === 'function'
  if ((!pool && !hasLiveSource) || !recipient) {
    return {
      available: false,
      status: 'unknown',
      reason: 'Chưa kết nối dữ liệu lịch cá nhân.',
      rainProbability: null,
    }
  }
  if (event?.startsAt) {
    const result = await evaluateEventAgainstCalendarAndTravel(pool, recipient, event, now, {
      externalEvents,
      loadLiveCalendar,
      excludeAppointmentIds,
      calendarSource,
      eventLabel,
    })
    return { available: true, ...result }
  }

  const { tableMissing, rows } = await loadCandidateCalendarRows({
    pool,
    recipient,
    externalEvents,
    loadLiveCalendar,
    calendarSource,
  })
  if (tableMissing) {
    return {
      available: false,
      status: 'unknown',
      reason: 'Chưa có bảng lịch cá nhân.',
      rainProbability: null,
    }
  }

  const candidateRows = filterExcludedRows(rows, excludeAppointmentIds)
  const nowMs = now.getTime()
  const allDayEvents = collectSameDayAllDayEvents(candidateRows, nowMs)
  const extra = allDayEvents.length ? { allDayEvents } : {}
  const upcoming = candidateRows
    .filter(isBlockingAppointment)
    .filter((row) => Date.parse(row.event.startAt) > nowMs)
    .sort((a, b) => Date.parse(a.event.startAt) - Date.parse(b.event.startAt))

  if (!upcoming.length) {
    return {
      available: true,
      status: 'clear',
      nextAppointment: null,
      reason: 'Không có cuộc hẹn sắp tới nào bị ảnh hưởng.',
      rainProbability: null,
      ...extra,
    }
  }

  const next = upcoming[0]
  const startMs = Date.parse(next.event.startAt)
  const minutesUntilStart = Math.max(0, Math.floor((startMs - nowMs) / 60_000))
  const etaMinutes = typeof next.plan?.etaMinutes === 'number' ? next.plan.etaMinutes : null
  const bufferMinutes =
    typeof next.plan?.bufferMinutes === 'number' ? next.plan.bufferMinutes : null
  const travelMinutes =
    etaMinutes !== null ? etaMinutes + (bufferMinutes ?? DEFAULT_BUFFER_MINUTES) : null
  const leaveAt = next.plan?.leaveAt ? Date.parse(next.plan.leaveAt) : null
  const minutesUntilDeparture =
    leaveAt && Number.isFinite(leaveAt) ? Math.floor((leaveAt - nowMs) / 60_000) : null
  const safeDetour =
    Number.isFinite(detourMinutes) && detourMinutes >= 0 ? Math.trunc(detourMinutes) : 25
  const tightForDetour =
    minutesUntilDeparture !== null
      ? minutesUntilDeparture < safeDetour
      : travelMinutes !== null
        ? minutesUntilStart < travelMinutes + safeDetour
        : minutesUntilStart < safeDetour + DEFAULT_TRANSFER_MINUTES

  return {
    available: true,
    status: tightForDetour ? 'tight_transfer' : 'clear',
    minutesUntilStart,
    minutesUntilDeparture,
    etaMinutes,
    bufferMinutes,
    rainProbability: next.plan?.rainProbability ?? null,
    nextAppointment: {
      id: next.id,
      title: next.event.title || 'Cuộc hẹn sắp tới',
      startAt: next.event.startAt,
      endAt: next.event.endAt,
      location: next.event.location || null,
      source: next.source === 'google' ? 'live' : 'simulated',
    },
    reason: tightForDetour
      ? `Cuộc hẹn "${next.event.title || 'Cuộc hẹn'}" bắt đầu lúc ${vietnamTime.format(new Date(startMs))}${next.plan?.leaveAt ? `, giờ nên xuất phát là ${vietnamTime.format(new Date(next.plan.leaveAt))}` : ''}; việc ghé thêm (${safeDetour} phút) có nguy cơ trễ giờ hẹn.`
      : `Cuộc hẹn tiếp theo "${next.event.title || 'Cuộc hẹn'}" lúc ${vietnamTime.format(new Date(startMs))} vẫn đủ khoảng trống nếu ghé thêm khoảng ${safeDetour} phút.`,
    ...extra,
  }
}
