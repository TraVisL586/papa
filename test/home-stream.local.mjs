import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import Fastify from 'fastify'
import { simulateStreamingMiddleware, wrapLanguageModel } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'

const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
let releaseCalendar
const calendarReady = new Promise((resolve) => {
  releaseCalendar = resolve
})
const homeModel = new MockLanguageModelV3({
  doGenerate: [
    {
      content: [
        {
          type: 'tool-call',
          toolCallId: 'parallel',
          toolName: 'delegate_task',
          input: JSON.stringify({
            tasks: [
              { domain: 'personal', goal: 'Xem lịch' },
              { domain: 'workshop', goal: 'Trạng thái đăng ký workshop của tôi' },
            ],
          }),
        },
      ],
      finishReason: { unified: 'tool-calls' },
      usage,
    },
    { content: [{ type: 'text', text: 'Hoàn tất' }], finishReason: { unified: 'stop' }, usage },
  ],
})
async function query(sql) {
  if (sql.includes('to_regclass')) return { rows: [{ present: true }] }
  if (sql.includes('appointment_calendar_connections')) return { rowCount: 0 }
  if (sql.includes('INSERT INTO agent_chat_turns')) return { rows: [{ createdAt: new Date() }] }
  return { rows: [] }
}
const pool = { query, connect: async () => ({ query, release() {} }) }
const app = Fastify()
const guest = createGuests()
const owner = randomUUID()
app.get('/session', (request, reply) => ({ owner: guest(request, reply) }))
app.get('/api/workshop/registrations', (request, reply) => ({
  available: true,
  items:
    guest(request, reply) === sessionOwner
      ? [{ eventName: 'Gốm thủ công', status: 'confirmed', attendeeEmail: 'private@example.test' }]
      : [],
}))
let sessionOwner = owner
registerHomeChat(
  app,
  guest,
  pool,
  {
    async loadCalendar() {
      await calendarReady
      return {
        source: 'google',
        status: 'ready',
        epoch: 'previous',
        events: [
          {
            id: randomUUID(),
            title: 'Lịch riêng',
            source: 'google',
            allDayDate: '2030-01-01',
          },
        ],
      }
    },
  },
  { homeModel: wrapLanguageModel({ model: homeModel, middleware: simulateStreamingMiddleware() }) },
)
try {
  const initial = await app.inject('/session')
  sessionOwner = initial.json().owner
  const cookie = initial.headers['set-cookie'].split(';')[0]
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const response = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { cookie, Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: randomUUID(),
      message: 'Xem lịch và trạng thái đăng ký workshop của tôi',
    }),
    signal: AbortSignal.timeout(5000),
  })
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let first = ''
  while (!first.includes('\n')) {
    const part = await reader.read()
    assert.equal(part.done, false)
    first += part.value
  }
  const early = JSON.parse(first.split('\n')[0])
  assert.equal(early.type, 'task')
  assert.equal(early.domain, 'workshop')
  assert.match(early.answer, /Gốm thủ công · Đã xác nhận/)
  assert.doesNotMatch(early.answer, /private@example/)
  releaseCalendar()
  let body = first
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    body += value
  }
  const events = body.trim().split('\n').map(JSON.parse)
  assert.deepEqual(events.at(-1).payload.response.tasks, [
    { domain: 'workshop', status: 'ok' },
    { domain: 'personal', status: 'stale' },
  ])
  assert.match(events.at(-1).payload.response.answer, /Gốm thủ công/)
  assert.match(events.at(-1).payload.response.answer, /Lịch vừa thay đổi/)
  assert.doesNotMatch(body, /Lịch riêng/)
  assert.ok(
    !events.some((event) => event.type === 'home-update' && event.event.text),
    'Text after domain calls must wait for validation',
  )
} finally {
  releaseCalendar()
  await app.close()
}

