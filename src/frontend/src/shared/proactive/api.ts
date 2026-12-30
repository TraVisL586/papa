import type {
  ActionLedgerItem,
  ActionSnoozeRequest,
  AiUsageBudgetStatus,
  AutonomyMode,
  AutonomyPolicy,
  ChatConversationSummary,
  CreateOutboundChannel,
  CreateStandingGoal,
  DecisionGateStatus,
  DemoScenarioId,
  DemoStatus,
  OutboundChannel,
  ProactiveBriefing,
  QuietHours,
  RpdBudgetStatus,
  SilentLogEntry,
  StandingGoal,
  UpdateAiUsageBudget,
  UpdateOutboundChannel,
  UpdateStandingGoal,
  WorthActingDecision,
} from './types'

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
    ...init,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof payload.error === 'string'
        ? payload.error
        : `HTTP ${response.status}`
    throw Object.assign(new Error(message), {
      status: response.status,
      code:
        payload &&
        typeof payload === 'object' &&
        'code' in payload &&
        typeof payload.code === 'string'
          ? payload.code
          : undefined,
    })
  }
  return payload as T
}

export async function fetchCurrentBriefing(): Promise<ProactiveBriefing | null> {
  try {
    const data = await jsonRequest<{ briefing?: ProactiveBriefing } | ProactiveBriefing>(
      '/api/briefing/current',
    )
    if (data && 'briefing' in data && data.briefing) return data.briefing
    return data as ProactiveBriefing
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === 401 || status === 404) return null
    throw error
  }
}

export async function approveAction(
  id: string,
  options?: { edited?: boolean; confirm?: boolean; payload?: Record<string, unknown> },
): Promise<{ action?: ActionLedgerItem; ok?: boolean }> {
  return jsonRequest(`/api/actions/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    body: JSON.stringify(options ?? {}),
  })
}

export async function dismissAction(
  id: string,
  reason?: string,
): Promise<{ action?: ActionLedgerItem; ok?: boolean }> {
  return jsonRequest(`/api/actions/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
    body: JSON.stringify(reason ? { reason } : {}),
  })
}

