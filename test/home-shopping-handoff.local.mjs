import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MockLanguageModelV3 } from 'ai/test'
import Fastify from 'fastify'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { createAuth } from '../dist/backend/platform/auth/routes.js'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { routeAgentChat } from '../dist/backend/modules/agent/routing/scope.js'

const defaultConversation = '00000000-0000-0000-0000-000000000000'
const offer = {
  id: 561181,
  sku: 'B12191',
  name: 'Đường 500g',
  price: 75000,
  online: true,
  image: 'https://abby.vn/sugar-test.png',
}

test('the appointment router allows a supported intent alongside a declined website request', () => {
  for (const message of [
    'Tôi không cần tạo website. Xem lịch hôm nay giúp tôi.',
    'Bỏ chuyện làm trang web đi, xem lịch hôm nay nhé.',
    'Xem lịch hôm nay giúp tôi.',
  ]) {
    assert.equal(routeAgentChat(message, true).kind, 'personal', message)
  }
  assert.equal(routeAgentChat('Tạo website cho mình.', true).kind, 'unsupported')
})

test('catalog proposal survives other chats and expires after a newer turn in its own chat', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const guest = createGuests()
  const { shoppingHistory } = registerShopping(app, guest, undefined, undefined, {
    chat: {
      run: async (message) => ({
        reply: 'Đã kiểm tra.',
        cartAddition: message === 'Thêm đường vào giỏ' ? [{ ...offer, quantity: 1 }] : undefined,
      }),
    },
    readCatalogOffers: async () => [offer],
  })
  registerHomeChat(app, guest, null, null, { shoppingHistory, homeDecision: () => 'shopping' })
  const visitor = await app.inject('/api/shopping')
  const headers = { cookie: visitor.headers['set-cookie'].split(';')[0] }
  const post = (url, payload) => app.inject({ url, method: 'POST', headers, payload })
  const send = async (conversationId, message) => {
    const result = await post('/api/chat', {
      id: randomUUID(),
      conversationId,
      message,
      entry: 'shopping',
    })
    assert.equal(result.statusCode, 200, result.body)
    return result.json().response.shopping
  }
  const a = randomUUID()
  const b = randomUUID()
  const view = () =>
    app
      .inject({ url: '/api/shopping?conversation=' + a, headers })
      .then((response) => response.json())
  const approve = async (proposalId) =>
    post('/api/shopping/catalog/approve?conversation=' + a, {
      proposalId,
      revision: (await view()).revision,
    })

  const first = (await send(a, 'Thêm đường vào giỏ')).cartAddition.id
  for (let index = 0; index < 40; index++) await send(b, 'Tìm mặt hàng khác')
  assert.equal((await view()).activeCartAdditionId, first)
  assert.equal((await approve(first)).json().catalogItems[0].quantity, 1)

  const stale = (await send(a, 'Thêm đường vào giỏ')).cartAddition.id
  await send(a, 'Bỏ phương án này, tìm sản phẩm khác')
  assert.equal((await view()).activeCartAdditionId, null)
  assert.equal((await approve(stale)).statusCode, 409)
  assert.equal((await view()).catalogItems[0].quantity, 1)
})

test('chat without a model does not route from keywords', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const guest = createGuests()
  registerShopping(app, guest, {}, undefined)
  registerHomeChat(app, guest, null, null)
  const message = 'Tìm SKU B12191 ở Abby'
  const home = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: { id: randomUUID(), message },
  })
  assert.equal(home.json().response.route, 'general')
  assert.deepEqual(home.json().response.actions, [])
  const shopping = await app.inject({
    method: 'POST',
    url: '/api/shopping',
    payload: { requestId: randomUUID(), revision: 0, message, mode: 'chat' },
  })
  assert.equal(shopping.statusCode, 503)
})

