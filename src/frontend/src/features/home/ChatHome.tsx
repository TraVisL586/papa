import { WidgetRegistry } from '../../shared/genui/WidgetRegistry'
import {
  NdjsonWidgetEventSchema,
  ShoppingWidgetSnapshotSchema,
  type GenerativeWidget,
} from '../../shared/genui/types'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'
import { AgentActions, type AgentAction } from '../../shared/ui/AgentActions'
import { AssistantAnswer } from '../../shared/ui/AssistantAnswer'
import { Icon } from '../../shared/ui/Icon'
import { Mascot } from '../../shared/ui/Mascot'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import {
  updateAppointment,
  useAppointmentAttention,
  type Appointment,
} from '../appointments/Appointment'
import { AppointmentVoice, type VoiceAction } from '../appointments/AppointmentVoice'
import {
  calendarDisconnectedKey,
  useCalendarCapabilities,
} from '../appointments/calendar-capabilities'
import { enableRingtone } from '../appointments/ringtone'
import { loadShoppingUpdate } from '../shopping/watch'
import { isShoppingNavigation } from '../shopping/chat'
import { notifyShoppingChanged, shoppingChangeKey } from '../shopping/cart-events'
import { readNdjson } from '../../shared/ndjson'
import { FinanceSummary, type FinancePreview } from '../wallet/FinanceSummary'
import { ConversationHistory, type ConversationSummary } from './ConversationHistory'
import { ChatModes, readChatMode, type ChatMode } from './ChatModes'

type DraftTurn = {
  id: string
  message: string
  focusId?: string
  resetContext?: boolean
  clearFocus?: boolean
}

function visibleActionsForTurn(actions: AgentAction[], widgets?: GenerativeWidget[]) {
  if (!widgets?.length) return actions
  const hasFinanceWalletLink = widgets.some(
    (widget) =>
      (widget.type === 'finance.budget_bar' || widget.type === 'finance.spending_breakdown') &&
      widget.hitlActions?.some(
        (hitl) => hitl.kind === 'navigate' && !hitl.external && hitl.href === '/tai-chinh',
      ),
  )
  const hasShoppingLink = widgets.some(
    (widget) => widget.domain === 'shopping' && widget.hitlActions?.some(isShoppingNavigation),
  )
  const hasWorkshopLink = widgets.some(
    (widget) =>
      widget.domain === 'workshop' &&
      widget.hitlActions?.some(
        (hitl) => hitl.kind === 'navigate' && !hitl.external && hitl.href.startsWith('/workshop'),
      ),
  )
  const hasPersonalCalendarLink = widgets.some(
    (widget) =>
      widget.domain === 'personal' &&
      widget.hitlActions?.some(
        (hitl) => hitl.kind === 'navigate' && !hitl.external && hitl.href === '/ca-nhan',
      ),
  )
  const hasCalendarOAuthAction = widgets.some((widget) =>
    widget.hitlActions?.some(
      (hitl) => hitl.kind === 'oauth_connect' && hitl.provider === 'google_calendar',
    ),
  )
  const hasPersonalEventWidget = widgets.some(
    (widget) =>
      widget.type === 'personal.event_detail' || widget.type === 'personal.schedule_overview',
  )
  const createDiffWidgets = widgets.filter(
    (widget): widget is Extract<GenerativeWidget, { type: 'personal.calendar_diff' }> =>
      widget.type === 'personal.calendar_diff' && widget.data.operation === 'create',
  )
  const consumedCreateWidgets = new Set<number>()
  const changeDiffWidgets = widgets.filter(
    (widget): widget is Extract<GenerativeWidget, { type: 'personal.calendar_diff' }> =>
      widget.type === 'personal.calendar_diff' && widget.data.operation !== 'create',
  )

  return actions.filter((action) => {
    if (hasShoppingLink && action.kind === 'open-shopping') return false
    if (hasFinanceWalletLink && action.kind === 'open-finance' && !action.id) return false
    if (hasWorkshopLink && action.kind === 'open-workshop' && !action.id) return false
    if (
      action.kind === 'open-finance-case' &&
      widgets.some(
        (widget) => widget.type === 'finance.repayment_card' && widget.data.caseId === action.id,
      )
    )
      return false
    if (hasPersonalCalendarLink && action.kind === 'open-calendar' && !action.id) return false
    if (hasCalendarOAuthAction && action.kind === 'connect-calendar') return false
    if (hasPersonalEventWidget && action.kind === 'appointment') return false
    if (action.kind === 'create-calendar-event' && action.draft) {
      const draftTitle = action.draft.title?.trim()
      const draftStart = action.draft.start
        ? Date.parse(
            /Z|[+-]\d{2}:?\d{2}$/.test(action.draft.start)
              ? action.draft.start
              : action.draft.start + '+07:00',
          )
        : NaN
      const matchIndex = createDiffWidgets.findIndex((widget, index) => {
        if (consumedCreateWidgets.has(index)) return false
        const after = widget.data.after
        if (!after || (draftTitle && after.title !== draftTitle)) return false
        if (Number.isFinite(draftStart) && Date.parse(after.startAt) !== draftStart) return false
        return true
      })
      if (matchIndex >= 0) {
        consumedCreateWidgets.add(matchIndex)
        return false
      }
    }
    if (action.kind === 'change-calendar-event') {
      const matched = changeDiffWidgets.some(
        (widget) =>
          widget.data.caseId === action.id &&
          (!action.proposal || widget.data.operation === action.proposal.operation),
      )
      if (matched) return false
    }
    return true
  })
}

function supersededWidgetsForTurn(
  turn: Turn,
  calendarDraftRevisions: Map<string, string>,
): Set<string> | undefined {
  const widgets = turn.response.widgets
  if (!widgets?.length) return undefined
  const ids = new Set<string>()
  const createSuperseded = turn.response.actions
    .filter((action) => action.kind === 'create-calendar-event')
    .some((action) => {
      const newest = calendarDraftRevisions.get(action.draftGroup ?? turn.id)
      return Boolean(newest && newest !== turn.id)
    })
  for (const widget of widgets) {
    if (widget.type !== 'personal.calendar_diff') continue
    if (widget.data.operation === 'create') {
      if (createSuperseded) ids.add(widget.id)
    } else if (widget.data.caseId) {
      const newest = calendarDraftRevisions.get('edit:' + widget.data.caseId)
      if (newest && newest !== turn.id) ids.add(widget.id)
    }
  }
  return ids.size ? ids : undefined
}

function ReplyProgress({ label }: { label: string }) {
  return (
    <div className="reply-progress">
      <span className="reply-progress-mascot" aria-hidden="true">
        <Mascot variant="avatar" />
      </span>
      <span role="status" aria-atomic="true">
        {label}
      </span>
    </div>
  )
}

