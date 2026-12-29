import { delegateModel } from './helpers/delegate-model.mjs'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateStreamingMiddleware, wrapLanguageModel } from 'ai'
import { registerHomeChat } from '../dist/backend/modules/agent/home-chat.mjs'
import { createGuests } from '../dist/backend/platform/guest.mjs'
const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const uuid = 'b667257f-e751-472b-b9bb-47f278fb19e7'
const record = {
  id: uuid,
  revision: 42,
  kind: 'group',
  status: 'pending',
  advance: { label: 'Ứng bữa ăn', amountVnd: 450000, occurredAt: '2026-11-25T08:00:00+07:00' },
  expectedVnd: null,
  receivedVnd: 300000,
  remainingVnd: null,
  participants: [],
  matched: [],
  needsReview: [],
  pending: [],
  documents: [],
}
async function run(stale = false) {
  const app = Fastify()
  let reads = 0
  const readers = {
    wallet: async () => ({
      revision: stale && ++reads > 1 ? 2 : 1,
      balanceVnd: 500000,
      pendingIncomingVnd: 0,
      transactions: [],
      bills: [],
    }),
    cases: async () => [record],
    case: async (id) => (id === uuid ? record : null),
  }
  const model = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) =>
      prompt.some((entry) => entry.role === 'tool')
        ? {
            content: [
              { type: 'text', text: 'Mình đã đối soát khoản ứng và chuẩn bị thẻ để bạn xem.' },
            ],
            finishReason: { unified: 'stop' },
            usage,
          }
        : {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'cases',
                toolName: 'list_finance_cases',
                input: '{}',
              },
            ],
            finishReason: { unified: 'tool-calls' },
            usage,
          },
  })
  registerHomeChat(app, createGuests(), null, null, {
    homeModel: wrapLanguageModel({
      model: delegateModel(),
      middleware: simulateStreamingMiddleware(),
    }),
    financeModel: model,
    financeReaders: () => readers,
  })
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { accept: 'application/x-ndjson' },
      payload: { id: uuid, message: 'Xem khoản ứng và ví thử' },
    })
    assert.equal(response.statusCode, 200, response.body)
    if (stale) {
      const frames = response.headers['content-type']?.includes('ndjson')
        ? response.body.trim().split('\n').map(JSON.parse)
        : []
      assert.equal(
        frames.filter((frame) => frame.type === 'widget').length,
        0,
        'stale source must not stream any card',
      )
      return
    }
    const frames = response.body.trim().split('\n').map(JSON.parse)
    assert.ok(
      frames.some(
        (frame) => frame.type === 'widget' && frame.widget.type === 'finance.repayment_card',
      ),
    )
    const final = frames.at(-1)
    assert.equal(final.type, 'result')
    assert.equal(final.payload.response.widgets.length, 2)
    const cookie = response.headers['set-cookie'].split(';')[0]
    const history = await app.inject({ url: '/api/chat', headers: { cookie } })
    assert.equal(
      history.json().turns[0].response.widgets.length,
      2,
      'widgets must survive history/replay',
    )
    const replay = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { cookie },
      payload: { id: uuid, message: 'Xem khoản ứng và ví thử' },
    })
    assert.equal(replay.json().response.widgets.length, 2)
    console.log(
      'PASS validated Finance widget frames before final result, source basis, persisted/replayed cards',
    )
  } finally {
    await app.close()
  }
}
await run()
await run(true)
console.log('PASS changed wallet blocks early widget frames')
