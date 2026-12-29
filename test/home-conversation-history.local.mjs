import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { MockLanguageModelV3 } from 'ai/test'
import Fastify from 'fastify'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'

test('Chat Home keeps the website request when the user leaves the decisions to it', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const homeModel = new MockLanguageModelV3({
    doGenerate: ({ prompt }) => {
      const { message, topics } = JSON.parse(
        prompt.findLast((item) => item.role === 'user').content[0].text,
      )
      const website = [message, ...topics.map((topic) => topic.user)].some((text) =>
        text?.includes('web'),
      )
      return {
        content: [
          {
            type: 'text',
            text: website
              ? 'Dù bạn muốn mình tự quyết, PAPA chưa hỗ trợ xây website.'
              : 'Bạn muốn mình xem lịch, mua sắm hay kiểm tra chi tiêu?',
          },
        ],
        finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 10 } },
      }
    },
  })
  registerHomeChat(app, createGuests(), null, null, { homeModel })
  const session = await app.inject('/api/chat')
  const headers = { cookie: session.headers['set-cookie'].split(';')[0] }
  const conversationId = randomUUID()
  async function send(message, options = {}) {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers,
      payload: { id: randomUUID(), conversationId, message, ...options },
    })
    assert.equal(result.statusCode, 200, result.body)
    return result.json().response
  }

  const messages = [
    'context memory đnag bị ji đúng ko ode cho tôi 1 web kiếm tiền',
    'code cho tôi web bán trà đào kiếm tiền',
    'bạn tự quyết hết đi',
  ]
  const replies = []
  for (const message of messages) replies.push(await send(message))
  const history = (
    await app.inject({ url: '/api/chat?conversationId=' + conversationId, headers })
  ).json()
  assert.deepEqual(
    history.turns.map((turn) => turn.message),
    messages,
  )
  assert.match(replies[2].answer, /tự quyết.*website/)
  for (const reply of replies) {
    assert.match(reply.answer, /chưa hỗ trợ xây website/)
    assert.equal(reply.route, 'general')
    assert.deepEqual(reply.actions, [])
  }
  assert.equal(homeModel.doGenerateCalls.length, 3)

  assert.match((await send('Bạn tự chọn hết nhé')).answer, /tự quyết.*website/)
  assert.doesNotMatch(
    (await send('bạn tự quyết hết đi', { conversationId: randomUUID() })).answer,
    /website/,
  )
  const otherGuest = await app.inject('/api/chat')
  const sameConversation = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers: { cookie: otherGuest.headers['set-cookie'].split(';')[0] },
    payload: { id: randomUUID(), conversationId, message: 'bạn tự quyết hết đi' },
  })
  assert.equal(sameConversation.statusCode, 200, sameConversation.body)
  assert.doesNotMatch(sameConversation.json().response.answer, /website/)
  assert.doesNotMatch((await send('bạn tự quyết hết đi', { resetContext: true })).answer, /website/)
  assert.doesNotMatch((await send('bạn tự quyết hết đi')).answer, /website/)
})

test('Chat Home lists each guest’s conversations by most recent message', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  registerHomeChat(app, createGuests(), null, null)
  const session = await app.inject('/api/chat')
  const headers = { cookie: session.headers['set-cookie'].split(';')[0] }
  const first = randomUUID()
  const second = randomUUID()
  async function send(conversationId, message) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers,
      payload: { id: randomUUID(), conversationId, message },
    })
    assert.equal(response.statusCode, 200, response.body)
  }
  await send(first, 'Chào buổi sáng')
  await send(second, 'Xin chào PAPA')
  await setTimeout(10)
  await send(first, 'Chào bạn lần nữa')
  assert.deepEqual((await app.inject({ url: '/api/chat', headers })).json().conversations, [
    { id: first, title: 'Chào buổi sáng' },
    { id: second, title: 'Xin chào PAPA' },
  ])
  assert.deepEqual((await app.inject('/api/chat')).json().conversations, [])
})

