import { draftCalendarChange, interpretCalendar, proposeCalendarEdit } from './calendar-model.mjs'
import { agentErrorStatus } from '../../harness/runtime.mjs'
import { checkCalendarFit } from '../../tools/check-calendar-fit.mjs'
import {
  appointmentWidgets,
  eventDetailWidget,
  scheduleOverviewWidget,
} from '../../../appointments/appointment-widgets.js'
import {
  proposeCalendarDiffWidget,
  proposeCreateCalendarDiffWidget,
} from '../../../appointments/calendar-widget.js'
import {
  appointmentSelfTravel,
  asksAppointmentAlternative,
  asksLateAppointmentFallback,
  asksRideBooking,
  calendarDraftFollowUp,
  calendarDraftWithdrawal,
  calendarWriteIntent,
  declinesRideReview,
  isAffirmative,
  isAppointmentFollowUp,
  isBatchCalendarCancelIntent,
  requestsAppointmentRecommendation,
} from '../../routing/scope.js'

const vietnam = 'Asia/Ho_Chi_Minh'
const dateTime = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: vietnam,
})
const timeOnly = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: vietnam,
})
const weekdayName = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', timeZone: vietnam })
const dateKey = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: vietnam,
})
const localHour = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  hourCycle: 'h23',
  timeZone: vietnam,
})
const plain = (text) =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
const startOf = (event) =>
  event.startAt ? dateTime.format(new Date(event.startAt)) : event.allDayDate
const wallTime = (iso) => new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(0, 16)
const dayPeriods = { sang: [0, 11], trua: [11, 13], chieu: [13, 18], toi: [18, 24] }

const unbackedWritePhrases = [
  'dang tao lich',
  'dang luu lich',
  'dang them lich',
  'da them lich',
  'da tao lich',
  'da xep lich',
  'da ghi lich',
]

function safeNarrative(text) {
  const normalized = text ? plain(text) : ''
  if (
    text &&
    !/(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\]\s*\()/i.test(text) &&
    !unbackedWritePhrases.some((phrase) => normalized.includes(phrase)) &&
    !/\bda (?:dat (?:chuyen )?xe|goi xe|gui (?:tin|email)|(?:huy|doi|doi gio|sua|luu) (?:lich|cuoc hen|chuyen xe))\b/.test(
      normalized,
    )
  )
    return text
}

const narrativeTitle = (event) => safeNarrative(event.title) ?? 'Cuộc hẹn này'

function isPracticeEvent(event) {
  return event?.practice === true
}

function isEditableCalendarRow(row) {
  const event = row?.event
  if (!event || event.status === 'cancelled') return false
  if (!event.startAt || !event.endAt || !event.casePath || !row.version) return false
  if (event.source === 'google') return Boolean(event.organizedHere && event.etag)
  if (isPracticeEvent(event)) return Boolean(event.organizedHere !== false && event.etag)
  return false
}

function formatConflict(fit) {
  if (!fit || !['overlap', 'tight_transfer'].includes(fit.status) || !fit.reason) return undefined
  return {
    status: fit.status,
    urgency: fit.status === 'overlap' ? 'urgent' : 'attention',
    reason: fit.reason,
    ...(fit.appointment
      ? {
          appointment: {
            id: fit.appointment.id,
            title: fit.appointment.title,
            startAt: fit.appointment.startAt,
            endAt: fit.appointment.endAt,
            ...(fit.appointment.location ? { location: fit.appointment.location } : {}),
          },
        }
      : {}),
  }
}

function requestedBy(message) {
  const text = plain(message)
  const fields = []
  if (
    /\b(khi nao|luc nao|may gio|gio nao|thoi gian|ngay nao|lich|co hop|co cuoc hop|ranh)\b/.test(
      text,
    )
  )
    fields.push('start')
  if (/\b(o dau|cho nao|dia diem|vi tri|noi nao)\b/.test(text)) fields.push('location')
  if (/\b(link|vao hop|phong hop|meet|zoom)\b/.test(text)) fields.push('meeting')
  if (/\b(chuan bi hop|can chuan bi|ghi chu|mo ta|noi dung hop)\b/.test(text)) fields.push('notes')
  return fields
}

const genericCalendarTokens = new Set([
  'may',
  'gio',
  'minh',
  'toi',
  'em',
  'anh',
  'chi',
  'ban',
  'papa',
  'phai',
  'nen',
  'can',
  'muon',
  'se',
  'di',
  'den',
  'toi',
  'tai',
  'tu',
  'o',
  've',
  'vao',
  'ra',
  'len',
  'xuong',
  'qua',
  'lai',
  'cho',
  'voi',
  'cua',
  'hom',
  'nay',
  'ngay',
  'mai',
  'mot',
  'kia',
  'sang',
  'trua',
  'chieu',
  'tuan',
  'thang',
  'nam',
  'sau',
  'truoc',
  'thu',
  'hai',
  'ba',
  'tu',
  'bon',
  'sau',
  'bay',
  'chu',
  'nhat',
  'cuoi',
  'dau',
  'giua',
  't2',
  't3',
  't4',
  't5',
  't6',
  't7',
  'cn',
  'lich',
  'hen',
  'cuoc',
  'hop',
  'su',
  'kien',
  'buoi',
  'cai',
  'google',
  'calendar',
  'ca',
  'nhan',
  'mau',
  'khi',
  'nao',
  'luc',
  'dau',
  'bao',
  'nhieu',
  'lau',
  'som',
  'muon',
  'tre',
  'dung',
  'xem',
  'kiem',
  'tra',
  'hoi',
  'biet',
  'dia',
  'diem',
  'vi',
  'tri',
  'noi',
  'xac',
  'nhan',
  'ghi',
  'chu',
  'mo',
  'ta',
  'noi',
  'dung',
  'link',
  'meet',
  'zoom',
  'chuan',
  'bi',
  'tham',
  'gia',
  'du',
  'huy',
  'xoa',
  'sua',
  'doi',
  'dieu',
  'chinh',
  'tao',
  'them',
  'luu',
  'tat',
  'het',
  'toan',
  'sach',
  'moi',
  'cac',
  'nhung',
  'sap',
  'tiep',
  'theo',
  'nhat',
  'con',
  'vay',
  'the',
  'thi',
  'sao',
  'gi',
  'nhi',
  'nha',
  'nhe',
  'a',
  'ma',
  'va',
  'hay',
  'hoac',
  'neu',
  'lieu',
  'duoc',
  'chua',
  'roi',
  'nua',
  'dang',
  'da',
  'bi',
  'la',
  'giup',
  'ho',
  'vua',
  'do',
  'nay',
  'no',
  'co',
  'khong',
  'ok',
  'oke',
  'oki',
  'okay',
  'okie',
  'okela',
  'u',
  'uh',
  'um',
  'vang',
  'chot',
  'thoi',
  'bo',
  'online',
  'truc',
  'tuyen',
  'bat',
  'ket',
  'thuc',
  'keo',
  'dai',
  'phut',
  'tieng',
  'trong',
  'ngoai',
  'ranh',
  'ban',
  'de',
])

function candidateSearchText(event) {
  return plain([event?.title, event?.location, event?.preparation?.notes].filter(Boolean).join(' '))
}

function candidateMatchesAnyToken(candidates, tokens) {
  return candidates.some(({ event }) => {
    const haystack = candidateSearchText(event)
    const words = new Set(haystack.match(/[a-z0-9]+/g) ?? [])
    return tokens.some(
      (token) => words.has(token) || (token.length >= 4 && haystack.includes(token)),
    )
  })
}

function extractQueryLabel(message, targetTokens) {
  const tokenSet = new Set(targetTokens)
  const rawWords = message.match(/[\p{L}\p{N}]+/gu) ?? []
  const matched = rawWords.filter((word) => tokenSet.has(plain(word)))
  return matched.length ? matched.slice(0, 4).join(' ') : targetTokens.slice(0, 4).join(' ')
}

function stripNegatedActionClauses(text) {
  return text.replace(
    /\b(?:khong|chang|chua|dung|khoi)\s+(?:(?:muon|can|nen|phai|dinh)\s+)?(?:nhan|gui|bao|dat|goi|mua|viet|chay)\b[^,.;!?]*/g,
    ' ',
  )
}

function extractUnmatchedQuery(message, candidates) {
  const cleaned = stripNegatedActionClauses(plain(message))
  const tokens = (cleaned.match(/[a-z0-9]+/g) ?? []).filter(
    (token) => token.length >= 2 && !/^\d+[hg]?$/.test(token) && !genericCalendarTokens.has(token),
  )
  if (!tokens.length) return undefined
  if (candidateMatchesAnyToken(candidates, tokens)) return undefined
  return extractQueryLabel(message, tokens)
}

function extractStrongUnmatchedEntity(message, candidates) {
  const quoted = /[“"‘]([^”"’]{2,80})[”"’]/.exec(message)?.[1]?.trim()
  if (quoted) {
    const qTokens = (plain(quoted).match(/[a-z0-9]+/g) ?? []).filter(
      (t) => t.length >= 2 && !genericCalendarTokens.has(t),
    )
    if (qTokens.length && !candidateMatchesAnyToken(candidates, qTokens)) return quoted
  }
  const acronyms = (message.match(/\b[A-Z]{3,12}\b/g) ?? []).filter(
    (word) => !genericCalendarTokens.has(plain(word)),
  )
  for (const acronym of acronyms) {
    if (!candidateMatchesAnyToken(candidates, [plain(acronym)])) return acronym
  }
  return undefined
}

const weekdayPatterns = [
  { re: /\b(?:thu\s*(?:2|hai)|t2)\b/, dow: 1 },
  { re: /\b(?:thu\s*(?:3|ba)|t3)\b/, dow: 2 },
  { re: /\b(?:thu\s*(?:4|tu|bon)|t4)\b/, dow: 3 },
  { re: /\b(?:thu\s*(?:5|nam)|t5)\b/, dow: 4 },
  { re: /\b(?:thu\s*(?:6|sau)|t6)\b/, dow: 5 },
  { re: /\b(?:thu\s*(?:7|bay)|t7)\b/, dow: 6 },
  { re: /\b(?:chu\s*nhat|cn)\b/, dow: 0 },
]

const unresolvedScopePatterns = [
  { re: /\btuan\s+sau\b/, label: 'tuần sau' },
  { re: /\btuan\s+toi\b/, label: 'tuần tới' },
  { re: /\btuan\s+nay\b/, label: 'tuần này' },
  { re: /\btuan\s+truoc\b/, label: 'tuần trước' },
  { re: /\bthang\s+sau\b/, label: 'tháng sau' },
  { re: /\bthang\s+toi\b/, label: 'tháng tới' },
  { re: /\bthang\s+nay\b/, label: 'tháng này' },
  { re: /\bthang\s+truoc\b/, label: 'tháng trước' },
  { re: /\bnam\s+sau\b/, label: 'năm sau' },
  { re: /\bnam\s+truoc\b/, label: 'năm trước' },
  { re: /\bcuoi\s+tuan\b/, label: 'cuối tuần' },
  { re: /\bdau\s+tuan\b/, label: 'đầu tuần' },
  { re: /\bgiua\s+tuan\b/, label: 'giữa tuần' },
  { re: /\bhom\s+qua\b/, label: 'hôm qua' },
]

function validVietnamDateKey(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day))
    return undefined
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const check = new Date(`${iso}T12:00:00Z`)
  return Number.isFinite(+check) && check.toISOString().slice(0, 10) === iso ? iso : undefined
}

function addVietnamDays(todayKey, offsetDays) {
  return dateKey.format(Date.parse(`${todayKey}T12:00:00+07:00`) + offsetDays * 86_400_000)
}

