import { z } from 'zod'

const minute = 60_000
const youthHouse = {
  label: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
  latitude: 10.7824,
  longitude: 106.6979,
}
export function callLeadMinutes(plan) {
  return (plan?.rainProbability ?? 0) >= 60 ? 10 : (plan?.bufferMinutes ?? 5) < 5 ? 9 : 8
}

export const sampleOrigin = { label: 'Chợ Bến Thành', latitude: 10.7725, longitude: 106.698 }
export const point = z.object({
  label: z.string().trim().min(1).max(200),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
})

const geocodeCache = new Map()
const inFlightGeocodes = new Map()
const geocodeCacheLimit = 200
const geocodeHitTtlMs = 5 * 60_000
const geocodeEmptyTtlMs = 30_000
const geocodeHeaders = {
  'User-Agent': 'PAPA/1.0 (+https://github.com/TraVisL586/papa)',
  Accept: 'application/json',
}
const disabledGeocoderValues = new Set(['off', 'disabled', 'none', 'false', '0'])

function dedupeLocations(items, limit = 5) {
  const seenKey = new Set()
  const seenPlace = new Set()
  const result = []
  for (const item of items) {
    const labelKey = item.label.toLowerCase()
    const fullKey = `${labelKey}|${(item.detail ?? '').toLowerCase()}`
    const placeKey = `${labelKey}|${item.latitude.toFixed(3)}|${item.longitude.toFixed(3)}`
    if (seenKey.has(fullKey) || seenPlace.has(placeKey)) continue
    seenKey.add(fullKey)
    seenPlace.add(placeKey)
    result.push(item)
    if (result.length >= limit) break
  }
  return result
}

function parseCustomGeocoderRows(rows) {
  const list = Array.isArray(rows) ? rows : rows && typeof rows === 'object' ? [rows] : []
  return list
    .flatMap((row) => {
      if (
        ![row?.lat, row?.lon].every(
          (value) => typeof value === 'number' || (typeof value === 'string' && value.trim()),
        )
      )
        return []
      const display = String(row.display_name ?? '').trim()
      const match = point.safeParse({
        label: display.slice(0, 200),
        latitude: Number(row.lat),
        longitude: Number(row.lon),
      })
      return match.success ? [match.data] : []
    })
    .slice(0, 5)
}

function formatPhotonFeature(feature) {
  const [lon, lat] = feature?.geometry?.coordinates ?? []
  const props = feature?.properties ?? {}
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const streetLine = [props.housenumber, props.street]
    .filter((value) => typeof value === 'string' && value.trim())
    .join(' ')
    .trim()
  const rawLabel =
    (typeof props.name === 'string' && props.name.trim()) ||
    streetLine ||
    (typeof props.district === 'string' && props.district.trim()) ||
    (typeof props.locality === 'string' && props.locality.trim()) ||
    (typeof props.city === 'string' && props.city.trim()) ||
    ''
  if (!rawLabel) return null
  const label = rawLabel.slice(0, 200)
  const labelLower = label.toLowerCase()
  const detailParts = []
  for (const candidate of [
    streetLine,
    props.district || props.locality,
    props.city || props.county,
    props.state,
  ]) {
    if (typeof candidate !== 'string') continue
    const trimmed = candidate.trim()
    if (!trimmed) continue
    const lower = trimmed.toLowerCase()
    if (lower === labelLower || labelLower.includes(lower)) continue
    if (detailParts.some((existing) => existing.toLowerCase() === lower)) continue
    detailParts.push(trimmed)
  }
  const detail = detailParts.join(', ').slice(0, 200)
  const match = point.safeParse({ label, latitude: Number(lat), longitude: Number(lon) })
  return match.success ? { ...match.data, ...(detail ? { detail } : {}) } : null
}

function parsePhotonFeatures(features, { restrictToVn = true } = {}) {
  if (!Array.isArray(features)) return []
  let candidates = features
  if (restrictToVn) {
    const vnFeatures = features.filter(
      (feature) => String(feature?.properties?.countrycode ?? '').toUpperCase() === 'VN',
    )
    candidates = vnFeatures.length
      ? vnFeatures
      : features.filter((feature) => {
          const [lon, lat] = feature?.geometry?.coordinates ?? []
          return (
            Number.isFinite(lat) &&
            Number.isFinite(lon) &&
            lat >= 8.1 &&
            lat <= 23.5 &&
            lon >= 102.1 &&
            lon <= 109.5
          )
        })
  }
  const items = candidates.map(formatPhotonFeature).filter(Boolean)
  return dedupeLocations(items, 5)
}

