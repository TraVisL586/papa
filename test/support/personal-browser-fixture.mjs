import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { buildApp } from '../../dist/backend/app.js'
import { runMigrations } from '../../migrations/migrate.mjs'

const port = Number(process.env.PERSONAL_QA_PORT ?? 3192)
const origin = 'http://127.0.0.1:' + port
const database = new URL(
  process.env.PERSONAL_QA_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:5432/qa_personal',
)
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname) ||
  process.env.NODE_ENV === 'production'
) {
  throw new Error('Start the Personal browser fixture locally with a test PostgreSQL database.')
}
process.env.DATABASE_URL = database.href
process.env.PAPA_AI = '1'
process.env.PAPA_AI_PROVIDER = 'google'
process.env.PAPA_AI_MODEL = 'qa-model'
delete process.env.PAPA_HOME_DECISION
process.env.GEMINI_DECISION_API_KEY = ''
process.env.PAPA_DECISION_GATE = '0'
process.env.HOST = '127.0.0.1'
process.env.PAPA_STOCK_DEMO = '1'
process.env.GOOGLE_CALENDAR_CLIENT_ID = 'local-fixture'
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'local-fixture'
process.env.GOOGLE_CALENDAR_REDIRECT_URI = origin + '/api/appointments/calendar/callback'
process.env.GOOGLE_CALENDAR_TOKEN_KEY = randomBytes(32).toString('base64url')
process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'local-fixture'
process.env.PAPA_VOICE_MODEL = 'local-fixture'
process.env.PAPA_GEOCODER_URL = 'https://maps.qa.invalid/search'
const stats = {
  list: 0,
  write: 0,
  geocode: 0,
  route: 0,
  weather: 0,
  homeDecision: 0,
  calendarReason: 0,
  calendarDraft: 0,
}
const fakeEvents = new Map()
const revokedCalendars = new Set()
const readScope = 'https://www.googleapis.com/auth/calendar.events.readonly'
const writeScope = 'https://www.googleapis.com/auth/calendar.events.owned'
const baseEventStart = Date.now() + 26 * 3600_000
const baseEvent = {
  id: 'route-fixture',
  status: 'confirmed',
  etag: 'fixture-etag',
  summary: 'Hẹn kiểm thử địa chỉ',
  location: 'Nhà Văn hóa Thanh Niên, TP.HCM',
  organizer: { self: true },
  start: { dateTime: new Date(baseEventStart).toISOString() },
  end: { dateTime: new Date(baseEventStart + 3600_000).toISOString() },
}
const workshopPrompt = 'Tìm workshop làm bánh còn chỗ'
const reserveTime = 'Chừa giúp mình từ 10 giờ đến 10 giờ 20 sáng mai để gọi Minh nhé.'
const pretix = {
  async listEvents() {
    return {
      cachedAt: new Date(baseEventStart - 26 * 3600_000).toISOString(),
      fromCache: true,
      events: [
        {
          slug: 'qa-brownie',
          name: 'Workshop làm bánh Brownie QA',
          location: 'Quận 1, TP.HCM',
          startsAt: baseEvent.start.dateTime,
          endsAt: baseEvent.end.dateTime,
          currency: 'VND',
          testmode: true,
          source: 'sandbox',
          defaultPriceVnd: 150_000,
          available: true,
          availableNumber: 2,
          registrable: true,
          items: [
            {
              id: 101,
              name: 'Vé tiêu chuẩn QA',
              amountVnd: 150_000,
              available: true,
              availableNumber: 2,
              availabilityReason: null,
            },
          ],
        },
      ],
    }
  },
}

