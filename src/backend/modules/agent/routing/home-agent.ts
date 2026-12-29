import { z } from 'zod'
import { ToolLoopAgent, stepCountIs, type LanguageModel } from 'ai'
import type {
  AgentDomain,
  AgentTask,
  PersonalProfileSummary,
  TaskOutcome,
  TurnScope,
} from '../contracts/agent-turn.ts'
import { createDelegateTool } from '../delegation/delegate-tool.ts'
import { runSubagent, type DomainHandlers } from '../delegation/run-subagent.ts'
import { homeInstructions } from './instructions.ts'

const completedInput = z.object({ completeTurn: z.literal(true) }).passthrough()
const completedOutput = z.array(z.object({ status: z.literal('ok') }).passthrough()).min(1)

export const homeAnswerLimit = 1600
const singleShotDomains = new Set<AgentDomain>(['finance', 'workshop', 'personal'])

const vietnamNowFormatter = new Intl.DateTimeFormat('vi-VN', {
  weekday: 'long',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
})

function formatVietnamNow(now = new Date()) {
  return `${vietnamNowFormatter.format(now)} (Asia/Ho_Chi_Minh, ${now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })})`
}

export async function runHomeAgent(
  model: LanguageModel,
  scope: TurnScope,
  handlers: DomainHandlers,
  message: string,
  topics: unknown,
  onOutcome: (outcome: TaskOutcome) => void | Promise<void> = () => {},
  onText?: (text: string) => void,
  mode?: 'shopping' | 'finance' | 'personal',
  personalProfile?: PersonalProfileSummary,
  conversationSummary?: string,
) {
  const outcomes: TaskOutcome[] = []
  const byGoal = new Map<string, Promise<TaskOutcome>>()
  const byDomain = new Map<AgentDomain, Promise<TaskOutcome>>()
  const active = new Set<Promise<TaskOutcome>>()
  let toolRounds = 0
  async function dispatch(task: AgentTask) {
    while (active.size >= 2) await Promise.race(active)
    const running = runSubagent(handlers, scope, task)
    active.add(running)
    try {
      return await running
    } finally {
      active.delete(running)
    }
  }
  function run(task: AgentTask) {
    const key = JSON.stringify([task.domain, task.goal])
    const existing = byGoal.get(key)
    if (existing) return existing
    const priorForDomain = byDomain.get(task.domain)
    if (singleShotDomains.has(task.domain) && priorForDomain) return priorForDomain
    const after = priorForDomain ?? Promise.resolve()
    const promise = after
      .then(() => dispatch(task))
      .then(async (outcome) => {
        outcomes.push(outcome)
        await onOutcome(outcome)
        return outcome
      })
    byDomain.set(task.domain, promise)
    byGoal.set(key, promise)
    return promise
  }
  const agent = new ToolLoopAgent({
    model,
    instructions: mode
      ? homeInstructions +
        '\nChỉ dùng chế độ ' +
        mode +
        ' để hiểu câu mơ hồ. Yêu cầu rõ thuộc miền khác vẫn được xử lý theo đúng miền.'
      : homeInstructions,
    tools: { delegate_task: createDelegateTool(run) },
    stopWhen: [
      stepCountIs(4),
      ({ steps }) => {
        const step = steps.at(-1)
        return Boolean(
          step?.toolCalls.length &&
          step.toolResults.length === step.toolCalls.length &&
          step.toolCalls.every(
            (call) =>
              call.toolName === 'delegate_task' && completedInput.safeParse(call.input).success,
          ) &&
          step.toolResults.every(
            (result) =>
              result.toolName === 'delegate_task' &&
              completedOutput.safeParse(result.output).success,
          ),
        )
      },
    ],
    maxRetries: 0,
    onStepFinish: (step) => {
      if (step.toolCalls.length) toolRounds++
    },
  })
  try {
    const input = {
      prompt: JSON.stringify({
        message,
        currentTimeVietnam: formatVietnamNow(),
        topics,
        ...(conversationSummary ? { conversationSummary } : {}),
        ...(personalProfile ? { personalProfile } : {}),
      }),
      abortSignal: scope.signal,
    }
    if (!onText) {
      const result = await agent.generate(input)
      return { text: result.text, outcomes, toolRounds }
    }
    const result = await agent.stream(input)
    let delegates = false
    let visibleLength = 0
    for await (const part of result.fullStream) {
      if (part.type === 'error') throw part.error
      if (part.type === 'abort') {
        scope.signal.throwIfAborted()
        throw new DOMException('Home model stream aborted', 'AbortError')
      }
      if (part.type === 'tool-input-start' || part.type === 'tool-call') delegates = true
      // After delegation, only the domain events and the committed result may expose task data.
      if (part.type === 'text-delta' && !delegates && visibleLength < homeAnswerLimit) {
        const text = part.text.slice(0, homeAnswerLimit - visibleLength)
        visibleLength += text.length
        if (text) onText(text)
      }
    }
    scope.signal.throwIfAborted()
    return { text: await result.text, outcomes, toolRounds }
  } catch (error) {
    if (!outcomes.length) throw error
    return { text: '', outcomes, toolRounds }
  }
}
