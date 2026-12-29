import { handoff } from '../context/handoff.ts'
import type {
  AgentDomain,
  AgentResponse,
  AgentTask,
  TaskOutcome,
  TurnScope,
} from '../contracts/agent-turn.ts'

type Handler = (task: ReturnType<typeof handoff>) => Promise<AgentResponse>
export type DomainHandlers = Partial<Record<AgentDomain, Handler>>

export async function runSubagent(
  handlers: DomainHandlers,
  scope: TurnScope,
  task: AgentTask,
): Promise<TaskOutcome> {
  const handler = handlers[task.domain]
  if (!handler) return { domain: task.domain, status: 'unavailable' }
  try {
    const response = await handler(handoff(scope, task))
    return { domain: task.domain, status: 'ok', response }
  } catch (error) {
    const err = error as {
      statusCode?: number
      responseHeaders?: Record<string, string>
      lastError?: { statusCode?: number; responseHeaders?: Record<string, string> }
    }
    const statusCode = err?.lastError?.statusCode ?? err?.statusCode
    const headers = err?.lastError?.responseHeaders ?? err?.responseHeaders
    const retryAfter = headers?.['retry-after'] ?? headers?.['Retry-After']
    return {
      domain: task.domain,
      status: 'unavailable',
      ...(statusCode === 409 || statusCode === 429 || statusCode === 503
        ? { retryStatus: statusCode }
        : {}),
      ...(retryAfter ? { retryAfter: String(retryAfter) } : {}),
    }
  }
}
