import { MockLanguageModelV3 } from 'ai/test'
import { randomUUID } from 'node:crypto'
/** Explicit test-only delegation; domain is selected by the test, never by message matching. */
export function delegateModel(domain = 'finance', { generalAfter = Infinity } = {}) {
  let turns = 0
  return new MockLanguageModelV3({
    doGenerate: async (options) => {
      const user = options.prompt.findLast((message) => message.role === 'user')
      const text = user?.content?.find((part) => part.type === 'text')?.text
      const original = text ? JSON.parse(text).message : 'Đọc nguồn đã chọn trong kiểm thử.'
      const hasResult = options.prompt.some((message) => message.role === 'tool')
      if (!hasResult && ++turns > generalAfter)
        return {
          content: [{ type: 'text', text: 'Chào bạn.' }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        }
      return {
        content: hasResult
          ? [{ type: 'text', text: 'Đã đọc nguồn.' }]
          : [
              {
                type: 'tool-call',
                toolName: 'delegate_task',
                toolCallId: randomUUID(),
                input: JSON.stringify({ tasks: [{ domain, goal: original }] }),
              },
            ],
        finishReason: { unified: hasResult ? 'stop' : 'tool-calls' },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
      }
    },
  })
}
