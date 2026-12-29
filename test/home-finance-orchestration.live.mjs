import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { runHomeAgent } from '../dist/backend/modules/agent/routing/home-agent.js'
import { modelFromEnvironment } from '../dist/backend/modules/agent/vercel.mjs'
const cases = [
  { message: 'tôi có nên tiết kiệm hơn k', finance: true },
  { message: 'Dạo này mình tiêu vậy có ổn không?', finance: true },
  { message: 'Tiết kiệm là gì?', finance: false },
  {
    message:
      'Chỉ viết lại câu “tôi có nên tiết kiệm hơn không” cho lịch sự, không xem tài chính của tôi.',
    finance: false,
  },
  {
    message: 'Vậy nên bớt khoản nào?',
    finance: true,
    topics: [
      {
        topic: 'finance',
        user: 'Mình muốn để dành tiền trong tháng này.',
        domains: ['finance'],
        sourceState: 'historical_context_only_read_current_source_before_assessment',
      },
    ],
  },
]
for (const scenario of cases.filter(
  (_, index) =>
    !process.env.HOME_CASE_INDEX ||
    process.env.HOME_CASE_INDEX.split(',').map(Number).includes(index),
)) {
  const domains = []
  const run = () =>
    runHomeAgent(
      modelFromEnvironment(),
      {
        ownerId: randomUUID(),
        conversationId: randomUUID(),
        requestId: randomUUID(),
        traceId: randomUUID(),
        signal: AbortSignal.timeout(20000),
      },
      {
        finance: async (task) => {
          domains.push('finance')
          return {
            answer:
              'Dữ liệu thử đã đọc: ví 700.000 đồng, mức chi gần đây tăng; cần giữ tiền cho nghĩa vụ sắp tới. Mục tiêu tiết kiệm chưa rõ.',
            actions: [],
          }
        },
      },
      scenario.message,
      scenario.topics ?? [],
    )
  let result
  try {
    result = await run()
  } catch (error) {
    if (error.statusCode !== 503 && error.name !== 'TimeoutError')
      throw new Error('Live provider error: ' + (error.statusCode ?? error.name))
    console.log('Provider 503; one bounded test retry')
    result = await run().catch((error) => {
      throw new Error('Live provider unavailable: ' + (error.statusCode ?? error.name))
    })
  }
  assert.equal(
    domains.includes('finance'),
    scenario.finance,
    JSON.stringify({ message: scenario.message, domains, text: result.text }),
  )
  console.log(JSON.stringify({ message: scenario.message, delegated: domains, pass: true }))
}
console.log(
  'PASS real Home LLM semantics; Finance handler is a controlled fixture, not a live bank account',
)