export async function undoAction(id: string): Promise<{ action?: ActionLedgerItem; ok?: boolean }> {
  return jsonRequest(`/api/actions/${encodeURIComponent(id)}/undo`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export async function snoozeAction(
  id: string,
  input: ActionSnoozeRequest = { minutes: 180 },
): Promise<{ action?: ActionLedgerItem; waitUntilIso?: string; briefing?: ProactiveBriefing }> {
  return jsonRequest(`/api/actions/${encodeURIComponent(id)}/snooze`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function batchApproveActions(
  ids: string[],
): Promise<{ approved?: string[]; ok?: boolean }> {
  return jsonRequest('/api/actions/batch', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  })
}

export async function fetchAutonomyPolicies(): Promise<{
  policies: AutonomyPolicy[]
  quietHours?: QuietHours
  dailyPushCap?: number
}> {
  const data = await jsonRequest<{
    policies?: AutonomyPolicy[]
    quietHours?: QuietHours
    dailyPushCap?: number
  }>('/api/autonomy')
  const policies = Array.isArray(data.policies) ? data.policies : []
  const first = policies[0]
  return {
    policies,
    quietHours: data.quietHours ?? first?.quietHours,
    dailyPushCap: data.dailyPushCap ?? first?.dailyPushCap,
  }
}

export async function updateAutonomyPolicy(input: {
  actionClass: string
  mode?: AutonomyMode
  constraints?: Record<string, unknown>
  quietHours?: QuietHours
  dailyPushCap?: number
  acceptPromotion?: boolean
  declinePromotion?: boolean
}): Promise<{ policy?: AutonomyPolicy; ok?: boolean }> {
  return jsonRequest('/api/autonomy', {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export async function fetchSilentLog(limit = 20): Promise<SilentLogEntry[]> {
  const data = await jsonRequest<{ entries?: SilentLogEntry[]; items?: SilentLogEntry[] }>(
    `/api/proactive/silent-log?limit=${encodeURIComponent(String(limit))}`,
  )
  if (Array.isArray(data.entries)) return data.entries
  if (Array.isArray(data.items)) return data.items
  return []
}

export async function fetchDemoStatus(): Promise<DemoStatus> {
  try {
    return await jsonRequest<DemoStatus>('/api/demo/status')
  } catch {
    return { enabled: false }
  }
}

export async function loginDemoAccount(): Promise<{ ok: boolean }> {
  return jsonRequest<{ ok: boolean }>('/api/demo/login', {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export async function resetDemoAccount(): Promise<{ ok: boolean }> {
  return jsonRequest<{ ok: boolean }>('/api/demo/reset', {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export async function runDemoScenario(
  id: DemoScenarioId,
): Promise<{ ok?: boolean; scenario?: DemoScenarioId; message?: string }> {
  return jsonRequest(`/api/demo/scenarios/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

/* ---------- Standing Goals (v3) ---------- */
export async function fetchGoals(): Promise<StandingGoal[]> {
  try {
    const data = await jsonRequest<{ goals?: StandingGoal[] }>('/api/goals')
    return Array.isArray(data.goals) ? data.goals : []
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === 401 || status === 404) return []
    throw error
  }
}

export async function createGoal(input: CreateStandingGoal): Promise<StandingGoal> {
  const data = await jsonRequest<{ goal: StandingGoal }>('/api/goals', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.goal
}

export async function updateGoal(id: string, input: UpdateStandingGoal): Promise<StandingGoal> {
  const data = await jsonRequest<{ goal: StandingGoal }>(`/api/goals/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
  return data.goal
}

export async function deleteGoal(id: string): Promise<void> {
  await jsonRequest<{ ok: boolean }>(`/api/goals/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function evaluateGoal(id: string): Promise<{
  goal: StandingGoal
  decision: WorthActingDecision
  action?: ActionLedgerItem | null
  evidenceHash?: string
  skippedStage0?: boolean
  briefing?: ProactiveBriefing
}> {
  return jsonRequest(`/api/goals/${encodeURIComponent(id)}/evaluate`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

/* ---------- Outbound Push Channels (v3) ---------- */
export async function fetchOutboundChannels(): Promise<OutboundChannel[]> {
  try {
    const data = await jsonRequest<{ channels?: OutboundChannel[] }>('/api/outbound/channels')
    return Array.isArray(data.channels) ? data.channels : []
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === 401 || status === 404) return []
    throw error
  }
}

export async function createOutboundChannel(
  input: CreateOutboundChannel,
): Promise<OutboundChannel> {
  const data = await jsonRequest<{ channel: OutboundChannel }>('/api/outbound/channels', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.channel
}

export async function updateOutboundChannel(
  id: string,
  input: UpdateOutboundChannel,
): Promise<OutboundChannel> {
  const data = await jsonRequest<{ channel: OutboundChannel }>(
    `/api/outbound/channels/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  )
  return data.channel
}

export async function deleteOutboundChannel(id: string): Promise<void> {
  await jsonRequest<{ ok: boolean }>(`/api/outbound/channels/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function testOutboundChannel(id: string): Promise<{
  ok: boolean
  statusCode?: number
  error?: string
  channel?: OutboundChannel
}> {
  return jsonRequest(`/api/outbound/channels/${encodeURIComponent(id)}/test`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

/* ---------- AI Usage & Budget + Conversations (v3.6) ---------- */
export async function fetchAiUsageBudget(): Promise<AiUsageBudgetStatus | null> {
  try {
    return await jsonRequest<AiUsageBudgetStatus>('/api/proactive/ai-usage')
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === 401 || status === 404) return null
    return null
  }
}

export async function updateAiUsageBudget(
  patch: UpdateAiUsageBudget,
): Promise<AiUsageBudgetStatus> {
  return jsonRequest<AiUsageBudgetStatus>('/api/proactive/ai-usage', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export async function fetchRpdBudget(): Promise<RpdBudgetStatus | null> {
  return fetchAiUsageBudget()
}

export async function fetchDecisionGateStatus(): Promise<DecisionGateStatus | null> {
  try {
    return await jsonRequest<DecisionGateStatus>('/api/proactive/decision-gate')
  } catch {
    return null
  }
}

export async function fetchChatConversations(): Promise<ChatConversationSummary[]> {
  try {
    const data = await jsonRequest<{ conversations?: ChatConversationSummary[] }>(
      '/api/chat/conversations',
    )
    return Array.isArray(data.conversations) ? data.conversations : []
  } catch {
    return []
  }
}
