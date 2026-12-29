import type { GenerativeWidget } from '../../../../shared/generative-ui.ts'
export const agentDomains = ['shopping', 'personal', 'finance', 'workshop'] as const
export type AgentDomain = (typeof agentDomains)[number]

export type PersonalProfileSummary = {
  displayName?: string
  preferredAbbyBranch?: string
  shoppingAllergies?: string[]
  shoppingTastes?: string[]
  shoppingEquipment?: string[]
  preferredTransport?: string
  preferredOrigin?: string
  workshopInterests?: string[]
  workshopSchedule?: string
  workshopMaxBudgetVnd?: number
  attendedWorkshops?: string[]
  recentShoppingItems?: string[]
}

export type TurnScope = {
  ownerId: string
  conversationId: string
  requestId: string
  traceId: string
  focusRef?: string
  resetContext?: boolean
  homeResetId?: string
  personalProfile?: PersonalProfileSummary
  deadline?: number
  signal: AbortSignal
}

export type AgentTask = { domain: AgentDomain; goal: string }
export type AgentAction = {
  kind: string
  id?: string
  label?: string
  draft?: { title: string; startAt: string; endAt: string; location: string }
}
export type FinanceBasis = {
  walletRevision: number
  cases: { id: string; version: number }[]
  cartRevision?: number
}
export type AgentResponse = {
  financeBasis?: FinanceBasis
  finance?: unknown
  answer: string
  actions: AgentAction[]
  widgets?: GenerativeWidget[]
  calendarEpoch?: string
  calendarBasis?: { id: string; version: number }[]
}
export type TaskOutcome =
  | { domain: AgentDomain; status: 'ok'; response: AgentResponse }
  | {
      domain: AgentDomain
      status: 'unavailable'
      retryStatus?: 409 | 429 | 503
      retryAfter?: string
    }
