export const rideSteps = [
  { key: 'confirmed', status: 'confirmed-simulation', label: 'Đã xác nhận' },
  { key: 'arriving', status: 'driver-arriving', label: 'Xe đang đến' },
  { key: 'arrived', status: 'arrived', label: 'Xe đã đến điểm đón' },
] as const

export function simulatedRideProgress(
  confirmedAt: string,
  pickupMinutes: number | null | undefined,
  now: number,
) {
  const start = Date.parse(confirmedAt)
  if (
    !Number.isFinite(start) ||
    pickupMinutes == null ||
    !Number.isSafeInteger(pickupMinutes) ||
    pickupMinutes < 0
  ) {
    return { index: 0, etaMinutes: null, nextAt: null }
  }
  const minute = 60_000
  const arrival = start + pickupMinutes * minute
  const arriving = start + 12_000
  if (now >= arrival) return { index: 2, etaMinutes: 0, nextAt: null }
  const index = now >= arriving ? 1 : 0
  const etaMinutes = Math.ceil((arrival - Math.max(now, start)) / minute)
  const nextMinute = arrival - (etaMinutes - 1) * minute
  return { index, etaMinutes, nextAt: Math.min(nextMinute, index === 0 ? arriving : arrival) }
}
