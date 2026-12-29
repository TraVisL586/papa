import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { MockLanguageModelV3 } from 'ai/test'
import { registerRepaymentAgent } from '../src/backend/modules/agent/subagents/finance/repayment.mjs'
import { repaymentAgentContext } from '../dist/backend/modules/repayments/routes.mjs'
import { reconcileRepayment } from '../src/backend/modules/repayments/reconcile.mjs'
import { createGuests } from '../src/backend/platform/guest.mjs'

process.env.PAPA_AI = '1'
const app = Fastify()
const guest = createGuests()
const sessions = new Map()
const id = 'b667257f-e751-472b-b9bb-47f278fb19e7'
const memoId = '81f7d1ef-2c65-40ec-9339-c84909bc079c'
const selectedId = 'fixture:example:no-reference'
let version = 1
let failSourceRead = false
let advanceDuringAnswer = false
let expectSelected = false
const usage = { inputTokens: { total: 20 }, outputTokens: { total: 10 } }
const answer =
  'Khoản 200.000 ₫ đã ghi sổ nhưng thiếu tham chiếu để ghép. Hồ sơ mô phỏng vẫn ghi nhận đã thu 200.000 ₫.'
const occurredAt = '2026-11-25T08:00:00Z'
const advance = { occurredAt, amountVnd: 600_000, reference: 'NHOM-1' }
const evidence = {
  advance,
  expectedVnd: 400_000,
  participants: [
    { id: 'minh', expectedVnd: 200_000 },
    { id: 'an', expectedVnd: 200_000 },
  ],
}
const transfer = { occurredAt, amountVnd: 200_000, status: 'posted' }
const transfers = [
  { ...transfer, id: 'fixture:example:matched', reference: 'NHOM-1', senderId: 'minh' },
  ...Array.from({ length: 12 }, (_, i) => ({ ...transfer, id: `fixture:example:extra-${i}` })),
  { ...transfer, id: selectedId },
]
const memoEvidence = { kind: 'memo', advance, expectedVnd: 400_000, participants: [] }
const memoTransfers = [
  { ...transfer, id: 'memo:matched', reference: advance.reference },
  ...Array.from({ length: 13 }, (_, i) => ({ ...transfer, id: `memo:unassigned-${i}` })),
]

const model = new MockLanguageModelV3({
  doGenerate: async ({ prompt, tools }) => {
    assert.ok(!tools?.length, 'Owned context is supplied directly; no redundant MCP/model round')
    const payload = JSON.parse(
      prompt.findLast((message) => message.role === 'user').content[0].text,
    )
    const reconciliation = payload.context.facts.reconciliation.value
    if (reconciliation.kind === 'memo') throw new Error('provider unavailable')
    assert.ok(reconciliation.needsReview.some((item) => item.reasonCode === 'missing_reference'))
    assert.equal(reconciliation.selectedTransaction?.id, expectSelected ? selectedId : undefined)
    if (advanceDuringAnswer) version++
    return { content: [{ type: 'text', text: answer }], finishReason: { unified: 'stop' }, usage }
  },
})

app.get('/test-session/:name', (request, reply) => {
  sessions.set(request.params.name, guest(request, reply))
  return { ready: true }
})

registerRepaymentAgent(app, guest, {
  model,
  readContext: (sessionId, caseId, transactionId) => {
    if (sessionId !== sessions.get('owner')) return null
    if (caseId === memoId)
      return repaymentAgentContext(
        {
          ...memoEvidence,
          ...reconcileRepayment(memoEvidence, memoTransfers, Date.parse(occurredAt)),
          revision: 1,
          status: 'pending',
          dueAt: null,
        },
        transactionId,
      )
    if (caseId !== id) return null
    if (failSourceRead) throw new Error('source unavailable')
    return repaymentAgentContext(
      {
        ...evidence,
        ...reconcileRepayment(evidence, transfers, Date.parse(occurredAt)),
        revision: version,
        kind: 'group',
        status: 'pending',
        dueAt: null,
      },
      transactionId,
    )
  },
})

async function session(name) {
  const response = await app.inject(`/test-session/${name}`)
  return response.headers['set-cookie'].split(';')[0]
}

const ask = (cookie, question = 'Sao khoản 200.000 ₫ này chưa được tính?') =>
  app.inject({
    method: 'POST',
    url: `/api/repayments/${id}/ask`,
    headers: { cookie },
    payload:
      typeof question === 'string'
        ? { question }
        : { question: 'Vì sao khoản này chưa được tính?', ...question },
  })

try {
  const owner = await session('owner')
  const other = await session('other')
  assert.equal((await ask(other)).statusCode, 404)
  assert.equal((await ask(owner, ' '.repeat(5))).statusCode, 400)
  assert.equal(model.doGenerateCalls.length, 0)
  assert.equal((await ask(owner, { caseVersion: 0, transactionId: selectedId })).statusCode, 409)
  assert.equal(model.doGenerateCalls.length, 0)

  const response = await ask(owner)
  assert.equal(response.statusCode, 200, response.body)
  assert.deepEqual(response.json(), { answer, caseVersion: 1 })
  assert.equal(model.doGenerateCalls.length, 1)

  assert.equal((await ask(other, { caseVersion: 1, transactionId: selectedId })).statusCode, 404)
  assert.equal(
    (await ask(owner, { caseVersion: 1, transactionId: 'fixture:outside-case' })).statusCode,
    404,
  )
  expectSelected = true
  const focused = await ask(owner, { caseVersion: 1, transactionId: selectedId })
  assert.equal(focused.statusCode, 200, focused.body)
  assert.deepEqual(focused.json(), { answer, caseVersion: 1 })
  expectSelected = false

  failSourceRead = true
  assert.equal((await ask(owner)).statusCode, 503)
  failSourceRead = false

  advanceDuringAnswer = true
  assert.equal((await ask(owner)).statusCode, 409)
  const memoResponse = await app.inject({
    method: 'POST',
    url: `/api/repayments/${memoId}/ask`,
    headers: { cookie: owner },
    payload: { question: 'Hồ sơ ghi nhận được bao nhiêu rồi?' },
  })
  assert.equal(memoResponse.statusCode, 200, memoResponse.body)
  assert.equal(memoResponse.json().fallback, true)
  assert.match(memoResponse.json().answer, /1 khoản đã ghép, tổng 200\.000 ₫/)
  assert.match(memoResponse.json().answer, /13 khoản tiền vào chưa gắn hồ sơ/)
  console.log(
    'PASS owned context supplied once · one model call · lost source · stale version · mocked model',
  )
} finally {
  await app.close()
}