function resolveDayPeriod(message, text) {
  const explicit = /\b(?:buoi\s+)?(sang|trua|chieu)\b/.exec(text)?.[1]
  if (explicit) return dayPeriods[explicit]
  const rawLower = message.toLowerCase()
  if (
    /\btối\b/.test(rawLower) ||
    /\b(?:buoi\s+toi|toi\s+(?:nay|mai|mot|kia|hom nay|ngay mai|ngay kia|ngay mot|thu\s*(?:[2-7]|hai|ba|tu|bon|nam|sau|bay)|t[2-7]|chu\s*nhat|cn|ngay\s+\d{1,2}|\d{1,2}[/-]\d{1,2}))\b/.test(
      text,
    )
  ) {
    return dayPeriods.toi
  }
  return undefined
}

function resolveDateScope(message, events = [], nowMs = Date.now()) {
  const text = plain(message)
  const todayKey = dateKey.format(nowMs)
  const [todayY, todayM, todayD] = todayKey.split('-').map(Number)
  const todayDow = new Date(`${todayKey}T12:00:00+07:00`).getUTCDay()
  const period = resolveDayPeriod(message, text)

  for (const { re, label } of unresolvedScopePatterns) {
    if (re.test(text)) return { expectedDate: undefined, period, unresolvedScope: label }
  }
  const isOrdinalItem = /\b(?:cai|buoi|cuoc|muc|lan|phan|bai)\s+thu\s+\d+\b/.test(text)
  const invalidWeekday = !isOrdinalItem ? /\bthu\s+(0|1|[89]|\d{2,})\b/.exec(text) : null
  if (invalidWeekday) {
    return { expectedDate: undefined, period, unresolvedScope: `thứ ${invalidWeekday[1]}` }
  }

  const relDay =
    /\b(hom nay|(?:sang|trua|chieu|toi) nay|ngay mai|mai|ngay kia|ngay mot|(?:sang|trua|chieu|toi) mot)\b/.exec(
      text,
    )?.[1]
  if (relDay) {
    const offset = relDay.endsWith('nay')
      ? 0
      : relDay === 'ngay kia' || relDay.endsWith('mot')
        ? 2
        : 1
    return { expectedDate: addVietnamDays(todayKey, offset), period, unresolvedScope: undefined }
  }

  const slashDate = /\b(?:ngay\s+)?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/.exec(text)
  if (slashDate) {
    const dayNum = Number(slashDate[1])
    const monthNum = Number(slashDate[2])
    const rawYear = slashDate[3] ? Number(slashDate[3]) : undefined
    let yearNum = rawYear !== undefined ? (rawYear < 100 ? 2000 + rawYear : rawYear) : todayY
    let resolved = validVietnamDateKey(yearNum, monthNum, dayNum)
    if (resolved && rawYear === undefined) {
      const diffDays =
        (Date.parse(`${resolved}T12:00:00+07:00`) - Date.parse(`${todayKey}T12:00:00+07:00`)) /
        86_400_000
      if (diffDays < -30) {
        yearNum = todayY + 1
        resolved = validVietnamDateKey(yearNum, monthNum, dayNum)
      }
    }
    if (!resolved) return { expectedDate: undefined, period, unresolvedScope: slashDate[0] }
    return { expectedDate: resolved, period, unresolvedScope: undefined }
  }

  const dayNumberMatch = /\bngay\s+(\d{1,2})(?:\s+thang\s+(\d{1,2})(?:\s+nam\s+(\d{4}))?)?\b/.exec(
    text,
  )
  if (dayNumberMatch) {
    const dayNum = Number(dayNumberMatch[1])
    const hasMonth = Boolean(dayNumberMatch[2])
    let monthNum = hasMonth ? Number(dayNumberMatch[2]) : todayM
    let yearNum = dayNumberMatch[3] ? Number(dayNumberMatch[3]) : todayY
    if (!hasMonth && dayNum < todayD) {
      monthNum = todayM === 12 ? 1 : todayM + 1
      yearNum = todayM === 12 ? todayY + 1 : todayY
    }
    const resolved = validVietnamDateKey(yearNum, monthNum, dayNum)
    if (!resolved) return { expectedDate: undefined, period, unresolvedScope: dayNumberMatch[0] }
    return { expectedDate: resolved, period, unresolvedScope: undefined }
  }

  const isOrdinalSecond = /\b(?:cai|buoi|cuoc|muc)\s+thu\s*(?:2|hai)\b/.test(text)
  for (const { re, dow } of weekdayPatterns) {
    if (dow === 1 && isOrdinalSecond) continue
    if (!re.test(text)) continue
    const offset = (dow - todayDow + 7) % 7
    let candidateDate = addVietnamDays(todayKey, offset)
    if (offset === 0) {
      const hasEventToday = events.some(({ event }) => {
        const start = event?.startAt && new Date(event.startAt)
        return (start ? dateKey.format(start) : event?.allDayDate) === candidateDate
      })
      if (!hasEventToday) candidateDate = addVietnamDays(todayKey, 7)
    }
    return { expectedDate: candidateDate, period, unresolvedScope: undefined }
  }

  return { expectedDate: undefined, period, unresolvedScope: undefined }
}

function resolveReadRange(message, events = [], nowMs = Date.now()) {
  const text = plain(message)
  const todayKey = dateKey.format(nowMs)
  const [todayY, todayM] = todayKey.split('-').map(Number)
  const todayDow = new Date(`${todayKey}T12:00:00+07:00`).getUTCDay()
  const period = resolveDayPeriod(message, text)

  if (/\bhom\s+qua\b/.test(text)) {
    return {
      rangeLabel: 'Hôm qua',
      dayKeys: [addVietnamDays(todayKey, -1)],
      period,
      explicit: true,
      past: true,
    }
  }
  if (/\btuan\s+truoc\b/.test(text)) {
    const monOffset = -((todayDow === 0 ? 7 : todayDow) - 1) - 7
    const dayKeys = Array.from({ length: 7 }, (_, idx) => addVietnamDays(todayKey, monOffset + idx))
    return { rangeLabel: 'Tuần trước', dayKeys, period, explicit: true, past: true }
  }
  if (/\bthang\s+truoc\b/.test(text)) {
    const prevY = todayM === 1 ? todayY - 1 : todayY
    const prevM = todayM === 1 ? 12 : todayM - 1
    const daysInMonth = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate()
    const dayKeys = Array.from(
      { length: daysInMonth },
      (_, idx) =>
        `${String(prevY).padStart(4, '0')}-${String(prevM).padStart(2, '0')}-${String(idx + 1).padStart(2, '0')}`,
    )
    return { rangeLabel: 'Tháng trước', dayKeys, period, explicit: true, past: true }
  }
  if (/\bnam\s+truoc\b/.test(text)) {
    return { rangeLabel: 'Năm trước', dayKeys: [], period, explicit: true, past: true }
  }
  if (/\bcuoi\s+tuan\b/.test(text)) {
    const dayKeys =
      todayDow === 0
        ? [todayKey]
        : todayDow === 6
          ? [todayKey, addVietnamDays(todayKey, 1)]
          : [addVietnamDays(todayKey, 6 - todayDow), addVietnamDays(todayKey, 7 - todayDow)]
    return { rangeLabel: 'Cuối tuần này', dayKeys, period, explicit: true }
  }
  if (/\btuan\s+nay\b/.test(text)) {
    const daysLeft = todayDow === 0 ? 1 : 8 - todayDow
    const dayKeys = Array.from({ length: daysLeft }, (_, idx) => addVietnamDays(todayKey, idx))
    return { rangeLabel: 'Tuần này', dayKeys, period, explicit: true }
  }
  if (/\btuan\s+(?:sau|toi)\b/.test(text)) {
    const daysUntilMon = todayDow === 0 ? 1 : 8 - todayDow
    const dayKeys = Array.from({ length: 7 }, (_, idx) =>
      addVietnamDays(todayKey, daysUntilMon + idx),
    )
    return { rangeLabel: 'Tuần tới', dayKeys, period, explicit: true }
  }

  const single = resolveDateScope(message, events, nowMs)
  if (single.expectedDate) {
    const tomorrowKey = addVietnamDays(todayKey, 1)
    const dayAfterKey = addVietnamDays(todayKey, 2)
    const label =
      single.expectedDate === todayKey
        ? 'Hôm nay'
        : single.expectedDate === tomorrowKey
          ? 'Ngày mai'
          : single.expectedDate === dayAfterKey
            ? 'Ngày kia'
            : `${weekdayName.format(Date.parse(`${single.expectedDate}T12:00:00+07:00`))} (${single.expectedDate.split('-').reverse().join('/')})`
    return {
      rangeLabel: label,
      dayKeys: [single.expectedDate],
      period: single.period,
      explicit: true,
      ...(single.expectedDate < todayKey ? { past: true } : {}),
    }
  }
  if (single.unresolvedScope && /(?:\d|\bthu\s+)/.test(plain(single.unresolvedScope))) {
    return {
      rangeLabel: single.unresolvedScope.replace(/^ngay\s+/i, ''),
      dayKeys: [],
      period: single.period,
      explicit: true,
      invalid: true,
    }
  }

  const weekKeys = Array.from({ length: 7 }, (_, idx) => addVietnamDays(todayKey, idx))
  return { rangeLabel: '7 ngày tới', dayKeys: weekKeys, period, explicit: false }
}

function eventDayKey(event) {
  if (event?.allDayDate) return event.allDayDate
  if (event?.startAt) return dateKey.format(new Date(event.startAt))
  return undefined
}

function eventMatchesReadRange(event, range) {
  if (range.invalid || (range.explicit && !range.dayKeys.length)) return false
  const key = eventDayKey(event)
  if (range.dayKeys.length && (!key || !range.dayKeys.includes(key))) return false
  if (!range.period) return true
  const hour = event.startAt ? Number(localHour.format(new Date(event.startAt))) : NaN
  return Number.isFinite(hour) && hour >= range.period[0] && hour < range.period[1]
}

function fallbackSelection(message, events, focusedIndex, lastLabels = [], nowMs = Date.now()) {
  const text = plain(message)
  const words = text.match(/[a-z0-9]+/g) ?? []
  const isManageCmd =
    calendarWriteIntent(message) === 'manage' || isBatchCalendarCancelIntent(message)
  const scope = resolveDateScope(message, events, nowMs)
  if (isManageCmd && scope.unresolvedScope) {
    return { indices: [], unmatchedQuery: undefined, unresolvedScope: scope.unresolvedScope }
  }

  const readRange = !isManageCmd ? resolveReadRange(message, events, nowMs) : null
  const rows = events
    .map((row, i) => ({ ...row, index: i + 1 }))
    .filter(({ event }) => {
      if (isManageCmd) {
        const start = event.startAt && new Date(event.startAt)
        if (
          scope.expectedDate &&
          (start ? dateKey.format(start) : event.allDayDate) !== scope.expectedDate
        )
          return false
        if (!scope.period) return true
        const hour = start ? Number(localHour.format(start)) : NaN
        return hour >= scope.period[0] && hour < scope.period[1]
      }
      if (readRange?.explicit) return eventMatchesReadRange(event, readRange)
      if (!scope.period) return true
      const hour = event.startAt ? Number(localHour.format(new Date(event.startAt))) : NaN
      return hour >= scope.period[0] && hour < scope.period[1]
    })

  if (
    (/\b(?:cai|buoi|cuoc|muc)\s+(?:thu hai|thu 2)\b/.test(text) && lastLabels[1]) ||
    (!scope.expectedDate && /\b(thu hai|thu 2)\b/.test(text) && lastLabels[1])
  ) {
    const second = rows.find((row) => row.id === lastLabels[1])
    if (second)
      return { indices: [second.index], unmatchedQuery: undefined, unresolvedScope: undefined }
  }
  const named = rows.filter(({ event }) =>
    [...new Set(plain(event.title + ' ' + (event.location ?? '')).match(/[a-z0-9]+/g))].some(
      (word) =>
        word.length >= 4 &&
        !['cuoc', 'lich', 'hom', 'ngay', 'calendar'].includes(word) &&
        words.includes(word),
    ),
  )
  if (named.length)
    return {
      indices: named.map((row) => row.index).slice(0, 8),
      unmatchedQuery: undefined,
      unresolvedScope: undefined,
    }
  const unmatchedQuery = extractUnmatchedQuery(message, events)
  if (unmatchedQuery) return { indices: [], unmatchedQuery, unresolvedScope: undefined }
  if (focusedIndex && isAppointmentFollowUp(message)) {
    return {
      indices: rows.filter((row) => row.index === focusedIndex).map((row) => row.index),
      unmatchedQuery: undefined,
      unresolvedScope: undefined,
    }
  }
  if (/\b(tiep theo|gan nhat|sap nhat)\b/.test(text))
    return {
      indices: rows.slice(0, 1).map((row) => row.index),
      unmatchedQuery: undefined,
      unresolvedScope: undefined,
    }
  return {
    indices: rows.slice(0, 12).map((row) => row.index),
    unmatchedQuery: undefined,
    unresolvedScope: undefined,
  }
}

