import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { APICallError } from 'ai'
import { createGuests } from '../dist/backend/platform/guest.mjs'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { openShoppingTurn } from '../src/backend/modules/agent/subagents/shopping/context/shopping-turn.ts'
import { createDirectShoppingTools } from '../src/backend/modules/agent/subagents/shopping/tools/shopping-tools.ts'
import { createShoppingChat } from '../src/backend/modules/agent/subagents/shopping/shopping-agent.ts'
import { searchProducts } from '../src/backend/modules/shopping/abby.mjs'
import {
  applyRecipeProposal,
  createRecipeProposal,
  matchesRecipeIngredient,
} from '../src/backend/modules/shopping/recipe-plan.mjs'

const recipe = {
  id: 'fixture',
  name: 'Brownie',
  yield: '6 phần',
  verified: true,
  ingredients: [
    { id: 'sugar', name: 'Đường', query: 'đường', raw: '70 g đường' },
    { id: 'salt', name: 'Muối', query: 'muối', raw: '2 g muối' },
    { id: 'vanilla', name: 'Vani', query: 'vani', raw: '5 ml vani' },
    { id: 'egg', name: 'Trứng', query: 'trứng gà', raw: '2 quả trứng' },
  ],
}
const offer = (id, name, pack = null) => ({
  id,
  sku: `B${1000 + id}`,
  name,
  pack,
  price: 10000,
  online: true,
})

test('recipe keeps each ingredient while reusing a SKU and excluding duplicate or incompatible alternatives', async () => {
  const sugar = offer(1, 'Đường cát 100g')
  const alternative = { ...offer(2, 'Đường mía 200g'), price: 15_000 }
  const catalog = [sugar, { ...sugar, id: 99 }, alternative, offer(3, 'Đào ngâm nước đường 400g')]
  const ingredients = [
    { ...recipe.ingredients[0], raw: '70 g đường' },
    { ...recipe.ingredients[0], id: 'sugar-top', raw: '30 g đường' },
    recipe.ingredients[3],
  ]
  const proposal = await createRecipeProposal(
    { ...recipe, ingredients },
    {
      pantry: ['trứng gà'],
      servings: null,
      scale: 1,
      selectionByIngredient: new Map(ingredients.map((row) => [row.id, [sugar]])),
      alternativesByIngredient: new Map(ingredients.map((row) => [row.id, catalog])),
    },
  )
  assert.deepEqual(
    proposal.rows.map((row) => [row.status, row.product?.sku, row.quantity]),
    [
      ['ready', sugar.sku, 1],
      ['ready', sugar.sku, 0],
      ['pantry', undefined, undefined],
    ],
  )
  assert.deepEqual(
    proposal.rows[0].otherProducts.map((row) => row.sku),
    [alternative.sku],
  )
  assert.equal(proposal.subtotal, 10_000)
  const approved = await applyRecipeProposal(proposal, [], async (ids) => {
    assert.deepEqual(ids, [sugar.id])
    return [sugar]
  })
  assert.deepEqual(
    approved.items.map((item) => [item.sku, item.quantity]),
    [[sugar.sku, 1]],
  )
})

test('direct results stream and ordinal resolution follow the same five unique SKUs', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const products = Array.from({ length: 7 }, (_, index) =>
    offer(index + 1, 'Đường cát ' + (100 + index) + 'g'),
  )
  const duplicate = { ...products[6], id: 99 }
  const events = []
  const { state } = openShoppingTurn(
    app,
    'Tìm đường cát',
    {},
    (event) => events.push(event),
    undefined,
    undefined,
    {
      catalog: {
        search: async (query) =>
          query === 'đường cát' ? products.slice(0, 5) : [duplicate, ...products.slice(5)],
      },
    },
  )
  const { tools } = createDirectShoppingTools(state, {})
  await tools.search_products.execute({ query: 'đường cát' })
  await tools.search_products.execute({ query: 'đường mía' })
  const result = await tools.present_products.execute({
    selections: [{ productIds: [7, 99, 6, 5, 4] }, { productIds: [3, 2, 1] }],
  })
  const expected = [7, 6, 5, 4, 3]
  assert.deepEqual(
    result.products.map((product) => product.id),
    expected,
  )
  assert.deepEqual(
    events.findLast((event) => event.type === 'products').products.map((product) => product.id),
    expected,
  )
  assert.equal((await tools.resolve_products.execute({ ordinal: 1 })).products[0].id, 7)
  assert.equal((await tools.resolve_products.execute({ ordinal: 6 })).status, 'not_found')
})

