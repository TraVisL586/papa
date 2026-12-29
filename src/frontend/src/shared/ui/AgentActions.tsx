import { useEffect, useState } from 'react'
import { connectGoogleCalendar, post } from '../http'
import { usePageRestore } from '../usePageRestore'
import { Icon } from './Icon'
import {
  CalendarChange,
  type CalendarDraft,
  type CalendarEditProposal,
  type CalendarSave,
} from '../../features/appointments/CalendarChange'
import type { CalendarCapabilities } from '../../features/appointments/calendar-capabilities'
import { SourceLabel } from './SourceLabel'
import { shoppingConversationHref } from '../../features/shopping/chat'
import type { GenerativeWidget, PersonalCalendarDiffWidget } from '../../../../shared/generative-ui'

type AppointmentAction = {
  kind: 'appointment'
  id: string
  label: string
  source: 'live' | 'simulated'
  facts: { label: string; value: string }[]
  openPath?: string
  joinUrl?: string
  draft?: CalendarDraft
  caseVersion?: number
}
const links = {
  'open-calendar': { href: '/ca-nhan', label: 'Xem lịch Cá nhân', icon: 'calendar' },
  'create-calendar-event': {
    href: '/ca-nhan?tao-lich=1',
    label: 'Điền lịch mới',
    icon: 'calendar',
  },
  'open-finance': { href: '/tai-chinh', label: 'Mở ví và hóa đơn', icon: 'wallet' },
  'open-repayment': { href: '/tai-chinh', label: 'Mở hồ sơ đối soát', icon: 'wallet' },
  'open-shopping': { href: '/mua-sam', label: 'Mở Abby và giỏ hàng', icon: 'bag' },
  'open-workshop': { href: '/workshop', label: 'Mở Sự kiện', icon: 'ticket' },
} as const
export type AgentAction =
  | AppointmentAction
  | { kind: 'create-calendar-event'; draft?: CalendarDraft; draftGroup?: string }
  | { kind: 'change-calendar-event'; id: string; proposal?: CalendarEditProposal }
  | { kind: 'open-finance-case'; id: string }
  | { kind: 'open-shopping'; conversationId?: string }
  | {
      kind:
        Exclude<keyof typeof links, 'create-calendar-event' | 'open-shopping'> | 'connect-calendar'
      id?: string
      label?: string
    }

const savedDraftStoragePrefix = 'papa-calendar-saved:'
const accountChangeKey = 'papa-account-changed'
const defaultConversationId = '00000000-0000-0000-0000-000000000000'
const maxStoredDrafts = 100

let cachedScope: string | null | undefined
let scopePromise: Promise<string | null> | null = null
let scopeGeneration = 0
const scopeListeners = new Set<() => void>()

function notifyScopeListeners() {
  for (const listener of scopeListeners) listener()
}

async function fetchSavedDraftScope(): Promise<string | null> {
  try {
    const response = await fetch('/api/auth/session', { cache: 'no-store' })
    if (!response.ok) return null
    const session = (await response.json()) as {
      required?: boolean
      account?: { id?: string } | null
    }
    if (typeof session.account?.id === 'string' && session.account.id)
      return `account:${session.account.id}`
    if (session.required === false) {
      const chatResponse = await fetch(`/api/chat?conversationId=${defaultConversationId}`, {
        cache: 'no-store',
      })
      if (!chatResponse.ok) return null
      const chat = (await chatResponse.json()) as { scope?: string }
      if (typeof chat.scope === 'string' && chat.scope) return `guest:${chat.scope}`
    }
    return null
  } catch {
    return null
  }
}

function loadSavedDraftScope(revalidate = false) {
  if (!revalidate && (cachedScope !== undefined || scopePromise)) return
  const generation = ++scopeGeneration
  const run = fetchSavedDraftScope().then((next) => {
    if (scopeGeneration === generation) {
      const changed = cachedScope !== next
      cachedScope = next
      if (scopePromise === run) scopePromise = null
      if (changed) notifyScopeListeners()
    }
    return next
  })
  scopePromise = run
}

function onScopeStorage(event: StorageEvent) {
  if (event.key === accountChangeKey || event.key === null) loadSavedDraftScope(true)
}

function onScopeVisible() {
  if (!document.hidden) loadSavedDraftScope(true)
}

function onScopePageShow(event: PageTransitionEvent) {
  if (event.persisted) loadSavedDraftScope(true)
}