function qaModelResponse(url, request) {
  if (url.pathname.endsWith('/decisions')) {
    stats.homeDecision++
    return Response.json({
      answers: { home_intent: { type: 'choice', choice: 'personal', confidence: 0.95 } },
    })
  }
  const parts = request.contents.flatMap((item) => item.parts)
  const workshop = parts.some((part) => {
    if (part.text === workshopPrompt) return true
    try {
      return JSON.parse(part.text ?? '{}').goal === workshopPrompt
    } catch {
      return false
    }
  })
  const hasToolResult = parts.some((part) => part.functionResponse)
  let prompt = {}
  try {
    prompt = JSON.parse(parts.findLast((part) => part.text)?.text ?? '{}')
  } catch {}
  if (Array.isArray(prompt.candidates)) stats.calendarReason++
  if (prompt.dates && !prompt.current) stats.calendarDraft++
  let content
  if (workshop && !hasToolResult) {
    content = {
      functionCall: {
        name: 'search_workshop_events',
        args: { query: 'brownie', onlyAvailable: true },
      },
    }
  } else if (workshop) {
    content = { text: 'Mình tìm thấy workshop làm bánh còn 2 chỗ.' }
  } else if (
    Array.isArray(prompt.observations) &&
    prompt.observations.length >= 2 &&
    !hasToolResult
  ) {
    content = {
      functionCall: {
        name: 'memory',
        args: { evidenceIds: prompt.observations.map((item) => item.id) },
      },
    }
  } else {
    let answer = 'Đã kiểm tra.'
    if (prompt.message === 'Ghi lịch “Họp QA Personal” ngày mai từ 14:00 đến 15:00') {
      answer = {
        intent: 'create',
        events: [
          {
            title: 'Họp QA Personal',
            start: prompt.dates.tomorrow + 'T14:00',
            end: prompt.dates.tomorrow + 'T15:00',
          },
        ],
      }
    } else if (prompt.message === 'Ghi lịch “Đi khám QA” ngày mai từ 16:00') {
      answer = {
        intent: 'create',
        events: [{ title: 'Đi khám QA', start: prompt.dates.tomorrow + 'T16:00' }],
      }
    } else if (prompt.message === '45 phút' && prompt.previousDrafts) {
      answer = { intent: 'revise', changes: { durationMinutes: 45, durationText: '45 phút' } }
    } else if (prompt.message === reserveTime && Array.isArray(prompt.candidates)) {
      answer = { action: 'create-calendar', answer: '', fields: [], selected: [] }
    } else if (prompt.message === reserveTime && prompt.dates) {
      answer = {
        intent: 'create',
        events: [
          {
            title: 'Gọi Minh',
            start: prompt.dates.tomorrow + 'T10:00',
            end: prompt.dates.tomorrow + 'T10:20',
          },
        ],
      }
    } else if (
      prompt.current &&
      prompt.message === 'Dời lịch “Họp QA Personal” sang ngày mai lúc 17:30.'
    ) {
      answer = { operation: 'update', changes: { start: prompt.dates.tomorrow + 'T17:30' } }
    } else if (prompt.current && prompt.message === 'Hủy lịch “Họp QA Personal” giúp mình.') {
      answer = { operation: 'cancel' }
    } else if (prompt.cause === 'reminder') {
      answer = {
        action: 'self',
        reason: 'Giờ xuất phát sắp đến.',
        nextStep: 'Bạn có thể xem tuyến và chọn tự đi.',
      }
    }
    content = { text: typeof answer === 'string' ? answer : JSON.stringify(answer) }
  }
  const response = {
    candidates: [{ content: { role: 'model', parts: [content] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 15, totalTokenCount: 35 },
  }
  return url.pathname.endsWith(':streamGenerateContent')
    ? new Response('data: ' + JSON.stringify(response) + '\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    : Response.json(response)
}

const fetchLocal = globalThis.fetch
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input)
  if (url.hostname === 'generativelanguage.googleapis.com')
    return qaModelResponse(url, JSON.parse(options.body))
  // Shopping opens a separate loopback MCP server with a per-runtime path.
  if (
    url.protocol === 'http:' &&
    url.hostname === '127.0.0.1' &&
    /^\/[a-f0-9-]{36}$/.test(url.pathname)
  ) {
    return fetchLocal(input, options)
  }
  if (
    url.hostname === 'abby.vn' &&
    url.pathname === '/wp-json/wc/store/v1/products' &&
    url.searchParams.has('include')
  ) {
    return Response.json(
      url.searchParams
        .get('include')
        .split(',')
        .map((id) => ({
          id: Number(id),
          sku: 'B' + id,
          name: 'Hàng thử ' + id,
          permalink: 'https://abby.vn/s/test',
          prices: { price: '50000', currency_minor_unit: 0 },
          is_in_stock: true,
        })),
    )
  }
  if (url.hostname === 'oauth2.googleapis.com') {
    const code = options.body.get('code')
    const access = code ?? options.body.get('refresh_token').replace('fixture-refresh:', '')
    const write = access.startsWith('qa-write')
    return Response.json({
      access_token: access,
      refresh_token: 'fixture-refresh:' + access,
      expires_in: 3600,
      scope: readScope + (write ? ' ' + writeScope : ''),
    })
  }
  if (url.hostname === 'www.googleapis.com') {
    const owner = options.headers.Authorization.split(' ').at(-1)
    if (revokedCalendars.has(owner)) return new Response(null, { status: 401 })
    const events = fakeEvents.get(owner) ?? new Map()
    if (options.method === 'POST') {
      stats.write++
      const event = JSON.parse(options.body)
      if (events.has(event.id)) return new Response(null, { status: 409 })
      events.set(event.id, {
        ...event,
        status: 'confirmed',
        etag: 'created-etag',
        organizer: { self: true },
      })
      fakeEvents.set(owner, events)
      return Response.json(events.get(event.id))
    }
    const id = url.pathname.split('/').at(-1)
    const event = events.get(id)
    if (options.method === 'PATCH' || options.method === 'DELETE') {
      stats.write++
      if (!event) return new Response(null, { status: 404 })
      if (options.headers['If-Match'] !== event.etag || event.status === 'cancelled')
        return new Response(null, { status: 412 })
      const etag = 'updated-' + stats.write
      if (options.method === 'DELETE') {
        events.set(id, { ...event, status: 'cancelled', etag })
        return new Response(null, { status: 204 })
      }
      const next = { ...event, ...JSON.parse(options.body), etag }
      events.set(id, next)
      return Response.json(next)
    }
    if (event) return Response.json(event)
    stats.list++
    await delay(35)
    return Response.json({ items: [baseEvent, ...events.values()] })
  }
  if (url.hostname === 'maps.qa.invalid') {
    stats.geocode++
    const query = url.searchParams.get('q')
    if (query.includes('không có')) return Response.json([])
    if (query.includes('lỗi')) return new Response(null, { status: 503 })
    const base = { lat: '10.7796', lon: '106.6993', display_name: query }
    return Response.json(
      query.includes('Hai Bà Trưng')
        ? [base, { ...base, lat: '10.7867', display_name: 'Hai Bà Trưng, Q.1' }]
        : [base],
    )
  }
  if (url.hostname === 'router.project-osrm.org') {
    stats.route++
    return Response.json({ routes: [{ duration: 876, distance: 5400 }] })
  }
  if (url.hostname === 'api.open-meteo.com') {
    stats.weather++
    return Response.json({
      hourly: {
        time: [Math.floor(baseEventStart / 3_600_000) * 3600],
        precipitation_probability: [70],
      },
    })
  }
  throw new Error('Unexpected provider in Personal browser fixture: ' + url.hostname)
}
await runMigrations({ connectionString: process.env.DATABASE_URL, logger() {} })
const app = buildApp({ workshop: { pretix }, auth: { enabled: true, origin } })
app.get('/_qa/stats', () => stats)
app.post('/_qa/revoke-calendar', (request, reply) => {
  const { fixtureId } = request.body ?? {}
  if (!/^qa-write-[a-z0-9]+$/.test(fixtureId ?? '') || !fakeEvents.has(fixtureId))
    return reply.code(404).send()
  revokedCalendars.add(fixtureId)
  return reply.code(204).send()
})
await app.listen({ host: '127.0.0.1', port })
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close())
