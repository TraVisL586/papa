import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import {
  routeAgentChat,
  targetedUnsupportedAnswer,
} from '../dist/backend/modules/agent/routing/scope.js'
import { answerWorkshop } from '../dist/backend/modules/agent/subagents/workshop/adapter.js'
import { createPretixClient } from '../dist/backend/modules/workshop/pretix.mjs'
import {
  filterWorkshopEvents,
  hydrateWorkshopEventSuggestions,
} from '../dist/backend/modules/workshop/widgets.mjs'
import { GenerativeWidgetSchema, NdjsonWidgetEventSchema } from '../dist/shared/generative-ui.js'

// 1. Scope routing allows workshop queries and registration preparation (no hard block)
assert.equal(targetedUnsupportedAnswer('Đăng ký giúp mình workshop cuối tuần này'), undefined)
assert.deepEqual(routeAgentChat('Đăng ký giúp mình workshop cuối tuần này'), { kind: 'workshop' })
assert.deepEqual(routeAgentChat('Tìm workshop làm bánh còn chỗ'), { kind: 'workshop' })
assert.deepEqual(routeAgentChat('Chốt vé sự kiện brownie-ws'), { kind: 'workshop' })
assert.deepEqual(routeAgentChat('Chốt vé sự kiện tech-summit'), { kind: 'workshop' })
assert.deepEqual(routeAgentChat('Tìm sự kiện cuối tuần này'), { kind: 'workshop' })
assert.deepEqual(routeAgentChat('Tạo sự kiện họp team ngày mai lúc 9 giờ'), { kind: 'personal' })

const app = Fastify()
const guest = createGuests()
const sessionA = randomUUID()
const regIdA = randomUUID()
let currentOwner = sessionA

app.get('/session', (req, reply) => ({ owner: guest(req, reply) }))
app.get('/api/workshop/events', async () => ({
  available: true,
  cachedAt: '2026-11-29T07:00:00.000Z',
  events: [
    {
      slug: 'brownie-ws',
      name: 'Workshop Làm Bánh Brownie',
      location: 'Quận 1, TP.HCM',
      startsAt: '2026-12-06T09:00:00+07:00',
      endsAt: '2026-12-06T11:30:00+07:00',
      defaultPriceVnd: 150_000,
      available: true,
      availableNumber: 2,
      items: [
        { id: 101, name: 'Vé chuẩn', amountVnd: 150_000, available: true, availableNumber: 2 },
      ],
    },
    {
      slug: 'coffee-ws',
      name: 'Workshop Pha Cà Phê',
      location: 'Quận 3, TP.HCM',
      startsAt: '2026-12-07T14:00:00+07:00',
      endsAt: '2026-12-07T16:00:00+07:00',
      defaultPriceVnd: 350_000,
      available: true,
      availableNumber: 8,
      items: [
        { id: 201, name: 'Vé chuẩn', amountVnd: 350_000, available: true, availableNumber: 8 },
      ],
    },
  ],
  wallet: { balanceVnd: 200_000, currency: 'VND', source: 'simulated' },
}))
app.get('/api/workshop/registrations', async (req, reply) => {
  const sid = guest(req, reply)
  return {
    available: true,
    items:
      sid === currentOwner
        ? [
            {
              id: regIdA,
              eventSlug: 'brownie-ws',
              eventName: 'Workshop Làm Bánh Brownie',
              startsAt: '2026-12-06T09:00:00+07:00',
              endsAt: '2026-12-06T11:30:00+07:00',
              eventLocation: 'Quận 1, TP.HCM',
              amountVnd: 150_000,
              pretixOrderCode: 'WS0001',
              status: 'confirmed',
              reconcileState: 'synced',
              attendeeEmail: 'secret-user@example.test',
            },
          ]
        : [],
  }
})
app.get('/api/workshop/watches', async () => ({ available: true, items: [] }))
app.get('/api/workshop/profile', async () => ({
  preferredKeywords: ['brownie'],
  maxBudgetVnd: 200_000,
}))