function appointmentDetails(row, fields) {
  const { event } = row
  const data = {
    start: ['Thời gian', startOf(event)],
    location: [
      'Địa điểm',
      event.status === 'online' ? 'Trực tuyến' : event.location || 'Chưa có địa điểm',
    ],
    notes: ['Ghi chú', event.preparation?.notes?.slice(0, 1200) || 'Chưa có ghi chú'],
    meeting: [
      'Phòng họp',
      event.preparation?.joinUrl ? 'Có link tham gia' : 'Chưa có link tham gia',
    ],
  }
  return {
    kind: 'appointment',
    id: row.id,
    label: event.title,
    source: event.source === 'google' ? 'live' : 'simulated',
    facts: fields.flatMap((key) =>
      data[key]?.[1] ? [{ label: data[key][0], value: data[key][1] }] : [],
    ),
    ...(fields.includes('meeting') && event.preparation?.joinUrl
      ? { joinUrl: event.preparation.joinUrl }
      : {}),
  }
}

function missingDraftFields(draft) {
  const missing = []
  if (!draft.title?.trim()) missing.push('tên sự kiện')
  if (!draft.start) missing.push('ngày và giờ bắt đầu')
  if (!draft.end || (draft.start && draft.end <= draft.start))
    missing.push('giờ kết thúc hoặc thời lượng')
  return missing
}

const writeClaimPhrases = [
  'google calendar',
  'da luu',
  'da tao',
  'da dat',
  'da them',
  'da xep',
  'da ghi',
  'da len lich',
  'dang tao',
  'dang luu',
  'dang them',
  'dang len lich',
  'luu vao',
]
const createOfferPhrases = ['them lich', 'tao lich', 'luu lich', 'tao su kien', 'them su kien']

function claimsCalendarWrite(text) {
  const normalized = plain(text)
  return writeClaimPhrases.some((phrase) => normalized.includes(phrase))
}

function hasPendingCreateOffer(response, text) {
  if (response?.actions?.some((action) => action.kind === 'create-calendar-event')) return false
  const normalized = plain(text)
  return createOfferPhrases.some((phrase) => normalized.includes(phrase))
}

function summarizeDraftReply(drafts, result) {
  const safeQuestion = safeNarrative(result.question?.includes('?') ? result.question : undefined)
  if (!drafts.length)
    return 'Bạn cho mình tên sự kiện, ngày và giờ bắt đầu, cùng giờ kết thúc hoặc thời lượng được không?'
  const missing = [...new Set(drafts.flatMap(missingDraftFields))]
  if (!missing.length) {
    const conflicts = drafts.filter((draft) => draft.conflict)
    if (conflicts.length) {
      if (conflicts.length === 1) {
        const { conflict } = conflicts[0]
        const heading = conflict.status === 'overlap' ? 'Cảnh báo trùng lịch' : 'Lưu ý lịch sát giờ'
        return `${heading}: ${conflict.reason} Bạn kiểm tra lại bản nháp bên dưới trước khi chọn nút lưu nhé.`
      }
      const notes = conflicts.map((item) => `“${item.title}”: ${item.conflict.reason}`).join(' ')
      return `Cảnh báo lịch bị trùng hoặc sát giờ: ${notes} Bạn kiểm tra lại từng bản nháp bên dưới trước khi lưu nhé.`
    }
    const answer = safeNarrative(result.answer)
    if (answer && !answer.includes('?') && !claimsCalendarWrite(answer)) return answer
    return drafts.length > 1
      ? `Mình đã chuẩn bị ${drafts.length} bản nháp. Bạn kiểm tra từng cuộc hẹn trước khi lưu nhé.`
      : 'Mình đã chuẩn bị bản nháp. Bạn kiểm tra cuộc hẹn rồi chọn nút lưu bên dưới nhé.'
  }
  const fieldWords = {
    'tên sự kiện': /\b(ten|goi la|chu de)\b/,
    'ngày và giờ bắt đầu': /\b(ngay|hom nao|ban dau|bat dau|luc nao|may gio)\b/,
    'giờ kết thúc hoặc thời lượng': /\b(bao lau|thoi luong|ket thuc|may phut)\b/,
  }
  if (safeQuestion && missing.every((field) => fieldWords[field].test(plain(safeQuestion))))
    return safeQuestion
  const prefix =
    drafts.length > 1
      ? `Mình đã điền sẵn phần thông tin vừa nhận cho ${drafts.length} lịch bên dưới.`
      : 'Mình đã điền sẵn phần thông tin vừa nhận bên dưới.'
  return `${prefix} Bạn cho mình biết thêm ${missing.join(', ')} nhé.`
}

function buildUnmatchedReply(unmatchedQuery, candidates, calendarSource) {
  const calendarLabel = calendarSource === 'google' ? 'Google Calendar' : 'lịch hiện tại của bạn'
  const queryLabel = safeNarrative(unmatchedQuery) ?? 'yêu cầu này'
  if (candidates.length) {
    const listed = candidates
      .slice(0, 3)
      .map((row) => `“${narrativeTitle(row.event)}” (${startOf(row.event)})`)
      .join(', ')
    const extra = candidates.length > 3 ? ` và ${candidates.length - 3} lịch khác` : ''
    return `Mình không tìm thấy cuộc hẹn nào khớp “${queryLabel}” trong ${calendarLabel}. Hiện lịch của bạn có: ${listed}${extra}. Bạn có thể mở Lịch để kiểm tra hoặc nhắn mình tạo lịch mới nhé.`
  }
  return `Mình không tìm thấy cuộc hẹn nào khớp “${queryLabel}” vì hiện chưa có lịch sắp tới trong ${calendarLabel}. Bạn có thể mở Lịch hoặc nhắn mình tạo lịch mới nhé.`
}

function buildFreeSummary(events, range) {
  if (!events.length) {
    return range.explicit
      ? `Trong ${range.rangeLabel.toLowerCase()} hiện chưa có sự kiện nào, các khung giờ đều đang trống.`
      : 'Lịch hiện đang trống, bạn có thể sắp xếp sự kiện mới vào bất kỳ khung giờ nào phù hợp.'
  }
  const timed = events
    .filter(({ event }) => event.startAt && event.endAt)
    .slice(0, 4)
    .map(
      ({ event }) =>
        `${timeOnly.format(new Date(event.startAt))}–${timeOnly.format(new Date(event.endAt))}`,
    )
  if (timed.length) {
    const more = events.length > timed.length ? ` và ${events.length - timed.length} lịch khác` : ''
    return `Đã có lịch lúc ${timed.join(', ')}${more}; các khung giờ còn lại hiện đang trống.`
  }
  return `Có ${events.length} sự kiện trong ${range.rangeLabel.toLowerCase()}; các khung giờ ngoài những mốc trên hiện đang trống.`
}

function formatSingleEventSummary(row) {
  const { event } = row
  const title = narrativeTitle(event)
  const when = startOf(event)
  const where =
    event.status === 'online'
      ? 'Họp trực tuyến'
      : event.location?.trim()
        ? event.location.trim()
        : 'Chưa có địa điểm'
  const joinHint = event.preparation?.joinUrl ? ' (đã có link phòng họp)' : ''
  return `“${title}” diễn ra lúc ${when} · ${where}${joinHint}.`
}

function suggestFreeSlotText(candidates, nowMs, durationMinutes = 60) {
  const todayKey = dateKey.format(nowMs)
  const tomorrowKey = addVietnamDays(todayKey, 1)
  const occupied = candidates
    .map(({ event }) => ({
      start: event.startAt ? Date.parse(event.startAt) : NaN,
      end: event.endAt ? Date.parse(event.endAt) : NaN,
    }))
    .filter((slot) => Number.isFinite(slot.start) && Number.isFinite(slot.end))

  for (const [dayLabel, key] of [
    ['hôm nay', todayKey],
    ['ngày mai', tomorrowKey],
  ]) {
    const minHour =
      key === todayKey ? Math.max(8, Number(localHour.format(new Date(nowMs))) + 1) : 8
    for (let hour = minHour; hour <= 20; hour++) {
      const slotStart = Date.parse(`${key}T${String(hour).padStart(2, '0')}:00:00+07:00`)
      const slotEnd = slotStart + durationMinutes * 60_000
      if (slotStart <= nowMs + 15 * 60_000) continue
      const clashes = occupied.some((item) => item.start < slotEnd && item.end > slotStart)
      if (!clashes) {
        return `${String(hour).padStart(2, '0')}:00–${timeOnly.format(new Date(slotEnd))} ${dayLabel}`
      }
    }
  }
  return undefined
}

export function recentCalendarDraft(history) {
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i]
    if (turn?.response?.draftPending) continue
    const actions =
      turn?.response?.actions?.filter((action) => action.kind === 'create-calendar-event') ?? []
    if (actions.length && !turn.response.draftWithdrawn) {
      const drafts = actions.map((action) => action.draft ?? {})
      const diffSource = turn?.response?.widgets?.find(
        (w) => w?.type === 'personal.calendar_diff',
      )?.sourceDetail
      const source =
        turn?.response?.draftSource ?? (diffSource === 'Lịch PAPA' ? 'practice' : 'google')
      return {
        drafts,
        group: actions[0].draftGroup ?? turn.id,
        source,
        incomplete: drafts.some((draft) => missingDraftFields(draft).length > 0),
      }
    }
    return undefined
  }
}

export function recentCalendarEdit(history, message) {
  const edit = history.at(-1)?.response?.calendarEdit
  if (!edit || edit.batch) return undefined
  if (calendarWriteIntent(message) || isBatchCalendarCancelIntent(message)) return undefined
  if (!edit.incomplete && edit.operation === 'cancel') {
    return calendarDraftWithdrawal(message) ? edit : undefined
  }
  if (edit.incomplete || calendarDraftFollowUp(message) || calendarDraftWithdrawal(message))
    return edit
}

function buildCandidateAppointmentWidgets(row, timestamp) {
  return appointmentWidgets(
    {
      id: row.id,
      path: row.path ?? row.event.casePath ?? `/ca-nhan/cuoc-hen/${row.id}`,
      version: row.version ?? 1,
      editable: row.editable,
      remindEnabled: row.remindEnabled,
      remindedAt: row.remindedAt,
      urgentAt: row.urgentAt,
      callStatus: row.callStatus,
      departureNoticeAt: row.departureNoticeAt,
      origin: row.origin,
      destination: row.destination,
      plan: row.plan,
      decision: row.decision,
      choiceExpiresAt: row.choiceExpiresAt,
      event: row.event,
    },
    timestamp,
  )
}