function readGeocodeCache(key, now) {
  const hit = geocodeCache.get(key)
  if (!hit) return null
  if (hit.expiresAt <= now) {
    geocodeCache.delete(key)
    return null
  }
  return hit.value
}

function writeGeocodeCache(key, value, now) {
  if (geocodeCache.size >= geocodeCacheLimit) {
    const oldest = geocodeCache.keys().next().value
    if (oldest !== undefined) geocodeCache.delete(oldest)
  }
  geocodeCache.set(key, {
    value,
    expiresAt: now + (value.points.length ? geocodeHitTtlMs : geocodeEmptyTtlMs),
  })
}

export function isLocalLocationQuery(rawQuery, endpoint = process.env.PAPA_GEOCODER_URL) {
  const query = String(rawQuery ?? '').trim()
  if (!query) return true
  if (destinationFromCalendar(query) || /^https?:/i.test(query)) return true
  const configured = typeof endpoint === 'string' ? endpoint.trim() : ''
  return Boolean(configured && disabledGeocoderValues.has(configured.toLowerCase()))
}

export function createLocationRateLimiter({
  windowMs = 60_000,
  maxRequests = 30,
  maxKeys = 500,
} = {}) {
  const history = new Map()
  return function take(recipient, now = Date.now()) {
    const cutoff = now - windowMs
    if (history.size > maxKeys) {
      for (const [key, entries] of history) {
        const active = entries.filter((ts) => ts > cutoff)
        if (active.length) history.set(key, active)
        else history.delete(key)
      }
    }
    const recent = (history.get(recipient) ?? []).filter((ts) => ts > cutoff)
    if (recent.length >= maxRequests) {
      history.set(recipient, recent)
      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)),
      }
    }
    recent.push(now)
    history.set(recipient, recent)
    return { allowed: true, retryAfter: 0 }
  }
}

export async function searchLocations(
  rawQuery,
  {
    endpoint = process.env.PAPA_GEOCODER_URL,
    request = fetch,
    useCache = true,
    now = Date.now(),
  } = {},
) {
  const query = String(rawQuery ?? '').trim()
  const pin = destinationFromCalendar(query)
  if (pin) {
    return {
      ok: true,
      data: {
        points: [
          { ...pin, label: pin.label === 'Điểm đến từ lịch' ? 'Điểm trên bản đồ' : pin.label },
        ],
      },
    }
  }
  if (/^https?:/i.test(query)) return { ok: false, status: 400, code: 'pin-required' }

  const configured = typeof endpoint === 'string' ? endpoint.trim() : ''
  if (configured && disabledGeocoderValues.has(configured.toLowerCase())) {
    return { ok: false, status: 503, code: 'address-lookup-unconfigured' }
  }

  if (configured) {
    try {
      const url = new URL(configured)
      url.search = new URLSearchParams({
        q: query,
        format: 'jsonv2',
        limit: '5',
        'accept-language': 'vi',
      })
      const res = await request(url, {
        signal: AbortSignal.timeout(4500),
        redirect: 'error',
        headers: geocodeHeaders,
      })
      if (!res.ok) throw new Error('Lookup unavailable')
      const rows = await res.json()
      return {
        ok: true,
        data: { points: parseCustomGeocoderRows(rows), attribution: 'OpenStreetMap' },
      }
    } catch {
      return { ok: false, status: 503, code: 'lookup-unavailable' }
    }
  }

  const cacheKey = query.replace(/\s+/g, ' ').toLowerCase()
  const canCache = useCache && request === fetch
  if (canCache) {
    const cached = readGeocodeCache(cacheKey, now)
    if (cached) return { ok: true, data: cached }
  }

  const existingFlight = inFlightGeocodes.get(cacheKey)
  if (existingFlight) return existingFlight

  const flight = (async () => {
    try {
      const photonUrl = new URL('https://photon.komoot.io/api')
      photonUrl.search = new URLSearchParams({
        q: query,
        limit: '8',
        lat: '10.7769',
        lon: '106.7009',
        bbox: '102.1,8.1,109.5,23.5',
      })
      const res = await request(photonUrl, {
        signal: AbortSignal.timeout(4500),
        redirect: 'error',
        headers: geocodeHeaders,
      })
      if (!res.ok) throw new Error('Lookup unavailable')
      const body = await res.json()
      const payload = { points: parsePhotonFeatures(body?.features), attribution: 'OpenStreetMap' }
      if (canCache) writeGeocodeCache(cacheKey, payload, now)
      return { ok: true, data: payload }
    } catch {
      return { ok: false, status: 503, code: 'lookup-unavailable' }
    }
  })()

  inFlightGeocodes.set(cacheKey, flight)
  try {
    return await flight
  } finally {
    if (inFlightGeocodes.get(cacheKey) === flight) inFlightGeocodes.delete(cacheKey)
  }
}

