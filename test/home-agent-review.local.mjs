import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import { APICallError } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import {
  buildHomeContext,
  loadPersonalProfile,
} from '../dist/backend/modules/agent/context/home-context.mjs'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { runHomeAgent } from '../dist/backend/modules/agent/routing/home-agent.js'
import {
  routeAgentChat,
  targetedUnsupportedAnswer,
} from '../dist/backend/modules/agent/routing/scope.js'
import { createGuests } from '../dist/backend/platform/guest.mjs'

const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }

test('scope.ts handles negated Grab refusals, code-with-Nhà Văn hóa Thanh Niên traps, and natural finance prompts', () => {
  const negatedGrab = 'Mình không muốn đặt xe hay gọi Grab, bạn gợi ý cách đi khác nhé'
  assert.equal(targetedUnsupportedAnswer(negatedGrab), undefined)
  assert.deepEqual(routeAgentChat(negatedGrab, true), { kind: 'personal' })

  assert.match(
    targetedUnsupportedAnswer('Gọi hộ Grab tới Nhà Văn hóa Thanh Niên') ?? '',
    /ứng dụng gọi xe/,
  )
  assert.match(
    targetedUnsupportedAnswer('Gọi giúp mình Grab tới Nhà Văn hóa Thanh Niên') ?? '',
    /ứng dụng gọi xe/,
  )

  const dijkstraVenue =
    'Viết giúp mình thuật toán Dijkstra từ Chợ Bến Thành tới Nhà Văn hóa Thanh Niên bằng Node.js'
  assert.match(targetedUnsupportedAnswer(dijkstraVenue) ?? '', /chưa hỗ trợ viết hoặc chạy mã/)
  assert.equal(routeAgentChat(dijkstraVenue).kind, 'unsupported')

  assert.deepEqual(routeAgentChat('Kiểm tra ví giúp mình'), { kind: 'finance' })
  assert.deepEqual(routeAgentChat('Tiền điện tháng này bao nhiêu?'), { kind: 'finance' })
})

