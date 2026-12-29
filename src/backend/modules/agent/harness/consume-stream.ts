import type { Run } from '../subagents/shopping/context/shopping-context.ts'
import { isModelOverloaded } from './model-failure.ts'

export async function consumeMainStream(
  stream: AsyncIterable<{ type: string; text?: string; error?: unknown }>,
  run: Run,
) {
  let reply = ''
  for await (const part of stream) {
    if (part.type === 'text-delta' && part.text) {
      reply += part.text
      run.emit({ type: 'text-delta', text: part.text })
    }
    if (part.type === 'error' || (part.type === 'tool-error' && isModelOverloaded(part.error)))
      throw part.error
  }
  return reply
}