type ShoppingLive = { taskId: string; progress?: string; answer?: string }
type Turn = DraftTurn & {
  createdAt: string
  response: {
    route?: string
    answer: string
    actions: AgentAction[]
    shopping?: unknown
    finance?: FinancePreview
    widgets?: GenerativeWidget[]
  }
}

type ThreadItem = { id: string; at: string } & ({ turn: Turn } | { appointment: Appointment })

const defaultConversation = '00000000-0000-0000-0000-000000000000'

function isUuid(value: string | null | undefined): value is string {
  return Boolean(value && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value))
}

export function readConversationId(querySearch: string) {
  const selected = new URLSearchParams(querySearch).get('conversation')
  return isUuid(selected) ? selected.toLowerCase() : defaultConversation
}

function conversationHref(id: string) {
  if (id.startsWith('shopping:'))
    return '/mua-sam?conversation=' + encodeURIComponent(id.slice('shopping:'.length))
  const query = new URLSearchParams()
  if (id !== defaultConversation) query.set('conversation', id)
  return '/' + (query.size ? '?' + query.toString() : '')
}

export function newHomeChatHref() {
  return conversationHref(crypto.randomUUID())
}

function readTrialReminderId(querySearch: string) {
  const fromQuery = new URLSearchParams(querySearch).get('nhac-thu')
  return isUuid(fromQuery) ? fromQuery : null
}

function latestAppointmentAt(appointment: Appointment): string {
  const candidates = [
    appointment.decision?.decidedAt,
    appointment.callStatusAt,
    appointment.departureNoticeAt,
    appointment.noticeAt,
    appointment.urgentAt,
    appointment.remindedAt,
  ]
  let latestMs = -Infinity
  let latestIso = ''
  for (const candidate of candidates) {
    if (!candidate) continue
    const ms = Date.parse(candidate)
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms
      latestIso = candidate
    }
  }
  return latestIso
}

function persistDraft(key: string, value: string) {
  try {
    if (value) sessionStorage.setItem(key + ':draft', value)
    else sessionStorage.removeItem(key + ':draft')
  } catch {
    /* The composer remains usable without browser storage. */
  }
}

function restoreOutbox(scope: string, history: Turn[]): DraftTurn[] {
  try {
    const pending: DraftTurn[] = JSON.parse(sessionStorage.getItem(scope) ?? '[]')
    const delivered = new Set(history.map((turn) => turn.id))
    return pending.filter((turn) => !delivered.has(turn.id))
  } catch {
    return []
  }
}

function voiceCallKey(item: Pick<Appointment, 'id' | 'version'>) {
  return `${item.id}:${item.version}`
}

function isUrgentIncomingCall(item: Appointment) {
  return Boolean(
    item.urgentAt &&
    item.remindEnabled &&
    !item.callStatus &&
    !item.decision &&
    item.voiceAvailable &&
    item.ringUntil &&
    Date.parse(item.ringUntil) > Date.now(),
  )
}

function dispatchUatAppointmentAction(detail: {
  callStatus?: 'answered' | 'declined'
  decisionAction?: string | null
}) {
  window.dispatchEvent(new CustomEvent('papa-demo-appointment-action', { detail }))
}

