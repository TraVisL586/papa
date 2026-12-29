import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MockLanguageModelV3 } from 'ai/test'
import {
  createReviewLifecycle,
  runBackgroundReview,
} from '../src/backend/modules/agent/adaptive/background-review.ts'
import {
  inferTaskMemoryFlows,
  shouldExtractTaskMemory,
  taskMemoryFlowsForFields,
} from '../src/backend/modules/agent/adaptive/task-memory.ts'
import {
  adaptivePreferencesPath,
  adaptiveRunKey,
  describeAdaptiveRun,
  encodeAdaptiveReason,
} from '../src/backend/modules/agent/adaptive/ops-trace.ts'

const ownerId = randomUUID()
const scope = {
  ownerId,
  conversationId: randomUUID(),
  requestId: randomUUID(),
  traceId: randomUUID(),
  signal: AbortSignal.timeout(3_000),
}
const observations = ['first', 'second'].map((id) => ({
  id,
  field: 'shopping.branch',
  value: 'Thủ Đức',
}))
const jobs = []
const lifecycle = createReviewLifecycle({
  canReview: (turn) => turn.ownerId === ownerId,
  memoryInterval: 2,
  skillInterval: 2,
  readEvidence: async (id) => {
    assert.equal(id, ownerId)
    return {
      observations,
      workflowEvidence: ['Yêu cầu đổi số mẻ đã được hoàn tất với cùng công thức.'],
    }
  },
  enqueue: async (job) => {
    jobs.push(job)
  },
})
const finish = (ticket) =>
  lifecycle.complete(ticket, { id: scope.requestId, response: { answer: 'Đã tra xong.' } }, 1)
await finish(lifecycle.begin({ ...scope, ownerId: randomUUID() }, []))
await finish(lifecycle.begin(scope, []))
assert.equal(jobs.length, 0)
await finish(lifecycle.begin(scope, [{}]))
assert.equal(jobs.length, 1)
assert.equal(jobs[0].mode, 'both')

const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } }
const call = (toolName, input) => ({
  content: [
    { type: 'tool-call', toolName, toolCallId: randomUUID(), input: JSON.stringify(input) },
  ],
  finishReason: { unified: 'tool-calls' },
  usage,
})
const model = new MockLanguageModelV3({
  doGenerate: [
    call('memory', { evidenceIds: ['first', 'second'] }),
    call('skill_manage', { action: 'read', id: 'shopping' }),
    call('skill_manage', {
      action: 'write',
      id: 'shopping',
      expectedVersion: 2,
      instructions: 'Dùng lại công thức khi người dùng chỉ đổi số mẻ.',
    }),
    { content: [{ type: 'text', text: 'Hoàn tất.' }], finishReason: { unified: 'stop' }, usage },
  ],
})
const writes = []
const reviewed = await runBackgroundReview(model, jobs[0], {
  writePreference: async (input) => {
    writes.push(input)
    return { saved: true }
  },
  skills: {
    read: async (id) => {
      assert.equal(id, ownerId)
      return { version: 2, instructions: 'Giữ công thức đang dùng.' }
    },
    write: async (input) => {
      writes.push(input)
      return { saved: true }
    },
  },
})
assert.deepEqual(
  writes.map((write) => write.ownerId),
  [ownerId, ownerId],
)
assert.equal(writes[0].value, 'Thủ Đức')
assert.equal(writes[1].expectedVersion, 2)
assert.deepEqual(reviewed.outcome, {
  preferenceSaved: true,
  skillSaved: true,
  changed: true,
  preferenceFields: ['shopping.branch'],
  skillDomains: ['shopping'],
})

const noChangeModel = new MockLanguageModelV3({
  doGenerate: [
    {
      content: [{ type: 'text', text: 'Không cần thay đổi.' }],
      finishReason: { unified: 'stop' },
      usage,
    },
  ],
})
const noChangeReview = await runBackgroundReview(noChangeModel, jobs[0], {
  writePreference: async () => ({ saved: false }),
  skills: {
    read: async () => ({ version: 2, instructions: 'Giữ nguyên.' }),
    write: async () => ({ saved: false }),
  },
})
assert.deepEqual(noChangeReview.outcome, {
  preferenceSaved: false,
  skillSaved: false,
  changed: false,
  preferenceFields: [],
  skillDomains: [],
})