test('Abby resolves bơ lạt to its catalog label bơ nhạt', async (t) => {
  const terms = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const term = url.searchParams.get('search')
    terms.push(term)
    return Response.json(
      term === 'bơ nhạt'
        ? [
            {
              id: 8551,
              sku: 'B8551',
              name: 'Bơ nhạt Adeka 100g – B8551',
              permalink: 'https://abby.vn/s/fixture-bo-nhat',
              is_in_stock: true,
              prices: { price: '10000', currency_code: 'VND', currency_minor_unit: 0 },
            },
          ]
        : [],
    )
  })
  const ingredient = { name: 'Bơ lạt', query: 'bơ lạt', raw: '100 g bơ lạt' }
  const results = await searchProducts(ingredient.query)
  assert.deepEqual(
    results
      .filter((product) => matchesRecipeIngredient(product, ingredient))
      .map((product) => product.sku),
    ['B8551'],
  )
  assert.deepEqual(terms, ['bơ lạt', 'bơ nhạt'])
  assert.equal(matchesRecipeIngredient(offer(99, 'Bơ mặn 100g'), ingredient), false)
})

test('Home returns a retryable failure when the delegated recipe model is overloaded', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const guest = createGuests()
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }
  const modelStream = (unified, ...parts) => ({
    stream: new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part)
        controller.enqueue({ type: 'finish', finishReason: { unified }, usage })
        controller.close()
      },
    }),
  })
  let shoppingCalls = 0
  const chat = createShoppingChat(app, {
    models: {
      shopping: new MockLanguageModelV3({
        doStream: async () =>
          ++shoppingCalls === 1
            ? modelStream('tool-calls', {
                type: 'tool-call',
                toolName: 'research_recipe',
                toolCallId: 'recipe',
                input: JSON.stringify({ task: 'Hai mẻ brownie', scale: 2, pantry: ['trứng'] }),
              })
            : modelStream(
                'stop',
                { type: 'text-start', id: 'reply' },
                { type: 'text-delta', id: 'reply', delta: 'Mình sẽ tìm lại công thức.' },
                { type: 'text-end', id: 'reply' },
              ),
      }),
      recipe: new MockLanguageModelV3({
        doGenerate: async () => {
          throw new APICallError({
            message: 'Provider unavailable',
            statusCode: 503,
            responseHeaders: { 'retry-after': '12' },
            url: 'https://provider.example.test',
            requestBodyValues: {},
          })
        },
      }),
    },
  })
  registerShopping(app, guest, null, undefined, { chat })
  registerHomeChat(app, guest, null, null, { homeDecision: () => 'shopping' })
  const response = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: { id: crypto.randomUUID(), message: 'Làm hai mẻ brownie, nhà có trứng' },
  })
  assert.equal(response.statusCode, 429, response.body)
  assert.equal(response.json().code, 'model-busy')
  assert.equal(response.headers['retry-after'], '12')
  assert.equal(shoppingCalls, 1)
  const cookie = response.headers['set-cookie'].split(';')[0]
  const history = await app.inject({ url: '/api/chat', headers: { cookie } })
  assert.deepEqual(history.json().turns, [])
})
const catalog = {
  đường: [offer(1, 'Đào ngâm nước đường 400g'), offer(2, 'Đường cát 500g')],
  muối: [offer(3, 'Bột làm gà rang muối 100g'), offer(4, 'Muối biển 200g')],
  vani: [offer(5, 'Bánh Oreo vị vani 50ml'), offer(6, 'Tinh chất vani 50ml')],
  'trứng gà': [offer(7, 'Trứng gà hộp 10 quả', 10)],
}

