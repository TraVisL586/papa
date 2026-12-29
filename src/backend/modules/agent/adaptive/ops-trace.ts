import type { JobState } from '../../../platform/jobs/repository.ts'

export type AdaptiveFlow = 'shopping' | 'finance' | 'personal' | 'workshop' | 'general'
export type AdaptiveActivity = 'memory' | 'review'
export type AdaptiveOutcome =
  'queued' | 'running' | 'updated' | 'no-change' | 'failed' | 'cancelled'
export type AdaptiveChange = 'learned' | 'updated' | 'skill-updated' | 'none'
export type AdaptiveReasonKind = 'learned' | 'updated' | 'skill-updated' | 'no-change' | 'failed'

export type AdaptiveRunMetadata = {
  flow: AdaptiveFlow
  flows: AdaptiveFlow[]
  flowLabel: string
  activity: AdaptiveActivity
  activityLabel: string
  outcome: AdaptiveOutcome
  change: AdaptiveChange
  outcomeLabel: string
  title: string
  detail: string
  preferencesPath: string
}

export const adaptivePreferencesPath = '/ca-nhan?tuy-chon=1#task-learned-preferences'

const adaptiveFlowOrder: readonly Exclude<AdaptiveFlow, 'general'>[] = [
  'shopping',
  'finance',
  'personal',
  'workshop',
]
const adaptiveFlowSet = new Set<string>(adaptiveFlowOrder)
const adaptiveFlowLabels: Record<AdaptiveFlow, string> = {
  shopping: 'Shopping',
  finance: 'Finance',
  personal: 'Cá nhân',
  workshop: 'Sự kiện',
  general: 'Adaptive',
}

function normalizeAdaptiveFlows(flows: readonly string[]): AdaptiveFlow[] {
  const unique = new Set<Exclude<AdaptiveFlow, 'general'>>()
  for (const flow of flows) {
    if (adaptiveFlowSet.has(flow)) unique.add(flow as Exclude<AdaptiveFlow, 'general'>)
  }
  const ordered = adaptiveFlowOrder.filter((flow) => unique.has(flow))
  return ordered.length ? ordered : ['general']
}

export function adaptiveRunKey(flow: AdaptiveFlow, activity: AdaptiveActivity, id: string): string {
  const safeFlow: AdaptiveFlow = adaptiveFlowSet.has(flow) ? flow : 'general'
  const safeActivity: AdaptiveActivity = activity === 'memory' ? 'memory' : 'review'
  return `adaptive:${safeFlow}:${safeActivity}:${id}`
}

export function encodeAdaptiveReason(
  kind: AdaptiveReasonKind,
  flows: readonly AdaptiveFlow[],
): string {
  const normalized = normalizeAdaptiveFlows(flows)
  return `adaptive-${kind}:${normalized.join('+')}`
}

function parseAdaptiveRunKey(runKey: string): {
  flow: AdaptiveFlow | null
  activity: AdaptiveActivity | null
} {
  const match = /^adaptive:(shopping|finance|personal|workshop|general):(memory|review):/.exec(
    runKey,
  )
  if (!match) return { flow: null, activity: null }
  return { flow: match[1] as AdaptiveFlow, activity: match[2] as AdaptiveActivity }
}

function parseAdaptiveReason(reason: string | null): {
  kind: AdaptiveReasonKind | null
  flows: AdaptiveFlow[] | null
} {
  if (!reason) return { kind: null, flows: null }
  const match = /^adaptive-(learned|updated|skill-updated|no-change|failed):([a-z+]+)$/.exec(reason)
  if (!match) return { kind: null, flows: null }
  const kind = match[1] as AdaptiveReasonKind
  const tokens = match[2].split('+')
  return { kind, flows: normalizeAdaptiveFlows(tokens) }
}

