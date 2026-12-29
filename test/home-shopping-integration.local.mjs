import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MockLanguageModelV3 } from 'ai/test'
import Fastify from 'fastify'
import { createShoppingChat } from '../dist/backend/modules/agent/subagents/shopping/shopping-agent.js'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'

const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const finish = (unified) => ({ type: 'finish', finishReason: { unified }, usage })
const stream = (...parts) => ({
  stream: new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  }),
})
const tool = (toolName, args) =>
  stream(
    { type: 'tool-call', toolName, toolCallId: randomUUID(), input: JSON.stringify(args) },
    finish('tool-calls'),
  )
process.env.PAPA_STOCK_DEMO = '1'
process.env.HOST = '127.0.0.1'
const product = {
  id: 561181,
  sku: 'B12191',
  name: 'Set brownie',
  price: 75000,
  online: true,
  url: 'https://abby.vn/s/test',
  image: 'https://abby.vn/test-brownie.jpg',
}
let currentOffer = product
const app = Fastify()
const guest = createGuests()
let searches = 0
const ownBranches = () => [
  'Thủ Đức',
  'Phan Huy Thực',
  'Nơ Trang Long',
  'Nguyễn Oanh',
  'Văn Quán',
  'Hoàng Quốc Việt',
]
const shopping = createShoppingChat(app, {
  models: {
    shopping: new MockLanguageModelV3({
      doStream: [
        tool('search_products', { query: 'brownie' }),
        tool('present_products', { selections: [{ productIds: [product.id] }] }),
        stream(
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'Có set brownie.' },
          { type: 'text-end', id: 't' },
          finish('stop'),
        ),
        tool('resolve_products', { ordinal: 1 }),
        tool('get_branch_stock', { ids: [product.id], branch: 'Thủ Đức' }),
        tool('present_products', { selections: [{ productIds: [product.id] }] }),
        stream(
          { type: 'text-start', id: 'r' },
          { type: 'text-delta', id: 'r', delta: 'Mình đang xem đúng set brownie.' },
          { type: 'text-end', id: 'r' },
          finish('stop'),
        ),
        tool('resolve_products', { ordinal: 1 }),
        tool('propose_cart_addition', { items: [{ id: product.id, quantity: 2 }] }),
        stream(
          { type: 'text-start', id: 'a' },
          { type: 'text-delta', id: 'a', delta: 'Bạn xác nhận thêm hai gói nhé.' },
          { type: 'text-end', id: 'a' },
          finish('stop'),
        ),
      ],
    }),
  },
  catalog: {
    search: async () => {
      searches++
      return [product]
    },
    offers: async () => [product],
  },
})
const homeModel = new MockLanguageModelV3({
  doGenerate: async ({ prompt }) => {
    const reply = {
      content: [{ type: 'text', text: 'Xin chào.' }],
      finishReason: { unified: 'stop' },
      usage,
    }
    if (prompt.at(-1)?.role === 'tool') return reply
    const { message, topics } = JSON.parse(
      prompt.findLast((item) => item.role === 'user').content[0].text,
    )
    if (message !== 'Cái đầu tiên còn ở Thủ Đức không?') return reply
    assert.deepEqual(topics.at(-1).shopping.products, [
      { position: 1, name: product.name, sku: product.sku },
    ])
    return {
      content: [
        {
          type: 'tool-call',
          toolName: 'delegate_task',
          toolCallId: randomUUID(),
          input: JSON.stringify({ tasks: [{ domain: 'shopping', goal: message }] }),
        },
      ],
      finishReason: { unified: 'tool-calls' },
      usage,
    }
  },
})
registerHomeChat(app, guest, null, null, {
  homeModel,
  homeDecision: ({ message }) => (message === 'Tìm set brownie ở Abby' ? 'shopping' : undefined),
})
registerShopping(app, guest, {}, undefined, {
  chat: shopping,
  readCatalogOffers: async () => [currentOffer],
})