export async function reverseLocation(
  rawLatitude,
  rawLongitude,
  {
    endpoint = process.env.PAPA_GEOCODER_URL,
    request = fetch,
    useCache = true,
    now = Date.now(),
  } = {},
) {
  const latitude = Number(rawLatitude)
  const longitude = Number(rawLongitude)
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return { ok: false, status: 400, code: 'invalid-coordinates' }
  }

  const configured = typeof endpoint === 'string' ? endpoint.trim() : ''
  if (configured && disabledGeocoderValues.has(configured.toLowerCase())) {
    return { ok: false, status: 503, code: 'address-lookup-unconfigured' }
  }

  if (configured) {
    try {
      const url = new URL(configured)
      url.pathname = url.pathname.replace(/\/search\/?$/, '/reverse')
      url.search = new URLSearchParams({
        lat: String(latitude),
        lon: String(longitude),
        format: 'jsonv2',
        'accept-language': 'vi',
      })
      const res = await request(url, {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
        headers: geocodeHeaders,
      })
      if (!res.ok) throw new Error('Reverse lookup unavailable')
      const rows = await res.json()
      const points = parseCustomGeocoderRows(rows)
      return { ok: true, data: { point: points[0] ?? null, attribution: 'OpenStreetMap' } }
    } catch {
      return { ok: false, status: 503, code: 'lookup-unavailable' }
    }
  }

  const cacheKey = `rev:${latitude.toFixed(4)},${longitude.toFixed(4)}`
  const canCache = useCache && request === fetch
  if (canCache) {
    const cached = readGeocodeCache(cacheKey, now)
    if (cached)
      return {
        ok: true,
        data: { point: cached.points[0] ?? null, attribution: cached.attribution },
      }
  }

  const existingFlight = inFlightGeocodes.get(cacheKey)
  if (existingFlight) return existingFlight

  const flight = (async () => {
    try {
      const photonUrl = new URL('https://photon.komoot.io/reverse')
      photonUrl.search = new URLSearchParams({
        lat: String(latitude),
        lon: String(longitude),
        limit: '1',
      })
      const res = await request(photonUrl, {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
        headers: geocodeHeaders,
      })
      if (!res.ok) throw new Error('Reverse lookup unavailable')
      const body = await res.json()
      const points = parsePhotonFeatures(body?.features, { restrictToVn: false })
      const cachePayload = { points, attribution: 'OpenStreetMap' }
      if (canCache) writeGeocodeCache(cacheKey, cachePayload, now)
      return { ok: true, data: { point: points[0] ?? null, attribution: 'OpenStreetMap' } }
    } catch {
      return { ok: false, status: 503, code: 'lookup-unavailable' }
    }
  })()

  inFlightGeocodes.set(cacheKey, flight)
  try {
    return await flight
  } finally {
    if (inFlightGeocodes.get(cacheKey) === flight) inFlightGeocodes.delete(cacheKey)
  }
}

export function destinationFromCalendar(location) {
  if (/nh[àa]\s*v[ăa]n\s*h[óo]a\s*thanh\s*ni[êe]n/i.test(location) && !/https?:/i.test(location))
    return youthHouse
  let coordinates
  if (/^https?:/i.test(location)) {
    let url
    try {
      url = new URL(location)
    } catch {
      return null
    }
    if (
      !/^(?:(?:www|maps)\.)?google\.(?:com|com\.vn)$/.test(url.hostname) &&
      url.hostname !== 'maps.apple.com'
    )
      return null
    const query =
      url.searchParams.get('query') ?? url.searchParams.get('q') ?? url.searchParams.get('ll') ?? ''
    coordinates =
      url.pathname.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ??
      query.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/) ??
      url.pathname.match(/^\/maps\/place\/(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)(?:\/|$)/)
  } else coordinates = location.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/)
  if (!coordinates) return null
  const parsed = point.safeParse({
    label: 'Điểm đến từ lịch',
    latitude: Number(coordinates[1]),
    longitude: Number(coordinates[2]),
  })
  return parsed.success ? parsed.data : null
}