assert.deepEqual(inferTaskMemoryFlows({ message: 'mình dị ứng đậu phộng', route: 'general' }), [
  'shopping',
])
assert.deepEqual(
  inferTaskMemoryFlows({ message: 'Mình hay ghé Abby Quận 7 mua đồ làm bánh', route: 'general' }),
  ['shopping'],
)
assert.deepEqual(
  inferTaskMemoryFlows({ message: 'Mình thường đi xe buýt từ Quận 1', route: 'personal' }),
  ['personal'],
)
assert.deepEqual(
  inferTaskMemoryFlows({
    message: 'Mình mê workshop làm gốm sáng thứ 7 tầm 300k',
    route: 'workshop',
  }),
  ['workshop'],
)
assert.deepEqual(
  inferTaskMemoryFlows({
    message: 'Mình mê concert nhạc indie cuối tuần tầm 300k',
    route: 'general',
  }),
  ['workshop'],
)
assert.equal(
  shouldExtractTaskMemory({
    message: 'Mình mê concert nhạc indie cuối tuần tầm 300k',
    route: 'general',
  }),
  true,
)
assert.deepEqual(
  inferTaskMemoryFlows({
    message: 'Mình hay xem hài độc thoại stand-up và kịch nói',
    route: 'general',
  }),
  ['workshop'],
)
assert.equal(
  shouldExtractTaskMemory({
    message: 'Mình hay xem hài độc thoại stand-up và kịch nói',
    route: 'workshop',
  }),
  true,
)
assert.deepEqual(
  inferTaskMemoryFlows({ message: 'Mình muốn ưu tiên ghi chú gọn nhẹ', route: 'finance' }),
  ['finance'],
)
assert.deepEqual(taskMemoryFlowsForFields(['shopping.allergy_diet']), ['shopping'])
assert.equal(
  shouldExtractTaskMemory({
    message: 'Ví mình còn 500k, ngân sách tuần này tầm 300k',
    route: 'finance',
  }),
  false,
)
assert.equal(
  shouldExtractTaskMemory({
    message: 'Mình dị ứng đậu phộng, sẵn xem ví giúp mình',
    route: 'finance',
  }),
  true,
)

const learnedShopping = describeAdaptiveRun({
  state: 'completed',
  reason: encodeAdaptiveReason('learned', ['shopping']),
  runKey: adaptiveRunKey('shopping', 'memory', randomUUID()),
  queueName: 'papa-agent-task-memory',
})
assert.equal(learnedShopping.flow, 'shopping')
assert.equal(learnedShopping.outcome, 'updated')
assert.equal(learnedShopping.change, 'learned')
assert.equal(learnedShopping.title, 'Shopping · Đã cập nhật sở thích')
assert.equal(learnedShopping.preferencesPath, adaptivePreferencesPath)

const noChangeFinance = describeAdaptiveRun({
  state: 'completed',
  reason: encodeAdaptiveReason('no-change', ['finance']),
  runKey: adaptiveRunKey('finance', 'memory', randomUUID()),
  queueName: 'papa-agent-task-memory',
})
assert.equal(noChangeFinance.flow, 'finance')
assert.equal(noChangeFinance.outcome, 'no-change')
assert.equal(noChangeFinance.title, 'Finance · Đã xem, chưa có gì mới')

const failedPersonal = describeAdaptiveRun({
  state: 'failed',
  reason: 'worker-failed',
  runKey: adaptiveRunKey('personal', 'memory', randomUUID()),
  queueName: 'papa-agent-task-memory',
})
assert.equal(failedPersonal.flow, 'personal')
assert.equal(failedPersonal.outcome, 'failed')
assert.equal(failedPersonal.title, 'Cá nhân · Chạy lỗi')

const updatedWorkshop = describeAdaptiveRun({
  state: 'completed',
  reason: encodeAdaptiveReason('updated', ['workshop']),
  runKey: adaptiveRunKey('workshop', 'memory', randomUUID()),
  queueName: 'papa-agent-task-memory',
})
assert.equal(updatedWorkshop.flow, 'workshop')
assert.equal(updatedWorkshop.outcome, 'updated')
assert.equal(updatedWorkshop.title, 'Sự kiện · Đã cập nhật sở thích')