try {
  const payload = { id: randomUUID(), message: 'Tìm set brownie ở Abby' }
  const turn = await app.inject({ method: 'POST', url: '/api/chat', payload })
  assert.equal(turn.statusCode, 200, turn.body)
  assert.equal(turn.json().response.answer, 'Có set brownie.')
  assert.equal(turn.json().response.route, 'shopping')
  assert.deepEqual(turn.json().response.shopping, {
    revision: 1,
    products: [product],
    branches: ownBranches(),
  })
  const headers = { cookie: turn.headers['set-cookie'].split(';')[0] }
  const replay = await app.inject({ method: 'POST', url: '/api/chat', headers, payload })
  assert.deepEqual(replay.json(), turn.json())
  assert.equal(searches, 1)
  const changed = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: { ...payload, message: 'Tìm flan ở Abby' },
  })
  assert.equal(changed.statusCode, 409)
  const ownCart = (await app.inject({ url: '/api/shopping', headers })).json()
  assert.equal(ownCart.history.at(-1).requestId, payload.id)
  assert.equal(ownCart.catalogItems?.length ?? 0, 0)
  assert.deepEqual((await app.inject({ url: '/api/chat', headers })).json().turns, [turn.json()])
  const conversationId = randomUUID()
  assert.deepEqual(
    (await app.inject({ url: '/api/chat?conversationId=' + conversationId, headers })).json().turns,
    [],
  )
  const secondChat = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: { id: payload.id, conversationId, message: 'Xin chào' },
  })
  assert.equal(secondChat.statusCode, 200)
  assert.deepEqual(
    (await app.inject({ url: '/api/chat?conversationId=' + conversationId, headers })).json().turns,
    [secondChat.json()],
  )
  assert.deepEqual((await app.inject({ url: '/api/chat', headers })).json().turns, [turn.json()])
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/shopping/test-stock',
        headers,
        payload: [{ branch: 'Thủ Đức', id: product.id, quantity: 4 }],
      })
    ).statusCode,
    204,
  )
  const followUp = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: { id: randomUUID(), message: 'Cái đầu tiên còn ở Thủ Đức không?' },
  })
  assert.equal(followUp.statusCode, 200)
  assert.equal(followUp.json().response.route, 'shopping')
  const confirmed = followUp.json().response.shopping?.products?.[0]
  assert.equal(confirmed?.sku, product.sku)
  assert.equal(confirmed?.checkedStock?.branch, 'Thủ Đức')
  assert.equal(confirmed?.checkedStock?.quantity, 4)
  assert.equal(searches, 1)
  const add = await app.inject({
    method: 'POST',
    url: '/api/chat',
    headers,
    payload: {
      id: randomUUID(),
      entry: 'shopping',
      message: 'Bỏ giúp mình hai gói của món đầu tiên vào giỏ nhé',
    },
  })
  assert.equal(add.statusCode, 200, add.body)
  const draft = add.json().response.shopping.cartAddition
  assert.deepEqual(draft.items, [
    { id: product.id, name: product.name, sku: product.sku, price: product.price, quantity: 2 },
  ])
  const defaultConversation = '00000000-0000-0000-0000-000000000000'
  const shoppingView = () =>
    app
      .inject({ url: '/api/shopping?conversation=' + defaultConversation, headers })
      .then((response) => response.json())
  const proposed = await shoppingView()
  assert.equal(proposed.activeCartAdditionId, draft.id)
  assert.equal(proposed.catalogItems?.length ?? 0, 0)
  const approve = (
    id = defaultConversation,
    requestHeaders = headers,
    revision = proposed.revision,
  ) =>
    app.inject({
      method: 'POST',
      url: '/api/shopping/catalog/approve?conversation=' + id,
      headers: requestHeaders,
      payload: { revision, proposalId: draft.id },
    })
  assert.equal((await approve(conversationId)).statusCode, 409)
  assert.equal((await approve(defaultConversation, {})).statusCode, 409)
  assert.equal((await approve(defaultConversation, headers, proposed.revision - 1)).statusCode, 409)
  currentOffer = { ...product, price: product.price + 1000 }
  assert.equal((await approve()).statusCode, 409)
  assert.equal((await shoppingView()).catalogItems?.length ?? 0, 0)
  currentOffer = product
  const approved = await approve()
  assert.equal(approved.statusCode, 200, approved.body)
  assert.equal(approved.json().catalogItems[0].quantity, 2)
  assert.equal((await approve()).json().catalogItems[0].quantity, 2)
  assert.equal((await shoppingView()).activeCartAdditionId, null)
  const edit = (quantity, revision, requestHeaders = headers) =>
    app.inject({
      method: 'POST',
      url: '/api/shopping/cart/item',
      headers: requestHeaders,
      payload: { revision, section: 'catalog', id: product.id, quantity },
    })
  const current = await shoppingView()
  assert.equal((await edit(1, current.revision, {})).statusCode, 409)
  const reduced = await edit(1, current.revision)
  assert.equal(reduced.statusCode, 200, reduced.body)
  assert.equal(reduced.json().catalogItems[0].quantity, 1)
  const check = await app.inject({
    method: 'POST',
    url: '/api/shopping/spend-check',
    headers,
    payload: { revision: reduced.json().revision },
  })
  assert.equal(check.json().merchandiseVnd, product.price)
  assert.equal((await edit(0, current.revision)).statusCode, 409)
  const removed = await edit(0, reduced.json().revision)
  assert.equal(removed.statusCode, 200, removed.body)
  assert.deepEqual(removed.json().catalogItems, [])
  assert.deepEqual((await app.inject('/api/chat')).json().turns, [])
  assert.deepEqual((await app.inject('/api/shopping')).json().history, [])
} finally {
  await app.close()
}

