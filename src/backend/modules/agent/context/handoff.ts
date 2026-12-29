import type { AgentTask, TurnScope } from '../contracts/agent-turn.ts'

export function handoff(scope: TurnScope, task: AgentTask) {
  scope.signal.throwIfAborted()
  return { ...scope, ...task }
}
