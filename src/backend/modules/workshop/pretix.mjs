const ORGANIZER_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const EVENT_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const VND_DECIMAL_RE = /^(\d+)(?:\.(0+))?$/
const DEFAULT_CACHE_TTL_MS = 120_000
const DEFAULT_TIMEOUT_MS = 12_000
const MAX_PAGINATION_PAGES = 3
const EVENT_ENRICH_CONCURRENCY = 6

export class PretixClientError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} code
   * @param {string} message
   */
  constructor(statusCode, code, message) {
    super(message)
    this.name = 'PretixClientError'
    this.statusCode = statusCode
    this.code = code
  }
}

function isLoopbackHost(hostname) {
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '[::1]' ||
    hostname === '::1'
  )
}

function normalizeBaseUrl(rawValue) {
  if (typeof rawValue !== 'string' || !rawValue.trim()) return null
  try {
    const parsed = new URL(rawValue.trim())
    if (parsed.username || parsed.password) return null
    if (
      parsed.protocol !== 'https:' &&
      !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))
    ) {
      return null
    }
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.origin}${pathname}`
  } catch {
    return null
  }
}

function pickLocalizedText(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || null
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const preferredKeys = ['vi', 'vi-vn', 'en', 'en-us']
    for (const key of preferredKeys) {
      if (typeof value[key] === 'string' && value[key].trim()) {
        return value[key].trim()
      }
    }
    for (const candidate of Object.values(value)) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim()
      }
    }
  }
  return null
}

function stripHtmlToPlainText(raw, maxLength = 320) {
  const localized = pickLocalizedText(raw)
  if (!localized) return null
  const text = localized
    .replace(/<\s*(?:br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  if (text.length <= maxLength) return text
  return `${text.slice(0, maxLength - 1).trimEnd()}…`
}

function extractAnnouncement(event, settings = null) {
  const meta = event?.meta_data
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    for (const key of ['announcement', 'notice', 'papa_notice', 'event_notice', 'thong_bao']) {
      const parsed = stripHtmlToPlainText(meta[key])
      if (parsed) return parsed
    }
  }
  return (
    stripHtmlToPlainText(event?.frontpage_text) ??
    stripHtmlToPlainText(settings?.frontpage_text) ??
    null
  )
}

function parseVndAmount(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null
  }
  if (typeof raw === 'string') {
    const match = VND_DECIMAL_RE.exec(raw.trim())
    if (!match) return null
    const parsed = Number(match[1])
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function computeItemAvailability(itemId, quotas) {
  const matching = quotas.filter(
    (quota) => Array.isArray(quota?.items) && quota.items.includes(itemId),
  )
  if (matching.length === 0) {
    return { available: false, availableNumber: 0, availabilityReason: 'no_quota' }
  }

  let available = true
  /** @type {number[]} */
  const counts = []

  for (const quota of matching) {
    const quotaAvailable =
      quota.available !== undefined
        ? Boolean(quota.available)
        : quota.available_number === null ||
          quota.available_number === undefined ||
          Number(quota.available_number) > 0
    if (!quotaAvailable) {
      available = false
    }
    if (typeof quota.available_number === 'number' && Number.isFinite(quota.available_number)) {
      counts.push(Math.max(0, Math.floor(quota.available_number)))
    }
  }

  if (!available) {
    return { available: false, availableNumber: 0, availabilityReason: 'sold_out' }
  }

  return {
    available: true,
    availableNumber: counts.length > 0 ? Math.min(...counts) : null,
    availabilityReason: null,
  }
}

function normalizeItems(rawItems, quotas) {
  /** @type {Array<{id: number, name: string, amountVnd: number, available: boolean, availableNumber: number | null, availabilityReason: string | null}>} */
  const items = []
  for (const item of rawItems) {
    if (!item || typeof item.id !== 'number' || item.active === false) continue
    const amountVnd = parseVndAmount(item.default_price ?? item.price ?? 0)
    if (amountVnd === null) continue
    const availability = computeItemAvailability(item.id, quotas)
    items.push({
      id: item.id,
      name: pickLocalizedText(item.name) || `Vé #${item.id}`,
      amountVnd,
      ...availability,
    })
  }
  return items
}

function resolveEventLocation(event) {
  const localized = pickLocalizedText(event?.location)
  if (!localized) return null
  return localized.replace(/\s*\r?\n+\s*/g, ', ')
}

