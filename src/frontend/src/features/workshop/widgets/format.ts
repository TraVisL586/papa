const VIETNAM_TZ = 'Asia/Ho_Chi_Minh'

const vndCurrency = new Intl.NumberFormat('vi-VN', {
  style: 'currency',
  currency: 'VND',
})

const dayFmt = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: VIETNAM_TZ,
})

const timeFmt = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: VIETNAM_TZ,
})

const shortDateTimeFmt = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: VIETNAM_TZ,
})

const isoDayFmt = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: VIETNAM_TZ,
})

export function formatWorkshopVnd(amount: number | null, emptyLabel = 'Chưa có giá'): string {
  if (amount === null) return emptyLabel
  if (amount === 0) return 'Miễn phí (0 ₫)'
  return vndCurrency.format(amount)
}

export function formatWorkshopDateTime(iso: string | null): string {
  if (!iso) return 'Chưa rõ thời gian'
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return 'Chưa rõ thời gian'
  return shortDateTimeFmt.format(d)
}

export function formatWorkshopSlot(
  startsAt: string | null,
  endsAt?: string | null,
  emptyLabel = 'Chưa rõ thời gian',
): string {
  if (!startsAt) return emptyLabel
  const start = new Date(startsAt)
  if (!Number.isFinite(start.getTime())) return emptyLabel
  if (!endsAt) return `${dayFmt.format(start)} · ${timeFmt.format(start)}`
  const end = new Date(endsAt)
  if (!Number.isFinite(end.getTime())) return `${dayFmt.format(start)} · ${timeFmt.format(start)}`
  if (isoDayFmt.format(start) === isoDayFmt.format(end)) {
    return `${dayFmt.format(start)} · ${timeFmt.format(start)} – ${timeFmt.format(end)}`
  }
  return `${shortDateTimeFmt.format(start)} – ${shortDateTimeFmt.format(end)}`
}