async function read(url, timeout, request) {
  const response = await request(url, { signal: AbortSignal.timeout(timeout) })
  if (!response.ok) throw new Error('Planning source unavailable')
  return response.json()
}

export async function buildPlan(
  event,
  origin,
  destination,
  { now = Date.now(), request = fetch, sample = false } = {},
) {
  if (!event.startAt || !['online', 'in-person', 'missing-location'].includes(event.status))
    return null
  if (event.status === 'online') {
    return {
      kind: 'online',
      reminderAt: new Date(Date.parse(event.startAt) - 10 * minute).toISOString(),
      timeSource: 'Calendar',
      choices: ['acknowledge', 'other'],
    }
  }
  const timeReminder = event.practice
    ? { reminderAt: new Date(Date.parse(event.startAt) - 10 * minute).toISOString() }
    : {}
  if (!origin || !destination)
    return { kind: 'missing-points', ...timeReminder, choices: ['other'] }

  const directions = new URL('https://www.google.com/maps/dir/')
  directions.search = new URLSearchParams({
    api: '1',
    origin: `${origin.latitude},${origin.longitude}`,
    destination: `${destination.latitude},${destination.longitude}`,
  })
  const route = new URL(
    `/route/v1/driving/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}`,
    'https://router.project-osrm.org',
  )
  route.searchParams.set('overview', 'false')
  const arrivalHour = Math.floor(Date.parse(event.startAt) / 3_600_000) * 3600
  const weather = new URL('https://api.open-meteo.com/v1/forecast')
  weather.search = new URLSearchParams({
    latitude: destination.latitude,
    longitude: destination.longitude,
    hourly: 'precipitation_probability',
    timeformat: 'unixtime',
    timezone: 'GMT',
    forecast_days: '8',
  })

  const [routeResult, weatherResult] = sample
    ? [
        { status: 'fulfilled', value: { routes: [{ duration: 1800, distance: 7500 }] } },
        {
          status: 'fulfilled',
          value: { hourly: { time: [arrivalHour], precipitation_probability: [45] } },
        },
      ]
    : await Promise.allSettled([read(route, 6500, request), read(weather, 3500, request)])
  const best = routeResult.value?.routes?.[0]
  const hourly = weatherResult.value?.hourly
  const rain = Array.isArray(hourly?.time)
    ? hourly.precipitation_probability?.[hourly.time.indexOf(arrivalHour)]
    : null
  const rainProbability = Number.isFinite(rain) && rain >= 0 && rain <= 100 ? rain : null
  const weatherSource = rainProbability === null ? null : sample ? 'Lịch mẫu' : 'Open-Meteo'
  if (
    !Number.isFinite(best?.duration) ||
    best.duration < 0 ||
    !Number.isFinite(best.distance) ||
    best.distance < 0
  ) {
    return {
      kind: 'route-unavailable',
      directionsUrl: directions.href,
      rainProbability,
      weatherSource,
      ...timeReminder,
      choices: ['other'],
    }
  }
  const etaMinutes = Math.max(1, Math.ceil(best.duration / 60))
  const bufferMinutes = Math.ceil(etaMinutes * (rainProbability >= 40 ? 0.15 : 0.1))
  const leaveTime = Date.parse(event.startAt) - (etaMinutes + bufferMinutes) * minute
  return {
    kind: 'travel',
    etaMinutes,
    bufferMinutes,
    distanceMeters: Math.round(best.distance),
    rainProbability,
    leaveAt: new Date(leaveTime).toISOString(),
    reminderAt: new Date(leaveTime - 15 * minute).toISOString(),
    plannedAt: new Date(now).toISOString(),
    directionsUrl: directions.href,
    timeSource: sample ? 'Lịch mẫu' : 'OSRM',
    weatherSource,
    choices: ['self', 'ride', 'other'],
    ride: { label: 'Xe thử nghiệm', pickupMinutes: 5, simulated: true },
  }
}