const shoppingApp = Fastify()
const shoppingGuest = createGuests()
let finishShopping
const shoppingComplete = new Promise((resolve) => {
  finishShopping = resolve
})
const progress = {
  name: 'Bánh flan',
  rows: [{ id: 'egg', name: 'Trứng', status: 'pending', products: [] }],
}
const products = [
  {
    id: 42,
    sku: 'TEST42',
    name: 'Set brownie',
    price: 75000,
    online: true,
    image: 'https://abby.vn/brownie-test.png',
    checkedStock: {
      branch: 'Thủ Đức',
      label: 'Hết hàng',
      outcome: 'short',
      quantity: 0,
      source: 'test',
    },
  },
]
const market = [
  {
    query: 'Set brownie',
    purpose: 'products',
    status: 'found',
    readAt: '2026-11-30T08:00:00Z',
    items: [{ title: 'Nguồn tham khảo', url: 'https://example.org/brownie' }],
  },
]
const conversationId = randomUUID()
registerHomeChat(shoppingApp, shoppingGuest, null, null, { homeDecision: () => 'shopping' })
registerShopping(shoppingApp, shoppingGuest, {}, undefined, {
  chat: {
    async run(_message, _context, emit) {
      emit({ type: 'progress', message: 'Đang đối chiếu công thức…' })
      emit({ type: 'ingredients', progress })
      emit({ type: 'products', products })
      emit({ type: 'market', results: market })
      emit({ type: 'text-delta', text: 'Bạn có thể làm bánh flan.' })
      await shoppingComplete
      return { reply: 'Bạn có thể làm bánh flan.', ingredients: progress, products, market }
    },
  },
})
try {
  const base = await shoppingApp.listen({ host: '127.0.0.1', port: 0 })
  const response = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: randomUUID(),
      conversationId,
      message: 'Tôi muốn làm bánh flan tại nhà',
    }),
    signal: AbortSignal.timeout(5000),
  })
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let liveBody = ''
  while (!liveBody.includes('"type":"text-delta"')) {
    const part = await reader.read()
    assert.equal(part.done, false)
    liveBody += part.value
  }
  assert.match(liveBody, /"type":"shopping-update"/)
  assert.match(liveBody, /Đang đối chiếu công thức/)
  const widgets = liveBody
    .trim()
    .split('\n')
    .map(JSON.parse)
    .findLast((event) => event.event?.type === 'widgets').event.widgets
  assert.deepEqual(
    widgets.map((widget) => widget.type),
    ['shopping.cart_planner', 'shopping.product_suggestions'],
  )
  assert.ok(widgets.every((widget) => widget.hitlActions.length === 0))
  assert.deepEqual(widgets[1].data.products[0].stock, [
    { branch: 'Thủ Đức', label: 'Hết hàng', source: 'simulated' },
  ])
  assert.equal(widgets[1].data.products[0].imageUrl, products[0].image)
  assert.equal(widgets[1].data.market[0].items[0].url, 'https://example.org/brownie')
  assert.match(liveBody, /Bạn có thể làm bánh flan/)
  assert.doesNotMatch(liveBody, /"type":"result"/)
  finishShopping()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    liveBody += value
  }
  const result = liveBody.trim().split('\n').map(JSON.parse).at(-1)
  assert.equal(result.type, 'result')
  assert.equal(result.payload.response.answer, 'Bạn có thể làm bánh flan.')
  assert.deepEqual(result.payload.response.shopping.ingredients, progress)
  const finalWidgets = result.payload.response.widgets
  assert.equal(finalWidgets[1].data.products[0].imageUrl, products[0].image)
  assert.deepEqual(
    finalWidgets.map((widget) => widget.id),
    widgets.map((widget) => widget.id),
  )
  assert.deepEqual(
    finalWidgets
      .flatMap((widget) => widget.hitlActions)
      .filter((action) => action.kind === 'navigate')
      .map((action) => action.href),
    ['/mua-sam?conversation=' + conversationId + '&turn=' + result.payload.id],
  )
  assert.ok(
    finalWidgets.flatMap((widget) => widget.hitlActions).every((action) => action.kind !== 'api'),
  )
} finally {
  finishShopping()
  await shoppingApp.close()
}