test('A mode guides ambiguous requests and stays attached to its own conversation', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  registerHomeChat(
    app,
    createGuests(),
    null,
    {
      loadCalendar: async () => ({ source: 'sample', status: 'disconnected', events: [] }),
    },
    {
      homeDecision: ({ message, mode }) => {
        if (message === 'Mai mấy giờ đi Nhà Văn hóa Thanh Niên?') return 'personal'
        if (message === 'Còn hóa đơn ở đâu?') return 'finance'
        return mode
      },
    },
  )
  const session = await app.inject('/api/chat')
  const headers = { cookie: session.headers['set-cookie'].split(';')[0] }
  const conversationId = randomUUID()
  async function send(message, mode) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers,
      payload: { id: randomUUID(), conversationId, message, mode },
    })
    assert.equal(response.statusCode, 200, response.body)
    return response.json().response
  }
  assert.equal((await send('Còn bao nhiêu?', 'finance')).route, 'finance')
  assert.equal((await send('Mai mấy giờ đi Nhà Văn hóa Thanh Niên?', 'shopping')).route, 'personal')
  assert.equal((await send('Vậy còn bao nhiêu?')).route, 'finance')
  const url = '/api/chat?conversationId=' + conversationId
  const own = (await app.inject({ url, headers })).json()
  assert.equal(own.mode, 'finance')
  assert.deepEqual(own.conversations, [
    { id: conversationId, title: 'Còn bao nhiêu?', mode: 'finance' },
  ])
  const visitor = (await app.inject(url)).json()
  assert.equal(visitor.mode, undefined)
  assert.deepEqual(visitor.turns, [])

  const crossMode = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: {
      id: randomUUID(),
      conversationId: randomUUID(),
      mode: 'personal',
      message: 'Còn hóa đơn ở đâu?',
    },
  })
  assert.equal(crossMode.statusCode, 200, crossMode.body)
  assert.equal(crossMode.json().response.route, 'finance')
})

test('Shared history opens the active Shopping chat and keeps its transcript after reset', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const guest = createGuests()
  const { shoppingHistory } = registerShopping(app, guest, {}, undefined, {
    chat: {
      async run() {
        return { reply: 'Mình đã ghi nhận yêu cầu mua sắm.' }
      },
    },
  })
  registerHomeChat(app, guest, null, null, { shoppingHistory })
  const session = await app.inject('/api/chat')
  const headers = { cookie: session.headers['set-cookie'].split(';')[0] }
  async function send(message) {
    const current = (await app.inject({ url: '/api/shopping', headers })).json()
    const result = await app.inject({
      method: 'POST',
      url: '/api/shopping',
      headers,
      payload: {
        requestId: randomUUID(),
        revision: current.revision,
        mode: 'chat',
        entry: 'shopping',
        message,
      },
    })
    assert.equal(result.statusCode, 200, result.body)
  }
  const summaries = async () =>
    (await app.inject({ url: '/api/chat', headers })).json().conversations
  await send('Tìm nguyên liệu bánh brownie')
  const [first] = await summaries()
  assert.equal(first.mode, 'shopping')
  assert.equal(first.title, 'Tìm nguyên liệu bánh brownie')
  const href = '/api/shopping/conversations/' + first.id.slice('shopping:'.length)
  assert.deepEqual((await app.inject({ url: href, headers })).json(), { active: true })
  const scoped = '/api/shopping?chat=' + first.id.slice('shopping:'.length)
  assert.equal((await app.inject({ url: scoped, headers })).json().history[0].text, first.title)
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/shopping/reset', headers })).statusCode,
    200,
  )
  await setTimeout(10)
  await send('Tìm nguyên liệu bánh flan')
  const [second, archived] = await summaries()
  assert.notEqual(second.id, first.id)
  assert.equal(archived.id, first.id)
  assert.equal((await app.inject({ url: scoped, headers })).statusCode, 409)
  const currentView = (await app.inject({ url: '/api/shopping', headers })).json()
  const staleSend = await app.inject({
    method: 'POST',
    url: scoped,
    headers,
    payload: {
      requestId: randomUUID(),
      revision: currentView.revision,
      mode: 'chat',
      entry: 'shopping',
      message: 'Tin từ tab cũ',
    },
  })
  assert.deepEqual(staleSend.json(), { code: 'shopping-chat-changed' })
  const saved = (await app.inject({ url: href, headers })).json()
  assert.deepEqual(saved.turns, [
    { role: 'user', text: 'Tìm nguyên liệu bánh brownie' },
    { role: 'assistant', text: 'Mình đã ghi nhận yêu cầu mua sắm.' },
  ])
  assert.equal((await app.inject(href)).statusCode, 404)
  assert.deepEqual((await app.inject('/api/chat')).json().conversations, [])
})
