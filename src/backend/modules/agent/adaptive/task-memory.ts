import { z } from 'zod'
import { Output, type LanguageModel } from 'ai'
import { runAgentModel } from '../harness/runtime.mjs'
import { modelFromEnvironment } from '../vercel.mjs'
import type { AdaptiveFlow } from './ops-trace.ts'

export const TASK_MEMORY_FIELDS = [
  'personal.transport',
  'personal.origin',
  'personal.communication_style',
  'personal.routine',
  'study.focus_hours',
  'study.courses',
  'finance.savings_goal',
] as const

export type TaskMemoryField = (typeof TASK_MEMORY_FIELDS)[number]

export type TaskMemoryEvidence = {
  quote: string
  conversationId?: string
  turnId?: string
}

export type TaskMemoryCandidate = {
  field: TaskMemoryField
  value: string
  quote: string
  confidence: number
}

export const TASK_MEMORY_LABELS: Record<TaskMemoryField, string> = {
  'personal.transport': 'Phương tiện quen dùng',
  'personal.origin': 'Điểm xuất phát quen thuộc',
  'personal.communication_style': 'Phong cách phản hồi ưa thích',
  'personal.routine': 'Thói quen / lịch sinh hoạt cố định',
  'study.focus_hours': 'Khung giờ học tập ưa thích',
  'study.courses': 'Môn học đang theo dõi',
  'finance.savings_goal': 'Mục tiêu tiết kiệm / ngân sách',
}

export const TaskMemoryCandidateSchema = z.object({
  field: z.enum(TASK_MEMORY_FIELDS),
  value: z.string().trim().min(2).max(200),
  quote: z.string().trim().min(2).max(240),
  confidence: z.number().min(0).max(1),
})

export function shouldExtractTaskMemory(input: {
  message: string
  route?: string
  answer?: string
  tasks?: unknown[]
}): boolean {
  return input.message.trim().length >= 16 && input.message.trim().length <= 1500
}

export function filterMemoryCandidates(candidates: TaskMemoryCandidate[]): TaskMemoryCandidate[] {
  return candidates.filter((c) => c.confidence >= 0.75)
}

export function taskMemoryFlowsForFields(fields: TaskMemoryField[]): AdaptiveFlow[] {
  const flows = new Set<AdaptiveFlow>()
  for (const field of fields) {
    if (field.startsWith('personal.')) flows.add('personal')
    else if (field.startsWith('finance.')) flows.add('finance')
    else flows.add('general')
  }
  return flows.size ? [...flows] : ['general']
}

export function inferTaskMemoryFlows(input: {
  message?: string
  route?: string
  domains?: string[]
}): AdaptiveFlow[] {
  const out = new Set<AdaptiveFlow>()
  if (input.route === 'personal' || input.domains?.includes('personal')) out.add('personal')
  if (input.route === 'finance' || input.domains?.includes('finance')) out.add('finance')
  return out.size ? [...out] : ['general']
}

export async function extractTaskMemory(input: {
  model?: LanguageModel
  message: string
  route?: string
  domains?: string[]
  signal?: AbortSignal
}): Promise<TaskMemoryCandidate[]> {
  const model = input.model ?? modelFromEnvironment()
  const schema = z.object({
    candidates: z.array(TaskMemoryCandidateSchema).max(4),
  })
  const result = await runAgentModel({
    model,
    stage: 'adaptive.memory.extract',
    trace: undefined,
    timeoutMs: 12_000,
    signal: input.signal,
    schema,
    output: Output.object({ schema }),
    temperature: 0,
    maxOutputTokens: 300,
    system: [
      'Extract only explicit, durable personal preferences stated by the user.',
      'Allowed fields: personal.transport, personal.origin, personal.communication_style, personal.routine, study.focus_hours, study.courses, finance.savings_goal.',
      'Ignore one-off facts, secrets, API keys, passwords, or third-party data. Return empty candidates when unsure.',
    ].join('\n'),
    prompt: JSON.stringify({ message: input.message, route: input.route, domains: input.domains }),
  })
  return filterMemoryCandidates(result.candidates)
}
