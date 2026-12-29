import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MockLanguageModelV3 } from 'ai/test'
import { runHomeAgent } from '../src/backend/modules/agent/routing/home-agent.ts'

const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const model = new MockLanguageModelV3({
  doGenerate: [
    {
      content: [
        {
          type: 'tool-call',
          toolCallId: 'batch',
          toolName: 'delegate_task',
          input: JSON.stringify({
            tasks: [
              { domain: 'personal', goal: 'Xem giờ đi Nhà Văn hóa Thanh Niên' },
              { domain: 'finance', goal: 'Đọc số dư' },
            ],
          }),
        },
      ],
      finishReason: { unified: 'tool-calls' },
      usage,
    },
    { content: [{ type: 'text', text: 'Đã kiểm tra.' }], finishReason: { unified: 'stop' }, usage },
  ],
})
const scope = {
  ownerId: randomUUID(),
  requestId: randomUUID(),
  conversationId: randomUUID(),
  traceId: randomUUID(),
  signal: AbortSignal.timeout(2_000),
}
const events = []
let financeStarted
const financeReady = new Promise((resolve) => {
  financeStarted = resolve
})
const result = await runHomeAgent(
  model,
  scope,
  {
    personal: async (task) => {
      assert.equal(task.ownerId, scope.ownerId)
      assert.equal(task.conversationId, scope.conversationId)
      await financeReady
      return { answer: '7:30', actions: [] }
    },
    finance: async () => {
      financeStarted()
      throw new Error('wallet unavailable')
    },
  },
  'Mai mấy giờ đi Nhà Văn hóa Thanh Niên và ví còn bao nhiêu?',
  [],
  (task) => events.push(task),
)
assert.deepEqual(events.map((task) => task.status).sort(), ['ok', 'unavailable'])
assert.equal(result.outcomes.find((task) => task.domain === 'personal').response.answer, '7:30')
assert.equal(result.toolRounds, 1)

const batch = (toolCallId, domains) => ({
  type: 'tool-call',
  toolCallId,
  toolName: 'delegate_task',
  input: JSON.stringify({ tasks: domains.map((domain) => ({ domain, goal: 'Đọc trạng thái' })) }),
})
const multiBatch = new MockLanguageModelV3({
  doGenerate: [
    {
      content: [batch('one', ['shopping', 'personal']), batch('two', ['finance', 'workshop'])],
      finishReason: { unified: 'tool-calls' },
      usage,
    },
    { content: [{ type: 'text', text: 'Đã kiểm tra.' }], finishReason: { unified: 'stop' }, usage },
  ],
})
let running = 0
let peak = 0
async function readStatus() {
  peak = Math.max(peak, ++running)
  await new Promise((resolve) => setImmediate(resolve))
  running--
  return { answer: 'Đã đọc.', actions: [] }
}
const capped = await runHomeAgent(
  multiBatch,
  scope,
  {
    shopping: readStatus,
    personal: readStatus,
    finance: readStatus,
    workshop: readStatus,
  },
  'Đọc bốn hạng mục',
  [],
)
assert.equal(capped.outcomes.length, 4)
assert.equal(peak, 2)

const followup = (goal) => ({
  content: [
    {
      type: 'tool-call',
      toolCallId: goal,
      toolName: 'delegate_task',
      input: JSON.stringify({ tasks: [{ domain: 'shopping', goal }] }),
    },
  ],
  finishReason: { unified: 'tool-calls' },
  usage,
})
const dependent = new MockLanguageModelV3({
  doGenerate: [
    followup('Tìm bột'),
    followup('Kiểm giá gói vừa tìm'),
    followup('Tìm bột'),
    { content: [{ type: 'text', text: 'Đã kiểm tra.' }], finishReason: { unified: 'stop' }, usage },
  ],
})
const goals = []
await runHomeAgent(
  dependent,
  scope,
  {
    shopping: async ({ goal }) => {
      goals.push(goal)
      return { answer: goal, actions: [] }
    },
  },
  'Tìm bột rồi kiểm giá',
  [],
)
assert.deepEqual(goals, ['Tìm bột', 'Kiểm giá gói vừa tìm'])

let finalCalls = 0
const finalModel = new MockLanguageModelV3({
  doGenerate: async () => {
    if (++finalCalls > 1) throw new Error('Redundant Home synthesis after completeTurn')
    return {
      content: [
        {
          type: 'tool-call',
          toolCallId: 'final',
          toolName: 'delegate_task',
          input: JSON.stringify({
            tasks: [{ domain: 'finance', goal: 'Đánh giá khả năng tiết kiệm từ ví hiện tại' }],
            completeTurn: true,
          }),
        },
      ],
      finishReason: { unified: 'tool-calls' },
      usage,
    }
  },
})
const done = await runHomeAgent(
  finalModel,
  { ...scope, signal: AbortSignal.timeout(2000) },
  { finance: async () => ({ answer: 'Dữ kiện tài chính đã đọc.', actions: [] }) },
  'Đánh giá tài chính cá nhân',
  [],
)
assert.equal(finalCalls, 1)
assert.equal(done.outcomes.length, 1)
console.log(
  'PASS completeTurn skips redundant Home generation; multi-step and concurrency tests remain valid',
)

let mixedCalls = 0
const mixedFinalModel = new MockLanguageModelV3({
  doGenerate: async () => {
    if (++mixedCalls === 1)
      return {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'done-a',
            toolName: 'delegate_task',
            input: JSON.stringify({
              tasks: [{ domain: 'finance', goal: 'Đọc ví' }],
              completeTurn: true,
            }),
          },
          {
            type: 'tool-call',
            toolCallId: 'pending-b',
            toolName: 'delegate_task',
            input: JSON.stringify({
              tasks: [{ domain: 'shopping', goal: 'Tìm hàng' }],
              completeTurn: false,
            }),
          },
        ],
        finishReason: { unified: 'tool-calls' },
        usage,
      }
    return {
      content: [{ type: 'text', text: 'Cần xử lý tiếp phần mua sắm.' }],
      finishReason: { unified: 'stop' },
      usage,
    }
  },
})
const incomplete = await runHomeAgent(
  mixedFinalModel,
  { ...scope, signal: AbortSignal.timeout(2000) },
  {
    finance: async () => ({ answer: 'Đã đọc ví.', actions: [] }),
    shopping: async () => {
      throw new Error('Source unavailable')
    },
  },
  'Tìm hàng và kiểm ví',
  [],
)
assert.equal(
  mixedCalls,
  2,
  'One successful final batch must not stop another unfinished batch in the same step',
)
assert.equal(incomplete.outcomes.find((item) => item.domain === 'shopping').status, 'unavailable')
console.log('PASS completeTurn applies to the entire model step, not an isolated successful batch')