const cancellationApp = Fastify()
const cancellationGuest = createGuests()
let shoppingAttempts = 0
let confirmCancelled
const cancelled = new Promise((resolve) => {
  confirmCancelled = resolve
})
registerHomeChat(cancellationApp, cancellationGuest, null, null, { homeDecision: () => 'shopping' })
registerShopping(cancellationApp, cancellationGuest, {}, undefined, {
  chat: {
    async run(_message, context, emit, _stock, signal) {
      if (++shoppingAttempts === 1) {
        assert.ok(context.deadline - Date.now() > 25_000)
        emit({ type: 'progress', message: 'Đang tìm công thức…' })
        if (!signal.aborted)
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        confirmCancelled()
        return { reply: 'Lượt đã dừng.', retry: true }
      }
      return { reply: 'Đã có công thức bánh su kem.' }
    },
  },
})
try {
  const session = await cancellationApp.inject('/api/chat')
  const headers = {
    cookie: session.headers['set-cookie'].split(';')[0],
    'Content-Type': 'application/json',
  }
  const turn = { id: randomUUID(), message: 'tôi muốn làm bánh su kem á, h nhà còn 8 trứng' }
  const base = await cancellationApp.listen({ host: '127.0.0.1', port: 0 })
  await new Promise((resolve, reject) => {
    const pendingRequest = request(
      base + '/api/chat',
      {
        method: 'POST',
        headers: { ...headers, Accept: 'application/x-ndjson' },
      },
      (response) => {
        let body = ''
        response.on('data', (chunk) => {
          body += chunk.toString()
          if (!body.includes('Đang tìm công thức…')) return
          response.destroy()
          resolve()
        })
        response.once('end', () => reject(new Error('Shopping ended before cancellation: ' + body)))
      },
    )
    pendingRequest.once('error', reject)
    pendingRequest.setTimeout(5000, () => pendingRequest.destroy(new Error('No progress event')))
    pendingRequest.end(JSON.stringify(turn))
  })
  await Promise.race([
    cancelled,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Shopping did not cancel')), 3000)
      timer.unref()
    }),
  ])
  let retry
  for (let attempt = 0; attempt < 20; attempt++) {
    retry = await cancellationApp.inject({
      method: 'POST',
      url: '/api/chat',
      headers,
      payload: turn,
    })
    if (retry.statusCode !== 429) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.equal(retry.statusCode, 200, retry.body)
  assert.equal(retry.json().response.answer, 'Đã có công thức bánh su kem.')
  const replay = await cancellationApp.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: turn,
  })
  assert.deepEqual(replay.json(), retry.json())
  assert.equal(shoppingAttempts, 2)
  const history = await cancellationApp.inject({ url: '/api/chat', headers })
  assert.deepEqual(history.json().turns, [retry.json()])

  const childOnlyId = randomUUID()
  const cart = (
    await cancellationApp.inject({ url: '/api/shopping', headers: { cookie: headers.cookie } })
  ).json()
  const childOnly = await cancellationApp.inject({
    method: 'POST',
    url: '/api/shopping',
    headers,
    payload: {
      requestId: childOnlyId,
      message: turn.message,
      revision: cart.revision,
      mode: 'chat',
      entry: 'shopping',
    },
  })
  assert.equal(childOnly.statusCode, 200, childOnly.body)
  const changed = await cancellationApp.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: { id: childOnlyId, message: 'Tôi muốn làm bánh flan' },
  })
  assert.equal(changed.statusCode, 409, changed.body)
  assert.equal(shoppingAttempts, 3)
} finally {
  await cancellationApp.close()
}

