import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { createShoppingChat } from '../src/backend/modules/agent/subagents/shopping/shopping-agent.ts'
const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const finish = (reason) => ({ type: 'finish', finishReason: { unified: reason }, usage })
const stream = (parts) => ({
  stream: new ReadableStream({
    start(c) {
      parts.forEach((p) => c.enqueue(p))
      c.close()
    },
  }),
})
const call = (toolName, args) =>
  stream([
    { type: 'tool-call', toolName, toolCallId: crypto.randomUUID(), input: JSON.stringify(args) },
    finish('tool-calls'),
  ])
const text = () =>
  stream([
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: 'Đây là phương án flan ước tính, giỏ thật chưa đổi.' },
    { type: 'text-end', id: 't' },
    finish('stop'),
  ])
const sugar = {
  id: 88,
  sku: 'S',
  name: 'Đường 500g',
  price: 20000,
  online: true,
  url: 'https://abby.vn/s/sugar',
}
const old = {
  id: 'tiramisu',
  name: 'Tiramisu',
  yield: '6 phần',
  url: '',
  verified: false,
  ingredients: [{ id: '0', name: 'Mascarpone', query: 'mascarpone', raw: '250g mascarpone' }],
}
const app = Fastify()
let recipeCalls = 0
let catalogCalls = 0
try {
  const runtime = createShoppingChat(app, {
    models: {
      shopping: new MockLanguageModelV3({
        doStream: [
          call('research_recipe', { task: 'Đổi sang flan, tạm 6 hũ' }),
          call('search_products', { query: 'đường' }),
          call('search_products', { query: 'đường', ingredientId: '0' }),
          call('present_products', { selections: [{ ingredientId: '0', productIds: [88] }] }),
          call('present_products', { selections: [{ ingredientId: '1', productIds: [] }] }),
          call('prepare_cart', { scale: 1, pantry: ['Trứng'] }),
          text(),
          call('prepare_cart', { scale: 2, pantry: ['Trứng'] }),
          text(),
        ],
      }),
      recipe: new MockLanguageModelV3({
        doGenerate: async () => {
          recipeCalls++
          return {
            content: [
              {
                type: 'tool-call',
                toolName: 'publish_recipe',
                toolCallId: 'publish',
                input: JSON.stringify({
                  sourceIndex: -1,
                  name: 'Flan',
                  yield: '6 hũ',
                  steps: ['Chuẩn bị và hấp flan'],
                  ingredients: [
                    { name: 'Đường', query: 'đường', raw: '100g đường' },
                    { name: 'Trứng', query: 'trứng', raw: '2 quả trứng' },
                  ],
                }),
              },
            ],
            finishReason: { unified: 'tool-calls' },
            usage,
          }
        },
      }),
    },
    catalog: {
      search: async (query) => {
        catalogCalls++
        return query === 'đường' ? [sugar] : []
      },
      offers: async () => [sugar],
    },
  })
  const first = await runtime.run('Đổi sang flan đi', { currentRecipe: old }, () => {})
  assert.equal(first.recipe.name, 'Flan')
  assert.equal(first.proposal.rows[0].quantity, 1)
  assert.equal(first.proposal.rows[1].status, 'pantry')
  assert.equal(
    first.products.some((p) => /mascarpone/i.test(p.name)),
    false,
  )
  assert.equal(first.ingredients.rows[1].status, 'pantry')
  assert.deepEqual(first.ingredients.rows[1].products, [])
  const next = await runtime.run(
    'Làm hai mẻ, vẫn có trứng nhé',
    {
      currentRecipe: first.recipe,
      currentProposal: first.proposal,
      checkpoint: first.checkpoint,
    },
    () => {},
  )
  assert.equal(next.recipe.id, first.recipe.id)
  assert.equal(next.proposal.scale, 2)
  assert.equal(next.proposal.rows[0].amount, 200)
  assert.equal(next.proposal.rows[1].status, 'pantry')
  assert.equal(
    recipeCalls,
    1,
    'Only recipe research requires a child model; scaling does not research again',
  )
  assert.equal(
    catalogCalls,
    2,
    'Recipe lookup reads each ingredient once; subsequent explicit searches reuse the same evidence',
  )
  console.log(
    'PASS direct recipe handoff → ingredient search/select → proposal; tiramisu→flan, two batches/pantry; one recipe model call',
  )
} finally {
  await app.close()
}