test('home-context.mjs enriches workshop & personal topics, respects clearFocus, and loads non-PII personalProfile', async () => {
  const apptId = randomUUID()
  const history = [
    {
      id: randomUUID(),
      message: 'Tìm workshop làm bánh',
      createdAt: new Date().toISOString(),
      response: {
        route: 'workshop',
        answer: 'Có 2 workshop phù hợp.',
        actions: [{ kind: 'open-workshop' }],
        widgets: [
          {
            id: 'w_ws',
            type: 'workshop.event_suggestions',
            data: {
              events: [
                { slug: 'brownie-ws', name: 'Workshop Brownie' },
                { slug: 'latte-ws', name: 'Workshop Latte' },
              ],
            },
          },
        ],
      },
    },
    {
      id: randomUUID(),
      message: 'Mai mấy giờ đi Nhà Văn hóa Thanh Niên?',
      createdAt: new Date().toISOString(),
      response: {
        route: 'personal',
        answer: 'Bạn nên đi lúc 08:30.',
        selected: [apptId],
        actions: [{ kind: 'appointment', id: apptId, label: 'Họp tại Nhà Văn hóa Thanh Niên' }],
      },
    },
  ]

  const kept = buildHomeContext(history, undefined, false)
  assert.equal(kept.focusRef, apptId)
  assert.deepEqual(kept.topics[0].workshop, {
    events: [
      { position: 1, slug: 'brownie-ws', name: 'Workshop Brownie' },
      { position: 2, slug: 'latte-ws', name: 'Workshop Latte' },
    ],
  })
  assert.deepEqual(kept.topics[1].appointments, ['Họp tại Nhà Văn hóa Thanh Niên'])

  const cleared = buildHomeContext(history, undefined, true)
  assert.equal(cleared.focusRef, undefined)
  assert.equal(cleared.topics.length, 2)
  assert.equal(cleared.topics[0].workshop.events[0].slug, 'brownie-ws')

  assert.equal(await loadPersonalProfile(null, 'owner-1'), undefined)
  const queries = []
  const mockPool = {
    async query(sql) {
      queries.push(sql)
      if (sql.includes('personal_profiles'))
        return { rows: [{ display_name: 'Minh Anh', phone: '0901234567' }] }
      if (sql.includes('workshop_profiles'))
        return { rows: [{ preferred_keywords: ['gốm', 'làm bánh'], max_budget_vnd: 250000 }] }
      if (sql.includes('agent_adaptive_preferences')) return { rows: [{ value: 'Thủ Đức' }] }
      if (sql.includes('workshop_registrations')) {
        return {
          rows: [
            {
              event_name: 'Workshop Gốm thủ công',
              attendee_email: 'secret@example.test',
              pretix_order_secret: 'sec-1',
            },
            { event_name: 'Workshop Brownie' },
            { event_name: 'Workshop Gốm thủ công' },
          ],
        }
      }
      if (sql.includes('shopping_conversations')) {
        return {
          rows: [
            {
              conversation: {
                view: {
                  catalogItems: [{ name: 'Bột cacao nguyên chất' }],
                  plan: { items: [{ name: 'Kem whipping' }, { name: 'Bột cacao nguyên chất' }] },
                },
                state: { dish: 'brownie' },
              },
            },
          ],
        }
      }
      return { rows: [] }
    },
  }
  const profile = await loadPersonalProfile(mockPool, 'owner-1')
  assert.ok(
    !queries.some(
      (sql) =>
        sql.includes('phone') ||
        sql.includes('attendee_email') ||
        sql.includes('pretix_order_secret'),
    ),
  )
  assert.deepEqual(profile, {
    displayName: 'Minh Anh',
    preferredAbbyBranch: 'Thủ Đức',
    workshopInterests: ['gốm', 'làm bánh'],
    workshopMaxBudgetVnd: 250000,
    attendedWorkshops: ['Workshop Gốm thủ công', 'Workshop Brownie'],
    recentShoppingItems: ['Bột cacao nguyên chất', 'Kem whipping', 'brownie'],
  })
  assert.equal('phone' in profile, false)

  const originProfile = await loadPersonalProfile(
    {
      async query(sql) {
        if (sql.includes('appointment_preferences'))
          return {
            rows: [{ origin: { label: 'Quận 3, TP.HCM', latitude: 10.78, longitude: 106.68 } }],
          }
        return { rows: [] }
      },
    },
    'owner-origin',
  )
  assert.deepEqual(originProfile, { preferredOrigin: 'Quận 3, TP.HCM' })

  const longHistory = Array.from({ length: 18 }, (_, index) => ({
    id: randomUUID(),
    message: `Turn ${index + 1}`,
    createdAt: new Date().toISOString(),
    response: { route: 'general', answer: `Reply ${index + 1}`, actions: [] },
  }))
  const longCtx = buildHomeContext(longHistory)
  assert.equal(longCtx.topics.length, 16)
  assert.equal(longCtx.topics[0].user, 'Turn 3')
  assert.equal(longCtx.topics[15].user, 'Turn 18')
})

test('runHomeAgent deduplicates repeated read-only domain calls while passing personalProfile', async () => {
  let seenPrompt
  const model = new MockLanguageModelV3({
    doGenerate: [
      {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'w1',
            toolName: 'delegate_task',
            input: JSON.stringify({ tasks: [{ domain: 'workshop', goal: 'Tìm workshop gốm' }] }),
          },
          {
            type: 'tool-call',
            toolCallId: 'w2',
            toolName: 'delegate_task',
            input: JSON.stringify({
              tasks: [{ domain: 'workshop', goal: 'Kiểm tra lại giá workshop gốm' }],
            }),
          },
          {
            type: 'tool-call',
            toolCallId: 'f1',
            toolName: 'delegate_task',
            input: JSON.stringify({ tasks: [{ domain: 'finance', goal: 'Đọc số dư ví' }] }),
          },
        ],
        finishReason: { unified: 'tool-calls' },
        usage,
      },
      {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'f2',
            toolName: 'delegate_task',
            input: JSON.stringify({
              tasks: [{ domain: 'finance', goal: 'Kiểm tra lại số dư ví thử' }],
            }),
          },
        ],
        finishReason: { unified: 'tool-calls' },
        usage,
      },
      {
        content: [{ type: 'text', text: 'Đã xong.' }],
        finishReason: { unified: 'stop' },
        usage,
      },
    ],
  })
  const origDoGenerate = model.doGenerate.bind(model)
  model.doGenerate = async (opts) => {
    if (!seenPrompt) {
      seenPrompt = JSON.parse(opts.prompt.findLast((item) => item.role === 'user').content[0].text)
    }
    return origDoGenerate(opts)
  }

  let workshopCalls = 0
  let financeCalls = 0
  const scope = {
    ownerId: randomUUID(),
    requestId: randomUUID(),
    conversationId: randomUUID(),
    traceId: randomUUID(),
    signal: AbortSignal.timeout(2000),
  }
  const personalProfile = { displayName: 'Phát', workshopMaxBudgetVnd: 300000 }
  const result = await runHomeAgent(
    model,
    scope,
    {
      workshop: async () => ({ answer: `Workshop #${++workshopCalls}`, actions: [] }),
      finance: async () => ({ answer: `Finance #${++financeCalls}`, actions: [] }),
    },
    'Tìm workshop và xem ví',
    [],
    () => {},
    undefined,
    undefined,
    personalProfile,
  )

  assert.equal(workshopCalls, 1)
  assert.equal(financeCalls, 1)
  assert.equal(result.outcomes.length, 2)
  assert.deepEqual(seenPrompt.personalProfile, personalProfile)
})

