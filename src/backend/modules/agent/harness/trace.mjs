import { randomUUID } from 'node:crypto'

export function agentTrace(log, traceId = randomUUID()) {
  return {
    id: traceId,
    event(stage, fields = {}) {
      log?.info({ traceId, stage, ...fields }, 'agent trace')
    },
  }
}