const decisionApp = Fastify()
const decisionGuest = createGuests()
let receivedDecision
let calendarReads = 0
registerHomeChat(
  decisionApp,
  decisionGuest,
  null,
  {
    async loadCalendar() {
      calendarReads++
      return { source: 'sample', status: 'disconnected', events: [] }
    },
  },
  {
    homeDecision: async (input) => {
      receivedDecision = input.message
      return (
        {
          'Bạn có thể giúp gì?': 'capabilities',
          'Mai mấy giờ đi Nhà Văn hóa Thanh Niên?': 'personal',
          hello: 'greeting',
          'Chào bạn, mai mấy giờ đi Nhà Văn hóa Thanh Niên?': 'personal',
          'Xin chào, PAPA!': 'greeting',
        }[input.message] ?? 'conversation'
      )
    },
    homeModel: new MockLanguageModelV3({
      doGenerate: () => {
        throw new Error('Unexpected non-streaming model call')
      },
      doStream: () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-start', id: 'answer' })
            controller.enqueue({ type: 'text-delta', id: 'answer', delta: 'Đoạn trả lời dở' })
            controller.enqueue({ type: 'error', error: new Error('Provider interrupted') })
            controller.close()
          },
        }),
      }),
    }),
  },
)
try {
  const result = await decisionApp.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { accept: 'application/x-ndjson' },
    payload: { id: randomUUID(), message: 'Bạn có thể giúp gì?' },
  })
  const events = result.body.trim().split('\n').map(JSON.parse)
  assert.equal(receivedDecision, 'Bạn có thể giúp gì?')
  assert.equal(events[0].event.message, 'Đang xác định yêu cầu…')
  assert.equal(events.at(-1).payload.response.route, 'general')
  assert.match(events.at(-1).payload.response.answer, /Abby.*sự kiện/)
  const session = result.headers['set-cookie'].split(';')[0]
  const interrupted = await decisionApp.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { accept: 'application/x-ndjson', cookie: session },
    payload: { id: randomUUID(), message: 'Kể một câu chuyện' },
  })
  const interruptedEvents = interrupted.body.trim().split('\n').map(JSON.parse)
  assert.ok(interruptedEvents.some((row) => row.event?.text === 'Đoạn trả lời dở'))
  assert.notEqual(interruptedEvents.at(-1).status, 200)
  assert.equal(
    (await decisionApp.inject({ url: '/api/chat', headers: { cookie: session } })).json().turns
      .length,
    1,
  )

  receivedDecision = undefined
  const direct = await decisionApp.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { cookie: session },
    payload: { id: randomUUID(), message: 'Mai mấy giờ đi Nhà Văn hóa Thanh Niên?' },
  })
  assert.equal(direct.statusCode, 200)
  assert.equal(direct.json().response.route, 'personal')
  assert.equal(receivedDecision, 'Mai mấy giờ đi Nhà Văn hóa Thanh Niên?')

  const afterCalendar = calendarReads
  const greeting = await decisionApp.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { cookie: session },
    payload: { id: randomUUID(), message: 'hello' },
  })
  assert.equal(greeting.statusCode, 200)
  assert.equal(greeting.json().response.route, 'general')
  assert.match(greeting.json().response.answer, /^Chào bạn!/)
  assert.deepEqual(greeting.json().response.actions, [])
  assert.equal(receivedDecision, 'hello')
  assert.equal(calendarReads, afterCalendar)

  const conversationId = randomUUID()
  const withRequest = await decisionApp.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { cookie: session },
    payload: {
      id: randomUUID(),
      conversationId,
      mode: 'personal',
      message: 'Chào bạn, mai mấy giờ đi Nhà Văn hóa Thanh Niên?',
    },
  })
  assert.equal(withRequest.json().response.route, 'personal')
  assert.equal(calendarReads, afterCalendar + 1)

  const modeGreeting = await decisionApp.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { cookie: session },
    payload: { id: randomUUID(), conversationId, mode: 'personal', message: 'Xin chào, PAPA!' },
  })
  assert.equal(modeGreeting.json().response.route, 'general')
  assert.match(modeGreeting.json().response.answer, /^Chào bạn!/)
  assert.equal(receivedDecision, 'Xin chào, PAPA!')
  assert.equal(calendarReads, afterCalendar + 1)
} finally {
  await decisionApp.close()
}