test('Home delegates by model decision and falls back to the Home agent for an unrecognized dish', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const guest = createGuests()
  const messages = []
  const { shoppingHistory } = registerShopping(app, guest, {}, undefined, {
    chat: {
      run: async (message) => {
        messages.push(message)
        return { reply: 'Đã chuyển yêu cầu sang Shopping Agent.' }
      },
    },
  })
  const tart = 'tôi muốn làm tart trứng tại nhà, hiện tại có khoảng 10 quả trứng'
  const unfamiliar = 'Tối nay mình tính thử shakshuka, nhà còn bốn quả trứng'
  const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
  let fallbackDelegations = 0
  const homeModel = new MockLanguageModelV3({
    doStream: () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'text-start', id: 'knowledge' })
          controller.enqueue({
            type: 'text-delta',
            id: 'knowledge',
            delta: 'Tart trứng là một món bánh.',
          })
          controller.enqueue({ type: 'text-end', id: 'knowledge' })
          controller.enqueue({ type: 'finish', finishReason: { unified: 'stop' }, usage })
          controller.close()
        },
      }),
    }),
    doGenerate: async ({ prompt }) => {
      const guidance = prompt.find((item) => item.role === 'system')?.content
      assert.match(guidance, /tên món lạ/)
      if (!prompt.some((item) => item.role === 'tool')) {
        fallbackDelegations++
        return {
          content: [
            {
              type: 'tool-call',
              toolName: 'delegate_task',
              toolCallId: randomUUID(),
              input: JSON.stringify({ tasks: [{ domain: 'shopping', goal: unfamiliar }] }),
            },
          ],
          finishReason: { unified: 'tool-calls' },
          usage,
        }
      }
      return {
        content: [{ type: 'text', text: 'Đã chuyển yêu cầu.' }],
        finishReason: { unified: 'stop' },
        usage,
      }
    },
  })
  registerHomeChat(app, guest, null, null, {
    shoppingHistory,
    homeModel,
    homeDecision: ({ message }) => {
      if (message === tart) return 'shopping'
      if (message === 'Tart trứng là gì?') return 'conversation'
    },
  })
  const send = async (message) => {
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { id: randomUUID(), message },
    })
    assert.equal(result.statusCode, 200, result.body)
    return result.json().response
  }
  const requests = [tart, unfamiliar]
  for (const message of requests) {
    const response = await send(message)
    assert.equal(response.route, 'shopping', message)
    assert.ok(response.actions.some((action) => action.kind === 'open-shopping'))
  }
  assert.equal((await send('Tart trứng là gì?')).route, 'general')
  assert.deepEqual(messages, requests)
  assert.equal(fallbackDelegations, 1)
})

for (const conversationId of [randomUUID(), defaultConversation]) {
  test(
    'continues the same conversation and approves only its own proposal: ' + conversationId,
    async (t) => {
      const app = Fastify()
      t.after(() => app.close())
      const guest = createGuests()
      const proposal = {
        id: randomUUID(),
        name: 'Flan',
        scale: 1,
        verified: true,
        estimated: false,
        subtotal: offer.price,
        rows: [
          {
            name: 'Nguyên liệu',
            product: offer,
            status: 'ready',
            unit: 'g',
            packageAmount: 500,
            quantity: 1,
            otherProducts: [{ name: 'Lựa chọn khác', url: 'https://abby.vn/thay-the' }],
          },
          { name: 'Trứng', status: 'pantry' },
        ],
      }
      const inputs = []
      const { shoppingHistory } = registerShopping(app, guest, {}, undefined, {
        chat: {
          run: async (message, context) => {
            inputs.push({ message, context })
            if (message.includes('flan'))
              return {
                reply: 'Phương án flan',
                proposal,
                recipe: { name: 'Flan' },
                checkpoint: { goal: 'flan' },
              }
            if (message.includes('brownie'))
              return { reply: 'Đã tra brownie', recipe: { name: 'Brownie' } }
            return {
              reply: 'Đang xem ' + context.currentRecipe?.name,
              proposal: context.currentProposal,
              recipe: context.currentRecipe,
              checkpoint: context.checkpoint,
            }
          },
        },
        readRecipeOffers: async () => [offer],
      })
      registerHomeChat(app, guest, null, null, {
        shoppingHistory,
        homeDecision: ({ message }) => (message === 'Chào bạn' ? 'greeting' : 'shopping'),
      })
      const visitor = await app.inject('/api/shopping')
      const headers = { cookie: visitor.headers['set-cookie'].split(';')[0] }
      const get = (url) => app.inject({ url, headers })
      const post = (url, payload) => app.inject({ url, method: 'POST', headers, payload })
      const homeUrl = '/api/chat?conversationId=' + conversationId
      const shopUrl = '/api/shopping?conversation=' + conversationId
      const send = (message, extra) =>
        post('/api/chat', { id: randomUUID(), conversationId, message, ...extra })

      const legacy = await post('/api/shopping', {
        requestId: randomUUID(),
        revision: 0,
        mode: 'chat',
        entry: 'shopping',
        message: 'Tìm set brownie ở Abby',
      })
      assert.equal(legacy.statusCode, 200)
      assert.equal((await send('Chào bạn')).statusCode, 200)
      const first = await send('Tìm nguyên liệu làm flan ở Abby')
      assert.equal(first.statusCode, 200)
      assert.deepEqual(
        first.json().response.actions.find((action) => action.kind === 'open-shopping'),
        { kind: 'open-shopping', conversationId },
      )
      const planner = first
        .json()
        .response.widgets.find((widget) => widget.type === 'shopping.cart_planner')
      assert.equal(planner.data.merchandiseTotalVnd, offer.price)
      assert.equal(planner.data.items[0].lineTotalVnd, offer.price)
      assert.equal(planner.data.items[0].imageUrl, offer.image)
      assert.deepEqual(planner.data.pantryExcluded, ['Trứng'])
      assert.equal(planner.data.ingredients[0].alternatives[0].url, 'https://abby.vn/thay-the')
      assert.equal(
        planner.hitlActions[0].href,
        '/mua-sam?conversation=' + conversationId + '&turn=' + first.json().id,
      )
      assert.equal(inputs.at(-1).context.previewOnly, true)
      const history = (await get(homeUrl)).json().turns
      assert.deepEqual(history.at(-1).response.widgets, first.json().response.widgets)
      assert.deepEqual(
        history.map((turn) => turn.message),
        ['Chào bạn', 'Tìm nguyên liệu làm flan ở Abby'],
      )
      assert.equal((await get(shopUrl)).json().activeRecipeProposalId, proposal.id)
      assert.deepEqual((await get(shopUrl)).json().catalogItems ?? [], [])

      const followUp = {
        id: randomUUID(),
        conversationId,
        message: 'Cái đó còn ở Thủ Đức không?',
        entry: 'shopping',
      }
      assert.equal((await post('/api/chat', followUp)).json().response.answer, 'Đang xem Flan')
      assert.equal((await post('/api/chat', followUp)).statusCode, 200)
      assert.equal(inputs.filter((row) => row.message === followUp.message).length, 1)
      assert.equal(inputs.at(-1).context.previewOnly, false)
      assert.ok(inputs.at(-1).context.recentMessages.every((row) => !row.text.includes('brownie')))
      assert.equal(inputs.at(-1).context.checkpoint.goal, 'flan')
      assert.deepEqual(
        (await get(homeUrl)).json().turns.map((turn) => turn.message),
        ['Chào bạn', 'Tìm nguyên liệu làm flan ở Abby', followUp.message],
      )

      const otherConversation = randomUUID()
      assert.equal(
        (await send('Tìm set brownie ở Abby', { conversationId: otherConversation })).statusCode,
        200,
      )
      const view = (await get(shopUrl)).json()
      assert.equal(view.activeRecipeProposalId, proposal.id)
      const approve = (id) => '/api/shopping/recipe/approve?conversation=' + id
      const approval = { revision: view.revision, proposalId: proposal.id }
      assert.equal((await post(approve(otherConversation), approval)).statusCode, 409)
      assert.equal(
        (await post(approve(conversationId), { ...approval, revision: view.revision - 1 }))
          .statusCode,
        409,
      )
      assert.equal(
        (await app.inject({ url: approve(conversationId), method: 'POST', payload: approval }))
          .statusCode,
        409,
      )
      const applied = await post(approve(conversationId), approval)
      assert.equal(applied.statusCode, 200, applied.body)
      assert.equal(applied.json().catalogItems[0].quantity, 1)
      assert.equal(
        (await post(approve(conversationId), approval)).json().catalogItems[0].quantity,
        1,
      )
      assert.equal((await get(shopUrl)).json().activeRecipeProposalId, null)
      assert.deepEqual((await app.inject(homeUrl)).json().turns, [])
    },
  )
}