function normalizeEventSummary(event, rawItems, quotas, settings = null) {
  const items = normalizeItems(rawItems, quotas)
  const availableItems = items.filter((item) => item.available)
  const pricePool = availableItems.length > 0 ? availableItems : items
  const defaultPriceVnd =
    pricePool.length > 0 ? Math.min(...pricePool.map((item) => item.amountVnd)) : null

  let availableNumber = 0
  if (availableItems.length > 0) {
    if (availableItems.some((item) => item.availableNumber === null)) {
      availableNumber = null
    } else {
      availableNumber = Math.max(...availableItems.map((item) => item.availableNumber ?? 0))
    }
  }

  return {
    slug: String(event.slug),
    name: pickLocalizedText(event.name) || String(event.slug),
    location: resolveEventLocation(event),
    startsAt: typeof event.date_from === 'string' && event.date_from ? event.date_from : null,
    endsAt: typeof event.date_to === 'string' && event.date_to ? event.date_to : null,
    announcement: extractAnnouncement(event, settings),
    currency: 'VND',
    testmode: true,
    source: 'sandbox',
    defaultPriceVnd,
    available: availableItems.length > 0,
    availableNumber,
    registrable: availableItems.length > 0,
    items,
  }
}

function resolveLocale(event) {
  if (Array.isArray(event?.locales) && event.locales.includes('vi')) return 'vi'
  if (typeof event?.locale === 'string' && event.locale.trim()) return event.locale.trim()
  if (
    Array.isArray(event?.locales) &&
    typeof event.locales[0] === 'string' &&
    event.locales[0].trim()
  ) {
    return event.locales[0].trim()
  }
  return 'en'
}

/**
 * Create a Pretix REST API client restricted strictly to Test Mode events and VND currency.
 * @param {{ baseUrl?: string, organizer?: string, apiToken?: string, cacheTtlMs?: number, timeoutMs?: number, fetch?: typeof fetch, now?: () => number, logger?: { warn?: Function } }} [options]
 */