const draftApp = Fastify()
const draftGuest = createGuests()
const ingredients = {
  name: 'Bánh flan',
  yield: '12 phần',
  verified: false,
  estimated: true,
  rows: [{ id: 'egg', name: 'Trứng', raw: '4 quả trứng', status: 'pending', products: [] }],
  steps: ['Hấp cách thủy.'],
}
registerHomeChat(draftApp, draftGuest, null, null, { homeDecision: () => 'shopping' })
registerShopping(draftApp, draftGuest, {}, undefined, {
  chat: {
    run: async () => ({
      reply: '### **Bánh flan**\n\n* Trứng',
      ingredients,
      artifactsChanged: true,
    }),
  },
})
try {
  const response = await draftApp.inject({
    method: 'POST',
    url: '/api/chat',
    payload: { id: randomUUID(), message: 'Tôi muốn làm bánh flan tại nhà' },
  })
  assert.equal(response.statusCode, 200, response.body)
  assert.deepEqual(response.json().response.shopping.ingredients, ingredients)
  assert.equal(response.json().response.shopping.recipe, undefined)
  const cookie = response.headers['set-cookie'].split(';')[0]
  const reloaded = await draftApp.inject({ url: '/api/chat', headers: { cookie } })
  assert.deepEqual(reloaded.json().turns[0].response.shopping.ingredients, ingredients)
} finally {
  await draftApp.close()
}

const approvalApp = Fastify()
const approvalGuest = createGuests()
const offer = { ...product, name: 'Đường 500g' }
const proposal = {
  id: randomUUID(),
  name: 'Brownie',
  scale: 2,
  verified: false,
  estimated: true,
  subtotal: offer.price,
  rows: [
    { name: 'Đường', product: offer, status: 'ready', unit: 'g', packageAmount: 500, quantity: 1 },
  ],
}
registerHomeChat(approvalApp, approvalGuest, null, null, { homeDecision: () => 'shopping' })
registerShopping(approvalApp, approvalGuest, {}, undefined, {
  chat: {
    run: async () => ({ reply: 'Đây là phương án brownie.', proposal, artifactsChanged: true }),
  },
  readRecipeOffers: async () => [offer],
})
try {
  const home = await approvalApp.inject({
    method: 'POST',
    url: '/api/chat',
    payload: { id: randomUUID(), message: 'Làm hai mẻ brownie ở Abby' },
  })
  assert.equal(home.statusCode, 200, home.body)
  const { revision, recipe } = home.json().response.shopping
  assert.equal(recipe.id, proposal.id)
  assert.equal(recipe.subtotal, offer.price)
  assert.equal(recipe.rows[0].packageAmount, 500)
  const headers = { cookie: home.headers['set-cookie'].split(';')[0] }
  const approve = (payload, session = headers) =>
    approvalApp.inject({
      method: 'POST',
      url: '/api/shopping/recipe/approve?conversation=00000000-0000-0000-0000-000000000000',
      headers: session,
      payload: { revision, proposalId: recipe.id, ...payload },
    })
  assert.equal((await approve({ acceptEstimated: true }, {})).statusCode, 409)
  assert.equal((await approve({ revision: revision - 1, acceptEstimated: true })).statusCode, 409)
  assert.equal((await approve({})).statusCode, 409)
  const applied = await approve({ acceptEstimated: true })
  assert.equal(applied.statusCode, 200, applied.body)
  assert.equal(applied.json().catalogItems[0].quantity, 1)
  const replay = await approve({ acceptEstimated: true })
  assert.equal(replay.json().catalogItems[0].quantity, 1)
} finally {
  await approvalApp.close()
}