const pool = {
  async query(sql, params = []) {
    if (sql.includes('to_regclass')) return { rows: [{ present: true }] }
    if (sql.includes('INSERT INTO agent_chat_turns')) return { rows: [{ createdAt: new Date() }] }
    if (sql.includes('FROM wallet_demo_sessions')) {
      return {
        rows: [
          {
            revision: 1,
            balance_vnd: 200_000,
            balance_recorded_at: new Date(),
            bill: {
              electricity: { amountVnd: 0, dueDate: null, paid: true },
              water: { amountVnd: 0, dueDate: null, paid: true },
            },
          },
        ],
      }
    }
    if (sql.includes('FROM wallet_demo_transactions')) return { rows: [] }
    if (sql.includes('FROM workshop_registrations')) {
      return {
        rows: [{ attendee_name: 'Nguyễn Minh Anh', attendee_email: 'secret-user@example.test' }],
      }
    }
    if (sql.includes('FROM appointment_cases')) {
      return {
        rows: globalThis.__wsConflictAppt
          ? [
              {
                id: '11111111-1111-4111-8111-111111111111',
                version: 1,
                source: 'manual',
                event: {
                  title: 'Họp team cuối tuần',
                  startAt: '2026-12-06T09:30:00+07:00',
                  endAt: '2026-12-06T10:30:00+07:00',
                  location: 'Quận 1, TP.HCM',
                  status: 'scheduled',
                },
              },
            ]
          : [],
      }
    }
    if (sql.includes('FROM appointment_preferences')) return { rows: [] }
    return { rows: [] }
  },
  async connect() {
    return { query: this.query.bind(this), release() {} }
  },
}

const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const workshopModel = new MockLanguageModelV3({
  doGenerate: [
    {
      content: [
        {
          type: 'tool-call',
          toolCallId: 'c1',
          toolName: 'search_workshop_events',
          input: JSON.stringify({ query: 'brownie', onlyAvailable: true }),
        },
        {
          type: 'tool-call',
          toolCallId: 'c2',
          toolName: 'check_workshop_readiness',
          input: JSON.stringify({ eventSlug: 'brownie-ws' }),
        },
      ],
      finishReason: { unified: 'tool-calls' },
      usage,
    },
    {
      content: [
        {
          type: 'text',
          text: 'Workshop Làm Bánh Brownie còn 2 chỗ (150.000 ₫), lịch rảnh và ví khả dụng 200.000 ₫ đủ chi trả.',
        },
      ],
      finishReason: { unified: 'stop' },
      usage,
    },
  ],
})

const workshopModelForRegs = new MockLanguageModelV3({
  doGenerate: [
    {
      content: [
        {
          type: 'tool-call',
          toolCallId: 'r1',
          toolName: 'get_workshop_registrations',
          input: '{}',
        },
      ],
      finishReason: { unified: 'tool-calls' },
      usage,
    },
    {
      content: [
        {
          type: 'text',
          text: 'Bạn đã xác nhận Workshop Làm Bánh Brownie (mã WS0001). Bạn có thể ghi vào Google Calendar.',
        },
      ],
      finishReason: { unified: 'stop' },
      usage,
    },
  ],
})

registerHomeChat(
  app,
  guest,
  pool,
  { loadCalendar: async () => ({ source: 'sample', status: 'disconnected', events: [] }) },
  { homeDecision: async () => 'workshop' },
)