function buildOfflineAppointmentFallback({
  message,
  candidates,
  focusId,
  timestamp,
  calendar,
  actions,
  writeIntent,
  pendingEdit,
  batchCancelHint,
  cardAlreadyShown = false,
}) {
  const selfTravelChoice =
    !writeIntent && !pendingEdit && !batchCancelHint ? appointmentSelfTravel(message) : undefined
  const wantsRideBooking =
    !writeIntent && !pendingEdit && !batchCancelHint && asksRideBooking(message)
  const declinesRide =
    !writeIntent && !pendingEdit && !batchCancelHint && declinesRideReview(message)
  const wantsLateFallback =
    !writeIntent && !pendingEdit && !batchCancelHint && asksLateAppointmentFallback(message)
  const wantsAlternative =
    !writeIntent &&
    !pendingEdit &&
    !batchCancelHint &&
    (asksAppointmentAlternative(message) || requestsAppointmentRecommendation(message))

  if (
    !selfTravelChoice &&
    !wantsRideBooking &&
    !declinesRide &&
    !wantsAlternative &&
    !wantsLateFallback
  )
    return undefined

  const queryWords = new Set(plain(message).match(/[a-z0-9]+/g) ?? [])
  const target =
    (focusId && candidates.find((row) => row.id === focusId)) ||
    candidates.find(({ event }) =>
      [...new Set(plain(event.title + ' ' + (event.location ?? '')).match(/[a-z0-9]+/g))].some(
        (word) => word.length >= 4 && !genericCalendarTokens.has(word) && queryWords.has(word),
      ),
    ) ||
    candidates.find(
      (row) =>
        row.departureNoticeAt ||
        row.urgentAt ||
        row.callStatus === 'declined' ||
        row.callStatus === 'missed',
    ) ||
    (candidates.length === 1
      ? candidates[0]
      : candidates.find((row) => row.plan?.kind === 'travel'))

  if (!target) return undefined

  const title = narrativeTitle(target.event)
  const when = startOf(target.event)
  const isTravel = target.plan?.kind === 'travel'
  const leaveAtMs = isTravel && target.plan?.leaveAt ? Date.parse(target.plan.leaveAt) : NaN
  const departed =
    Boolean(target.departureNoticeAt) || (Number.isFinite(leaveAtMs) && leaveAtMs <= timestamp)
  const leaveHint = Number.isFinite(leaveAtMs)
    ? `Nên xuất phát khoảng ${timeOnly.format(new Date(leaveAtMs))}${typeof target.plan?.etaMinutes === 'number' ? ` (dự kiến đi khoảng ${target.plan.etaMinutes} phút)` : ''}.`
    : ''
  const suppressOfflineCard =
    cardAlreadyShown &&
    (wantsLateFallback || wantsAlternative) &&
    !selfTravelChoice &&
    !wantsRideBooking &&
    !declinesRide
  const widgets = suppressOfflineCard ? [] : buildCandidateAppointmentWidgets(target, timestamp)

  const plainMsg = plain(message)
  const wantsLateMessage =
    (/\b(soan|viet)\b/.test(plainMsg) && /\b(muon|tre|vang)\b/.test(plainMsg)) ||
    /\bbao\s+(?:den\s+)?(?:muon|tre)\b/.test(plainMsg)
  const wantsAlternativeOptions =
    /\b(phuong an khac|cach di khac|cach khac|giai phap khac|lua chon khac|goi y phuong an)\b/.test(
      plainMsg,
    ) || requestsAppointmentRecommendation(message)
  const freeSlot = suggestFreeSlotText(candidates, timestamp)

  let altAnswer
  if (wantsRideBooking && target.decision?.action === 'ride' && target.decision.by !== 'agent') {
    altAnswer = `“${title}” đã có chuyến xe đang theo dõi ngay trên thẻ bên dưới. Nếu muốn đổi sang Tự đi hoặc hủy chuyến, bạn có thể bấm trực tiếp trên thẻ.`
  } else if (wantsRideBooking) {
    altAnswer =
      isTravel && !departed
        ? `Cuộc hẹn “${title}” (${when}) hỗ trợ đặt xe (đón khoảng ${target.plan?.ride?.pickupMinutes ?? 5} phút). Bạn bấm nút “Đặt xe” ngay trên thẻ bên dưới để xác nhận, hoặc chọn Tự đi / Tìm phương án khác.`
        : isTravel && departed
          ? `Cuộc hẹn “${title}” đã quá giờ nên xuất phát (${Number.isFinite(leaveAtMs) ? timeOnly.format(new Date(leaveAtMs)) : 'vừa rồi'}). Bạn có thể xem tuyến đi gấp, soạn tin báo đến muộn hoặc đổi phương án trên thẻ bên dưới.`
          : `Cuộc hẹn “${title}” hiện chưa hỗ trợ đặt xe${target.event.status === 'online' ? ' vì đây là lịch họp trực tuyến' : ''}. Bạn có thể xác nhận tham dự, đổi giờ hoặc hủy lịch bên dưới.`
  } else if (selfTravelChoice) {
    if (isTravel && departed) {
      altAnswer = `Bạn muốn ${selfTravelChoice} cho cuộc hẹn “${title}” (${when}). Tuy nhiên hiện đã quá giờ xuất phát dự kiến${Number.isFinite(leaveAtMs) ? ` (${timeOnly.format(new Date(leaveAtMs))})` : ''} nên nút “Tự đi” đã đóng; bạn có thể ${target.plan?.directionsUrl ? 'bấm “Xem tuyến đi gấp” để di chuyển ngay, ' : ''}bấm “Soạn tin báo đến muộn” hoặc “Đã tự xử lý” trên thẻ cuộc hẹn nhé.`
    } else if (isTravel) {
      altAnswer = `Bạn chọn ${selfTravelChoice} cho cuộc hẹn “${title}” (${when}${target.event.location ? ` tại ${target.event.location}` : ''}).${leaveHint ? ` ${leaveHint}` : ''} Bấm nút “Tự đi” ngay trên thẻ cuộc hẹn để lưu lựa chọn nhé.`
    } else {
      altAnswer = `Bạn chọn ${selfTravelChoice} cho cuộc hẹn “${title}” (${when}). Bạn có thể bấm “Xác nhận tham dự” hoặc đổi giờ ngay trên thẻ cuộc hẹn nhé.`
    }
  } else if (wantsAlternativeOptions && !wantsLateMessage) {
    const rescheduleOption = target.editable
      ? `Nhắn giờ mới để mình tạo bản nháp dời lịch${freeSlot ? ` (gợi ý khung trống: ${freeSlot})` : ''}.`
      : `Đây là lịch mẫu/chỉ xem nên không sửa trực tiếp được; bạn có thể nhắn mình tạo lịch mới thay thế${freeSlot ? ` (gợi ý khung trống: ${freeSlot})` : ''}.`
    if (isTravel && departed) {
      altAnswer = [
        `Với cuộc hẹn “${title}” (${when}) đã quá giờ xuất phát dự kiến, bạn có các phương án thay thế sau:`,
        `1. **Đổi giờ sang khung trống mới:** ${rescheduleOption}`,
        `2. **Chuyển sang họp online:** Giữ nguyên khung giờ mà không mất thời gian di chuyển nếu đầu kia đồng ý.`,
        `3. **Đi gấp hoặc xử lý trên thẻ:** ${target.plan?.directionsUrl ? 'Bấm “Xem tuyến đi gấp” nếu vẫn kịp tới, ' : ''}hoặc bấm “Soạn tin báo đến muộn” / “Đã tự xử lý” trên thẻ cuộc hẹn.`,
      ].join('\n')
    } else {
      altAnswer = isTravel
        ? [
            `Với cuộc hẹn “${title}” (${when}${target.event.location ? ` · ${target.event.location}` : ''}), nếu không đặt xe, bạn có thể chọn:`,
            `1. **Tự đi:** Bấm “Tự đi” trên thẻ cuộc hẹn${leaveHint ? ` (${leaveHint})` : ''}.`,
            `2. **Đổi giờ / Hủy lịch:** ${rescheduleOption}`,
            `3. **Chuyển họp online hoặc báo bận:** Nhắn mình soạn lời nhắn lịch sự để bạn tự gửi nhé.`,
          ].join('\n')
        : [
            `Với cuộc hẹn “${title}” (${when}), bạn có thể chọn:`,
            `1. **Xác nhận tham dự** ngay trên thẻ cuộc hẹn.`,
            `2. **Đổi giờ / Hủy lịch:** ${rescheduleOption}`,
            `3. **Xin vắng / Báo muộn:** Nhắn mình soạn lời nhắn lịch sự để bạn tự gửi nhé.`,
          ].join('\n')
    }
  } else if (wantsLateMessage || wantsLateFallback) {
    const stepTwo = departed
      ? `2. **Đi gấp hoặc đổi phương án:** ${target.plan?.directionsUrl ? 'Bấm “Xem tuyến đi gấp” nếu vẫn kịp di chuyển, hoặc ' : ''}${target.editable ? 'dùng nút “Đổi giờ” / “Hủy lịch” để dời lịch.' : 'nhắn mình tạo lịch thay thế mới hoặc chọn “Tìm phương án khác”.'}\n3. Khi đã xử lý xong, bạn có thể bấm “Đã tự xử lý” trên thẻ cuộc hẹn.`
      : `2. **Chọn phương án trên thẻ:** ${isTravel ? 'Bạn có thể bấm “Đặt xe”, “Tự đi”, “Xem tuyến” hoặc “Tìm phương án khác” trên thẻ cuộc hẹn.' : 'Bạn có thể bấm “Xác nhận tham dự” hoặc “Tìm phương án khác” trên thẻ cuộc hẹn.'}`
    altAnswer = [
      `Với cuộc hẹn “${title}” (${when}${target.event.location ? ` · ${target.event.location}` : ''}):`,
      `1. **Mẫu tin nhắn báo đến muộn** (bạn có thể sao chép để tự gửi): “Chào mọi người, mình đang di chuyển tới buổi ${title} và có thể đến muộn khoảng 10–15 phút. Mình sẽ cập nhật lại ngay khi gần tới nhé.”`,
      stepTwo,
    ].join('\n')
  } else {
    altAnswer =
      isTravel && !departed
        ? `Đã ghi nhận bạn không đặt xe cho “${title}”. Bạn có thể bấm “Tự đi”${leaveHint ? ` (${leaveHint})` : ''}, “Tìm phương án khác” hoặc “Xem tuyến” trên thẻ cuộc hẹn nhé.`
        : isTravel && departed
          ? `Cuộc hẹn “${title}” đã quá giờ nên xuất phát. Bạn có thể bấm “Xem tuyến đi gấp”, “Soạn tin báo đến muộn”, “Tìm phương án khác” hoặc “Đã tự xử lý” trên thẻ cuộc hẹn nhé.`
          : `Với cuộc hẹn “${title}” (${when}), bạn có thể xác nhận tham dự hoặc nhắn mình đổi giờ, chuyển online hay soạn lời nhắn nhé.`
  }

  return {
    answer: altAnswer,
    source: 'fallback',
    selected: [target.id],
    calendarEpoch: calendar.epoch,
    focusFields: ['start', 'location'],
    calendarBasis:
      Number.isInteger(target.version) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target.id)
        ? [{ id: target.id, version: target.version }]
        : [],
    actions: [appointmentDetails(target, ['start', 'location']), ...actions],
    ...(widgets.length ? { widgets } : {}),
  }
}