function useSavedDraftScope() {
  const [scope, setScope] = useState<string | null | undefined>(() => cachedScope)
  useEffect(() => {
    const update = () => setScope(cachedScope)
    const first = scopeListeners.size === 0
    scopeListeners.add(update)
    if (first) {
      window.addEventListener('storage', onScopeStorage)
      document.addEventListener('visibilitychange', onScopeVisible)
      window.addEventListener('pageshow', onScopePageShow)
    }
    loadSavedDraftScope(false)
    update()
    return () => {
      scopeListeners.delete(update)
      if (scopeListeners.size === 0) {
        window.removeEventListener('storage', onScopeStorage)
        document.removeEventListener('visibilitychange', onScopeVisible)
        window.removeEventListener('pageshow', onScopePageShow)
        scopeGeneration++
        cachedScope = undefined
        scopePromise = null
      }
    }
  }, [])
  return scope
}

function sanitizeSavedDraft(value: unknown): CalendarSave | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const candidate = value as { source?: unknown; path?: unknown }
  if (candidate.source !== 'google' && candidate.source !== 'practice') return undefined
  if (candidate.path !== undefined) {
    if (
      typeof candidate.path !== 'string' ||
      !/^\/ca-nhan\/cuoc-hen\/[A-Za-z0-9_-]+$/.test(candidate.path)
    )
      return undefined
    return { source: candidate.source, path: candidate.path }
  }
  return { source: candidate.source }
}

function readSavedDraftMap(scope: string): Record<string, CalendarSave> {
  try {
    const raw = localStorage.getItem(savedDraftStoragePrefix + scope)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const entries: [string, CalendarSave][] = []
    for (const [key, item] of Object.entries(parsed)) {
      const sanitized = sanitizeSavedDraft(item)
      if (sanitized) entries.push([key, sanitized])
    }
    return Object.fromEntries(entries.slice(-maxStoredDrafts))
  } catch {
    return {}
  }
}

function readSavedDraft(
  scope: string | null | undefined,
  draftKey: string,
): CalendarSave | undefined {
  if (!scope) return undefined
  return readSavedDraftMap(scope)[draftKey]
}

function writeSavedDraft(scope: string | null | undefined, draftKey: string, result: CalendarSave) {
  if (!scope) return
  const sanitized = sanitizeSavedDraft(result)
  if (!sanitized) return
  try {
    const current = readSavedDraftMap(scope)
    delete current[draftKey]
    current[draftKey] = sanitized
    const bounded = Object.fromEntries(Object.entries(current).slice(-maxStoredDrafts))
    localStorage.setItem(savedDraftStoragePrefix + scope, JSON.stringify(bounded))
  } catch {
    /* Saved state remains active in memory when browser storage is unavailable. */
  }
}

function draftRequestId(turnId: string, index: number): string {
  if (index === 0 || !/^[0-9a-f-]{36}$/i.test(turnId)) return turnId
  const suffix = (parseInt(turnId.slice(-4), 16) ^ index).toString(16).padStart(4, '0')
  return turnId.slice(0, -4) + suffix
}

function savedMessage(proposal: CalendarEditProposal | undefined, saved: CalendarSave) {
  if (proposal) {
    if (proposal.operation === 'cancel') {
      return saved.source === 'practice'
        ? 'Đã hủy cuộc hẹn trên Lịch PAPA.'
        : 'Đã hủy cuộc hẹn trên Google Calendar.'
    }
    return saved.source === 'practice'
      ? 'Đã đổi cuộc hẹn trên Lịch PAPA.'
      : 'Đã đổi cuộc hẹn trên Google Calendar.'
  }
  return saved.source === 'practice'
    ? 'Đã lưu sự kiện vào Lịch PAPA.'
    : 'Đã lưu sự kiện vào Google Calendar.'
}