const conversationApp = Fastify()
const conversationGuest = createGuests()
let releaseReply
const finishReply = new Promise((resolve) => {
  releaseReply = resolve
})
const completeText = 'Mình là PAPA.'
registerHomeChat(conversationApp, conversationGuest, null, null, {
  homeModel: new MockLanguageModelV3({
    doGenerate: {
      content: [{ type: 'text', text: completeText }],
      finishReason: { unified: 'stop' },
      usage,
    },
    doStream: () => ({
      stream: new ReadableStream({
        async start(controller) {
          controller.enqueue({ type: 'text-start', id: 'answer' })
          controller.enqueue({ type: 'text-delta', id: 'answer', delta: 'Mình là ' })
          await finishReply
          controller.enqueue({ type: 'text-delta', id: 'answer', delta: 'PAPA.' })
          controller.enqueue({ type: 'text-end', id: 'answer' })
          controller.enqueue({ type: 'finish', finishReason: { unified: 'stop' }, usage })
          controller.close()
        },
      }),
    }),
  }),
})
try {
  const session = await conversationApp.inject('/api/chat')
  const cookie = session.headers['set-cookie'].split(';')[0]
  const base = await conversationApp.listen({ host: '127.0.0.1', port: 0 })
  const response = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ id: randomUUID(), message: 'bạn tên j' }),
    signal: AbortSignal.timeout(5000),
  })
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let body = ''
  while (!body.includes('"text":"Mình là "')) {
    const part = await reader.read()
    assert.equal(part.done, false)
    body += part.value
  }
  assert.doesNotMatch(body, /"type":"result"/)
  assert.deepEqual(
    (await conversationApp.inject({ url: '/api/chat', headers: { cookie } })).json().turns,
    [],
  )
  releaseReply()
  for (;;) {
    const part = await reader.read()
    if (part.done) break
    body += part.value
  }
  const events = body.trim().split('\n').map(JSON.parse)
  assert.equal(events.flatMap((event) => event.event?.text ?? []).join(''), completeText)
  const committed = events.at(-1)
  assert.equal(committed.status, 200)
  assert.equal(committed.payload.response.answer, completeText)
  assert.deepEqual(
    (await conversationApp.inject({ url: '/api/chat', headers: { cookie } })).json().turns,
    [committed.payload],
  )
} finally {
  releaseReply()
  await conversationApp.close()
}

const delayDraftApp = Fastify()
const delayDraftGuest = createGuests()
let delayCalendarReads = 0
let delayDecisionCalls = 0
const draftReply =
  'Mình chưa tự gửi tin nhắn được, bạn có thể sao chép mẫu sau: "Chào mọi người, mình sẽ đến muộn khoảng 15 phút cho cuộc hẹn Nhà Văn hóa Thanh Niên."'