test('home-chat.mjs uses a semantic greeting decision, validates oversized input with 400 JSON, passes mode/profile in conversation, and propagates 429 Retry-After', async (t) => {
  const app = Fastify()
  t.after(() => app.close())

  let decisionCalls = 0
  let conversationPrompt
  let throwRateLimit = false
  const guest = createGuests()
  const pool = {
    async query(sql) {
      if (sql.includes('to_regclass')) return { rows: [{ present: true }] }
      if (sql.includes('personal_profiles')) return { rows: [{ display_name: 'Nam' }] }
      if (sql.includes('INSERT INTO agent_chat_turns')) return { rows: [{ createdAt: new Date() }] }
      return { rows: [] }
    },
    connect: async () => ({ query: pool.query, release() {} }),
  }

  const homeModel = new MockLanguageModelV3({
    doGenerate: () => {
      throw new Error('Expected streaming in conversation')
    },
    doStream: async (opts) => {
      if (throwRateLimit) {
        throw new APICallError({
          message: 'Quota exceeded. Retry in 22.3s',
          url: 'https://generativelanguage.googleapis.com/v1beta/models/test:streamGenerateContent',
          requestBodyValues: {},
          statusCode: 429,
          responseHeaders: { 'retry-after': '23' },
          isRetryable: true,
        })
      }
      conversationPrompt = JSON.parse(
        opts.prompt.findLast((item) => item.role === 'user').content[0].text,
      )
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-start', id: 'c1' })
            controller.enqueue({
              type: 'text-delta',
              id: 'c1',
              delta: 'Mình đây, hôm nay bạn thấy sao?',
            })
            controller.enqueue({ type: 'text-end', id: 'c1' })
            controller.enqueue({ type: 'finish', finishReason: { unified: 'stop' }, usage })
            controller.close()
          },
        }),
      }
    },
  })

  registerHomeChat(app, guest, pool, null, {
    homeDecision: async () => {
      decisionCalls++
      return decisionCalls === 1 ? 'greeting' : 'conversation'
    },
    homeModel,
  })

  const session = await app.inject('/api/chat')
  const headers = { cookie: session.headers['set-cookie'].split(';')[0] }

  const greet = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: { id: randomUUID(), message: 'Xin chào PAPA!' },
  })
  assert.equal(greet.statusCode, 200)
  assert.equal(greet.json().response.source, 'decision')
  assert.match(greet.json().response.answer, /Nam/)
  assert.equal(decisionCalls, 1)

  const oversized = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: { id: randomUUID(), message: 'a'.repeat(2001) },
  })
  assert.equal(oversized.statusCode, 400)
  assert.equal(oversized.json().code, 'invalid-input')
  assert.match(oversized.json().message, /2000/)

  const convRes = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: {
      id: randomUUID(),
      conversationId: randomUUID(),
      mode: 'personal',
      message: 'Hôm nay mình hơi mệt chút',
    },
  })
  assert.equal(convRes.statusCode, 200)
  assert.equal(decisionCalls, 2)
  assert.equal(conversationPrompt.mode, 'personal')
  assert.deepEqual(conversationPrompt.personalProfile, { displayName: 'Nam' })

  throwRateLimit = true
  const rateLimited = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: { id: randomUUID(), message: 'Kể mình nghe chuyện vui đi' },
  })
  assert.equal(rateLimited.statusCode, 429)
  assert.equal(rateLimited.headers['retry-after'], '23')
})