test('authenticated Home preserves browser origin evidence across the Shopping handoff', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const auth = createAuth({ enabled: true, origin: 'http://localhost' })
  const token = 'a'.repeat(43)
  const owner = randomUUID()
  const sessionHash = createHash('sha256').update(token).digest()
  let shoppingRuns = 0
  auth.register(app, () => ({
    async query(sql, [hash]) {
      assert.match(sql, /FROM app_sessions/)
      return {
        rows:
          Buffer.isBuffer(hash) && hash.equals(sessionHash)
            ? [
                {
                  id: 'fixture-session',
                  account_id: owner,
                  username: 'fixture',
                  policy_complete: true,
                },
              ]
            : [],
      }
    },
  }))
  registerShopping(app, auth.owner, {}, undefined, {
    chat: {
      async run() {
        shoppingRuns++
        return { reply: 'Đã đọc danh mục Abby.', toolRounds: 1, products: [offer] }
      },
    },
  })
  registerHomeChat(app, auth.owner, null, null, { homeDecision: () => 'shopping' })
  const cookie = 'papa-session=' + token
  const send = (headers, accept) =>
    app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie, ...headers, accept },
      payload: { id: randomUUID(), message: 'Tìm đường ở Abby', conversationId: randomUUID() },
    })
  const browser = await send({ origin: 'http://localhost' }, 'application/json')
  assert.equal(browser.statusCode, 200, browser.body)
  assert.equal(browser.json().response.shopping.products[0].sku, offer.sku)
  const stream = await send({ 'sec-fetch-site': 'same-origin' }, 'application/x-ndjson')
  assert.equal(stream.statusCode, 200, stream.body)
  assert.equal(
    stream.body.trim().split('\n').map(JSON.parse).at(-1).payload.response.shopping.products[0].sku,
    offer.sku,
  )
  const rejected = await send({}, 'application/json')
  assert.equal(rejected.statusCode, 403)
  assert.equal(shoppingRuns, 2)
})
