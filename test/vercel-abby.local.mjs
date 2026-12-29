import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { loadAgentContext } from '../dist/backend/modules/agent/context/home-context.mjs'
import { createShoppingChat } from '../dist/backend/modules/agent/subagents/shopping/shopping-agent.js'
import { modelFromEnvironment } from '../dist/backend/modules/agent/vercel.mjs'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'

const product = {
  id: 561181,
  sku: 'B12191',
  name: 'Set brownie mini',
  price: 75000,
  online: true,
  url: 'https://abby.vn/s/test',
}
const usage = { inputTokens: { total: 20 }, outputTokens: { total: 10 } }
const stream = (unified, ...parts) => ({
  stream: new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.enqueue({ type: 'finish', finishReason: { unified }, usage })
      controller.close()
    },
  }),
})
const tool = (toolName, input) =>
  stream('tool-calls', {
    type: 'tool-call',
    toolName,
    toolCallId: randomUUID(),
    input: JSON.stringify(input),
  })
const answer = (text) =>
  stream(
    'stop',
    { type: 'text-start', id: 'answer' },
    { type: 'text-delta', id: 'answer', delta: text },
    { type: 'text-end', id: 'answer' },
  )

const app = Fastify()
process.env.PAPA_STOCK_DEMO = '1'
process.env.HOST = '127.0.0.1'
let sourceReads = 0
let sourceOffline = false
const model = new MockLanguageModelV3({
  doStream: [
    tool('search_products', { query: 'brownie' }),
    tool('get_product_details', { ids: [product.id] }),
    tool('present_products', { selections: [{ productIds: [product.id] }] }),
    answer('Có set brownie mini.'),
    tool('get_branch_stock', { ids: [product.id], branch: 'Thủ Đức' }),
    answer('Chi nhánh còn hàng.'),
    tool('get_branch_stock', { ids: [product.id], branch: 'Thủ Đức' }),
    answer('Chưa có sản phẩm trong hội thoại này.'),
    tool('get_branch_stock', { ids: [product.id], branch: 'Thủ Đức' }),
    answer('Chưa xác minh được tồn kho.'),
  ],
})
const chat = createShoppingChat(app, {
  models: { shopping: model },
  catalog: {
    search: async () => [product],
    offers: async (ids, options) => {
      sourceReads++
      assert.deepEqual(ids, [product.id])
      assert.equal(options?.fresh ?? true, true)
      if (sourceOffline) throw new Error('Fixture Abby unavailable')
      return [product]
    },
  },
})
registerShopping(app, createGuests(), undefined, undefined, { chat })

async function session() {
  const response = await app.inject('/api/shopping')
  assert.equal(response.statusCode, 200)
  return { cookie: response.headers['set-cookie'].split(';')[0] }
}

async function send(headers, revision, message) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/shopping',
    headers,
    payload: { message, revision, requestId: randomUUID(), mode: 'chat' },
  })
  assert.equal(response.statusCode, 200, response.body)
  return response.json()
}

function toolEvidence(index) {
  return JSON.stringify(model.doStreamCalls[index].prompt.filter((row) => row.role === 'tool'))
}

try {
  const own = await session()
  const other = await session()
  const found = await send(own, 0, 'Tìm set brownie mini Abby, nhà có trứng.')
  assert.equal(found.mode, 'model')
  assert.equal(found.history.at(-1).results[0].sku, product.sku)
  assert.match(toolEvidence(2), /75000/)
  assert.equal(sourceReads, 1)
  const stockUrl =
    '/api/shopping/artifacts/stock?sku=B12191&branch=' + encodeURIComponent('Thủ Đức')
  assert.equal((await app.inject({ url: stockUrl, headers: other })).statusCode, 404)
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/shopping/test-stock',
        headers: own,
        payload: [{ id: product.id, branch: 'Thủ Đức', quantity: 3 }],
      })
    ).statusCode,
    204,
  )
  const checked = await send(own, found.revision, 'Cái đầu tiên còn ở Thủ Đức không?')
  assert.equal(checked.history.at(-1).results[0].checkedStock.quantity, 3)
  assert.match(JSON.stringify(model.doStreamCalls[4].prompt), /nhà có trứng/)
  assert.equal(sourceReads, 2)
  await send(other, 0, 'Món trước đó còn ở Thủ Đức không?')
  assert.match(toolEvidence(7), /unknown_product_id/)
  assert.equal(sourceReads, 2)
  sourceOffline = true
  const unavailable = await send(own, checked.revision, 'Kiểm lại tồn ở Thủ Đức.')
  assert.equal(unavailable.history.at(-1).results[0].checkedStock.outcome, 'unknown')
  assert.match(toolEvidence(9), /source_unavailable/)
  assert.equal(sourceReads, 3)
  assert.equal(
    modelFromEnvironment({ PAPA_AI_MODEL: 'openai/test', AI_GATEWAY_API_KEY: 'test' }).modelId,
    'openai/test',
  )
  assert.equal(
    modelFromEnvironment({
      PAPA_AI_PROVIDER: 'openai',
      PAPA_AI_MODEL: 'test',
      OPENAI_API_KEY: 'test',
    }).modelId,
    'test',
  )
  assert.equal(
    modelFromEnvironment({
      PAPA_AI_PROVIDER: 'google',
      PAPA_AI_MODEL: 'gemini-test',
      GOOGLE_GENERATIVE_AI_API_KEY: 'test',
    }).modelId,
    'gemini-test',
  )
  assert.throws(
    () =>
      modelFromEnvironment({
        PAPA_AI_PROVIDER: 'google',
        PAPA_AI_MODEL: 'gemini-test',
        AI_GATEWAY_API_KEY: 'test',
      }),
    /GOOGLE_GENERATIVE_AI_API_KEY is required/,
  )
  const calendar = { sessionId: 'alice', caseKind: 'calendar', caseId: 'appointment' }
  const messages = Array.from({ length: 20 }, (_, index) => ({ role: 'user', text: String(index) }))
  const readers = {
    calendar: (sessionId, caseId) =>
      sessionId === 'alice' && caseId === 'appointment'
        ? { caseVersion: 2, facts: {}, recentMessages: messages, missingFacts: ['location'] }
        : null,
  }
  const context = await loadAgentContext(calendar, readers)
  assert.equal(context.caseVersion, 2)
  assert.deepEqual(context.recentMessages, messages.slice(-14))
  assert.deepEqual(context.missingFacts, ['location'])
  assert.equal(await loadAgentContext({ ...calendar, sessionId: 'bob' }, readers), null)
  assert.equal(await loadAgentContext({ ...calendar, caseId: 'another' }, readers), null)
  assert.equal(await loadAgentContext({ ...calendar, caseKind: 'unknown' }, readers), null)
  console.log(
    'PASS TH09–TH10 · Shopping runtime · scoped context · two sessions · Abby MCP with fixture data',
  )
} finally {
  await app.close()
}