test('recipe search rejects misleading catalog titles and pantry changes remove earlier picks', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const events = []
  const { state } = openShoppingTurn(
    app,
    'Nhà có trứng rồi',
    { currentRecipe: recipe },
    (e) => events.push(e),
    undefined,
    undefined,
    { catalog: { search: async (query) => catalog[query], offers: async () => [] } },
  )
  const { tools } = createDirectShoppingTools(state, {})
  for (const [index, row] of recipe.ingredients.entries()) {
    const result = await tools.search_products.execute({ query: row.query, ingredientId: row.id })
    assert.deepEqual(
      result.products.map((item) => item.id),
      [[2], [4], [6], [7]][index],
    )
  }
  const proposal = await tools.prepare_cart.execute({ scale: 2, pantry: ['trứng'] })
  assert.equal(proposal.rows[3].status, 'pantry')
  assert.equal(
    events.findLast((event) => event.type === 'ingredients').progress.rows[3].products.length,
    0,
  )
  assert.equal(
    events.filter((event) => event.type === 'products').flatMap((event) => event.products).length,
    0,
  )
})

test('ShoppingAgent prepares the first estimate in one tool round and reuses pantry and catalog on follow-ups', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }
  const stream = (unified, ...parts) => ({
    stream: new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part)
        controller.enqueue({ type: 'finish', finishReason: { unified }, usage })
        controller.close()
      },
    }),
  })
  const part = (toolName, input) => ({
    type: 'tool-call',
    toolName,
    toolCallId: crypto.randomUUID(),
    input: JSON.stringify(input),
  })
  const reply = () =>
    stream(
      'stop',
      { type: 'text-start', id: 'text' },
      { type: 'text-delta', id: 'text', delta: 'Mình đã kiểm phần bạn cần.' },
      { type: 'text-end', id: 'text' },
    )
  let recipeCalls = 0
  let shoppingCalls = 0
  const searches = []
  const steps = [
    () =>
      stream(
        'tool-calls',
        part('research_recipe', {
          task: 'Hai mẻ brownie, có sẵn trứng',
          scale: 2,
          pantry: ['trứng'],
        }),
      ),
    reply,
    () => stream('tool-calls', part('prepare_cart', { scale: 3 })),
    reply,
    () => stream('tool-calls', part('get_cart', { includeSpend: true })),
    reply,
  ]
  const runtime = createShoppingChat(app, {
    models: {
      shopping: new MockLanguageModelV3({ doStream: async () => steps[shoppingCalls++]() }),
      recipe: new MockLanguageModelV3({
        doGenerate: async ({ prompt }) => {
          recipeCalls++
          assert.match(prompt[0].content, /một mẻ cơ sở/)
          return {
            content: [
              part('publish_recipe', {
                sourceIndex: -1,
                name: recipe.name,
                yield: recipe.yield,
                steps: ['Trộn và nướng.'],
                pantryIndices: [3],
                ingredients: recipe.ingredients.map(({ id: _id, ...row }, index) =>
                  index === 3 ? { ...row, name: 'Trứng gà' } : row,
                ),
              }),
            ],
            finishReason: { unified: 'tool-calls' },
            usage,
          }
        },
      }),
    },
    catalog: {
      search: async (query) => {
        searches.push(query)
        return catalog[query]
      },
      offers: async () => [],
    },
  })
  const first = await runtime.run(
    'Mua nguyên liệu làm hai mẻ brownie, nhà có trứng rồi',
    {},
    () => {},
  )
  assert.equal(first.toolRounds, 1)
  assert.equal(first.proposal.rows[0].amount, 140)
  assert.equal(first.proposal.rows[3].status, 'pantry')
  assert.deepEqual(new Set(searches), new Set(['đường', 'muối', 'vani']))
  assert.equal(searches.length, 3)
  assert.deepEqual(first.products, [])

  const scaled = await runtime.run(
    'Tăng lên ba lượt nướng nhé',
    { currentRecipe: first.recipe, checkpoint: first.checkpoint },
    () => {},
  )
  assert.equal(scaled.proposal.rows[0].amount, 210)
  assert.equal(scaled.proposal.rows[3].status, 'pantry')
  assert.equal(scaled.toolRounds, 1)
  const checked = await runtime.run(
    'Ví có đủ cho giỏ hiện tại không?',
    {
      currentRecipe: scaled.recipe,
      currentProposal: scaled.proposal,
      checkpoint: scaled.checkpoint,
      readCartSpend: async () => null,
    },
    () => {},
  )
  assert.equal(checked.toolRounds, 1)
  assert.equal(checked.ingredients, null)
  assert.deepEqual(checked.products, [])
  assert.equal(recipeCalls, 1)
  assert.equal(shoppingCalls, 6)
  assert.equal(searches.length, 3)
})
