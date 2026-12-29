import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import Fastify from 'fastify'
import { registerShopping } from '../dist/backend/modules/shopping/routes.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'

const app = Fastify()
let runs = 0
let observedAbort = false
registerShopping(app, createGuests(), {}, undefined, {
  chat: {
    async run(_message, _context, emit, _stock, signal) {
      runs++
      emit({ type: 'ingredients', progress: { name: 'Brownie', rows: [] } })
      emit({ type: 'products', products: [{ id: 1, sku: 'B12191', name: 'Set brownie' }] })
      try {
        await delay(3000, undefined, { signal })
      } catch (error) {
        if (!signal.aborted) throw error
        observedAbort = true
      }
      return {
        reply: 'Đã tra một phần.',
        products: [{ id: 1, sku: 'B12191', name: 'Set brownie' }],
        checkpoint: { goalMessage: 'Brownie' },
        agentTurn: [{ role: 'tool', content: [] }],
      }
    },
  },
})
const controller = new AbortController()
try {
  const initial = await app.inject('/api/shopping')
  const cookie = initial.headers['set-cookie'].split(';')[0]
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const payload = {
    message: 'Làm brownie',
    mode: 'chat',
    entry: 'shopping',
    revision: 0,
    requestId: randomUUID(),
  }
  const response = await fetch(base + '/api/shopping', {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: { cookie, Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
  })
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let early = ''
  while (!early.includes('"type":"products"')) {
    const part = await reader.read()
    assert.equal(part.done, false)
    early += part.value
  }
  assert.match(early, /"type":"ingredients"/)
  assert.doesNotMatch(early, /"type":"result"/)
  controller.abort()
  let saved
  for (let i = 0; i < 30 && !saved; i++) {
    const view = (await app.inject({ url: '/api/shopping', headers: { cookie } })).json()
    if (view.revision === 1) saved = view
    else await delay(25)
  }
  assert.ok(observedAbort)
  assert.equal(saved?.history.at(-1).requestId, payload.requestId)
  const replay = await app.inject({
    method: 'POST',
    url: '/api/shopping',
    headers: { cookie },
    payload,
  })
  assert.equal(replay.statusCode, 200)
  assert.equal(replay.json().revision, 1)
  assert.equal(runs, 1)
} finally {
  controller.abort()
  await app.close()
}