export async function answerCalendar({
  message,
  history = [],
  appointments,
  pool = null,
  recipient,
  focusId,
  trace,
  signal,
  model,
  personalProfile,
}) {
  const writeIntent = calendarWriteIntent(message)
  const batchCancelHint = isBatchCalendarCancelIntent(message)
  const manage = writeIntent === 'manage'
  const agentOn = process.env.PAPA_AI === '1' || Boolean(model)
  const timestamp = Date.now()
  const now = `${weekdayName.format(timestamp)}, ${dateTime.format(timestamp)} (${dateKey.format(timestamp)})`
  const dates = {
    today: dateKey.format(timestamp),
    tomorrow: dateKey.format(timestamp + 86_400_000),
    dayAfterTomorrow: dateKey.format(timestamp + 2 * 86_400_000),
  }
  const previous = writeIntent ? undefined : recentCalendarDraft(history)
  let pendingEdit = writeIntent ? undefined : recentCalendarEdit(history, message)
  const continuingDraft = previous && (previous.incomplete || calendarDraftFollowUp(message))

  let cachedCalendar
  let cachedCases
  async function loadCalendarSnapshot() {
    if (cachedCalendar) return { calendar: cachedCalendar, cases: cachedCases }
    if (!appointments?.loadCalendar) return { calendar: null, cases: [] }
    const calendar = await appointments.loadCalendar(
      recipient,
      Boolean(focusId && (await appointments.isSampleCase?.(recipient, focusId))),
      signal,
    )
    trace?.event('calendar.read', {
      source: calendar.source,
      outcome: calendar.status,
      count: calendar.events?.length ?? 0,
    })
    const cases = (await appointments.readChatCases?.(recipient, focusId, calendar.source)) ?? []
    cachedCalendar = calendar
    cachedCases = cases
    return { calendar, cases }
  }

  async function attachDraftConflicts(drafts, knownCalendar = null, extraEvents = []) {
    const completeIndexes = drafts
      .map((draft, idx) =>
        draft.title && draft.start && draft.end && draft.end > draft.start ? idx : -1,
      )
      .filter((idx) => idx >= 0)
    if (!completeIndexes.length || !recipient) return drafts

    let calendar = knownCalendar
    let cases = cachedCases ?? []
    if (!calendar && appointments?.loadCalendar) {
      try {
        const snapshot = await loadCalendarSnapshot()
        calendar = snapshot.calendar
        cases = snapshot.cases
      } catch {
        calendar = null
      }
    }
    const calendarEvents =
      calendar && !['unavailable', 'connection-changed'].includes(calendar.status)
        ? [
            ...(calendar.events ?? []),
            ...extraEvents,
            ...(calendar.source === 'sample'
              ? cases
                  .filter(
                    (row) =>
                      row.source === 'sample' &&
                      !(calendar.events ?? []).some((ev) => ev.casePath?.endsWith('/' + row.id)),
                  )
                  .map((row) => ({
                    ...row.event,
                    casePath: '/ca-nhan/cuoc-hen/' + row.id,
                    caseVersion: row.version,
                  }))
              : []),
          ]
        : [...extraEvents]
    const calendarSource = calendar?.source === 'google' ? 'google' : 'sample'
    const batchSynthetic = completeIndexes.map((idx) => ({
      idx,
      event: {
        id: `draft-batch-${idx}`,
        title: drafts[idx].title,
        status: drafts[idx].online ? 'online' : 'in-person',
        source: calendarSource,
        startAt: `${drafts[idx].start}:00+07:00`,
        endAt: `${drafts[idx].end}:00+07:00`,
        location: drafts[idx].location ?? '',
      },
    }))

    const enriched = [...drafts]
    for (const idx of completeIndexes) {
      const draft = drafts[idx]
      const peerDrafts = batchSynthetic.filter((item) => item.idx !== idx).map((item) => item.event)
      const externalEvents = [...calendarEvents, ...peerDrafts]
      if (!pool && !externalEvents.length) continue
      const fit = await checkCalendarFit({
        pool,
        recipient,
        event: {
          startsAt: draft.start,
          endsAt: draft.end,
          location: draft.location ?? '',
          online: Boolean(draft.online),
        },
        now: new Date(timestamp),
        externalEvents,
        calendarSource,
        eventLabel: 'cuộc hẹn mới',
      }).catch(() => null)
      const conflict = formatConflict(fit)
      if (conflict) enriched[idx] = { ...draft, conflict }
    }
    return enriched
  }

  async function buildCreateWidgets(
    drafts,
    knownCalendar = null,
    extraEvents = [],
    groupKey = undefined,
  ) {
    const completeDrafts = drafts.filter(
      (draft) => draft.title && draft.start && draft.end && draft.end > draft.start,
    )
    if (!completeDrafts.length) return []

    let calendar = knownCalendar
    if (!calendar && appointments?.loadCalendar) {
      try {
        calendar = (await loadCalendarSnapshot()).calendar
      } catch {
        calendar = null
      }
    }
    const usePractice = calendar ? calendar.source !== 'google' : false
    const calendarSource = calendar?.source === 'google' ? 'google' : 'sample'
    const canWrite = calendar?.canWrite === true
    const externalEvents = [...(calendar?.events ?? []), ...extraEvents]
    const widgets = []
    for (const [idx, draft] of completeDrafts.slice(0, 3).entries()) {
      const widget = await proposeCreateCalendarDiffWidget({
        id: groupKey ? `w_cal_create_${String(groupKey).slice(0, 24)}_${idx}` : undefined,
        draft: {
          title: draft.title,
          start: draft.start,
          end: draft.end,
          location: draft.location ?? '',
          online: Boolean(draft.online),
        },
        canWrite,
        usePractice,
        calendarSource,
        online: Boolean(draft.online),
        pool,
        recipient,
        externalEvents,
      })
      if (widget) widgets.push(widget)
    }
    return widgets
  }

  async function createDraft(
    previousDrafts = [],
    draftGroup,
    draftHistory = [],
    knownCalendar = null,
    extraEvents = [],
  ) {
    if (!agentOn) {
      return {
        answer:
          'Luồng này cần kết nối mô hình AI để soạn bản nháp. Bạn vẫn có thể mở Cá nhân để xem lịch.',
        actions: [{ kind: 'open-calendar' }],
        source: 'fallback',
      }
    }
    const previousMessages = draftGroup
      ? history
          .slice(-5)
          .filter(
            (turn) =>
              turn.id === draftGroup ||
              turn.response?.actions?.some((action) => action.draftGroup === draftGroup),
          )
          .map((turn) => turn.message)
      : draftHistory.map((turn) => turn.message)
    const extracted = await draftCalendarChange(message, now, trace, signal, {
      previousDrafts,
      previousMessages,
      ...(draftHistory.length ? { history: draftHistory } : {}),
      dates,
      model,
    })
    signal?.throwIfAborted()
    if (!extracted) {
      return {
        answer: 'Mô hình chưa soạn được bản nháp lần này. Bạn có thể gửi lại yêu cầu.',
        actions: previousDrafts.length
          ? previousDrafts.map((draft) => ({
              kind: 'create-calendar-event',
              draft,
              ...(draftGroup ? { draftGroup } : {}),
            }))
          : [],
        source: 'fallback',
      }
    }
    if (extracted.intent === 'other') return undefined
    if (extracted.intent === 'withdraw') {
      return {
        answer: 'Mình đã dừng bản nháp này.',
        source: 'model',
        draftWithdrawn: true,
        actions: [],
      }
    }
    const drafts = await attachDraftConflicts(extracted.events, knownCalendar, extraEvents)
    const widgets = await buildCreateWidgets(drafts, knownCalendar, extraEvents, draftGroup)
    const group = draftGroup ? { draftGroup } : {}
    const draftSource =
      widgets[0]?.sourceDetail === 'Lịch PAPA' || cachedCalendar?.source === 'sample'
        ? 'practice'
        : 'google'
    return {
      answer: summarizeDraftReply(drafts, extracted),
      source: 'model',
      draftSource,
      actions: drafts.length
        ? drafts.map((draft) => ({ kind: 'create-calendar-event', draft, ...group }))
        : [],
      ...(widgets.length ? { widgets } : {}),
    }
  }

  if (history.at(-1)?.response?.calendarEdit?.batch && calendarDraftWithdrawal(message)) {
    return {
      answer: 'Mình đã dừng yêu cầu hủy hàng loạt này. Các lịch hẹn của bạn vẫn được giữ nguyên.',
      actions: [],
      source: 'fallback',
      draftWithdrawn: true,
    }
  }

  const lastEdit = writeIntent ? undefined : history.at(-1)?.response?.calendarEdit
  if (
    previous &&
    !previous.incomplete &&
    previous.drafts.some((draft) => draft.title && draft.start && draft.end) &&
    isAffirmative(message)
  ) {
    const saveAnswer =
      previous.source === 'practice'
        ? 'Bản nháp lịch đã sẵn sàng ngay phía trên. Để đảm bảo an toàn trước khi lưu, bạn bấm nút “Lưu vào Lịch PAPA” trên thẻ bản nháp (nếu bạn đã bấm lưu rồi thì sự kiện đã có trong Cá nhân nhé).'
        : 'Bản nháp lịch đã sẵn sàng ngay phía trên. Để đảm bảo an toàn trước khi ghi lịch thật, bạn bấm nút “Xác nhận lưu vào Google Calendar” trên thẻ bản nháp để lưu nhé.'
    return {
      answer: saveAnswer,
      actions: [],
      draftPending: true,
      source: 'fallback',
    }
  }
  if (lastEdit && !lastEdit.incomplete && isAffirmative(message)) {
    const targetPrompt = lastEdit.batch
      ? 'Các bản xem trước hủy lịch đã sẵn sàng ngay phía trên. Để đảm bảo an toàn trước khi cập nhật lịch, bạn bấm nút xác nhận hủy trên từng thẻ bên trên nhé.'
      : lastEdit.source === 'practice'
        ? 'Bản xem trước thay đổi đã sẵn sàng ngay phía trên. Để đảm bảo an toàn trước khi cập nhật Lịch PAPA, bạn bấm nút xác nhận ngay trên thẻ thay đổi để áp dụng nhé.'
        : 'Bản xem trước thay đổi đã sẵn sàng ngay phía trên. Để đảm bảo an toàn trước khi cập nhật lịch thật, bạn bấm nút xác nhận trên Google Calendar ngay trên thẻ thay đổi để áp dụng nhé.'
    return {
      answer: targetPrompt,
      actions: [],
      calendarEdit: lastEdit,
      ...(lastEdit.epoch ? { calendarEpoch: lastEdit.epoch } : {}),
      source: 'fallback',
    }
  }

  if (writeIntent === 'create' || continuingDraft) {
    const draft = await createDraft(previous?.drafts, previous?.group)
    if (draft) return draft
    if (previous?.incomplete && isAffirmative(message)) {
      return { answer: summarizeDraftReply(previous.drafts, {}), actions: [], source: 'fallback' }
    }
  }

  const lastOtherTopic = history.findLastIndex((turn) => turn.response.route !== 'personal')
  const thread = history.slice(lastOtherTopic + 1)
  const lastWithdrawn = thread.findLastIndex((turn) => turn.response.draftWithdrawn)
  const recentTurns = thread
    .slice(lastWithdrawn + 1)
    .filter(
      (turn) =>
        !turn.response.actions?.some((action) => action.kind === 'create-calendar-event') &&
        !turn.response.draftPending,
    )
    .slice(-5)
    .map((turn) => ({ message: turn.message, answer: turn.response.answer }))

  async function createDraftOrClarify(knownCalendar = null, extraEvents = []) {
    const draft = await createDraft([], undefined, recentTurns, knownCalendar, extraEvents)
    if (draft) return draft
    return {
      answer:
        'Mình chưa đủ thông tin cụ thể để dựng bản nháp lịch. Bạn cho mình tên sự kiện, ngày và giờ bắt đầu hoặc kết thúc nhé.',
      actions: [],
      source: 'fallback',
    }
  }

  const lastPersonalTurn = thread.at(-1)
  const lastPersonalAnswer = lastPersonalTurn?.response.answer ?? ''
  const confirmingCreateOffer =
    !previous &&
    !pendingEdit &&
    isAffirmative(message) &&
    hasPendingCreateOffer(lastPersonalTurn?.response, lastPersonalAnswer)
  if (confirmingCreateOffer) return createDraftOrClarify()

  const fields = requestedBy(message)
  const { calendar, cases } = await loadCalendarSnapshot()
  if (!calendar) {
    return {
      answer: 'Mình chưa đọc được dữ liệu lịch lúc này. Bạn có thể mở Cá nhân để xem lịch.',
      actions: [{ kind: 'open-calendar' }],
    }
  }
  const connect = calendar.canConnect && ['disconnected', 'reauthorize'].includes(calendar.status)
  const actions = connect ? [{ kind: 'connect-calendar' }] : []
  if (['unavailable', 'connection-changed'].includes(calendar.status)) {
    return {
      answer: 'Mình chưa đọc được Google Calendar lúc này. Bạn có thể thử lại.',
      actions: [{ kind: 'open-calendar' }],
    }
  }
  if (
    !agentOn &&
    /\b(ket noi|dang nhap|cap quyen|lien ket)\b/.test(plain(message)) &&
    /\b(google|lich|calendar)\b/.test(plain(message))
  ) {
    return {
      answer: connect
        ? 'Bạn có thể cấp quyền đọc lịch để mình xem các cuộc hẹn của bạn.'
        : calendar.source === 'google'
          ? 'Google Calendar đã kết nối trong phiên này.'
          : 'Kết nối Google Calendar chưa khả dụng.',
      actions: actions.length ? actions : [{ kind: 'open-calendar' }],
    }
  }

  const indexed = new Map(cases.map((row) => [row.id, row]))
  const extraCases = cases
    .filter(
      (row) =>
        !calendar.events.some((event) => event.casePath?.endsWith('/' + row.id)) &&
        ((calendar.source === 'sample' && row.source === 'sample') ||
          (focusId && row.id === focusId)),
    )
    .map((row) => ({
      ...row.event,
      casePath: '/ca-nhan/cuoc-hen/' + row.id,
      caseVersion: row.version,
    }))

  const namedCancellation =
    !batchCancelHint &&
    calendar.events.find(
      (event) =>
        event.status === 'cancelled' &&
        ((plain(event.title).trim().length >= 4 &&
          plain(message).includes(plain(event.title).trim())) ||
          (focusId &&
            event.casePath?.endsWith('/' + focusId) &&
            /cuoc (?:hen|hop) nay/.test(plain(message)))),
    )
  if (namedCancellation) {
    const cancelCaseId = namedCancellation.casePath?.split('/').at(-1)
    const cancelWidget = eventDetailWidget({
      id: cancelCaseId ?? namedCancellation.id ?? 'cancelled',
      path: namedCancellation.casePath,
      version: namedCancellation.caseVersion,
      event: namedCancellation,
      editable: false,
    })
    return {
      answer: `“${narrativeTitle(namedCancellation)}” đã hủy. Bạn có thể xem các lịch còn lại trong Cá nhân.`,
      calendarEpoch: calendar.epoch,
      actions: [{ kind: 'open-calendar' }],
      ...(cancelWidget ? { widgets: [cancelWidget] } : {}),
      selected: [],
      calendarBasis: cancelCaseId
        ? [{ id: cancelCaseId, version: namedCancellation.caseVersion, status: 'cancelled' }]
        : [],
    }
  }

  const candidates = [...calendar.events, ...extraCases]
    .filter(
      (event) =>
        event.status !== 'cancelled' &&
        (event.allDayDate || (event.startAt && Date.parse(event.startAt) > Date.now())),
    )
    .slice(0, 30)
    .map((event) => {
      const id = event.casePath?.split('/').at(-1) ?? event.id
      const row = indexed.get(id)
      const current = row && (event.caseVersion === undefined || event.caseVersion === row.version)
      const leaveAtMs =
        current && row.plan?.kind === 'travel' && row.plan?.leaveAt
          ? Date.parse(row.plan.leaveAt)
          : NaN
      const candidate = {
        id,
        path: event.casePath ?? (row ? '/ca-nhan/cuoc-hen/' + row.id : undefined),
        event,
        version: event.caseVersion ?? row?.version,
        remindEnabled: current ? (row.remind_enabled ?? row.remindEnabled) : undefined,
        remindedAt: current ? (row.reminded_at ?? row.remindedAt) : undefined,
        urgentAt: current ? (row.urgent_at ?? row.urgentAt) : undefined,
        callStatus: current ? (row.call_status ?? row.callStatus) : undefined,
        departureNoticeAt: current ? (row.departure_notice_at ?? row.departureNoticeAt) : undefined,
        origin: current ? row.origin : undefined,
        destination: current ? row.destination : undefined,
        plan: current ? row.plan : undefined,
        decision: current ? row.decision : undefined,
        choiceExpiresAt: Number.isFinite(leaveAtMs) ? new Date(leaveAtMs).toISOString() : null,
      }
      return { ...candidate, editable: isEditableCalendarRow(candidate) }
    })
    .sort((a, b) =>
      (a.event.startAt ?? a.event.allDayDate).localeCompare(b.event.startAt ?? b.event.allDayDate),
    )

  const lastSelection =
    thread.findLast((turn) => turn.response.route === 'personal' && turn.response.selected?.length)
      ?.response.selected ?? []
  const focusedIndex = candidates.findIndex((row) => row.id === focusId) + 1
  const context = thread
    .filter(
      (turn) =>
        !turn.response.draftWithdrawn &&
        !turn.response.draftPending &&
        !turn.response.actions?.some((action) => action.kind === 'create-calendar-event') &&
        ((calendar.epoch !== undefined
          ? turn.response.calendarEpoch === calendar.epoch
          : Array.isArray(turn.response.selected)) ||
          Array.isArray(turn.response.selected)),
    )
    .slice(-5)
    .map((turn) => ({
      message: turn.message,
      answer: turn.response.answer,
      selection: turn.response.actions
        ?.filter((action) => action.kind === 'appointment')
        .map((action) => action.label),
    }))

  if (pendingEdit && !pendingEdit.incomplete) {
    const stillCurrent =
      pendingEdit.epoch === calendar.epoch &&
      candidates.some(
        (row) =>
          row.id === pendingEdit.caseId &&
          row.event.etag === pendingEdit.etag &&
          isEditableCalendarRow(row),
      )
    if (!stillCurrent) pendingEdit = undefined
  }

  const editText = manage && !batchCancelHint ? plain(message) : ''
  const quotedTitle = editText ? /["“‘]([^"”’]+)["”’]/.exec(editText)?.[1].trim() : undefined
  const referencesFocused = Boolean(
    focusId &&
    /\b(?:cuoc hen|cuoc hop|buoi hop|su kien|lich|cai)\s+(?:nay|do)\b/.test(plain(message)),
  )
  const focusedCandidate = referencesFocused
    ? candidates.find((row) => row.id === focusId)
    : undefined
  const namedEdit =
    manage && !batchCancelHint
      ? focusedCandidate
        ? [focusedCandidate]
        : candidates.filter(({ event }) => {
            const title = plain(event.title).trim()
            return quotedTitle
              ? title === quotedTitle
              : title.length >= 4 &&
                  !['cuoc hen', 'su kien'].includes(title) &&
                  editText.includes(title)
          })
      : []
  const explicitQuotedEdit = Boolean(quotedTitle && namedEdit.length === 1)
  const suggestedFreeSlot = suggestFreeSlotText(candidates, timestamp)
  const shownCaseIds = new Set(
    history.flatMap((turn) =>
      (turn?.response?.widgets ?? [])
        .filter(
          (w) =>
            (w?.type === 'personal.event_detail' || w?.type === 'personal.ride_progress') &&
            w?.data?.caseId,
        )
        .map((w) => w.data.caseId),
    ),
  )
  const focusedRow = focusId ? candidates.find((row) => row.id === focusId) : undefined
  const cardAlreadyShown = Boolean(
    focusId &&
    (shownCaseIds.has(focusId) ||
      (focusedRow &&
        (focusedRow.urgentAt || focusedRow.departureNoticeAt || focusedRow.callStatus))),
  )

  let inferred
  if (agentOn && !pendingEdit && !explicitQuotedEdit) {
    try {
      const eventProfile = personalProfile?.displayName
        ? { displayName: personalProfile.displayName }
        : undefined
      inferred = await interpretCalendar({
        message,
        history: context,
        candidates,
        focusedIndex,
        requestedFields: fields,
        now: dateTime.format(new Date()),
        dates,
        suggestedFreeSlot,
        cardAlreadyShown,
        nowMs: timestamp,
        trace,
        signal,
        model,
        personalProfile: eventProfile,
      })
    } catch (error) {
      const status = agentErrorStatus(error)
      if (status === 429 || status === 503) throw error
      trace?.event('calendar.fallback', { errorName: error.name })
    }
  }

  if (inferred?.action === 'create-calendar' || inferred?.confirmPreviousOffer === 'create') {
    return createDraftOrClarify(calendar, extraCases)
  }
  if (inferred?.action === 'connect-calendar') {
    return {
      answer:
        safeNarrative(inferred.answer) ??
        (connect
          ? 'Bạn có thể cấp quyền đọc lịch để mình xem các cuộc hẹn của bạn.'
          : calendar.source === 'google'
            ? 'Google Calendar đã kết nối trong phiên này.'
            : 'Kết nối Google Calendar chưa khả dụng.'),
      actions: actions.length ? actions : [{ kind: 'open-calendar' }],
      source: 'model',
    }
  }
  if (inferred?.action === 'clarify' && !pendingEdit && !explicitQuotedEdit) {
    const answerText =
      safeNarrative(inferred.answer) ??
      'Bạn cho mình thêm một chi tiết về sự kiện cần xem để mình hỗ trợ chính xác hơn nhé.'
    return {
      answer: answerText,
      actions: actions.length ? actions : [{ kind: 'open-calendar' }],
      source: 'model',
    }
  }

  if (!inferred && !pendingEdit && !explicitQuotedEdit) {
    const offlineFallback = buildOfflineAppointmentFallback({
      message,
      candidates,
      focusId,
      timestamp,
      calendar,
      actions,
      writeIntent,
      pendingEdit,
      batchCancelHint,
      cardAlreadyShown,
    })
    if (offlineFallback) return offlineFallback
  }

  const wantsManage =
    Boolean(pendingEdit) ||
    explicitQuotedEdit ||
    (inferred
      ? inferred.action === 'edit-calendar' || inferred.action === 'cancel-calendar'
      : manage || batchCancelHint)
  const previousAskedPlan =
    /\b(diem di|diem den|thoi gian di chuyen|gio di|tinh tuyen|xac nhan diem)\b/.test(
      plain(lastPersonalAnswer),
    )
  const confirmingPreviousPlan =
    !wantsManage &&
    !batchCancelHint &&
    !pendingEdit &&
    (inferred?.confirmPreviousOffer === 'plan' ||
      (previousAskedPlan &&
        (isAffirmative(message) ||
          /\b(diem di|diem den|thoi gian di chuyen|tinh tuyen|xac nhan diem|tinh phuong an)\b/.test(
            plain(message),
          ))))
  const answerMatched = confirmingPreviousPlan
    ? candidates
        .filter(
          (row) => row.event.title && plain(lastPersonalAnswer).includes(plain(row.event.title)),
        )
        .map((item) => candidates.findIndex((c) => c.id === item.id) + 1)
    : []
  const fallback =
    !inferred || confirmingPreviousPlan
      ? fallbackSelection(message, candidates, focusedIndex, lastSelection, timestamp)
      : { indices: [], unmatchedQuery: undefined, unresolvedScope: undefined }

  let unmatchedQuery =
    inferred?.unmatchedQuery?.trim() || (!inferred ? fallback.unmatchedQuery : undefined)
  const matched = unmatchedQuery
    ? []
    : confirmingPreviousPlan && focusedIndex
      ? [focusedIndex]
      : confirmingPreviousPlan && answerMatched.length
        ? answerMatched
        : confirmingPreviousPlan && candidates.length === 1
          ? [1]
          : inferred?.selected.length
            ? inferred.selected
            : focusedIndex && isAppointmentFollowUp(message)
              ? [focusedIndex]
              : confirmingPreviousPlan
                ? fallback.indices
                : inferred
                  ? inferred.selected
                  : fallback.indices

  let selected = [...new Set(matched)].map((index) => candidates[index - 1]).filter(Boolean)

  if (!wantsManage && !batchCancelHint && !pendingEdit && inferred?.selected?.length) {
    const msgPlain = plain(message)
    const exactNamed = candidates.filter(({ event }) => {
      const titlePlain = plain(event.title).trim()
      return (
        titlePlain.length >= 4 &&
        !['cuoc hen', 'su kien', 'cuoc hop', 'buoi hop'].includes(titlePlain) &&
        msgPlain.includes(titlePlain)
      )
    })
    if (
      exactNamed.length &&
      !selected.some((row) => exactNamed.some((match) => match.id === row.id))
    ) {
      selected = exactNamed
    }
  }

  if (
    !unmatchedQuery &&
    selected.length &&
    !wantsManage &&
    !confirmingPreviousPlan &&
    !batchCancelHint &&
    !pendingEdit
  ) {
    const msgPlain = plain(message)
    const explicitlyMatched =
      (focusId && selected.some((row) => row.id === focusId)) ||
      selected.some(({ event }) => {
        const titlePlain = plain(event.title ?? '').trim()
        return (
          titlePlain.length >= 4 &&
          !['cuoc hen', 'su kien', 'cuoc hop', 'buoi hop'].includes(titlePlain) &&
          msgPlain.includes(titlePlain)
        )
      })
    if (!explicitlyMatched) {
      const strongUnmatched = extractStrongUnmatchedEntity(message, candidates)
      if (strongUnmatched) {
        unmatchedQuery = strongUnmatched
        selected = []
      }
    }
  }

  if (wantsManage) {
    let matches = pendingEdit
      ? candidates.filter(
          (row) => row.id === pendingEdit.caseId && row.event.etag === pendingEdit.etag,
        )
      : explicitQuotedEdit
        ? namedEdit
        : inferred
          ? selected.length
            ? selected
            : namedEdit.length
              ? namedEdit
              : []
          : namedEdit.length
            ? namedEdit
            : selected
    const isCancelIntentInitial =
      inferred && !pendingEdit && !explicitQuotedEdit
        ? inferred.action === 'cancel-calendar' || inferred.editOperation === 'cancel'
        : batchCancelHint ||
          (explicitQuotedEdit && /\b(huy|xoa)\b/.test(plain(message))) ||
          (!agentOn && /\b(huy|xoa)\b/.test(plain(message)))
    const isBatchInitial =
      !pendingEdit &&
      !explicitQuotedEdit &&
      (inferred
        ? inferred.editScope === 'batch' ||
          (isCancelIntentInitial && matches.filter(isEditableCalendarRow).length > 1)
        : batchCancelHint ||
          (isCancelIntentInitial && matches.filter(isEditableCalendarRow).length > 1))
    if (
      !pendingEdit &&
      !explicitQuotedEdit &&
      !namedEdit.length &&
      !isBatchInitial &&
      matches.length === 1
    ) {
      const targetMatch =
        /\b(?:doi|chuyen|sua|dieu chinh|dat lai|huy|xoa)\s+(?:giup\s+|ho\s+)?(?:toi\s+|minh\s+)?(?:lai\s+)?(?:cac\s+|nhung\s+|mot\s+|cai\s+|buoi\s+)?(?:lich|hen|su kien|cuoc hen|cuoc hop|buoi hop)?\s*(.+?)(?:\s+(?:sang|thanh|den|toi|luc|vao)\s+(?:\d|ngay|hom|thu|chu|online|truc)|$)/.exec(
          plain(message),
        )?.[1]
      const targetTokens = (targetMatch?.match(/[a-z0-9]+/g) ?? []).filter(
        (token) =>
          token.length >= 2 &&
          ![
            'lich',
            'hen',
            'su',
            'kien',
            'cuoc',
            'buoi',
            'cai',
            'nay',
            'do',
            'giup',
            'minh',
            'toi',
            'cho',
            'voi',
          ].includes(token),
      )
      if (targetTokens.some((token) => token !== 'hop')) {
        const extraMatches = candidates.filter((row) => {
          if (matches.some((existing) => existing.id === row.id)) return false
          const titlePlain = plain(row.event.title)
          return targetTokens.every((token) => titlePlain.includes(token))
        })
        if (extraMatches.length) matches = [...matches, ...extraMatches]
      }
    }
    const editable = matches.filter(isEditableCalendarRow)
    const readonly = matches.filter((row) => !isEditableCalendarRow(row))
    const basis = {
      calendarEpoch: calendar.epoch,
      selected: editable.map((row) => row.id),
      calendarBasis: editable.map((row) => ({ id: row.id, version: row.version })),
    }
    if (pendingEdit && (!editable.length || pendingEdit.epoch !== calendar.epoch)) {
      return {
        answer: 'Cuộc hẹn vừa thay đổi. Bạn mở lịch hoặc gửi lại yêu cầu để xem bản mới nhất.',
        actions: [{ kind: 'open-calendar' }],
      }
    }

    const isCancelIntent = isCancelIntentInitial
    const isBatchCancel =
      !pendingEdit &&
      !explicitQuotedEdit &&
      (inferred
        ? inferred.editScope === 'batch' || (isCancelIntent && editable.length > 1)
        : batchCancelHint || (isCancelIntent && editable.length > 1))

    if (!inferred && isBatchCancel && fallback.unresolvedScope) {
      return {
        calendarEpoch: calendar.epoch,
        selected: [],
        calendarBasis: [],
        source: 'fallback',
        answer: `Mình chưa xác định chắc chắn phạm vi “${fallback.unresolvedScope}” để hủy hàng loạt. Bạn hãy nêu rõ ngày cụ thể (ví dụ hôm nay, ngày mai, thứ Sáu hoặc ngày DD/MM) hoặc mở Cá nhân để chọn lịch cần hủy nhé.`,
        actions: [{ kind: 'open-calendar' }, ...actions],
      }
    }

    if (isBatchCancel && editable.length >= 1) {
      const cancelActions = []
      const cancelWidgets = []
      for (const row of editable) {
        const practice = isPracticeEvent(row.event)
        const draft = {
          title: row.event.title,
          location: row.event.location ?? '',
          start: wallTime(row.event.startAt),
          end: wallTime(row.event.endAt),
        }
        cancelActions.push({
          kind: 'change-calendar-event',
          id: row.id,
          proposal: {
            caseId: row.id,
            etag: row.event.etag,
            operation: 'cancel',
            source: practice ? 'practice' : 'google',
            draft,
          },
        })
        if (cancelWidgets.length < 3) {
          const widget = await proposeCalendarDiffWidget({
            caseId: row.id,
            etag: row.event.etag,
            version: row.version,
            event: row.event,
            operation: 'cancel',
            draft,
            canWrite: calendar.canWrite === true,
            usePractice: practice,
            calendarSource: calendar.source === 'google' ? 'google' : 'sample',
            pool,
            recipient,
            externalEvents: calendar.events,
          })
          if (widget) cancelWidgets.push(widget)
        }
      }
      const titles = editable
        .slice(0, 5)
        .map((row) => `“${narrativeTitle(row.event)}”`)
        .join(', ')
      const more = editable.length > 5 ? ` và ${editable.length - 5} lịch khác` : ''
      const readonlyNote = readonly.length
        ? ` Ngoài ra còn ${readonly.length} sự kiện chỉ xem (lịch mẫu hoặc không do bạn tổ chức) nên chưa thể hủy trực tiếp.`
        : ''
      const answerText =
        editable.length > 1
          ? `Mình tìm thấy ${editable.length} cuộc hẹn có thể hủy (${titles}${more}).${readonlyNote} Để đảm bảo an toàn, bạn xem lại và bấm nút xác nhận hủy trên từng thẻ bên dưới nhé.`
          : `Mình tìm thấy 1 cuộc hẹn có thể hủy: ${titles}.${readonlyNote} Bạn xem lại và bấm nút xác nhận hủy bên dưới nhé.`
      return {
        ...basis,
        source: inferred ? 'model' : 'fallback',
        answer: answerText,
        actions: cancelActions,
        ...(cancelWidgets.length ? { widgets: cancelWidgets } : {}),
        calendarEdit: { batch: true, incomplete: false, epoch: calendar.epoch, request: message },
      }
    }

    if (agentOn && editable.length === 1) {
      const { id, event, version } = editable[0]
      const practice = isPracticeEvent(event)
      const edit = await proposeCalendarEdit({
        message,
        event,
        previous: pendingEdit,
        dates,
        trace,
        signal,
        model,
      })
      signal?.throwIfAborted()
      if (edit?.operation === 'other' && pendingEdit) {
        return {
          answer: 'Bạn có thể nói mình muốn làm gì tiếp theo hoặc mở lịch để xem cuộc hẹn.',
          actions: [{ kind: 'open-calendar' }],
        }
      }
      if (edit?.operation === 'withdraw') {
        return {
          ...basis,
          source: 'model',
          draftWithdrawn: true,
          answer: 'Mình đã dừng bản nháp thay đổi.',
          actions: [],
        }
      }
      const operation =
        edit?.operation === 'update' || edit?.operation === 'cancel' ? edit.operation : undefined
      const target = { caseId: id, etag: event.etag }
      const calendarSource = calendar.source === 'google' ? 'google' : 'sample'
      let conflict
      if (operation === 'update' && edit.draft?.start && edit.draft?.end) {
        const fit = await checkCalendarFit({
          pool,
          recipient,
          event: {
            startsAt: edit.draft.start,
            endsAt: edit.draft.end,
            location: edit.draft.location ?? '',
            online:
              typeof edit.draft.online === 'boolean'
                ? edit.draft.online
                : event.status === 'online',
          },
          now: new Date(timestamp),
          externalEvents: calendar.events,
          excludeAppointmentIds: [id, event.id].filter(Boolean),
          calendarSource,
          eventLabel: 'cuộc hẹn này',
        }).catch(() => null)
        conflict = formatConflict(fit)
      }
      const widget =
        operation &&
        (await proposeCalendarDiffWidget({
          ...target,
          version,
          event,
          operation,
          draft: edit.draft,
          canWrite: calendar.canWrite === true,
          usePractice: practice,
          calendarSource,
          pool,
          recipient,
          externalEvents: calendar.events,
        }))
      if (edit) {
        const siblingNote =
          operation && readonly.length && !pendingEdit && namedEdit.length !== 1
            ? `Lưu ý: trong lịch còn có ${readonly
                .slice(0, 3)
                .map((row) => `“${narrativeTitle(row.event)}”`)
                .join(', ')} (lịch mẫu/chỉ xem, không sửa trực tiếp được) cũng khớp tên. `
            : ''
        const defaultOpAnswer = conflict
          ? `${siblingNote}${conflict.status === 'overlap' ? 'Cảnh báo trùng lịch' : 'Lưu ý lịch sát giờ'}: ${conflict.reason} Bạn xem lại thay đổi bên dưới rồi xác nhận nhé.`
          : practice
            ? `${siblingNote}Bạn xem lại thay đổi bên dưới rồi xác nhận trên Lịch PAPA.`
            : `${siblingNote}Bạn xem lại thay đổi bên dưới rồi xác nhận trên Google Calendar.`
        return {
          ...basis,
          source: 'model',
          answer: operation
            ? defaultOpAnswer
            : (safeNarrative(edit.question?.includes('?') ? edit.question : undefined) ??
              'Bạn muốn thay đổi chi tiết nào của cuộc hẹn này?'),
          actions: [
            {
              kind: 'change-calendar-event',
              id,
              ...(operation && {
                proposal: {
                  ...target,
                  operation,
                  source: practice ? 'practice' : 'google',
                  draft: edit.draft,
                  ...(conflict ? { conflict } : {}),
                },
              }),
            },
          ],
          ...(widget && { widgets: [widget] }),
          calendarEdit: {
            ...target,
            epoch: calendar.epoch,
            operation: operation ?? 'clarify',
            source: practice ? 'practice' : 'google',
            request: pendingEdit?.request ?? message,
            incomplete: !operation,
            ...(operation === 'update' && { draft: edit.draft }),
          },
        }
      }
    }

    if (editable.length) {
      const overview = scheduleOverviewWidget({
        rangeLabel: 'Lịch có thể chỉnh sửa',
        calendarSource:
          calendar.source === 'google'
            ? 'google'
            : editable.some((r) => r.event.practice)
              ? 'local'
              : 'sample',
        events: editable.map((row) => ({
          id: row.id,
          path: row.event.casePath,
          version: row.version,
          editable: row.editable,
          event: row.event,
        })),
        canConnect: connect,
      })
      return {
        ...basis,
        answer: 'Chọn cuộc hẹn bạn muốn đổi giờ hoặc hủy để mình chuẩn bị bản nháp nhé.',
        actions: editable.map((row) => ({
          ...appointmentDetails(row, ['start']),
          openPath: row.event.casePath + '?sua-lich=1',
        })),
        ...(overview ? { widgets: [overview] } : {}),
      }
    }
    if (readonly.length) {
      const titles = readonly
        .slice(0, 4)
        .map((row) => `“${narrativeTitle(row.event)}”`)
        .join(', ')
      return {
        ...basis,
        answer: `Mình tìm thấy ${readonly.length} sự kiện khớp (${titles}) nhưng đây là lịch chỉ xem (lịch mẫu hoặc không do bạn tổ chức) nên chưa thể sửa hay hủy trực tiếp. Bạn có thể mở Cá nhân để xem thêm.`,
        actions: [{ kind: 'open-calendar' }, ...actions],
      }
    }
    return {
      ...basis,
      answer: isCancelIntent
        ? 'Mình không tìm thấy cuộc hẹn nào khớp yêu cầu để hủy trong lịch hiện tại. Bạn có thể mở Cá nhân để kiểm tra.'
        : 'Mình chưa tìm thấy cuộc hẹn phù hợp do bạn tổ chức. Bạn có thể kiểm tra trong Cá nhân.',
      actions: [{ kind: 'open-calendar' }, ...actions],
    }
  }

  const readRange = resolveReadRange(message, candidates, timestamp)
  if (readRange.invalid) {
    return {
      answer: `Ngày “${readRange.rangeLabel}” chưa hợp lệ. Bạn kiểm tra lại ngày tháng giúp mình nhé.`,
      source: 'fallback',
      selected: [],
      calendarEpoch: calendar.epoch,
      focusFields: fields.length ? fields : ['start'],
      calendarBasis: [],
      actions: [{ kind: 'open-calendar' }, ...actions],
    }
  }

  if (unmatchedQuery && !selected.length) {
    const modeledNotFound =
      inferred && !inferred.selected.length ? safeNarrative(inferred.answer) : undefined
    const notFoundAnswer =
      modeledNotFound && !/xac nhan diem|diem di va diem den/i.test(plain(modeledNotFound))
        ? modeledNotFound
        : buildUnmatchedReply(unmatchedQuery, candidates, calendar.source)
    return {
      answer: notFoundAnswer,
      source: inferred ? 'model' : 'fallback',
      selected: [],
      calendarEpoch: calendar.epoch,
      focusFields: fields.length ? fields : ['start'],
      calendarBasis: [],
      actions: [{ kind: 'open-calendar' }, ...actions],
    }
  }

  const selectedFields = [
    ...new Set([
      ...fields,
      ...(inferred?.fields ?? []).filter((field) => field !== 'notes' || fields.includes('notes')),
    ]),
  ]
  let visible = selectedFields.length ? selectedFields : ['start']
  if (selected.length === 1 && selected[0].event.status === 'online') {
    visible = [...new Set(['start', 'meeting', ...visible])]
  }

  const normalizedMessage = plain(message)
  const broadOverviewCue =
    /\b(co lich gi|nhung lich|cac lich|lich nao|lich trinh|xem lich|liet ke|tong quan|ranh|gio trong|ban gi|co gi|may lich|bao nhieu lich)\b/.test(
      normalizedMessage,
    )
  const specificDetailCue = fields.some((field) => ['location', 'meeting', 'notes'].includes(field))
  const asksScheduleOverview =
    selected.length === 1
      ? broadOverviewCue && !specificDetailCue
      : /\b(hom nay|ngay mai|ngay kia|ngay mot|tuan nay|tuan sau|tuan toi|cuoi tuan|ranh|gio trong|trong lich|lich trinh|nhung lich|cac lich|lich nao|co lich gi|co gi|xem lich|liet ke|tong quan|may lich|bao nhieu lich)\b/.test(
          normalizedMessage,
        )
  const calendarSource =
    calendar.source === 'google'
      ? 'google'
      : selected.some((row) => row.event.practice) || candidates.some((row) => row.event.practice)
        ? 'local'
        : 'sample'

  const fullRangeEvents = readRange.explicit
    ? candidates.filter((row) => eventMatchesReadRange(row.event, readRange))
    : candidates
  if ((readRange.past || readRange.invalid) && !fullRangeEvents.length) {
    selected = []
  } else if (
    inferred &&
    !selected.length &&
    !unmatchedQuery &&
    focusedIndex > 0 &&
    !wantsManage &&
    !readRange.past &&
    !readRange.invalid &&
    inferred.presentation !== 'overview' &&
    !(readRange.explicit && !fullRangeEvents.length) &&
    !asksScheduleOverview
  ) {
    const focused = candidates[focusedIndex - 1]
    if (focused) {
      selected = [focused]
      if (focused.event.status === 'online' && !visible.includes('meeting')) {
        visible = [...new Set(['start', 'meeting', ...visible])]
      }
    }
  }

  const suppressWidget = inferred?.presentation === 'text'
  const showOverview =
    inferred?.presentation === 'overview'
      ? true
      : inferred?.presentation === 'detail'
        ? false
        : asksScheduleOverview

  const widgets = []
  if (!suppressWidget) {
    if (selected.length === 1 && !showOverview) {
      widgets.push(...buildCandidateAppointmentWidgets(selected[0], timestamp))
    } else if (!readRange.past && !readRange.invalid) {
      const overviewEvents = selected.length ? selected : fullRangeEvents
      const overview = scheduleOverviewWidget({
        rangeLabel: readRange.rangeLabel,
        calendarSource,
        events: overviewEvents.map((row) => ({
          id: row.id,
          path: row.event.casePath ?? `/ca-nhan/cuoc-hen/${row.id}`,
          version: row.version,
          editable: row.editable,
          event: row.event,
        })),
        freeSummary: buildFreeSummary(
          selected.length && readRange.explicit ? fullRangeEvents : overviewEvents,
          readRange,
        ),
        canConnect: connect,
      })
      if (overview) widgets.push(overview)
    }
  }

  let modeledAnswer =
    (readRange.past || readRange.invalid) && !fullRangeEvents.length
      ? undefined
      : safeNarrative(inferred?.answer)
  if (modeledAnswer && selected.length === 1) {
    const lowerModeled = plain(modeledAnswer)
    if (
      /(?:cho biet|noi ro|xac nhan).*(?:cuoc hen|buoi hop|su kien) nao|(?:cuoc hen|buoi hop|su kien) nao.*(?:kiem tra|xem)/.test(
        lowerModeled,
      )
    ) {
      modeledAnswer = undefined
    }
  }
  const sourceNote =
    calendar.source === 'sample'
      ? 'Đây là lịch mẫu. Bạn có thể kết nối Google Calendar hoặc tạo lịch mới trên Lịch PAPA.'
      : ''
  const overviewEventsForAnswer = selected.length ? selected : fullRangeEvents

  const sanitizeNotesText = (text) => {
    const stripped = text
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(?:https?:\/\/|www\.)\S+/gi, '[liên kết]')
      .trim()
    return stripped ? safeNarrative(stripped) : undefined
  }
  const detailAnswer = (row) => {
    const base = formatSingleEventSummary(row)
    const rawNotes = row.event.preparation?.notes?.trim()
    if (!fields.includes('notes') || !rawNotes) return base
    const cleanNotes = sanitizeNotesText(rawNotes)
    return cleanNotes
      ? `${base} Ghi chú: ${cleanNotes}`
      : `${base} Bạn có thể xem ghi chú trực tiếp trên thẻ cuộc hẹn.`
  }

  const only = selected.length === 1 ? selected[0] : undefined
  const missingPoints = Boolean(
    confirmingPreviousPlan &&
    only &&
    ['in-person', 'missing-location'].includes(only.event.status) &&
    only.plan?.kind !== 'travel',
  )
  const answer = missingPoints
    ? `“${narrativeTitle(only.event)}” lúc ${startOf(only.event)}. Bạn xác nhận điểm đi và điểm đến bên dưới để mình tính tuyến nhé.`
    : modeledAnswer
      ? modeledAnswer
      : readRange.invalid
        ? `Ngày “${readRange.rangeLabel}” chưa hợp lệ. Bạn kiểm tra lại ngày tháng giúp mình nhé.`
        : !overviewEventsForAnswer.length
          ? readRange.past
            ? `Trong ${readRange.rangeLabel.toLowerCase()} hiện không có lịch hẹn nào được lưu trong phiên này.`
            : readRange.explicit
              ? `Trong ${readRange.rangeLabel.toLowerCase()} hiện bạn chưa có lịch hẹn nào, các khung giờ đều đang trống.${sourceNote ? ' ' + sourceNote : ''}`
              : calendar.source === 'sample'
                ? 'Mình đang xem lịch mẫu và chưa thấy cuộc hẹn sắp tới.'
                : 'Mình chưa thấy cuộc hẹn nào trong 7 ngày tới.'
          : overviewEventsForAnswer.length === 1 && !showOverview
            ? detailAnswer(overviewEventsForAnswer[0])
            : `Trong ${readRange.rangeLabel.toLowerCase()} bạn có ${overviewEventsForAnswer.length} sự kiện: ${overviewEventsForAnswer
                .slice(0, 3)
                .map((row) => `“${narrativeTitle(row.event)}” (${startOf(row.event)})`)
                .join(
                  ', ',
                )}${overviewEventsForAnswer.length > 3 ? ` và ${overviewEventsForAnswer.length - 3} lịch khác` : ''}.`

  return {
    answer,
    source: inferred ? 'model' : 'fallback',
    selected: selected.map((row) => row.id),
    calendarEpoch: calendar.epoch,
    focusFields: visible,
    calendarBasis: selected
      .filter((row) => Number.isInteger(row.version))
      .map((row) => ({ id: row.id, version: row.version })),
    actions: [
      ...selected.map((row) => ({
        ...appointmentDetails(row, selected.length > 1 ? ['start'] : visible),
        ...((confirmingPreviousPlan || missingPoints) && row.event.casePath
          ? { openPath: row.event.casePath }
          : {}),
      })),
      ...actions,
    ],
    ...(widgets.length ? { widgets } : {}),
  }
}