function CalendarDraftCard({
  draft,
  proposal,
  widget,
  group,
  draftKey,
  scope,
  index = 0,
  total = 1,
  superseded,
  capabilities,
  externalSaved,
  onSavedExtra,
}: {
  draft?: CalendarDraft
  proposal?: CalendarEditProposal
  group: string
  draftKey: string
  scope: string | null | undefined
  index?: number
  total?: number
  superseded: boolean
  capabilities?: CalendarCapabilities | null
  widget?: PersonalCalendarDiffWidget
  externalSaved?: CalendarSave
  onSavedExtra?: (draftKey: string, result: CalendarSave) => void
}) {
  const [localSaved, setLocalSaved] = useState<{
    scope: string | null | undefined
    value: CalendarSave
  }>()
  const [, setStorageTick] = useState(0)

  useEffect(() => {
    if (!scope) return
    const storageKey = savedDraftStoragePrefix + scope
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setStorageTick((tick) => tick + 1)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [scope])

  const saved =
    externalSaved ??
    readSavedDraft(scope, draftKey) ??
    (localSaved && localSaved.scope === scope ? localSaved.value : undefined)
  const title = proposal
    ? proposal.operation === 'cancel'
      ? total > 1
        ? `Bản nháp hủy lịch ${index + 1}/${total}`
        : 'Bản nháp hủy lịch'
      : total > 1
        ? `Bản nháp đổi lịch ${index + 1}/${total}`
        : 'Bản nháp đổi lịch'
    : total > 1
      ? `Bản nháp lịch ${index + 1}`
      : 'Bản nháp lịch'

  return (
    <section className="panel calendar-draft-card">
      <h3>{title}</h3>
      {saved ? (
        <div>
          <p role="status">{savedMessage(proposal, saved)}</p>
          {saved.path && proposal?.operation !== 'cancel' && (
            <a className="secondary-link" href={saved.path + '?trong-chat=1'}>
              Mở cuộc hẹn
            </a>
          )}
        </div>
      ) : superseded ? (
        <p>Đã có bản nháp mới ở tin nhắn sau.</p>
      ) : (
        (draft || proposal) && (
          <CalendarChange
            inChat
            key={JSON.stringify(proposal ?? draft)}
            draft={draft}
            proposal={proposal}
            widget={widget}
            turnId={draftRequestId(group, index)}
            capabilities={scope === undefined ? undefined : capabilities}
            onSaved={(_outcome, result) => {
              setLocalSaved({ scope, value: result })
              writeSavedDraft(scope, draftKey, result)
              onSavedExtra?.(draftKey, result)
            }}
          />
        )
      )}
    </section>
  )
}

type BatchCancelItem = {
  id: string
  proposal: CalendarEditProposal
  draftKey: string
  widget?: PersonalCalendarDiffWidget
  superseded: boolean
}

function BatchCancelCard({
  items,
  turnId,
  scope,
  capabilities,
}: {
  items: BatchCancelItem[]
  turnId: string
  scope: string | null | undefined
  capabilities?: CalendarCapabilities | null
}) {
  const [savedMap, setSavedMap] = useState<Record<string, CalendarSave>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const getSaved = (item: BatchCancelItem) =>
    savedMap[item.draftKey] ?? readSavedDraft(scope, item.draftKey)
  const remaining = items.filter((item) => !item.superseded && !getSaved(item))
  const canBatchSubmit =
    remaining.length > 1 &&
    remaining.every(
      (item) => item.proposal.source === 'practice' || capabilities?.google === 'write',
    )

  async function cancelAll() {
    if (busy || !canBatchSubmit) return
    setBusy(true)
    setError('')
    try {
      for (const item of remaining) {
        const isPractice = item.proposal.source === 'practice'
        const response = await fetch(
          '/api/appointments/calendar/' + (isPractice ? 'practice' : 'change'),
          post({
            action: 'cancel',
            confirm: true,
            caseId: item.proposal.caseId,
            etag: item.proposal.etag,
          }),
        )
        if (!response.ok) {
          const problem = (await response.json().catch(() => ({}))) as { code?: string }
          if (problem.code === 'write-permission-required') {
            setError('Hãy cấp quyền chỉnh sửa Google Calendar trước khi hủy hàng loạt.')
          } else if (
            problem.code === 'event-changed' ||
            response.status === 404 ||
            response.status === 409
          ) {
            setError(
              `“${item.proposal.draft.title || 'Cuộc hẹn'}” vừa thay đổi. Hãy tải lại lịch rồi kiểm tra lại.`,
            )
          } else {
            setError(
              'Một cuộc hẹn chưa hủy được. Bạn có thể bấm xác nhận riêng cho từng mục còn lại.',
            )
          }
          return
        }
        const result: CalendarSave = { source: isPractice ? 'practice' : 'google' }
        writeSavedDraft(scope, item.draftKey, result)
        setSavedMap((current) => ({ ...current, [item.draftKey]: result }))
      }
    } catch {
      setError(
        'Kết nối bị gián đoạn khi hủy hàng loạt. Bạn có thể xác nhận các mục còn lại bên dưới.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel calendar-batch-cancel" aria-label="Xác nhận hủy nhiều lịch">
      <header className="calendar-batch-head">
        <div>
          <h3>Hủy {items.length} cuộc hẹn</h3>
          <p>
            {remaining.length === 0
              ? 'Đã hoàn tất hủy tất cả cuộc hẹn trong danh sách.'
              : `Còn ${remaining.length}/${items.length} cuộc hẹn chờ bạn xác nhận hủy.`}
          </p>
        </div>
        {canBatchSubmit && (
          <button type="button" disabled={busy} onClick={() => void cancelAll()}>
            {busy ? 'Đang hủy…' : `Xác nhận hủy tất cả (${remaining.length})`}
          </button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      <div className="calendar-batch-list">
        {items.map((item, idx) => (
          <CalendarDraftCard
            key={`batch-cancel:${turnId}:${item.id}`}
            group={turnId}
            draftKey={item.draftKey}
            scope={scope}
            index={idx}
            total={items.length}
            proposal={item.proposal}
            widget={item.widget}
            capabilities={capabilities}
            superseded={item.superseded}
            externalSaved={getSaved(item)}
            onSavedExtra={(key, result) =>
              setSavedMap((current) => ({ ...current, [key]: result }))
            }
          />
        ))}
      </div>
    </section>
  )
}

export function AgentActions({
  actions,
  onFocus,
  turnId,
  conversationId,
  calendarDraftRevisions,
  calendarCapabilities,
  widgets,
}: {
  actions: AgentAction[]
  turnId: string
  conversationId: string
  calendarDraftRevisions?: ReadonlyMap<string, string>
  calendarCapabilities?: CalendarCapabilities | null
  widgets?: GenerativeWidget[]
  onFocus: (id: string, title: string) => void
}) {
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')
  const savedScope = useSavedDraftScope()
  usePageRestore(() => {
    setConnecting(false)
  })
  async function connect() {
    setError('')
    setConnecting(true)
    try {
      await connectGoogleCalendar()
    } catch {
      setError('Mình chưa mở được trang cấp quyền Google. Hãy thử lại.')
      setConnecting(false)
    }
  }

  if (!actions.length) return null

  const hasCalendarCard = actions.some(
    (item) =>
      (item.kind === 'create-calendar-event' && Boolean(item.draft)) ||
      (item.kind === 'change-calendar-event' && Boolean(item.proposal)),
  )
  const appointmentActions = actions.filter(
    (item): item is AppointmentAction => item.kind === 'appointment',
  )
  const cancelItems: BatchCancelItem[] = actions
    .filter(
      (item): item is Extract<AgentAction, { kind: 'change-calendar-event' }> =>
        item.kind === 'change-calendar-event' && item.proposal?.operation === 'cancel',
    )
    .map((action) => {
      const proposal = action.proposal!
      const widget = widgets?.find(
        (item): item is PersonalCalendarDiffWidget =>
          item.type === 'personal.calendar_diff' &&
          item.data.caseId === action.id &&
          item.data.etag === proposal.etag &&
          item.data.operation === proposal.operation,
      )
      const newest = calendarDraftRevisions?.get('edit:' + action.id)
      return {
        id: action.id,
        proposal,
        draftKey: `change:${turnId}:${action.id}:${proposal.operation}:${proposal.etag}`,
        widget,
        superseded: Boolean(newest && newest !== turnId),
      }
    })
  const hasBatchCancel = cancelItems.length > 1
  const totalDrafts = actions.filter((item) => item.kind === 'create-calendar-event').length
  let draftIndex = 0
  let batchCancelRendered = false

  const rendered = actions.flatMap((action, actionIndex) => {
    if (action.kind === 'create-calendar-event') {
      const currentIndex = draftIndex++
      const group = action.draftGroup ?? turnId
      const newest = calendarDraftRevisions?.get(group)
      if (!action.draft && (!newest || newest === turnId)) return []
      const createWidget = widgets?.find(
        (item): item is PersonalCalendarDiffWidget =>
          item.type === 'personal.calendar_diff' && item.data.operation === 'create',
      )
      return [
        <CalendarDraftCard
          key={`create-calendar:${turnId}:${currentIndex}`}
          draft={action.draft}
          group={group}
          draftKey={`create:${turnId}:${currentIndex}`}
          scope={savedScope}
          index={currentIndex}
          total={totalDrafts}
          capabilities={calendarCapabilities}
          widget={totalDrafts === 1 ? createWidget : undefined}
          superseded={Boolean(newest && newest !== turnId)}
        />,
      ]
    }
    if (action.kind === 'change-calendar-event') {
      if (!action.proposal) return []
      if (hasBatchCancel && action.proposal.operation === 'cancel') {
        if (batchCancelRendered) return []
        batchCancelRendered = true
        return [
          <BatchCancelCard
            key={`batch-cancel:${turnId}`}
            items={cancelItems}
            turnId={turnId}
            scope={savedScope}
            capabilities={calendarCapabilities}
          />,
        ]
      }
      const { etag, operation } = action.proposal
      const widget = widgets?.find(
        (item): item is PersonalCalendarDiffWidget =>
          item.type === 'personal.calendar_diff' &&
          item.data.caseId === action.id &&
          item.data.etag === etag &&
          item.data.operation === operation,
      )
      const newest = calendarDraftRevisions?.get('edit:' + action.id)
      return [
        <CalendarDraftCard
          key={`change-calendar:${turnId}:${action.id}`}
          group={turnId}
          draftKey={`change:${turnId}:${action.id}:${operation}:${etag}`}
          scope={savedScope}
          proposal={action.proposal}
          widget={widget}
          capabilities={calendarCapabilities}
          superseded={Boolean(newest && newest !== turnId)}
        />,
      ]
    }
    if (action.kind === 'connect-calendar') {
      if (hasCalendarCard) return []
      return [
        <button
          key={action.kind}
          className="secondary agent-quick-action"
          type="button"
          disabled={connecting}
          onClick={() => void connect()}
        >
          <Icon name="calendar" />
          <span>{connecting ? 'Đang mở Google…' : 'Kết nối Google Calendar'}</span>
          <Icon name="arrow" />
        </button>,
      ]
    }
    if (action.kind === 'open-shopping')
      return [
        <a
          key={action.kind}
          className="agent-quick-action"
          href={shoppingConversationHref(action.conversationId ?? conversationId)}
        >
          <Icon name="bag" />
          <span>Tiếp tục trong Mua sắm</span>
          <Icon name="arrow" />
        </a>,
      ]
    if (action.kind === 'appointment') {
      return [
        <details
          key={action.id}
          open={appointmentActions.length === 1 || undefined}
          className="agent-appointment-option"
        >
          <summary onClick={() => onFocus(action.id, action.label)}>
            <Icon name="calendar" />
            <span>
              {action.label}
              {action.facts.map((fact) => <small key={fact.label}>{fact.value}</small>).slice(0, 1)}
            </span>
            <Icon name="chevron" />
          </summary>
          <dl>
            {action.facts.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
          <SourceLabel
            source={action.source}
            detail={action.source === 'live' ? 'Google Calendar' : 'Lịch mẫu'}
          />
          {(action.joinUrl || action.openPath) && (
            <div className="agent-appointment-links">
              {action.joinUrl && (
                <a href={action.joinUrl} target="_blank" rel="noreferrer">
                  Vào phòng họp ↗
                </a>
              )}
              {action.openPath && <a href={action.openPath}>Mở chi tiết →</a>}
            </div>
          )}
        </details>,
      ]
    }
    if (action.kind === 'open-finance-case')
      return [
        <a
          key={action.id}
          className="agent-quick-action"
          href={'/tai-chinh/doi-soat/' + encodeURIComponent(action.id)}
        >
          <Icon name="wallet" />
          <span>Xem hồ sơ đối soát</span>
          <Icon name="arrow" />
        </a>,
      ]
    const { href, icon, label } = links[action.kind]
    const targetHref =
      action.kind === 'open-workshop' && action.id
        ? `/workshop/${encodeURIComponent(action.id)}`
        : action.kind === 'open-repayment' && action.id
          ? `/tai-chinh/doi-soat/${encodeURIComponent(action.id)}`
          : href
    const targetLabel =
      (action.kind === 'open-workshop' || action.kind === 'open-repayment') && action.label
        ? action.label
        : label
    return [
      <a
        key={`${action.kind}:${action.id ?? actionIndex}`}
        className="agent-quick-action"
        href={targetHref}
      >
        <Icon name={icon} />
        <span>{targetLabel}</span>
        <Icon name="arrow" />
      </a>,
    ]
  })

  if (!rendered.length && !error) return null
  return (
    <div className="agent-actions">
      {rendered}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