export function createPretixClient(options = {}) {
  const rawBaseUrl =
    options.baseUrl !== undefined
      ? options.baseUrl
      : process.env.PRETIX_BASE_URL || 'https://pretix.eu'
  const rawOrganizer =
    options.organizer !== undefined ? options.organizer : process.env.PRETIX_ORGANIZER || ''
  const rawToken =
    options.apiToken !== undefined ? options.apiToken : process.env.PRETIX_API_TOKEN || ''
  const baseUrl = normalizeBaseUrl(rawBaseUrl)
  const organizer = typeof rawOrganizer === 'string' ? rawOrganizer.trim() : ''
  const apiToken = typeof rawToken === 'string' ? rawToken.trim() : ''
  const configured = Boolean(baseUrl && ORGANIZER_RE.test(organizer) && apiToken)
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fetchImpl = options.fetch ?? globalThis.fetch
  const now = options.now ?? (() => Date.now())
  const baseOrigin = baseUrl ? new URL(baseUrl).origin : null

  /** @type {{ cachedAt: string, expiresAt: number, events: ReturnType<typeof normalizeEventSummary>[] } | null} */
  let eventsCache = null
  /** @type {Promise<{ cachedAt: string, events: ReturnType<typeof normalizeEventSummary>[] }> | null} */
  let inflightEvents = null

  function assertConfigured() {
    if (!configured) {
      throw new PretixClientError(
        503,
        'PRETIX_NOT_CONFIGURED',
        'Sự kiện thử chưa được cấu hình Pretix Test Mode trên máy chủ.',
      )
    }
  }

  function buildUrl(relativePath) {
    return `${baseUrl}${relativePath}`
  }

  async function requestJson(
    pathOrUrl,
    { method = 'GET', body, allowNotFound = false, allowBadRequest = false } = {},
  ) {
    assertConfigured()
    const targetUrl =
      pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')
        ? pathOrUrl
        : buildUrl(pathOrUrl)

    let parsedTarget
    try {
      parsedTarget = new URL(targetUrl)
    } catch {
      throw new PretixClientError(502, 'PRETIX_UPSTREAM_ERROR', 'Địa chỉ API Pretix không hợp lệ.')
    }
    if (baseOrigin && parsedTarget.origin !== baseOrigin) {
      throw new PretixClientError(
        502,
        'PRETIX_UPSTREAM_ERROR',
        'Phản hồi phân trang từ Pretix trỏ ra ngoài nguồn đã cấu hình.',
      )
    }

    const headers = {
      Authorization: `Token ${apiToken}`,
      Accept: 'application/json',
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }

    let response
    try {
      response = await fetchImpl(targetUrl, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      throw new PretixClientError(
        502,
        'PRETIX_UPSTREAM_ERROR',
        'Chưa kết nối được Pretix Test Mode. Bạn có thể thử lại sau.',
      )
    }

    if (response.status === 404 && allowNotFound) {
      return { status: 404, data: null }
    }

    let data = null
    try {
      data = await response.json()
    } catch {
      data = null
    }

    if (response.status === 400 && allowBadRequest) {
      return { status: 400, data }
    }

    if (!response.ok) {
      options.logger?.warn?.(
        { status: response.status, url: parsedTarget.pathname },
        'Pretix API request failed',
      )
      throw new PretixClientError(
        502,
        'PRETIX_UPSTREAM_ERROR',
        'Pretix Test Mode tạm thời không phản hồi hợp lệ. Bạn có thể thử lại sau.',
      )
    }

    if (data === null) {
      throw new PretixClientError(
        502,
        'PRETIX_UPSTREAM_ERROR',
        'Dữ liệu trả về từ Pretix Test Mode không đúng định dạng JSON.',
      )
    }

    return { status: response.status, data }
  }

  async function listPaginated(relativePath) {
    /** @type {unknown[]} */
    const collected = []
    let nextUrl = relativePath
    let page = 0

    while (nextUrl && page < MAX_PAGINATION_PAGES) {
      const { data } = await requestJson(nextUrl)
      if (Array.isArray(data)) {
        collected.push(...data)
        break
      }
      if (data && typeof data === 'object' && Array.isArray(data.results)) {
        collected.push(...data.results)
        nextUrl = typeof data.next === 'string' && data.next ? data.next : null
        page += 1
      } else {
        throw new PretixClientError(
          502,
          'PRETIX_UPSTREAM_ERROR',
          'Danh sách dữ liệu từ Pretix không đúng định dạng.',
        )
      }
    }

    return collected
  }

  function invalidateEventsCache() {
    eventsCache = null
  }

  async function mapWithConcurrency(items, limit, worker) {
    if (!items.length) return []
    const results = new Array(items.length)
    let nextIndex = 0
    const workerCount = Math.min(limit, items.length)
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
          const currentIndex = nextIndex
          nextIndex += 1
          results[currentIndex] = await worker(items[currentIndex], currentIndex)
        }
      }),
    )
    return results
  }

  async function listEvents({ forceRefresh = false } = {}) {
    assertConfigured()

    const currentMs = now()
    if (!forceRefresh && eventsCache && currentMs < eventsCache.expiresAt) {
      return { cachedAt: eventsCache.cachedAt, events: eventsCache.events, fromCache: true }
    }

    if (!forceRefresh && inflightEvents) {
      const shared = await inflightEvents
      return { ...shared, fromCache: true }
    }

    const run = (async () => {
      const org = encodeURIComponent(organizer)
      const rawEvents = await listPaginated(`/api/v1/organizers/${org}/events/`)
      const testEvents = rawEvents.filter(
        (event) =>
          event?.testmode === true &&
          String(event?.currency || '').toUpperCase() === 'VND' &&
          typeof event?.slug === 'string',
      )

      const enriched = await mapWithConcurrency(
        testEvents,
        EVENT_ENRICH_CONCURRENCY,
        async (event) => {
          const slug = encodeURIComponent(event.slug)
          const hasDirectAnnouncement = Boolean(extractAnnouncement(event))
          const [rawItems, rawQuotas, settings] = await Promise.all([
            listPaginated(`/api/v1/organizers/${org}/events/${slug}/items/`),
            listPaginated(
              `/api/v1/organizers/${org}/events/${slug}/quotas/?with_availability=true`,
            ),
            hasDirectAnnouncement
              ? Promise.resolve(null)
              : requestJson(`/api/v1/organizers/${org}/events/${slug}/settings/`, {
                  allowNotFound: true,
                })
                  .then((res) => (res.status === 200 ? res.data : null))
                  .catch(() => null),
          ])
          return normalizeEventSummary(event, rawItems, rawQuotas, settings)
        },
      )

      enriched.sort((a, b) => {
        if (a.startsAt && b.startsAt) return Date.parse(a.startsAt) - Date.parse(b.startsAt)
        if (a.startsAt) return -1
        if (b.startsAt) return 1
        return a.name.localeCompare(b.name, 'vi')
      })

      const cachedAt = new Date(now()).toISOString()
      eventsCache = {
        cachedAt,
        expiresAt: now() + cacheTtlMs,
        events: enriched,
      }
      return { cachedAt, events: enriched }
    })()

    inflightEvents = run
    try {
      const result = await run
      return { ...result, fromCache: false }
    } finally {
      if (inflightEvents === run) inflightEvents = null
    }
  }

  async function prepareTestOrder({ eventSlug, itemId }) {
    assertConfigured()
    if (typeof eventSlug !== 'string' || !EVENT_SLUG_RE.test(eventSlug)) {
      throw new PretixClientError(400, 'INVALID_EVENT_SLUG', 'Mã sự kiện không hợp lệ.')
    }

    const org = encodeURIComponent(organizer)
    const encodedSlug = encodeURIComponent(eventSlug)

    const { status: eventStatus, data: event } = await requestJson(
      `/api/v1/organizers/${org}/events/${encodedSlug}/`,
      { allowNotFound: true },
    )
    if (eventStatus === 404 || !event) {
      throw new PretixClientError(
        404,
        'PRETIX_EVENT_NOT_FOUND',
        'Không tìm thấy sự kiện này trên Pretix.',
      )
    }
    if (event.testmode !== true) {
      throw new PretixClientError(
        409,
        'PRETIX_LIVE_EVENT_BLOCKED',
        'Sự kiện này chưa bật Pretix Test Mode nên hệ thống từ chối tạo đơn thử.',
      )
    }
    if (String(event.currency || '').toUpperCase() !== 'VND') {
      throw new PretixClientError(
        409,
        'PRETIX_UNSUPPORTED_CURRENCY',
        'Sự kiện chưa dùng tiền tệ VND trên Pretix.',
      )
    }

    const [rawItems, rawQuotas] = await Promise.all([
      listPaginated(`/api/v1/organizers/${org}/events/${encodedSlug}/items/`),
      listPaginated(
        `/api/v1/organizers/${org}/events/${encodedSlug}/quotas/?with_availability=true`,
      ),
    ])

    const items = normalizeItems(rawItems, rawQuotas)
    if (items.length === 0) {
      throw new PretixClientError(
        409,
        'PRETIX_NO_ITEMS',
        'Sự kiện này chưa có hạng vé mở đăng ký trên Pretix.',
      )
    }

    let selectedItem
    if (itemId !== undefined && itemId !== null) {
      selectedItem = items.find((item) => item.id === itemId)
      if (!selectedItem) {
        throw new PretixClientError(
          400,
          'PRETIX_ITEM_INVALID',
          'Hạng vé đã chọn không thuộc sự kiện hoặc đã ngừng mở.',
        )
      }
    } else if (items.length === 1) {
      selectedItem = items[0]
    } else {
      throw new PretixClientError(
        400,
        'PRETIX_ITEM_REQUIRED',
        'Sự kiện có nhiều hạng vé, bạn vui lòng chọn hạng vé muốn đăng ký.',
      )
    }

    if (selectedItem.availabilityReason === 'no_quota') {
      throw new PretixClientError(
        409,
        'PRETIX_NO_QUOTA',
        'Hạng vé này chưa được gắn hạn mức chỗ trên Pretix.',
      )
    }
    if (!selectedItem.available) {
      throw new PretixClientError(
        409,
        'PRETIX_SOLD_OUT',
        'Hạng vé này hiện đã hết chỗ thử trên Pretix.',
      )
    }

    return {
      eventSlug: String(event.slug || eventSlug),
      eventName: pickLocalizedText(event.name) || eventSlug,
      eventLocation: resolveEventLocation(event),
      startsAt: typeof event.date_from === 'string' && event.date_from ? event.date_from : null,
      endsAt: typeof event.date_to === 'string' && event.date_to ? event.date_to : null,
      locale: resolveLocale(event),
      itemId: selectedItem.id,
      itemName: selectedItem.name,
      amountVnd: selectedItem.amountVnd,
      currency: 'VND',
    }
  }

  async function submitTestOrder({ prepared, attendeeName, attendeeEmail, referenceId }) {
    assertConfigured()
    const org = encodeURIComponent(organizer)
    const encodedSlug = encodeURIComponent(prepared.eventSlug)

    const orderPayload = {
      email: attendeeEmail,
      locale: prepared.locale,
      sales_channel: 'web',
      testmode: true,
      send_mail: false,
      status: prepared.amountVnd === 0 ? 'p' : 'n',
      payment_provider: prepared.amountVnd === 0 ? 'free' : 'manual',
      ...(referenceId ? { comment: `papa:${referenceId}` } : {}),
      positions: [
        {
          item: prepared.itemId,
          variation: null,
          attendee_name: attendeeName,
          attendee_email: attendeeEmail,
        },
      ],
    }

    const { status: orderHttpStatus, data: order } = await requestJson(
      `/api/v1/organizers/${org}/events/${encodedSlug}/orders/`,
      {
        method: 'POST',
        body: orderPayload,
        allowBadRequest: true,
      },
    )

    if (orderHttpStatus === 400) {
      throw new PretixClientError(
        409,
        'PRETIX_ORDER_REJECTED',
        'Pretix từ chối tạo đơn thử (có thể vừa hết chỗ hoặc thiếu thông tin sự kiện).',
      )
    }

    if (typeof order?.code !== 'string' || !order.code.trim()) {
      throw new PretixClientError(
        502,
        'PRETIX_UPSTREAM_ERROR',
        'Pretix không trả về mã đơn thử hợp lệ.',
      )
    }
    if (order.testmode === false) {
      throw new PretixClientError(
        502,
        'PRETIX_UPSTREAM_ERROR',
        'Đơn trả về từ Pretix không ở chế độ Test Mode.',
      )
    }

    invalidateEventsCache()

    return {
      eventSlug: prepared.eventSlug,
      eventName: prepared.eventName,
      eventLocation: prepared.eventLocation,
      startsAt: prepared.startsAt,
      endsAt: prepared.endsAt,
      itemId: prepared.itemId,
      itemName: prepared.itemName,
      amountVnd: prepared.amountVnd,
      currency: 'VND',
      pretixOrderCode: order.code.trim(),
      pretixOrderSecret:
        typeof order.secret === 'string' && order.secret.trim() ? order.secret.trim() : null,
      pretixStatus:
        typeof order.status === 'string' && order.status.trim() ? order.status.trim() : 'n',
    }
  }

  async function createTestOrder({ eventSlug, itemId, attendeeName, attendeeEmail, referenceId }) {
    const prepared = await prepareTestOrder({ eventSlug, itemId })
    return submitTestOrder({ prepared, attendeeName, attendeeEmail, referenceId })
  }

  async function getOrder({ eventSlug, orderCode }) {
    assertConfigured()
    if (typeof eventSlug !== 'string' || !EVENT_SLUG_RE.test(eventSlug)) {
      throw new PretixClientError(400, 'INVALID_EVENT_SLUG', 'Mã sự kiện không hợp lệ.')
    }
    if (typeof orderCode !== 'string' || !orderCode.trim()) return null
    const org = encodeURIComponent(organizer)
    const encodedSlug = encodeURIComponent(eventSlug)
    const encodedCode = encodeURIComponent(orderCode.trim())
    const { status, data: order } = await requestJson(
      `/api/v1/organizers/${org}/events/${encodedSlug}/orders/${encodedCode}/`,
      { allowNotFound: true },
    )
    if (status === 404 || !order) return null
    if (order.testmode === false || typeof order.code !== 'string' || !order.code.trim()) {
      throw new PretixClientError(
        502,
        'PRETIX_UPSTREAM_ERROR',
        'Đơn trả về từ Pretix không hợp lệ cho chế độ Test Mode.',
      )
    }
    return {
      pretixOrderCode: order.code.trim(),
      pretixOrderSecret:
        typeof order.secret === 'string' && order.secret.trim() ? order.secret.trim() : null,
      pretixStatus:
        typeof order.status === 'string' && order.status.trim() ? order.status.trim() : 'n',
    }
  }

  async function findOrderByReference({ eventSlug, referenceId, attendeeEmail, itemId }) {
    assertConfigured()
    if (typeof eventSlug !== 'string' || !EVENT_SLUG_RE.test(eventSlug) || !referenceId) {
      return null
    }
    const org = encodeURIComponent(organizer)
    const encodedSlug = encodeURIComponent(eventSlug)
    const query = attendeeEmail ? `?email=${encodeURIComponent(attendeeEmail)}` : ''
    const orders = await listPaginated(
      `/api/v1/organizers/${org}/events/${encodedSlug}/orders/${query}`,
    )
    const marker = `papa:${referenceId}`
    const match = orders.find((order) => {
      if (!order || typeof order !== 'object') return false
      if (order.testmode !== true || typeof order.code !== 'string' || !order.code.trim())
        return false
      if (typeof order.comment !== 'string' || !order.comment.includes(marker)) return false
      if (itemId !== undefined && itemId !== null && Array.isArray(order.positions)) {
        return order.positions.some((pos) => pos?.item === itemId)
      }
      return true
    })
    if (!match) return null
    return {
      pretixOrderCode: match.code.trim(),
      pretixOrderSecret:
        typeof match.secret === 'string' && match.secret.trim() ? match.secret.trim() : null,
      pretixStatus:
        typeof match.status === 'string' && match.status.trim() ? match.status.trim() : 'n',
    }
  }

  return {
    get configured() {
      return configured
    },
    get organizer() {
      return organizer || null
    },
    invalidateEventsCache,
    listEvents,
    prepareTestOrder,
    submitTestOrder,
    createTestOrder,
    getOrder,
    findOrderByReference,
  }
}