registerHomeChat(
  delayDraftApp,
  delayDraftGuest,
  null,
  {
    async loadCalendar() {
      delayCalendarReads++
      return { source: 'google', status: 'connected', events: [] }
    },
  },
  {
    async homeDecision() {
      delayDecisionCalls++
      return 'conversation'
    },
    homeModel: new MockLanguageModelV3({
      doGenerate: {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'wrong-delegate',
            toolName: 'delegate_task',
            input: JSON.stringify({
              tasks: [{ domain: 'personal', goal: 'Tìm Nhà Văn hóa Thanh Niên' }],
            }),
          },
        ],
        finishReason: { unified: 'tool-calls' },
        usage,
      },
      doStream: () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-start', id: 'delay' })
            controller.enqueue({ type: 'text-delta', id: 'delay', delta: draftReply })
            controller.enqueue({ type: 'text-end', id: 'delay' })
            controller.enqueue({ type: 'finish', finishReason: { unified: 'stop' }, usage })
            controller.close()
          },
        }),
      }),
    }),
  },
)
try {
  const prevAI = process.env.PAPA_AI
  process.env.PAPA_AI = '1'
  try {
    const res = await delayDraftApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        id: randomUUID(),
        message:
          'Soạn giúp mình tin nhắn báo sẽ đến muộn 15 phút cho cuộc hẹn Nhà Văn hóa Thanh Niên',
      },
    })
    assert.equal(res.statusCode, 200)
    assert.equal(delayCalendarReads, 0)
    assert.equal(delayDecisionCalls, 1)
    assert.deepEqual(res.json().response.actions, [])
    assert.equal(res.json().response.source, 'model')
    assert.match(res.json().response.answer, /15 phút/)
  } finally {
    if (prevAI === undefined) delete process.env.PAPA_AI
    else process.env.PAPA_AI = prevAI
  }
} finally {
  await delayDraftApp.close()
}

// Stale pendingEdit from a previous deleted event must NOT hijack a fresh "Hủy tất cả lịch ngày mai" command over /api/chat.
const batchCancelApp = Fastify()
const batchCancelGuest = createGuests()
const tomorrowDate = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', {
  timeZone: 'Asia/Ho_Chi_Minh',
})
const oldDeletedId = randomUUID()
const liveId1 = randomUUID()
const liveId2 = randomUUID()
let phase = 'before-delete'
registerHomeChat(
  batchCancelApp,
  batchCancelGuest,
  null,
  {
    async loadCalendar() {
      if (phase === 'before-delete') {
        return {
          source: 'sample',
          status: 'disconnected',
          canConnect: true,
          canWrite: false,
          epoch: null,
          events: [
            {
              id: 'old-1',
              title: 'Lịch cũ sắp xóa',
              location: 'Q.1',
              status: 'in-person',
              source: 'sample',
              practice: true,
              organizedHere: true,
              etag: 'practice-v1',
              startAt: `${tomorrowDate}T09:00:00+07:00`,
              endAt: `${tomorrowDate}T10:00:00+07:00`,
              casePath: `/ca-nhan/cuoc-hen/${oldDeletedId}`,
              caseVersion: 1,
            },
          ],
        }
      }
      return {
        source: 'sample',
        status: 'disconnected',
        canConnect: true,
        canWrite: false,
        epoch: null,
        events: [
          {
            id: 'live-1',
            title: 'Họp sáng mai',
            location: 'Q.1',
            status: 'in-person',
            source: 'sample',
            practice: true,
            organizedHere: true,
            etag: 'practice-v1',
            startAt: `${tomorrowDate}T09:00:00+07:00`,
            endAt: `${tomorrowDate}T10:00:00+07:00`,
            casePath: `/ca-nhan/cuoc-hen/${liveId1}`,
            caseVersion: 1,
          },
          {
            id: 'live-2',
            title: 'Đi khám chiều mai',
            location: 'Q.3',
            status: 'in-person',
            source: 'sample',
            practice: true,
            organizedHere: true,
            etag: 'practice-v1',
            startAt: `${tomorrowDate}T15:00:00+07:00`,
            endAt: `${tomorrowDate}T16:00:00+07:00`,
            casePath: `/ca-nhan/cuoc-hen/${liveId2}`,
            caseVersion: 1,
          },
        ],
      }
    },
    async readChatCases() {
      return []
    },
  },
  { homeDecision: () => 'personal' },
)
try {
  const prevAi = process.env.PAPA_AI
  process.env.PAPA_AI = '0'
  try {
    const convId = randomUUID()
    const t1 = await batchCancelApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), conversationId: convId, message: 'Hủy lịch “Lịch cũ sắp xóa”' },
    })
    assert.equal(t1.statusCode, 200)
    const cookie = t1.headers['set-cookie'].split(';')[0]
    phase = 'after-delete'
    const t2 = await batchCancelApp.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: randomUUID(), conversationId: convId, message: 'Hủy tất cả lịch ngày mai' },
    })
    assert.equal(t2.statusCode, 200)
    const body = t2.json().response
    assert.equal(body.route, 'personal')
    assert.doesNotMatch(body.answer, /Cuộc hẹn vừa thay đổi/)
    assert.equal(body.actions.length, 2)
    assert.deepEqual(
      body.actions.map((a) => a.id),
      [liveId1, liveId2],
    )
    assert.ok(
      body.actions.every(
        (a) =>
          a.kind === 'change-calendar-event' &&
          a.proposal?.operation === 'cancel' &&
          a.proposal?.source === 'practice',
      ),
    )

    // The semantic Decision can direct the Calendar handler with AI generation disabled.
    const negatedOffline = await batchCancelApp.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: {
        id: randomUUID(),
        conversationId: randomUUID(),
        message: 'Tôi không muốn nhắn tin cho Lan, chỉ xem lịch ngày mai',
      },
    })
    assert.equal(negatedOffline.statusCode, 200)
    assert.equal(negatedOffline.json().response.route, 'personal')
    assert.ok(
      negatedOffline
        .json()
        .response.actions.some((a) => a.kind === 'appointment' && a.id === liveId1),
    )
  } finally {
    if (prevAi === undefined) delete process.env.PAPA_AI
    else process.env.PAPA_AI = prevAi
  }
} finally {
  await batchCancelApp.close()
}