export function ChatHome({
  appointmentId,
  conversationId = readConversationId(location.search),
  appointmentTrial,
}: {
  appointmentId?: string
  conversationId?: string
  appointmentTrial?: { enabled: boolean; voice: boolean }
}) {
  const chatApi = '/api/chat?conversationId=' + conversationId
  const conversationQuery = new URL(conversationHref(conversationId), location.origin).search
  const isMainConversation = conversationId === defaultConversation
  const [message, setMessage] = useState('')
  const [history, setHistory] = useState<Turn[]>([])
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [mode, setMode] = useState<ChatMode | undefined>()
  const [modeTransition, setModeTransition] = useState(false)
  const greetingMascot = useRef<HTMLSpanElement>(null)
  const [pending, setPending] = useState<DraftTurn[]>([])
  const [partials, setPartials] = useState<{ turnId: string; domain: string; answer?: string }[]>(
    [],
  )
  const [shoppingWidgets, setShoppingWidgets] = useState<Record<string, GenerativeWidget[]>>({})
  const [homeLive, setHomeLive] = useState<{ message?: string; answer?: string }>()
  const [shoppingLive, setShoppingLive] = useState<ShoppingLive>()
  const [liveWidgets, setLiveWidgets] = useState<Record<string, GenerativeWidget[]>>({})
  const [failed, setFailed] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [outboxKey, setOutboxKey] = useState('')
  const outboxKeyRef = useRef('')
  outboxKeyRef.current = outboxKey
  const ready = Boolean(outboxKey)
  const [loadError, setLoadError] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [update, setUpdate] = useState<Awaited<ReturnType<typeof loadShoppingUpdate>>>(null)
  const [trialReminderId, setTrialReminderId] = useState<string | null>(() =>
    readTrialReminderId(location.search),
  )
  const [localAttentionIds, setLocalAttentionIds] = useState<string[]>([])
  const { items: appointmentAttention, update: updateAppointmentState } = useAppointmentAttention(
    ready,
    trialReminderId,
  )
  const [activeVoice, setActiveVoice] = useState<Appointment | null>(null)
  const [closedVoiceKeys, setClosedVoiceKeys] = useState<string[]>([])
  const [voiceNotice, setVoiceNotice] = useState('')
  const [openedId, setOpenedId] = useState<string | undefined>(appointmentId)
  const [openedAppointment, setOpenedAppointment] = useState<Appointment | null>(null)
  const [openedLoading, setOpenedLoading] = useState(Boolean(appointmentId))
  const [openedError, setOpenedError] = useState('')
  const [context, setContext] = useState<{ id: string; title: string } | null>(
    appointmentId ? { id: appointmentId, title: 'Cuộc hẹn đang mở' } : null,
  )
  const resetContext = useRef(false)
  const clearFocus = useRef(false)
  const interaction = useRef(0)
  const [unseen, setUnseen] = useState(false)
  const rememberLocalAttention = (id: string) => {
    setLocalAttentionIds((ids) => (ids.includes(id) ? ids : [...ids, id]))
  }
  useEffect(() => {
    try {
      sessionStorage.removeItem('papa-demo:trial-reminder')
    } catch {
      /* Purge legacy cross-chat key if present. */
    }
  }, [])
  useEffect(() => {
    const onTrialScheduled = (event: Event) => {
      const caseId = (event as CustomEvent<{ caseId?: unknown }>).detail?.caseId
      if (typeof caseId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(caseId))
        return
      clearFocus.current = false
      resetContext.current = false
      setClosedVoiceKeys((keys) => keys.filter((key) => !key.startsWith(`${caseId}:`)))
      setActiveVoice(null)
      setVoiceNotice('')
      rememberLocalAttention(caseId)
      setTrialReminderId(caseId)
      const url = new URL(location.href)
      url.searchParams.set('nhac-thu', caseId)
      window.history.replaceState(null, '', url)
      window.dispatchEvent(new Event('papa-attention-refresh'))
    }
    window.addEventListener('papa-demo-trial-scheduled', onTrialScheduled)
    return () => window.removeEventListener('papa-demo-trial-scheduled', onTrialScheduled)
  }, [])
  useEffect(() => {
    if (!trialReminderId || clearFocus.current) return
    const matched = appointmentAttention.find((item) => item.id === trialReminderId)
    if (!matched) return
    setContext((current) => {
      if (!current) return { id: matched.id, title: matched.event.title }
      if (current.id === matched.id && current.title === 'Cuộc hẹn đang mở')
        return { id: matched.id, title: matched.event.title }
      return current
    })
  }, [trialReminderId, appointmentAttention])
  const trialAppointment = appointmentAttention.find((item) => item.id === trialReminderId)
  const trialNeedsChoice = Boolean(
    appointmentTrial?.enabled &&
    trialAppointment &&
    !trialAppointment.decision &&
    (trialAppointment.callStatus === 'answered' ||
      trialAppointment.callStatus === 'missed' ||
      trialAppointment.callStatus === 'declined' ||
      trialAppointment.departureNoticeAt ||
      (trialAppointment.remindedAt && !trialAppointment.voiceAvailable)),
  )
  const trialCompleted = Boolean(
    appointmentTrial?.enabled &&
    trialAppointment?.widgets?.length &&
    Boolean(trialAppointment.decision),
  )
  function selectCase(id: string, title: string) {
    interaction.current++
    setContext({ id, title })
    resetContext.current = false
    clearFocus.current = false
  }

  function releaseCase() {
    interaction.current++
    setContext(null)
    setOpenedId(undefined)
    setOpenedAppointment(null)
    setOpenedLoading(false)
    setOpenedError('')
    if (trialReminderId) setTrialReminderId(null)
    if (location.pathname.startsWith('/ca-nhan/cuoc-hen/'))
      window.history.replaceState(null, '', '/' + conversationQuery)
    else if (new URLSearchParams(location.search).has('nhac-thu')) {
      const url = new URL(location.href)
      url.searchParams.delete('nhac-thu')
      window.history.replaceState(null, '', url)
    }
    clearFocus.current = true
  }

  useEffect(() => {
    if (!openedId) {
      setOpenedLoading(false)
      setOpenedAppointment(null)
      setOpenedError('')
      return
    }
    const controller = new AbortController()
    setOpenedLoading(true)
    setOpenedError('')
    fetch('/api/appointments/cases/' + encodeURIComponent(openedId), { signal: controller.signal })
      .then(async (response) => {
        if (controller.signal.aborted) return
        if (response.status === 404) {
          setOpenedAppointment(null)
          setOpenedError('Cuộc hẹn không còn mở được trong phiên này.')
          return
        }
        if (!response.ok) throw new Error()
        const next: Appointment = await response.json()
        if (!controller.signal.aborted) {
          setOpenedAppointment(next)
          setContext((current) =>
            current?.id === next.id || !current
              ? { id: next.id, title: next.event.title }
              : current,
          )
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setOpenedError('Mình chưa tải được thông tin cuộc hẹn.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setOpenedLoading(false)
      })
    return () => controller.abort()
  }, [openedId, loadAttempt])

  const messageInput = useRef<HTMLInputElement>(null)
  const draft = useRef<string | null>(null)
  const draftSaveTimer = useRef<number | undefined>(undefined)
  const current = pending[0]
  const conversationStatus = !ready
    ? loadError
      ? 'error'
      : 'loading'
    : current && !failed
      ? 'replying'
      : 'ready'
  const recentConversations = conversations.map((conversation) =>
    conversation.id === defaultConversation
      ? { ...conversation, title: 'Hội thoại chính' }
      : conversation,
  )
  if (ready && !recentConversations.some((item) => item.id === conversationId)) {
    recentConversations.unshift({
      id: conversationId,
      ...(mode ? { mode } : {}),
      title:
        conversationId === defaultConversation
          ? 'Hội thoại chính'
          : history[0]?.message.slice(0, 60) || 'Hội thoại mới',
    })
  }
  if (ready && !recentConversations.some((item) => item.id === defaultConversation)) {
    recentConversations.push({ id: defaultConversation, title: 'Hội thoại chính' })
  }
  function updateDraft(value: string, immediate = false) {
    draft.current = value
    setMessage(value)
    window.clearTimeout(draftSaveTimer.current)
    if (!outboxKey) return
    if (immediate) persistDraft(outboxKey, value)
    else draftSaveTimer.current = window.setTimeout(() => persistDraft(outboxKey, value), 250)
  }
  useEffect(
    () => () => {
      window.clearTimeout(draftSaveTimer.current)
      if (outboxKey && draft.current !== null) persistDraft(outboxKey, draft.current)
    },
    [outboxKey],
  )
  const conversationEnd = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const nearEnd = useRef(true)
  const calendarDraftRevisions = useMemo(() => {
    const map = new Map<string, string>()
    for (const turn of history) {
      const hasDiffWidget = Boolean(
        turn.response.widgets?.some((w) => w.type === 'personal.calendar_diff'),
      )
      for (const action of turn.response.actions) {
        if (action.kind === 'create-calendar-event' && (action.draft || hasDiffWidget)) {
          map.set(action.draftGroup ?? turn.id, turn.id)
        }
        if (action.kind === 'change-calendar-event' && (action.proposal || hasDiffWidget)) {
          map.set('edit:' + action.id, turn.id)
        }
      }
    }
    return map
  }, [history])
  const calendarCapabilities = useCalendarCapabilities(ready && calendarDraftRevisions.size > 0)

  const attentionItems = useMemo(
    () =>
      appointmentAttention.filter(
        (item) =>
          item.event.status !== 'cancelled' &&
          item.id !== openedAppointment?.id &&
          Boolean(item.widgets?.length) &&
          (isMainConversation ||
            item.id === trialReminderId ||
            localAttentionIds.includes(item.id)),
      ),
    [
      appointmentAttention,
      openedAppointment?.id,
      isMainConversation,
      trialReminderId,
      localAttentionIds,
    ],
  )

  const thread = useMemo<ThreadItem[]>(() => {
    const items: ThreadItem[] = [
      ...history.map((turn) => ({ id: turn.id, at: turn.createdAt, turn })),
      ...attentionItems.map((appointment) => ({
        id: 'notice-' + appointment.id,
        appointment,
        at: latestAppointmentAt(appointment),
      })),
    ]
    const parseMs = (value: string) => {
      const ms = Date.parse(value)
      return Number.isFinite(ms) ? ms : 0
    }
    items.sort((a, b) => parseMs(a.at) - parseMs(b.at))
    return items
  }, [history, attentionItems])
  const latestCaseCardOwner = useMemo(() => {
    const map = new Map<string, string>()
    for (const entry of thread) {
      if ('appointment' in entry) {
        for (const widget of entry.appointment.widgets ?? []) {
          if (widget.type === 'personal.event_detail' || widget.type === 'personal.ride_progress') {
            map.set(widget.data.caseId ?? entry.appointment.id, entry.id)
          }
        }
      } else {
        for (const widget of entry.turn.response.widgets ?? []) {
          if (
            (widget.type === 'personal.event_detail' || widget.type === 'personal.ride_progress') &&
            widget.data.caseId
          ) {
            map.set(widget.data.caseId, entry.id)
          }
        }
      }
    }
    if (openedAppointment?.widgets?.length) {
      for (const widget of openedAppointment.widgets) {
        if (widget.type === 'personal.event_detail' || widget.type === 'personal.ride_progress') {
          map.set(widget.data.caseId ?? openedAppointment.id, '__opened__')
        }
      }
    }
    return map
  }, [thread, openedAppointment])
  const lastItem = thread.at(-1)
  const activeConversation = Boolean(
    openedId ||
    openedAppointment ||
    attentionItems.length ||
    history.length ||
    pending.length ||
    trialReminderId,
  )

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      try {
        const response = await fetch(chatApi, { signal })
        if (!response.ok) throw new Error()
        const { turns, scope, mode: storedMode, conversations: summaries } = await response.json()
        if (!signal.aborted) {
          const key =
            'papa-outbox:' +
            scope +
            (conversationId !== defaultConversation ? ':' + conversationId : '')
          setConversations(summaries ?? [])
          setMode(turns.length ? readChatMode(storedMode) : undefined)
          if (draft.current !== null) persistDraft(key, draft.current)
          else {
            try {
              draft.current = sessionStorage.getItem(key + ':draft') ?? ''
              setMessage(draft.current)
            } catch {
              /* The composer remains usable without browser storage. */
            }
          }
          if (!appointmentId) {
            try {
              const rawFocus = sessionStorage.getItem(key + ':focus')
              let restored: { id: string; title: string } | null = null
              if (rawFocus?.startsWith('{')) {
                const parsed = JSON.parse(rawFocus) as { id?: unknown; title?: unknown }
                if (typeof parsed.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(parsed.id)) {
                  restored = {
                    id: parsed.id,
                    title:
                      typeof parsed.title === 'string' && parsed.title.trim()
                        ? parsed.title.trim()
                        : 'Cuộc hẹn đang mở',
                  }
                }
              } else if (rawFocus && /^[A-Za-z0-9_-]{1,128}$/.test(rawFocus)) {
                restored = { id: rawFocus, title: 'Cuộc hẹn đang mở' }
              }
              if (restored) {
                const typedTurns = turns as Turn[]
                const matchedInTurns = typedTurns.some(
                  (turn) =>
                    turn.focusId === restored!.id ||
                    turn.response.actions?.some(
                      (action) => action.kind === 'appointment' && action.id === restored!.id,
                    ) ||
                    turn.response.widgets?.some(
                      (w) => 'caseId' in w.data && w.data.caseId === restored!.id,
                    ),
                )
                const actionLabel = typedTurns
                  .flatMap((turn) => turn.response.actions ?? [])
                  .find(
                    (action): action is Extract<AgentAction, { kind: 'appointment' }> =>
                      action.kind === 'appointment' && action.id === restored!.id,
                  )?.label
                if (matchedInTurns || Boolean(trialReminderId && trialReminderId === restored.id)) {
                  setContext({ id: restored.id, title: actionLabel || restored.title })
                } else {
                  sessionStorage.removeItem(key + ':focus')
                }
              }
            } catch {
              /* History remains usable without browser storage. */
            }
          }
          setHistory(turns)
          setPending((current) => [...restoreOutbox(key, turns), ...current].slice(0, 20))
          setOutboxKey(key)
          setLoadError(false)
        }
      } catch {
        if (!signal.aborted) setLoadError(true)
      }
    }
    void load()
    return () => controller.abort()
  }, [loadAttempt, appointmentId, conversationId, chatApi])

  useEffect(() => {
    if (!ready) return
    const url = new URL(location.href)
    const prefillText = url.searchParams.get('prefill')
    const sendText = url.searchParams.get('send')
    const focusParam = url.searchParams.get('focusId')
    const hasCompose = url.searchParams.get('compose') === '1'
    if (!hasCompose && !prefillText && !sendText && !focusParam) return
    const validFocus =
      focusParam && /^[A-Za-z0-9_-]{1,128}$/.test(focusParam) ? focusParam : undefined
    if (validFocus) selectCase(validFocus, 'Cuộc hẹn đang mở')
    if (sendText) {
      setPending((turns) =>
        turns.length < 20
          ? [...turns, { id: crypto.randomUUID(), message: sendText, focusId: validFocus }]
          : turns,
      )
    } else if (prefillText) {
      updateDraft(prefillText, true)
    }
    url.searchParams.delete('compose')
    url.searchParams.delete('prefill')
    url.searchParams.delete('send')
    url.searchParams.delete('focusId')
    window.history.replaceState(null, '', url)
    if (!sendText) messageInput.current?.focus({ preventScroll: true })
  }, [ready])

  useEffect(() => {
    const onPrefill = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text
      if (typeof text === 'string' && text.trim()) {
        window.clearTimeout(draftSaveTimer.current)
        draft.current = text
        setMessage(text)
        if (outboxKeyRef.current) persistDraft(outboxKeyRef.current, text)
        messageInput.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('papa:prefill-prompt', onPrefill)
    return () => window.removeEventListener('papa:prefill-prompt', onPrefill)
  }, [])

  useEffect(() => {
    if (!outboxKey) return
    try {
      if (context) sessionStorage.setItem(outboxKey + ':focus', JSON.stringify(context))
      else sessionStorage.removeItem(outboxKey + ':focus')
    } catch {
      /* The backend still restores focus from prior chat turns. */
    }
  }, [outboxKey, context])

  // Re-read the owned history after another tab revokes Calendar. Never overwrite a turn in flight.
  useEffect(() => {
    if (!ready || current) return
    const controller = new AbortController()
    async function refresh() {
      if (document.hidden) return
      try {
        const response = await fetch(chatApi, { signal: controller.signal })
        if (!response.ok) return
        const view = await response.json()
        if (
          controller.signal.aborted ||
          'papa-outbox:' +
            view.scope +
            (conversationId !== defaultConversation ? ':' + conversationId : '') !==
            outboxKey
        )
          return
        setHistory(view.turns)
        setConversations(view.conversations ?? [])
        if (view.turns.length) setMode(readChatMode(view.mode))
      } catch {
        /* A failed refresh leaves the current conversation readable. */
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === calendarDisconnectedKey || event.key === shoppingChangeKey) void refresh()
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('storage', onStorage)
    window.addEventListener('pageshow', refresh)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pageshow', refresh)
    }
  }, [ready, current, outboxKey, chatApi, conversationId])

  useEffect(() => {
    if (!outboxKey) return
    try {
      if (pending.length) sessionStorage.setItem(outboxKey, JSON.stringify(pending))
      else sessionStorage.removeItem(outboxKey)
    } catch {
      /* The current page can still deliver messages. */
    }
  }, [outboxKey, pending])

  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    async function load() {
      if (document.hidden) return
      try {
        const next = await loadShoppingUpdate(controller.signal)
        if (!controller.signal.aborted) setUpdate(next)
      } catch {
        /* Updates are also available in the inbox. */
      }
    }
    void load()
    document.addEventListener('visibilitychange', load)
    window.addEventListener('papa:cart-refresh', load)
    window.addEventListener('papa:attention-refresh', load)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', load)
      window.removeEventListener('papa:cart-refresh', load)
      window.removeEventListener('papa:attention-refresh', load)
    }
  }, [ready])

  useEffect(() => {
    if (!ready || !current || failed) return
    const controller = new AbortController()
    async function send(turn: DraftTurn) {
      const selectionAtSend = interaction.current
      setPartials([])
      setLiveWidgets({})
      setShoppingLive(undefined)
      setShoppingWidgets({})
      setHomeLive(undefined)
      try {
        for (let attempt = 0; attempt < 7; attempt++) {
          const response = await fetch('/api/chat', {
            ...post({ ...turn, conversationId, ...(mode ? { mode } : {}) }),
            headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
            signal: controller.signal,
          })
          const delivered = response.headers.get('Content-Type')?.includes('application/x-ndjson')
            ? await readNdjson<{ status: number; payload?: Turn; retryAfter?: string }>(
                response,
                (event) => {
                  if (event.type === 'widget') {
                    const frame = NdjsonWidgetEventSchema.safeParse(event)
                    if (
                      frame.success &&
                      frame.data.type === 'widget' &&
                      frame.data.turnId === turn.id &&
                      !controller.signal.aborted
                    ) {
                      const widget = frame.data.widget
                      setLiveWidgets((all) => ({
                        ...all,
                        [turn.id]: [
                          ...(all[turn.id] ?? []).filter((old) => old.id !== widget.id),
                          widget,
                        ].slice(-3),
                      }))
                    }
                  }
                  if (
                    event.type === 'task' &&
                    typeof event.domain === 'string' &&
                    !controller.signal.aborted
                  ) {
                    if (event.domain === 'shopping') setShoppingLive(undefined)
                    setHomeLive({ message: 'Đang tổng hợp kết quả…' })
                    const answer = typeof event.answer === 'string' ? event.answer : undefined
                    setPartials((items) => [
                      ...items,
                      { turnId: turn.id, domain: event.domain, answer },
                    ])
                  }
                  if (event.type === 'home-update' && !controller.signal.aborted) {
                    const { message, text } = event.event
                    setHomeLive((previous) =>
                      typeof text === 'string'
                        ? {
                            message: 'Đang viết câu trả lời…',
                            answer: (previous?.answer ?? '') + text,
                          }
                        : { ...previous, message },
                    )
                  }
                  if (event.type === 'shopping-update' && !controller.signal.aborted) {
                    const { taskId, event: update } = event
                    if (update.type === 'widgets') {
                      const snapshot = ShoppingWidgetSnapshotSchema.safeParse(event)
                      if (snapshot.success) {
                        setShoppingWidgets((all) => ({
                          ...all,
                          [snapshot.data.taskId]: snapshot.data.event.widgets,
                        }))
                      }
                      return
                    }
                    setShoppingLive((previous) => {
                      const current: ShoppingLive =
                        previous?.taskId === taskId && previous ? previous : { taskId }
                      switch (update.type) {
                        case 'progress':
                          return { ...current, progress: update.message }
                        case 'text-delta':
                          return { ...current, answer: (current.answer ?? '') + update.text }
                        case 'answer':
                          return { ...current, answer: update.text }
                        default:
                          return current
                      }
                    })
                  }
                  if (event.type === 'result') {
                    setLiveWidgets({})
                    return {
                      status: event.status,
                      payload: event.payload,
                      retryAfter: event.retryAfter,
                    }
                  }
                },
              )
            : {
                status: response.status,
                payload: response.ok ? ((await response.json()) as Turn) : undefined,
                retryAfter: response.headers.get('Retry-After') ?? undefined,
              }
          if (delivered.status === 429 && attempt < 6) {
            setRetrying(true)
            const wait = Number(delivered.retryAfter) || attempt + 1
            await new Promise((resolve) =>
              window.setTimeout(resolve, 1000 * Math.min(30, Math.max(1, wait))),
            )
            if (controller.signal.aborted) return
            setPartials([])
            setLiveWidgets({})
            setShoppingLive(undefined)
            setShoppingWidgets({})
            setHomeLive(undefined)
            continue
          }
          const saved = delivered.payload
          if (delivered.status !== 200 || !saved) throw new Error()
          if (controller.signal.aborted) return
          setRetrying(false)
          setLiveWidgets({})
          setShoppingLive(undefined)
          setShoppingWidgets({})
          setHomeLive(undefined)
          setHistory((turns) =>
            turns.some((item) => item.id === saved.id) ? turns : [...turns, saved].slice(-64),
          )
          setConversations((items) => {
            const active = items.find((item) => item.id === conversationId) ?? {
              id: conversationId,
              title: saved.message.slice(0, 60),
              ...(mode ? { mode } : {}),
            }
            return [active, ...items.filter((item) => item.id !== conversationId)].slice(0, 30)
          })
          setPending((turns) => turns.filter((item) => item.id !== turn.id))
          if (saved.response.shopping) notifyShoppingChanged()
          window.dispatchEvent(
            new CustomEvent('papa-demo-chat-sent', {
              detail: {
                route: saved.response.route ?? 'general',
                message: saved.message,
                focusId: turn.focusId ?? null,
                hasRecipe:
                  Boolean((saved.response.shopping as { recipe?: unknown } | undefined)?.recipe) ||
                  Boolean(
                    saved.response.widgets?.some(
                      (widget) => widget.type === 'shopping.cart_planner',
                    ),
                  ),
                hasAppointment:
                  saved.response.actions.some((action) => action.kind === 'appointment') ||
                  Boolean(saved.response.widgets?.some((widget) => widget.domain === 'personal')),
                hasPersonalSchedule: Boolean(
                  saved.response.widgets?.some(
                    (widget) =>
                      widget.type === 'personal.schedule_overview' ||
                      widget.type === 'personal.event_detail',
                  ),
                ),
                hasPersonalCalendarDiff: Boolean(
                  saved.response.widgets?.some(
                    (widget) => widget.type === 'personal.calendar_diff',
                  ),
                ),
              },
            }),
          )
          const matches = saved.response.actions.filter((action) => action.kind === 'appointment')
          const creatingCalendar = saved.response.actions.some(
            (action) => action.kind === 'create-calendar-event',
          )
          if (
            saved.response.route === 'personal' &&
            matches.length === 1 &&
            selectionAtSend === interaction.current &&
            !resetContext.current &&
            !clearFocus.current
          ) {
            setContext({ id: matches[0].id, title: matches[0].label })
          } else if (
            (creatingCalendar || (saved.response.route && saved.response.route !== 'personal')) &&
            turn.focusId &&
            selectionAtSend === interaction.current
          ) {
            if (location.pathname.startsWith('/ca-nhan/cuoc-hen/'))
              window.history.replaceState(null, '', '/' + conversationQuery)
            setContext((old) => (old?.id === turn.focusId ? null : old))
            setOpenedId((old) => (old === turn.focusId ? undefined : old))
          }
          return
        }
      } catch {
        if (!controller.signal.aborted) {
          setRetrying(false)
          setFailed(true)
        }
      }
    }
    void send(current)
    return () => {
      controller.abort()
      setLiveWidgets({})
      setShoppingWidgets({})
    }
  }, [ready, current, failed])

  useEffect(() => {
    if (
      !openedId &&
      nearEnd.current &&
      (history.length || pending.length || attentionItems.length || voiceNotice)
    ) {
      conversationEnd.current?.scrollIntoView({ block: 'nearest' })
    } else if (!nearEnd.current && lastItem) {
      setUnseen(true)
    }
  }, [
    lastItem?.id,
    lastItem?.at,
    attentionItems,
    voiceNotice,
    pending,
    failed,
    partials,
    liveWidgets,
    shoppingWidgets,
    shoppingLive,
    homeLive,
  ])

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (modeTransition) return
    const text = draft.current?.trim()
    if (!text || pending.length >= 20) return
    const turn: DraftTurn = {
      id: crypto.randomUUID(),
      message: text,
      focusId: context?.id,
      resetContext: resetContext.current || undefined,
      clearFocus: clearFocus.current || undefined,
    }
    resetContext.current = false
    clearFocus.current = false
    updateDraft('', true)
    nearEnd.current = true
    setPending((turns) => [...turns, turn])
  }

  const sendWidgetPrompt = (prompt: string, focusId?: string) => {
    if (pending.length < 20)
      setPending((turns) => [...turns, { id: crypto.randomUUID(), message: prompt, focusId }])
  }

  const prefillWidgetPrompt = (prompt: string, focusId?: string) => {
    if (focusId) selectCase(focusId, 'Cuộc hẹn đang mở')
    updateDraft(prompt)
    messageInput.current?.focus()
  }

  const urgentCall = appointmentAttention.find(
    (item) => isUrgentIncomingCall(item) && !closedVoiceKeys.includes(voiceCallKey(item)),
  )
  useEffect(() => {
    if (urgentCall && !activeVoice) {
      setActiveVoice(urgentCall)
      setVoiceNotice('')
    }
  }, [urgentCall, activeVoice])
  const voiceItem = activeVoice
    ? (appointmentAttention.find((item) => item.id === activeVoice.id) ?? activeVoice)
    : urgentCall
  const voiceAllowed: VoiceAction[] = voiceItem
    ? [
        ...new Set<VoiceAction>([
          'acknowledge',
          ...(voiceItem.plan?.choices ?? ['other']),
          'cancel',
        ]),
      ]
    : ['acknowledge', 'other', 'cancel']
  const voiceExpired = Boolean(
    voiceItem &&
    ((voiceItem.choiceExpiresAt && Date.parse(voiceItem.choiceExpiresAt) <= Date.now()) ||
      (voiceItem.event.startAt && Date.parse(voiceItem.event.startAt) <= Date.now())),
  )
  const voiceTextOnly = Boolean(
    voiceItem && (voiceItem.callStatus === 'declined' || voiceItem.callStatus === 'missed'),
  )
  const voiceEnabled = Boolean(
    voiceItem && voiceItem.voiceAvailable && !voiceItem.decision && !voiceExpired && !voiceTextOnly,
  )

  function applyAppointmentUpdate(updated: Appointment) {
    updateAppointmentState(updated)
    setActiveVoice((current) => (current?.id === updated.id ? updated : current))
    setOpenedAppointment((current) => (current?.id === updated.id ? updated : current))
    if (updated.decision && updated.decision.by !== 'agent') setVoiceNotice('')
  }
  useEffect(() => {
    const onCardAction = (event: Event) => {
      const via = (event as CustomEvent<{ via?: unknown }>).detail?.via
      if (via === 'card') setVoiceNotice('')
    }
    window.addEventListener('papa-demo-appointment-action', onCardAction)
    return () => window.removeEventListener('papa-demo-appointment-action', onCardAction)
  }, [])

  return (
    <main
      className="overview"
      onPointerDownCapture={enableRingtone}
      onKeyDownCapture={enableRingtone}
    >
      <ConversationHistory
        conversations={recentConversations}
        selectedId={conversationId}
        status={conversationStatus}
        hrefFor={conversationHref}
        onNew={() =>
          window.dispatchEvent(new CustomEvent('papa:navigate', { detail: newHomeChatHref() }))
        }
      />
      <div
        className="overview-content"
        ref={scroller}
        onScroll={() => {
          const panel = scroller.current
          if (panel) {
            nearEnd.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 96
            if (nearEnd.current) setUnseen(false)
          }
        }}
      >
        <div className="overview-inner">
          {!activeConversation && (
            <>
              <div className="overview-welcome">
                <h1 className="overview-greeting">Hôm nay mình có thể giúp gì?</h1>
                <span className="chat-mode-mascot" ref={greetingMascot}>
                  <Mascot variant="greeting" />
                </span>
              </div>
              <ChatModes
                mascot={greetingMascot}
                onTransition={setModeTransition}
                onNavigate={(page) =>
                  window.dispatchEvent(new CustomEvent('papa:navigate', { detail: page }))
                }
              />
            </>
          )}
          {ready && !activeConversation && (
            <div className="prompts home-prompts">
              {[
                'Hôm nay mình có lịch gì?',
                'Cuối tuần mình rảnh lúc nào để đi sự kiện?',
                'Kiểm tra giỏ Abby giúp mình',
              ].map((question) => (
                <button
                  key={question}
                  className="secondary"
                  disabled={modeTransition}
                  onClick={() => {
                    setPending((turns) => [
                      ...turns,
                      { id: crypto.randomUUID(), message: question },
                    ])
                  }}
                >
                  {question}
                </button>
              ))}
            </div>
          )}
          {trialReminderId && !appointmentAttention.some((item) => item.id === trialReminderId) && (
            <div className="call-demo">
              <p role="status" data-trial-scheduled="true">
                Đã hẹn lời nhắc thử. Cứ để Home mở, PAPA sẽ báo ở đây khi đến giờ nhắc.
              </p>
              <a className="secondary-link" href="/hoat-dong-nen">
                Xem tiến độ
              </a>
            </div>
          )}
          {update && (
            <article className="overview-update" aria-label="Cập nhật Abby">
              <Icon name="bag" />
              <div>
                <h2>{update.title}</h2>
                <p>
                  {update.branch} · <SourceLabel source={update.source} />
                </p>
                <p className="update-detail">{update.body.replace(/^\[Tồn thử\]\s*/, '')}</p>
              </div>
              <a className="primary-link" href={update.path}>
                Xem giỏ →
              </a>
            </article>
          )}
          <section
            className="agent-conversation"
            aria-label="Cuộc trò chuyện với PAPA"
            data-demo-appointment-trial-completed={trialCompleted ? '' : undefined}
          >
            {openedError && <p role="status">{openedError}</p>}
            {openedId && !openedError && (openedLoading || openedAppointment !== null) && (
              <section className="turn agent-update" aria-label="Cuộc hẹn đang mở">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <strong>Cuộc hẹn đang mở</strong>
                  <button type="button" className="secondary" onClick={releaseCase}>
                    Đóng
                  </button>
                </div>
                {openedAppointment?.widgets?.length ? (
                  <WidgetRegistry
                    widgets={openedAppointment.widgets}
                    onSendPrompt={sendWidgetPrompt}
                    onPrefillPrompt={prefillWidgetPrompt}
                    onRefreshThread={() => {
                      setLoadAttempt((count) => count + 1)
                      window.dispatchEvent(new Event('papa-attention-refresh'))
                    }}
                  />
                ) : openedLoading ? (
                  <p role="status">Đang tải thông tin cuộc hẹn…</p>
                ) : (
                  <p role="status">
                    Chưa có thẻ chi tiết cho cuộc hẹn “{openedAppointment?.event.title ?? 'này'}”.
                  </p>
                )}
              </section>
            )}
            {thread.map((entry) => {
              if ('appointment' in entry) {
                const item = entry.appointment
                return (
                  <div
                    className="turn agent-update"
                    key={entry.id}
                    data-demo-appointment-choice={
                      trialNeedsChoice && item.id === trialReminderId ? '' : undefined
                    }
                  >
                    <WidgetRegistry
                      widgets={item.widgets}
                      onSendPrompt={sendWidgetPrompt}
                      onPrefillPrompt={prefillWidgetPrompt}
                      onRefreshThread={() => {
                        setLoadAttempt((count) => count + 1)
                        window.dispatchEvent(new Event('papa-attention-refresh'))
                      }}
                    />
                  </div>
                )
              }
              const turnWidgets = entry.turn.response.widgets?.filter((widget) => {
                if (
                  (widget.type === 'personal.event_detail' ||
                    widget.type === 'personal.ride_progress') &&
                  widget.data.caseId
                ) {
                  return latestCaseCardOwner.get(widget.data.caseId) === entry.id
                }
                return true
              })
              return (
                <div className="agent-dialogue" key={entry.id}>
                  <p className="turn user">{entry.turn.message}</p>
                  <div className="turn">
                    <AssistantAnswer text={entry.turn.response.answer} />
                    {!turnWidgets?.some((widget) => widget.domain === 'finance') &&
                      entry.turn.response.finance && (
                        <FinanceSummary forecast={entry.turn.response.finance.forecast} />
                      )}
                    <WidgetRegistry
                      widgets={turnWidgets}
                      storageScope={outboxKey}
                      supersededWidgetIds={supersededWidgetsForTurn(
                        entry.turn,
                        calendarDraftRevisions,
                      )}
                      onSendPrompt={sendWidgetPrompt}
                      onPrefillPrompt={prefillWidgetPrompt}
                      onRefreshThread={() => {
                        setLoadAttempt((count) => count + 1)
                        window.dispatchEvent(new Event('papa-attention-refresh'))
                      }}
                    />
                    <AgentActions
                      turnId={entry.turn.id}
                      conversationId={conversationId}
                      actions={visibleActionsForTurn(entry.turn.response.actions, turnWidgets)}
                      onFocus={selectCase}
                      widgets={turnWidgets}
                      calendarDraftRevisions={calendarDraftRevisions}
                      calendarCapabilities={calendarCapabilities}
                    />
                  </div>
                </div>
              )
            })}

            {pending.map((turn, index) => (
              <div className="agent-dialogue" key={turn.id}>
                <p className="turn user">{turn.message}</p>
                {(index > 0 || !shoppingLive || failed || retrying) && (
                  <div className="turn agent-delivery">
                    {index > 0 ? (
                      <span role="status">Đang chờ đến lượt…</span>
                    ) : failed ? (
                      <>
                        <span role="status">Mình chưa xác nhận được lượt này.</span>
                        <div className="actions">
                          <button
                            className="secondary"
                            type="button"
                            onClick={() => setFailed(false)}
                          >
                            Gửi lại
                          </button>
                          <button
                            className="secondary"
                            type="button"
                            onClick={() => {
                              setPending((turns) => turns.slice(1))
                              setFailed(false)
                            }}
                          >
                            Bỏ qua
                          </button>
                        </div>
                      </>
                    ) : (
                      <ReplyProgress
                        label={
                          retrying
                            ? 'PAPA đang thử kết nối lại…'
                            : ready
                              ? (homeLive?.message ?? 'Đang chuẩn bị câu trả lời…')
                              : 'Đang chờ mở phiên…'
                        }
                      />
                    )}
                    {index === 0 && homeLive?.answer && (
                      <AssistantAnswer text={homeLive.answer} streaming />
                    )}
                  </div>
                )}
                {index === 0 && shoppingLive && (
                  <div className="turn agent-delivery">
                    {!failed && (
                      <ReplyProgress
                        label={
                          shoppingLive.answer
                            ? 'Đang viết câu trả lời…'
                            : (shoppingLive.progress ?? 'Đang chuẩn bị kết quả mua sắm…')
                        }
                      />
                    )}
                    {shoppingLive.answer && (
                      <AssistantAnswer text={shoppingLive.answer} streaming />
                    )}
                  </div>
                )}
                {index === 0 &&
                  !failed &&
                  Object.entries(shoppingWidgets).map(([taskId, widgets]) => (
                    <WidgetRegistry key={taskId} widgets={widgets} readOnly />
                  ))}
                {index === 0 && !failed && !!liveWidgets[turn.id]?.length && (
                  <WidgetRegistry widgets={liveWidgets[turn.id]} readOnly />
                )}
                {index === 0 &&
                  partials
                    .filter((part) => part.turnId === turn.id)
                    .map((part, partIndex) => (
                      <div className="turn agent-delivery" key={part.domain + ':' + partIndex}>
                        <AssistantAnswer
                          text={
                            part.answer ??
                            (part.domain === 'finance'
                              ? 'Đang đối chiếu ví và hồ sơ trước khi trả lời…'
                              : 'Đã đọc lịch. Đang kiểm tra phiên bản mới nhất…')
                          }
                        />
                      </div>
                    ))}
              </div>
            ))}
            {voiceNotice && (
              <p className="turn" role="status">
                {voiceNotice}
              </p>
            )}
            {voiceItem && (
              <AppointmentVoice
                key={voiceItem.id}
                caseId={voiceItem.id}
                version={voiceItem.version}
                eventTitle={voiceItem.event.title}
                eventStartAt={voiceItem.event.startAt}
                eventLocation={voiceItem.event.location}
                allowed={voiceAllowed}
                invitation={Boolean(
                  voiceItem.urgentAt && voiceItem.remindEnabled && !voiceItem.callStatus,
                )}
                ringUntil={voiceItem.ringUntil}
                choiceExpiresAt={voiceItem.choiceExpiresAt ?? voiceItem.event.startAt}
                enabled={voiceEnabled}
                autoRing
                onAnswer={(appointment, answered) => {
                  const next: Appointment = appointment ?? {
                    ...voiceItem,
                    callStatus: answered ? 'answered' : voiceItem.callStatus,
                  }
                  rememberLocalAttention(next.id)
                  applyAppointmentUpdate(next)
                  selectCase(next.id, next.event.title)
                  if (answered || appointment?.callStatus === 'answered') {
                    dispatchUatAppointmentAction({
                      callStatus: 'answered',
                      decisionAction: appointment?.decision?.action ?? null,
                    })
                  }
                }}
                onDecline={async () => {
                  const result = await updateAppointment(voiceItem, 'call-response', {
                    status: 'declined',
                  })
                  rememberLocalAttention(result.item.id)
                  applyAppointmentUpdate(result.item)
                  const declined = !result.conflict || result.item.callStatus === 'declined'
                  if (declined) {
                    selectCase(result.item.id, result.item.event.title)
                    setVoiceNotice(
                      'Bạn đã từ chối cuộc gọi. Xem các phương án thay thế trên thẻ cuộc hẹn hoặc nhắn PAPA tìm cách khác nhé.',
                    )
                    dispatchUatAppointmentAction({
                      callStatus: 'declined',
                      decisionAction: result.item.decision?.action ?? null,
                    })
                    window.dispatchEvent(new Event('papa-attention-refresh'))
                  }
                  return declined
                }}
                onDecision={async (proposal, confirmed) => {
                  if (!confirmed || !proposal.confirmationId) return false
                  try {
                    const result = await updateAppointment(voiceItem, 'decision', {
                      action: proposal.action,
                      ...(proposal.detail ? { detail: proposal.detail } : {}),
                      via: 'voice',
                      confirmationId: proposal.confirmationId,
                    })
                    rememberLocalAttention(result.item.id)
                    applyAppointmentUpdate(result.item)
                    if (!result.conflict) {
                      selectCase(result.item.id, result.item.event.title)
                      if (result.item.decision?.action === 'ride') {
                        setVoiceNotice('Đã xác nhận đặt xe cho cuộc hẹn này.')
                      } else if (result.item.decision?.action === 'acknowledge') {
                        setVoiceNotice('Đã xác nhận tham dự cuộc hẹn này.')
                      }
                      dispatchUatAppointmentAction({
                        callStatus: result.item.callStatus === 'declined' ? 'declined' : 'answered',
                        decisionAction: result.item.decision?.action ?? proposal.action,
                      })
                      window.dispatchEvent(new Event('papa-attention-refresh'))
                      if (openedId) setLoadAttempt((count) => count + 1)
                    }
                    return !result.conflict
                  } catch {
                    return false
                  }
                }}
                onClose={(outcome) => {
                  const closedKey = voiceCallKey(voiceItem)
                  setClosedVoiceKeys((keys) =>
                    keys.includes(closedKey) ? keys : [...keys, closedKey],
                  )
                  setActiveVoice(null)
                  if (outcome) {
                    setVoiceNotice(outcome)
                  } else if (voiceItem.callStatus === 'answered' && !voiceItem.decision) {
                    selectCase(voiceItem.id, voiceItem.event.title)
                    setVoiceNotice(
                      'Cuộc gọi đã kết thúc. Bạn có thể chọn phương án trên thẻ cuộc hẹn hoặc nhắn PAPA tìm phương án khác nhé.',
                    )
                  } else if (
                    !voiceItem.decision &&
                    (voiceItem.callStatus === 'missed' || voiceExpired)
                  ) {
                    selectCase(voiceItem.id, voiceItem.event.title)
                    setVoiceNotice(
                      'Cuộc gọi đã nhỡ hoặc hết giờ reo. Xem thẻ cuộc hẹn để chọn phương án hoặc nhắn PAPA hỗ trợ.',
                    )
                  }
                  window.dispatchEvent(new Event('papa-attention-refresh'))
                }}
              />
            )}
            <div ref={conversationEnd} />
          </section>
        </div>
      </div>
      <div className="overview-compose">
        {unseen && (
          <button
            className="secondary"
            onClick={() => conversationEnd.current?.scrollIntoView({ block: 'end' })}
          >
            Về tin mới ↓
          </button>
        )}
        {context && (
          <div className="home-context">
            <span>Đang nói về · {context.title}</span>
            <button className="secondary" aria-label="Bỏ ngữ cảnh cuộc hẹn" onClick={releaseCase}>
              ×
            </button>
          </div>
        )}
        {loadError && (
          <p role="alert">
            Mình chưa mở được phiên.{' '}
            <button
              className="secondary"
              type="button"
              onClick={() => {
                setLoadError(false)
                setLoadAttempt((count) => count + 1)
              }}
            >
              Thử lại
            </button>
          </p>
        )}
        <form className="compose" onSubmit={send}>
          <label htmlFor="overview-message" className="sr-only">
            Nhắn PAPA
          </label>
          <input
            ref={messageInput}
            id="overview-message"
            maxLength={2000}
            placeholder="Nhắn PAPA…"
            value={message}
            onChange={(event) => updateDraft(event.target.value)}
          />
          <button
            type="submit"
            aria-label="Gửi"
            disabled={modeTransition || !message.trim() || pending.length >= 20}
          >
            <Icon name="send" />
          </button>
        </form>
        {pending.length >= 20 && (
          <p role="status">Hàng đợi đang đầy. Bạn có thể gửi tiếp khi một lượt hoàn tất.</p>
        )}
      </div>
    </main>
  )
}