try {
  const initRes = await app.inject('/session')
  currentOwner = initRes.json().owner
  const cookie = initRes.headers['set-cookie'].split(';')[0]

  // 2. WorkshopAgent runs read-only tools, readiness check & hydrates GenUI widgets cleanly
  const streamedWidgets = []
  const res1 = await answerWorkshop(
    app,
    cookie,
    'Tìm workshop làm bánh và kiểm tra ví với lịch giúp mình',
    AbortSignal.timeout(5000),
    {
      pool,
      ownerId: currentOwner,
      model: workshopModel,
      onWidget: (widget) => streamedWidgets.push(widget),
    },
  )
  assert.match(res1.answer, /Brownie.*150\.000 ₫/)
  assert.ok(res1.actions.some((a) => a.kind === 'open-workshop'))
  assert.ok(Array.isArray(res1.widgets) && res1.widgets.length >= 1)
  const suggestWidget = GenerativeWidgetSchema.parse(
    res1.widgets.find((w) => w.type === 'workshop.event_suggestions'),
  )
  assert.equal(suggestWidget.data.cachedAt, '2026-11-29T07:00:00.000Z')
  assert.deepEqual(
    suggestWidget.data.events.map((event) => event.slug),
    ['brownie-ws'],
  )
  assert.ok(suggestWidget.hitlActions.some((action) => action.href === '/workshop'))
  assert.ok(streamedWidgets.length >= 1)
  for (const w of res1.widgets) {
    GenerativeWidgetSchema.parse(w)
  }

  // 3. WorkshopAgent attaches deep link + calendar draft + registration_result & personal.calendar_diff widgets without leaking PII email
  const res2 = await answerWorkshop(
    app,
    cookie,
    'Xem trạng thái đăng ký workshop của tôi',
    AbortSignal.timeout(5000),
    {
      pool,
      ownerId: currentOwner,
      model: workshopModelForRegs,
    },
  )
  assert.match(res2.answer, /WS0001/)
  assert.doesNotMatch(res2.answer, /secret-user@example\.test/)
  assert.ok(res2.actions.some((a) => a.kind === 'open-workshop' && a.id === regIdA))
  assert.ok(
    res2.actions.some(
      (a) => a.kind === 'create-calendar-event' && a.draft?.title === 'Workshop Làm Bánh Brownie',
    ),
  )
  assert.ok(
    Array.isArray(res2.widgets) &&
      res2.widgets.some((w) => w.type === 'workshop.registration_result'),
  )
  assert.ok(res2.widgets.some((w) => w.type === 'personal.calendar_diff'))
  for (const w of res2.widgets) {
    GenerativeWidgetSchema.parse(w)
  }

  // 4. Deterministic fallback (no PAPA_AI) still preserves clean formatting, widgets & session isolation
  const fallbackRes = await answerWorkshop(
    app,
    cookie,
    'Trạng thái đăng ký workshop của tôi',
    AbortSignal.timeout(5000),
  )
  assert.match(fallbackRes.answer, /Workshop Làm Bánh Brownie · Đã xác nhận/)
  assert.doesNotMatch(fallbackRes.answer, /secret-user@example\.test/)
  assert.ok(
    Array.isArray(fallbackRes.widgets) &&
      fallbackRes.widgets.some((w) => w.type === 'workshop.registration_result'),
  )

  const otherInit = await app.inject('/session')
  const otherCookie = otherInit.headers['set-cookie'].split(';')[0]
  const otherRes = await answerWorkshop(
    app,
    otherCookie,
    'Trạng thái đăng ký workshop của tôi',
    AbortSignal.timeout(5000),
  )
  assert.match(otherRes.answer, /chưa có hồ sơ đăng ký sự kiện/)

  const turnId = randomUUID()
  const streamed = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { cookie, accept: 'application/x-ndjson' },
    payload: { id: turnId, message: 'Tìm workshop làm bánh còn chỗ' },
  })
  assert.equal(streamed.statusCode, 200)
  const frames = streamed.body
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const widgetFrames = frames
    .filter((item) => item.type === 'widget')
    .map((item) => NdjsonWidgetEventSchema.parse(item))
  assert.ok(widgetFrames.length >= 1)
  assert.ok(widgetFrames.every((frame) => frame.turnId === turnId))
  assert.equal(frames.at(-1).status, 200)
  assert.deepEqual(
    frames.at(-1).payload.response.widgets,
    widgetFrames.map((frame) => frame.widget),
  )

  // 5. prepare_workshop_ticket prefills attendee from prior registration without leaking PII in answer
  const ticketModel = new MockLanguageModelV3({
    doGenerate: [
      {
        content: [
          {
            type: 'tool-call',
            toolCallId: 't1',
            toolName: 'prepare_workshop_ticket',
            input: JSON.stringify({ eventSlug: 'brownie-ws' }),
          },
        ],
        finishReason: { unified: 'tool-calls' },
        usage,
      },
      {
        content: [
          {
            type: 'text',
            text: 'Mình đã dựng thẻ xác nhận Workshop Làm Bánh Brownie (150.000 ₫) để bạn kiểm tra và giữ chỗ.',
          },
        ],
        finishReason: { unified: 'stop' },
        usage,
      },
    ],
  })
  const ticketRes = await answerWorkshop(
    app,
    cookie,
    'Chốt vé workshop brownie-ws',
    AbortSignal.timeout(5000),
    {
      pool,
      ownerId: currentOwner,
      model: ticketModel,
    },
  )
  assert.doesNotMatch(ticketRes.answer, /secret-user@example\.test/)
  const confirmWidget = GenerativeWidgetSchema.parse(
    ticketRes.widgets?.find((w) => w.type === 'workshop.ticket_confirm'),
  )
  assert.equal(confirmWidget.data.attendeePrefill.name, 'Nguyễn Minh Anh')
  assert.equal(confirmWidget.data.attendeePrefill.email, 'secret-user@example.test')

  // 6. get_workshop_registrations hydrates workshop.schedule_change when an appointment overlaps
  globalThis.__wsConflictAppt = true
  try {
    const conflictModel = new MockLanguageModelV3({
      doGenerate: [
        {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'r2',
              toolName: 'get_workshop_registrations',
              input: '{}',
            },
          ],
          finishReason: { unified: 'tool-calls' },
          usage,
        },
        {
          content: [
            {
              type: 'text',
              text: 'Hồ sơ Workshop Làm Bánh Brownie của bạn đang trùng lịch với Họp team cuối tuần.',
            },
          ],
          finishReason: { unified: 'stop' },
          usage,
        },
      ],
    })
    const conflictRes = await answerWorkshop(
      app,
      cookie,
      'Kiểm tra lịch đăng ký workshop',
      AbortSignal.timeout(5000),
      {
        pool,
        ownerId: currentOwner,
        model: conflictModel,
      },
    )
    const schedWidget = GenerativeWidgetSchema.parse(
      conflictRes.widgets?.find((w) => w.type === 'workshop.schedule_change'),
    )
    assert.equal(schedWidget.data.calendarConflict.hasConflict, true)
    assert.match(schedWidget.data.changeSummary, /Khung giờ:/)
  } finally {
    globalThis.__wsConflictAppt = false
  }

  // 7. Pretix client extracts announcement from meta_data and frontpage_text (HTML stripped) and widget surfaces BTC notice
  const fakePretix = createPretixClient({
    baseUrl: 'https://pretix.example.test',
    organizer: 'demo-org',
    apiToken: 'tok-test',
    cacheTtlMs: 0,
    fetch: async (url) => {
      const path = new URL(String(url)).pathname
      const json = (status, data) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      if (path.endsWith('/events/')) {
        return json(200, {
          results: [
            {
              slug: 'meta-ws',
              name: { vi: 'Workshop Meta' },
              currency: 'VND',
              testmode: true,
              meta_data: { announcement: 'Mang theo tạp dề cá nhân nhé.' },
            },
            {
              slug: 'front-ws',
              name: { vi: 'Workshop Frontpage' },
              currency: 'VND',
              testmode: true,
            },
          ],
        })
      }
      if (path.endsWith('/items/'))
        return json(200, {
          results: [{ id: 1, name: { vi: 'Vé' }, default_price: '0.00', active: true }],
        })
      if (path.endsWith('/quotas/'))
        return json(200, {
          results: [{ id: 1, items: [1], available: true, available_number: 10 }],
        })
      if (path.endsWith('/front-ws/settings/')) {
        return json(200, {
          frontpage_text: { vi: '<p>Đổi phòng sang <strong>Tầng 3</strong> nhé!</p>' },
        })
      }
      return json(404, { detail: 'Not found' })
    },
  })
  const listed = await fakePretix.listEvents({ forceRefresh: true })
  const metaEvent = listed.events.find((e) => e.slug === 'meta-ws')
  const frontEvent = listed.events.find((e) => e.slug === 'front-ws')
  assert.equal(metaEvent?.announcement, 'Mang theo tạp dề cá nhân nhé.')
  assert.equal(frontEvent?.announcement, 'Đổi phòng sang Tầng 3 nhé!')
  const hydratedNotice = await hydrateWorkshopEventSuggestions({
    events: [frontEvent],
    cachedAt: listed.cachedAt,
  })
  const noticeWidget = GenerativeWidgetSchema.parse(hydratedNotice.widgets[0])
  assert.equal(noticeWidget.proactive?.trigger, 'webhook_event')
  assert.match(noticeWidget.proactive?.whyNow ?? '', /Đổi phòng sang Tầng 3 nhé!/)
  assert.match(hydratedNotice.factsSummary, /Đổi phòng sang Tầng 3 nhé!/)

  const scarceAndAnnounced = await hydrateWorkshopEventSuggestions({
    events: [{ ...frontEvent, availableNumber: 2 }],
    cachedAt: listed.cachedAt,
  })
  const scarceNoticeWidget = GenerativeWidgetSchema.parse(scarceAndAnnounced.widgets[0])
  assert.equal(scarceNoticeWidget.proactive?.trigger, 'stock_watch')
  assert.match(scarceNoticeWidget.proactive?.whyNow ?? '', /còn 2 chỗ cuối/)
  assert.match(scarceNoticeWidget.proactive?.whyNow ?? '', /Đổi phòng sang Tầng 3 nhé!/)

  // 8. filterWorkshopEvents date-range filtering (+07:00 boundaries) & combined query
  const sampleEventsForFilter = [
    {
      slug: 'evt-dec04',
      name: 'Đêm Nhạc Jazz',
      location: 'Quận 1',
      startsAt: '2026-12-04T14:30:00+01:00',
      endsAt: '2026-12-04T16:45:00+01:00',
      defaultPriceVnd: 350_000,
      available: true,
      availableNumber: 5,
    },
    {
      slug: 'evt-dec05-brownie',
      name: 'Workshop Brownie',
      location: 'Quận 1',
      startsAt: '2026-12-05T04:00:00+01:00',
      endsAt: '2026-12-05T06:30:00+01:00',
      defaultPriceVnd: 150_000,
      available: true,
      availableNumber: 2,
    },
    {
      slug: 'evt-dec06',
      name: 'Kịch Nói Đêm',
      location: 'Quận 3',
      startsAt: '2026-12-06T13:30:00+01:00',
      endsAt: '2026-12-06T15:45:00+01:00',
      defaultPriceVnd: 280_000,
      available: true,
      availableNumber: 10,
    },
    {
      slug: 'evt-no-date',
      name: 'Sự kiện chưa rõ ngày',
      location: null,
      startsAt: null,
      endsAt: null,
      defaultPriceVnd: 100_000,
      available: true,
      availableNumber: 4,
    },
  ]
  assert.deepEqual(
    filterWorkshopEvents(sampleEventsForFilter, {
      fromDate: '2026-12-05',
      toDate: '2026-12-05',
    }).map((e) => e.slug),
    ['evt-dec05-brownie'],
  )
  assert.deepEqual(
    filterWorkshopEvents(sampleEventsForFilter, {
      fromDate: '2026-12-05',
      toDate: '2026-12-06',
      query: 'kich',
    }).map((e) => e.slug),
    ['evt-dec06'],
  )

  // 9. hydrateWorkshopEventSuggestions surfaces total matched count when > 6 events match
  const eightEvents = Array.from({ length: 8 }, (_, idx) => ({
    slug: `evt-${idx + 1}`,
    name: `Sự kiện số ${idx + 1}`,
    location: 'TP.HCM',
    startsAt: `2026-12-0${Math.min(idx + 2, 9)}T10:00:00+07:00`,
    endsAt: `2026-12-0${Math.min(idx + 2, 9)}T12:00:00+07:00`,
    defaultPriceVnd: 150_000,
    available: true,
    availableNumber: 10 + idx,
    registrable: true,
  }))
  const hydratedEight = await hydrateWorkshopEventSuggestions({
    events: eightEvents,
    fromDate: '2026-12-02',
    toDate: '2026-12-10',
    cachedAt: '2026-12-02T04:00:00.000Z',
  })
  const eightWidget = GenerativeWidgetSchema.parse(hydratedEight.widgets[0])
  assert.equal(eightWidget.data.events.length, 6)
  assert.match(eightWidget.subtitle, /Hiển thị 6\/8 sự kiện/)
  const navAction = eightWidget.hitlActions.find(
    (a) => a.kind === 'navigate' && a.href === '/workshop',
  )
  assert.equal(navAction?.label, 'Xem đủ 8 sự kiện')
  assert.match(hydratedEight.factsSummary, /6\/8/)

  // 10. createPretixClient bounds enrichment concurrency and sorts returned events
  let activeFetch = 0
  let maxActiveFetch = 0
  const tenMockEvents = Array.from({ length: 10 }, (_, idx) => ({
    slug: `evt-sort-${9 - idx}`,
    name: { vi: `Sự kiện ${9 - idx}` },
    currency: 'VND',
    testmode: true,
    date_from: `2026-12-${String(20 - idx).padStart(2, '0')}T10:00:00+07:00`,
    date_to: `2026-12-${String(20 - idx).padStart(2, '0')}T12:00:00+07:00`,
    frontpage_text: { vi: 'Ghi chú BTC' },
  }))
  const concurrencyClient = createPretixClient({
    baseUrl: 'https://pretix.example.test',
    organizer: 'demo-org',
    apiToken: 'tok-test',
    cacheTtlMs: 0,
    fetch: async (url) => {
      activeFetch += 1
      if (activeFetch > maxActiveFetch) maxActiveFetch = activeFetch
      await new Promise((resolve) => setTimeout(resolve, 8))
      try {
        const path = new URL(String(url)).pathname
        const json = (status, data) =>
          new Response(JSON.stringify(data), {
            status,
            headers: { 'content-type': 'application/json' },
          })
        if (path.endsWith('/events/')) return json(200, { results: tenMockEvents })
        if (path.endsWith('/items/'))
          return json(200, {
            results: [{ id: 1, name: { vi: 'Vé' }, default_price: '100000.00', active: true }],
          })
        if (path.endsWith('/quotas/'))
          return json(200, {
            results: [{ id: 1, items: [1], available: true, available_number: 5 }],
          })
        return json(404, { detail: 'Not found' })
      } finally {
        activeFetch -= 1
      }
    },
  })
  const tenListed = await concurrencyClient.listEvents({ forceRefresh: true })
  assert.equal(tenListed.events.length, 10)
  assert.ok(maxActiveFetch <= 18, `expected bounded concurrency <= 18, got ${maxActiveFetch}`)
  assert.equal(tenListed.events[0].slug, 'evt-sort-0')
  assert.equal(tenListed.events[9].slug, 'evt-sort-9')

  console.log(
    'PASS workshop-agent · tool calling · validated GenUI stream · calendar draft · PII isolation · deterministic fallback',
  )
} finally {
  await app.close()
}