// With homeDecision configured, negated/borderline send phrasing routes to personal while genuine direct send stays blocked.
const negatedDecisionApp = Fastify()
const negatedDecisionGuest = createGuests()
registerHomeChat(
  negatedDecisionApp,
  negatedDecisionGuest,
  null,
  {
    async loadCalendar() {
      return {
        source: 'sample',
        status: 'disconnected',
        canConnect: true,
        canWrite: false,
        epoch: null,
        events: [
          {
            id: 'live-1',
            title: 'Họp sáng mai',
            location: 'Q.1',
            status: 'in-person',
            source: 'sample',
            practice: true,
            organizedHere: true,
            etag: 'practice-v1',
            startAt: `${tomorrowDate}T09:00:00+07:00`,
            endAt: `${tomorrowDate}T10:00:00+07:00`,
            casePath: `/ca-nhan/cuoc-hen/${liveId1}`,
            caseVersion: 1,
          },
        ],
      }
    },
    async readChatCases() {
      return []
    },
  },
  {
    homeDecision: async (input) =>
      input.message.includes('xem lịch ngày mai') ? 'personal' : 'unsupported',
  },
)
try {
  const prevAi = process.env.PAPA_AI
  process.env.PAPA_AI = '0'
  try {
    const allowed = await negatedDecisionApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        id: randomUUID(),
        message: 'Tôi không muốn nhắn tin cho Lan, chỉ xem lịch ngày mai',
      },
    })
    assert.equal(allowed.statusCode, 200)
    assert.equal(allowed.json().response.route, 'personal')
    assert.ok(
      allowed.json().response.actions.some((a) => a.kind === 'appointment' && a.id === liveId1),
    )

    const blocked = await negatedDecisionApp.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        id: randomUUID(),
        message: 'Nhắn giúp mình cho mọi người là mình tới trễ 10 phút',
      },
    })
    assert.equal(blocked.statusCode, 200)
    assert.equal(blocked.json().response.route, 'general')
    assert.equal(blocked.json().response.source, 'decision')
    assert.match(blocked.json().response.answer, /chưa hỗ trợ yêu cầu này/)
    assert.deepEqual(blocked.json().response.actions, [])
  } finally {
    if (prevAi === undefined) delete process.env.PAPA_AI
    else process.env.PAPA_AI = prevAi
  }
} finally {
  await negatedDecisionApp.close()
}