export function describeAdaptiveRun(input: {
  state: JobState
  reason: string | null
  runKey: string
  queueName: string | null
}): AdaptiveRunMetadata {
  const parsedKey = parseAdaptiveRunKey(input.runKey)
  const parsedReason = parseAdaptiveReason(input.reason)
  const activity: AdaptiveActivity =
    parsedKey.activity ?? (input.queueName === 'papa-agent-task-memory' ? 'memory' : 'review')
  const inferredFlow: AdaptiveFlow =
    parsedKey.flow ?? (input.queueName === 'papa-agent-adaptive' ? 'shopping' : 'general')
  const flows = parsedReason.flows ?? [inferredFlow]
  const flow = flows[0] ?? 'general'
  const flowLabel = flows.map((item) => adaptiveFlowLabels[item]).join(', ')
  const activityLabel =
    activity === 'memory'
      ? 'Ghi nhớ sở thích'
      : flow === 'general'
        ? 'Reviewer Adaptive'
        : `Reviewer ${flowLabel}`

  if (
    input.state === 'failed' ||
    parsedReason.kind === 'failed' ||
    input.reason === 'worker-failed'
  ) {
    return {
      flow,
      flows,
      flowLabel,
      activity,
      activityLabel,
      outcome: 'failed',
      change: 'none',
      outcomeLabel: 'Chạy lỗi',
      title: `${flowLabel} · Chạy lỗi`,
      detail: 'Worker gặp lỗi khi xử lý lượt này và đã dừng thử lại.',
      preferencesPath: adaptivePreferencesPath,
    }
  }
  if (input.state === 'queued') {
    return {
      flow,
      flows,
      flowLabel,
      activity,
      activityLabel,
      outcome: 'queued',
      change: 'none',
      outcomeLabel: 'Đang chờ',
      title: `${flowLabel} · Đang chờ xử lý`,
      detail: 'Lượt kiểm tra sở thích đang chờ chạy nền.',
      preferencesPath: adaptivePreferencesPath,
    }
  }
  if (input.state === 'running') {
    return {
      flow,
      flows,
      flowLabel,
      activity,
      activityLabel,
      outcome: 'running',
      change: 'none',
      outcomeLabel: 'Đang chạy',
      title: `${flowLabel} · Đang xử lý`,
      detail: 'Worker đang kiểm tra sở thích từ lượt gần nhất.',
      preferencesPath: adaptivePreferencesPath,
    }
  }
  if (input.state === 'cancelled') {
    return {
      flow,
      flows,
      flowLabel,
      activity,
      activityLabel,
      outcome: 'cancelled',
      change: 'none',
      outcomeLabel: 'Đã dừng',
      title: `${flowLabel} · Đã dừng`,
      detail: 'Lượt xử lý đã dừng trước khi hoàn tất.',
      preferencesPath: adaptivePreferencesPath,
    }
  }

  if (parsedReason.kind === 'learned') {
    return {
      flow,
      flows,
      flowLabel,
      activity,
      activityLabel,
      outcome: 'updated',
      change: 'learned',
      outcomeLabel: 'Đã cập nhật sở thích',
      title: `${flowLabel} · Đã cập nhật sở thích`,
      detail: 'Đã ghi nhớ sở thích mới. Xem và xóa chi tiết ở Cá nhân → Sở thích & thói quen.',
      preferencesPath: adaptivePreferencesPath,
    }
  }
  if (parsedReason.kind === 'updated') {
    return {
      flow,
      flows,
      flowLabel,
      activity,
      activityLabel,
      outcome: 'updated',
      change: 'updated',
      outcomeLabel: 'Đã cập nhật sở thích',
      title: `${flowLabel} · Đã cập nhật sở thích`,
      detail: 'Đã cập nhật sở thích đã lưu. Xem và xóa chi tiết ở Cá nhân → Sở thích & thói quen.',
      preferencesPath: adaptivePreferencesPath,
    }
  }
  if (parsedReason.kind === 'skill-updated') {
    return {
      flow,
      flows,
      flowLabel,
      activity,
      activityLabel,
      outcome: 'updated',
      change: 'skill-updated',
      outcomeLabel: 'Đã cập nhật hướng dẫn',
      title: `${flowLabel} · Đã cập nhật hướng dẫn`,
      detail: 'Đã cập nhật hướng dẫn riêng cho luồng này.',
      preferencesPath: adaptivePreferencesPath,
    }
  }

  const noChangeDetail =
    input.reason === 'adaptive-already-reviewed'
      ? 'Đã xem trước đó, chưa có thay đổi mới.'
      : input.reason === 'adaptive-insufficient-evidence'
        ? 'Đã xem nhưng chưa đủ bằng chứng lặp lại để lưu.'
        : input.reason === 'adaptive-origin-unavailable'
          ? 'Đã xem nhưng lượt chat nguồn không còn khả dụng.'
          : 'Đã xem nhưng chưa có sở thích mới cần cập nhật.'

  return {
    flow,
    flows,
    flowLabel,
    activity,
    activityLabel,
    outcome: 'no-change',
    change: 'none',
    outcomeLabel: 'Đã xem, chưa có gì mới',
    title: `${flowLabel} · Đã xem, chưa có gì mới`,
    detail: noChangeDetail,
    preferencesPath: adaptivePreferencesPath,
  }
}
