import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  BUILTIN_CHAT_SKILLS_PUBLIC,
  parseLeadingSlashSkill,
  type PublicChatSkill,
} from '../../../../shared/skills'
import { AppLink } from '../../app/router'
import { WidgetRegistry } from '../../shared/genui/WidgetRegistry'
import type { GenerativeWidget } from '../../shared/genui/types'
import { readNdjson } from '../../shared/ndjson'
import { AssistantAnswer } from '../../shared/ui/AssistantAnswer'
import { Icon } from '../../shared/ui/Icon'
import { PapaMark } from '../../shared/ui/PapaMark'

const DEFAULT_CONVERSATION_ID = '00000000-0000-0000-0000-000000000000'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function readConversationId(searchStr: string): string {
  const param = new URLSearchParams(searchStr).get('cuoc-tro-chuyen')
  return param && UUID_RE.test(param) ? param : DEFAULT_CONVERSATION_ID
}

export function newHomeChatHref(): string {
  const nextId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : DEFAULT_CONVERSATION_ID
  return `/?cuoc-tro-chuyen=${nextId}`
}

type StepEntry = {
  label: string
  detail?: string
}

type TurnItem = {
  id: string
  message: string
  createdAt: string
  steps?: StepEntry[]
  response: {
    answer: string
    widgets?: GenerativeWidget[]
    steps?: StepEntry[]
    skillId?: string
    skillCommand?: string
    provider?: string
    model?: string
    latencyMs?: number
  }
}

type PendingTurn = {
  id: string
  message: string
  skill?: PublicChatSkill | null
  createdAt: string
  status: 'streaming' | 'error'
  errorMessage?: string
  statusLine: string
  steps: StepEntry[]
  text: string
  widgets: GenerativeWidget[]
}

type StreamResult = { kind: 'done'; turn: TurnItem } | { kind: 'error'; message: string }

type StreamEvent = {
  type?: string
  text?: string
  label?: string
  detail?: string
  message?: string
  widget?: GenerativeWidget
  turn?: TurnItem
}

const STARTER_PROMPTS: { label: string; skillId?: string; prompt: string }[] = [
  {
    label: 'Tổng hợp ưu tiên hôm nay',
    skillId: 'briefing',
    prompt: 'Tổng hợp ưu tiên quan trọng nhất hôm nay trên toàn bộ dữ liệu hiện có.',
  },
  {
    label: 'Soát ngân sách tháng & hóa đơn 14 ngày',
    skillId: 'budget-check',
    prompt: 'Soát tiến độ ngân sách tháng này, hóa đơn 14 ngày tới và cảnh báo vượt trần.',
  },
  {
    label: 'Lập kế hoạch học từ deadline .ics',
    skillId: 'study-plan',
    prompt: 'Đối chiếu deadline học tập với lịch trống để lập kế hoạch học tập ưu tiên.',
  },
  {
    label: 'Rà thông báo mới qua OS Companion',
    skillId: 'mcp',
    prompt: 'Kiểm tra thông báo mới từ OS Companion và tóm tắt việc cần xử lý.',
  },
]

const timeFormatter = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
})

function formatTurnTime(iso: string): string {
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return ''
  return timeFormatter.format(new Date(parsed))
}

function compactModelName(model: string | null): string {
  if (!model) return 'Chưa có key AI'
  const parts = model.split('/')
  return parts[parts.length - 1] ?? model
}

function makeTurnId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `00000000-0000-4000-8000-${Date.now().toString(16).slice(-12).padStart(12, '0')}`
}

export function ChatHome({
  conversationId,
  appointmentId,
  headerSlot,
  onSelectCanvas,
}: {
  conversationId: string
  appointmentId?: string
  headerSlot?: ReactNode
  onSelectCanvas?: (tab: 'calendar' | 'study' | 'expenses' | 'hub' | 'ops') => void
  onOpenBriefing?: () => void
}) {
  const [turns, setTurns] = useState<TurnItem[]>([])
  const [skills, setSkills] = useState<PublicChatSkill[]>([...BUILTIN_CHAT_SKILLS_PUBLIC])
  const [activeSkill, setActiveSkill] = useState<PublicChatSkill | null>(null)
  const [input, setInput] = useState('')
  const [pendingTurn, setPendingTurn] = useState<PendingTurn | null>(null)
  const [byokReady, setByokReady] = useState<boolean | null>(null)
  const [activeModel, setActiveModel] = useState<string | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashNavMode, setSlashNavMode] = useState<'keyboard' | 'pointer'>('keyboard')
  const [slashPaletteForced, setSlashPaletteForced] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [showJumpBottom, setShowJumpBottom] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const initialScrolledRef = useRef(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const composerInnerRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const silentAbortRef = useRef(false)
  const historyAbortRef = useRef<AbortController | null>(null)
  const historySeqRef = useRef(0)
  const slashItemRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map())
  const nearBottomRef = useRef(true)
  const skillsRef = useRef<PublicChatSkill[]>(skills)
  skillsRef.current = skills

  const busy = pendingTurn?.status === 'streaming'

  const checkByok = useCallback(async () => {
    try {
      const res = await fetch('/api/byok/providers', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        providers?: { defaultModel?: string; isPrimary?: boolean }[]
        serverFallbackAvailable?: boolean
        serverFallbackModel?: string | null
      }
      const primary = data.providers?.find((p) => p.isPrimary) ?? data.providers?.[0]
      if (primary?.defaultModel) {
        setByokReady(true)
        setActiveModel(primary.defaultModel)
      } else if (data.serverFallbackAvailable) {
        setByokReady(true)
        setActiveModel(data.serverFallbackModel ?? 'default')
      } else {
        setByokReady(false)
        setActiveModel(null)
      }
    } catch {
      // Optional check.
    }
  }, [])

  const loadSkills = useCallback(async () => {
    try {
      const res = await fetch('/api/skills', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { skills?: PublicChatSkill[] }
      if (Array.isArray(data.skills) && data.skills.length > 0) {
        setSkills(data.skills)
      }
    } catch {
      // Keep built-in skills available immediately.
    }
  }, [])

  const loadHistory = useCallback(async () => {
    historyAbortRef.current?.abort()
    const controller = new AbortController()
    historyAbortRef.current = controller
    const seq = ++historySeqRef.current
    try {
      const res = await fetch(`/api/chat/conversations/${encodeURIComponent(conversationId)}`, {
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!res.ok) return
      const data = (await res.json()) as { turns?: TurnItem[] }
      if (seq === historySeqRef.current && !controller.signal.aborted) {
        setTurns(Array.isArray(data.turns) ? data.turns : [])
      }
    } catch {
      // Keep UI interactive even if history fails to load or was aborted.
    } finally {
      if (historyAbortRef.current === controller) {
        historyAbortRef.current = null
      }
    }
  }, [conversationId])

  useEffect(() => {
    initialScrolledRef.current = false
    setPendingTurn(null)
    void loadHistory()
    void checkByok()
    void loadSkills()
    const onByok = () => void checkByok()
    const onReload = () => {
      silentAbortRef.current = true
      abortRef.current?.abort()
      initialScrolledRef.current = false
      setPendingTurn(null)
      void loadHistory()
      void loadSkills()
    }
    const onPrefill = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string; skillId?: string }>).detail
      if (detail?.skillId) {
        const matched = skillsRef.current.find((s) => s.id === detail.skillId) ?? null
        setActiveSkill(matched)
      }
      if (typeof detail?.text === 'string' && detail.text.trim()) {
        setInput(detail.text)
        window.setTimeout(() => inputRef.current?.focus(), 0)
      }
    }
    window.addEventListener('papa:byok-refresh', onByok)
    window.addEventListener('papa:prefill-prompt', onPrefill)
    window.addEventListener('papa:chat-reload', onReload)
    window.addEventListener('papa:demo-reset', onReload)
    return () => {
      window.removeEventListener('papa:byok-refresh', onByok)
      window.removeEventListener('papa:prefill-prompt', onPrefill)
      window.removeEventListener('papa:chat-reload', onReload)
      window.removeEventListener('papa:demo-reset', onReload)
      silentAbortRef.current = true
      historyAbortRef.current?.abort()
      abortRef.current?.abort()
    }
  }, [loadHistory, checkByok, loadSkills])

  useEffect(() => {
    const url = new URL(window.location.href)
    const prefill = url.searchParams.get('prefill')
    if (prefill) {
      setInput(prefill)
      url.searchParams.delete('prefill')
      window.history.replaceState(window.history.state, '', url)
    }
  }, [])

  useEffect(() => {
    if (!slashPaletteForced) return
    const onPointerDown = (event: PointerEvent) => {
      if (
        composerInnerRef.current &&
        event.target instanceof Node &&
        !composerInnerRef.current.contains(event.target)
      ) {
        setSlashPaletteForced(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [slashPaletteForced])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 148)}px`
  }, [input])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    endRef.current?.scrollIntoView({ behavior, block: 'end' })
    nearBottomRef.current = true
    setShowJumpBottom(false)
  }, [])

  useEffect(() => {
    if (turns.length === 0 && !pendingTurn) return
    if (!initialScrolledRef.current) {
      initialScrolledRef.current = true
      endRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' })
      nearBottomRef.current = true
      setShowJumpBottom(false)
      return
    }
    if (nearBottomRef.current) {
      endRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' })
    } else if (pendingTurn?.status === 'streaming') {
      setShowJumpBottom(true)
    }
  }, [
    turns.length,
    pendingTurn?.text,
    pendingTurn?.steps.length,
    pendingTurn?.widgets.length,
    pendingTurn?.status,
    busy,
  ])

  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const near = distance <= 96
    nearBottomRef.current = near
    setShowJumpBottom(!near && (turns.length > 0 || pendingTurn !== null))
  }, [turns.length, pendingTurn])

  const slashQuery = useMemo(() => {
    const trimmed = input.trimStart()
    if (!activeSkill && trimmed.startsWith('/') && !/\s/.test(trimmed)) {
      return trimmed.toLowerCase()
    }
    if (slashPaletteForced) return '/'
    return null
  }, [input, activeSkill, slashPaletteForced])

  const matchingSkills = useMemo(() => {
    if (slashQuery === null) return []
    const needle = slashQuery.slice(1)
    if (!needle) return skills
    return skills.filter(
      (item) =>
        item.command.toLowerCase().includes(slashQuery) ||
        item.id.toLowerCase().includes(needle) ||
        item.label.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        item.category.toLowerCase().includes(needle),
    )
  }, [slashQuery, skills])

  const slashOpen = matchingSkills.length > 0

  useEffect(() => {
    setSlashIndex(0)
    setSlashNavMode('keyboard')
  }, [slashQuery])

  useEffect(() => {
    if (!slashOpen || slashNavMode !== 'keyboard') return
    const activeEl = slashItemRefs.current.get(slashIndex)
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' })
    }
  }, [slashOpen, slashIndex, slashNavMode])

  function openHub() {
    if (onSelectCanvas) onSelectCanvas('hub')
    else window.dispatchEvent(new CustomEvent('papa:select-canvas', { detail: { tab: 'hub' } }))
  }

  function attachSkill(skill: PublicChatSkill) {
    setActiveSkill(skill)
    setSlashPaletteForced(false)
    setInput('')
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  function handleSelectSkill(skill: PublicChatSkill, forceAttach = false) {
    setSlashPaletteForced(false)
    if (forceAttach || skill.requiresArgs) {
      attachSkill(skill)
      return
    }
    setInput('')
    setActiveSkill(null)
    void sendMessage(skill.defaultPrompt ?? skill.label, skill)
  }

  async function sendMessage(
    rawText?: string,
    forcedSkill?: PublicChatSkill | null,
    options?: { preserveComposer?: boolean },
  ) {
    if (busy) return
    const preserveComposer = options?.preserveComposer === true
    const candidate = (rawText ?? input).trim()
    let selectedSkill = forcedSkill !== undefined ? forcedSkill : activeSkill
    let bodyMessage = candidate

    if (!selectedSkill && candidate.startsWith('/')) {
      const parsed = parseLeadingSlashSkill(candidate, skills)
      if (parsed) {
        selectedSkill = parsed.skill
        if (parsed.args) {
          bodyMessage = parsed.args
        } else if (!parsed.skill.requiresArgs) {
          bodyMessage = parsed.skill.defaultPrompt ?? parsed.skill.label
        } else {
          attachSkill(parsed.skill)
          return
        }
      }
    }

    if (!bodyMessage && selectedSkill && !selectedSkill.requiresArgs) {
      bodyMessage = selectedSkill.defaultPrompt ?? selectedSkill.label
    }

    if (!bodyMessage) return

    const turnId = makeTurnId()
    const createdAt = new Date().toISOString()
    const sentDisplayText = bodyMessage
    const apptPrefix = appointmentId ? `[Về cuộc hẹn ${appointmentId}] ` : ''
    const requestMessage =
      apptPrefix && !sentDisplayText.startsWith(apptPrefix)
        ? `${apptPrefix}${sentDisplayText}`
        : sentDisplayText

    if (!preserveComposer) {
      setInput('')
      setActiveSkill(null)
      setSlashPaletteForced(false)
    }
    nearBottomRef.current = true
    setShowJumpBottom(false)
    setPendingTurn({
      id: turnId,
      message: sentDisplayText,
      skill: selectedSkill,
      createdAt,
      status: 'streaming',
      statusLine: selectedSkill ? `Đang chạy ${selectedSkill.command}…` : 'Đang kết nối mô hình…',
      steps: [],
      text: '',
      widgets: [],
    })

    const controller = new AbortController()
    silentAbortRef.current = false
    abortRef.current = controller
    const collectedSteps: StepEntry[] = []

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson',
        },
        body: JSON.stringify({
          id: turnId,
          message: requestMessage,
          conversationId,
          ...(selectedSkill ? { skillId: selectedSkill.id } : {}),
        }),
        signal: controller.signal,
      })

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string }
        if (data.code === 'byok-required') {
          setByokReady(false)
          setActiveModel(null)
        }
        throw new Error(data.error || `Yêu cầu thất bại (HTTP ${res.status}).`)
      }

      if (res.headers.get('content-type')?.includes('application/x-ndjson') && res.body) {
        const streamResult = await readNdjson<StreamResult>(res, (chunk) => {
          if (!chunk || typeof chunk !== 'object') return undefined
          const evt = chunk as StreamEvent
          if (evt.type === 'status' && typeof evt.message === 'string') {
            setPendingTurn((prev) =>
              prev && prev.id === turnId ? { ...prev, statusLine: evt.message! } : prev,
            )
          } else if (evt.type === 'step' && typeof evt.label === 'string') {
            const step: StepEntry = evt.detail
              ? { label: evt.label, detail: evt.detail }
              : { label: evt.label }
            collectedSteps.push(step)
            setPendingTurn((prev) =>
              prev && prev.id === turnId ? { ...prev, steps: [...collectedSteps] } : prev,
            )
          } else if (evt.type === 'text' && typeof evt.text === 'string') {
            setPendingTurn((prev) =>
              prev && prev.id === turnId
                ? { ...prev, statusLine: '', text: prev.text + evt.text! }
                : prev,
            )
          } else if (evt.type === 'widget' && evt.widget) {
            setPendingTurn((prev) => {
              if (!prev || prev.id !== turnId) return prev
              if (prev.widgets.some((w) => w.id === evt.widget!.id)) return prev
              return { ...prev, widgets: [...prev.widgets, evt.widget!] }
            })
          } else if (evt.type === 'error') {
            return {
              kind: 'error',
              message:
                typeof evt.message === 'string' && evt.message.trim()
                  ? evt.message
                  : 'Mô hình AI gặp lỗi khi xử lý yêu cầu.',
            }
          } else if (evt.type === 'done' && evt.turn) {
            return {
              kind: 'done',
              turn: {
                ...evt.turn,
                steps: collectedSteps.length ? collectedSteps : evt.turn.response.steps,
              },
            }
          }
          return undefined
        })

        if (streamResult.kind === 'error') {
          setPendingTurn((prev) =>
            prev && prev.id === turnId
              ? { ...prev, status: 'error', statusLine: '', errorMessage: streamResult.message }
              : prev,
          )
          return
        }

        setPendingTurn(null)
        setTurns((prev) =>
          prev.some((t) => t.id === streamResult.turn.id) ? prev : [...prev, streamResult.turn],
        )
      } else {
        const turn = (await res.json()) as TurnItem
        setPendingTurn(null)
        setTurns((prev) => (prev.some((t) => t.id === turn.id) ? prev : [...prev, turn]))
      }

      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:conversations-refresh'))
      window.dispatchEvent(new Event('papa:ai-usage-refresh'))
      window.dispatchEvent(new Event('papa:rpd-refresh'))
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        if (silentAbortRef.current || abortRef.current !== controller) {
          silentAbortRef.current = false
          return
        }
        setPendingTurn((prev) =>
          prev && prev.id === turnId
            ? {
                ...prev,
                status: 'error',
                statusLine: '',
                errorMessage: 'Đã dừng phản hồi theo yêu cầu của bạn.',
              }
            : prev,
        )
        return
      }
      const rawMsg = err instanceof Error ? err.message : 'Chưa gửi được tin nhắn.'
      const friendlyMsg =
        rawMsg === 'Stream ended before the result'
          ? 'Kết nối luồng phản hồi bị gián đoạn trước khi hoàn tất. Bạn có thể bấm Thử lại.'
          : rawMsg
      setPendingTurn((prev) =>
        prev && prev.id === turnId
          ? { ...prev, status: 'error', statusLine: '', errorMessage: friendlyMsg }
          : prev,
      )
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
    }
  }

  function handleCopy(id: string, text: string) {
    if (!navigator.clipboard?.writeText) return
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedId(id)
        window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800)
      })
      .catch(() => {})
  }

  function handleRestorePending() {
    if (!pendingTurn) return
    setInput(pendingTurn.message)
    setActiveSkill(pendingTurn.skill ?? null)
    setPendingTurn(null)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  function handleRetryPending() {
    if (!pendingTurn) return
    const { message, skill } = pendingTurn
    void sendMessage(message, skill ?? null)
  }

  function handleRegenerate(turn: TurnItem) {
    if (busy) return
    const matchedSkill = turn.response.skillId
      ? (skills.find((s) => s.id === turn.response.skillId) ?? null)
      : null
    void sendMessage(turn.message, matchedSkill)
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    void sendMessage()
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (slashOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashNavMode('keyboard')
        setSlashIndex((prev) => (prev + 1) % matchingSkills.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashNavMode('keyboard')
        setSlashIndex((prev) => (prev - 1 + matchingSkills.length) % matchingSkills.length)
        return
      }
      if (e.key === 'Home') {
        e.preventDefault()
        setSlashNavMode('keyboard')
        setSlashIndex(0)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        setSlashNavMode('keyboard')
        setSlashIndex(matchingSkills.length - 1)
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        const target = matchingSkills[slashIndex] ?? matchingSkills[0]
        if (target) handleSelectSkill(target, true)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        const target = matchingSkills[slashIndex] ?? matchingSkills[0]
        if (target) handleSelectSkill(target)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        e.nativeEvent.stopImmediatePropagation()
        if (slashPaletteForced) {
          setSlashPaletteForced(false)
        } else {
          setInput('')
        }
        return
      }
    }

    if (e.key === 'Backspace' && !input && activeSkill) {
      e.preventDefault()
      setActiveSkill(null)
      return
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void sendMessage()
    }
  }

  const placeholderText = activeSkill
    ? (activeSkill.argPlaceholder ?? `Nhập yêu cầu cho ${activeSkill.command}…`)
    : 'Nhắn PAPA hoặc gõ / để chạy skill…'

  const hasContent = turns.length > 0 || pendingTurn !== null
  const lastTurnId = turns.at(-1)?.id ?? null

  return (
    <section className="hero-chat" aria-label="Hội thoại với PAPA">
      {headerSlot}

      <div ref={scrollRef} className="hero-chat-scroll" onScroll={handleScroll}>
        <div className="hero-chat-inner">
          {appointmentId && (
            <div className="chat-context-banner" role="note">
              <span>Đang trao đổi về cuộc hẹn</span>
              <AppLink
                className="chat-context-link"
                to={`/ca-nhan/cuoc-hen/${encodeURIComponent(appointmentId)}`}
              >
                Xem chi tiết cuộc hẹn
              </AppLink>
            </div>
          )}

          {!hasContent && (
            <div className="hero-greeting">
              <h1>Hôm nay mình giúp gì cho bạn?</h1>
              <p>
                Hỏi trực tiếp, giao mục tiêu dài hạn, hoặc gõ <code className="papa-code">/</code>{' '}
                để kích hoạt skill có sẵn.
              </p>
              <div className="chat-starter-grid">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className="chat-starter-chip"
                    onClick={() => {
                      const starterSkill = item.skillId
                        ? (skills.find((s) => s.id === item.skillId) ?? null)
                        : null
                      void sendMessage(item.prompt, starterSkill, { preserveComposer: true })
                    }}
                  >
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {hasContent && (
            <div className="chat-thread" role="log" aria-label="Lịch sử tin nhắn">
              {turns.map((turn) => {
                const steps = turn.steps ?? turn.response.steps ?? []
                const skillBadge = turn.response.skillCommand ?? null
                const isLast = turn.id === lastTurnId && !pendingTurn
                const timeText = formatTurnTime(turn.createdAt)
                return (
                  <article key={turn.id} className="chat-turn">
                    <div className="chat-user-lane">
                      <div className="chat-bubble-user">
                        {skillBadge && <code className="chat-user-skill">{skillBadge}</code>}
                        <span className="chat-user-text">{turn.message}</span>
                      </div>
                      {timeText && (
                        <time className="chat-bubble-time" dateTime={turn.createdAt}>
                          {timeText}
                        </time>
                      )}
                    </div>

                    <div className="chat-assistant-lane">
                      <header className="chat-assistant-head">
                        <span className="chat-assistant-brand">
                          <PapaMark size={18} />
                          <strong>PAPA</strong>
                        </span>
                        {timeText && (
                          <time className="chat-bubble-time" dateTime={turn.createdAt}>
                            {timeText}
                          </time>
                        )}
                      </header>

                      {steps.length > 0 && (
                        <details className="harness-steps">
                          <summary>Đã kiểm tra {steps.length} bước</summary>
                          <ul>
                            {steps.map((s, i) => (
                              <li key={`${s.label}-${i}`}>
                                <span>{s.label}</span>
                                {s.detail && (
                                  <span className="harness-step-detail">{s.detail}</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}

                      <div className="chat-md">
                        <AssistantAnswer text={turn.response.answer} />
                      </div>

                      {turn.response.widgets && turn.response.widgets.length > 0 && (
                        <WidgetRegistry
                          widgets={turn.response.widgets}
                          onSendPrompt={(p) =>
                            void sendMessage(p, null, { preserveComposer: true })
                          }
                          onPrefillPrompt={(p) => setInput(p)}
                        />
                      )}

                      <footer className="chat-assistant-foot">
                        <div className="chat-assistant-actions">
                          <button
                            type="button"
                            className="chat-action-btn"
                            aria-label="Sao chép phản hồi"
                            onClick={() => handleCopy(turn.id, turn.response.answer)}
                          >
                            <Icon name={copiedId === turn.id ? 'check' : 'copy'} />
                            <span>{copiedId === turn.id ? 'Đã chép' : 'Sao chép'}</span>
                          </button>
                          {isLast && (
                            <button
                              type="button"
                              className="chat-action-btn"
                              aria-label="Tạo lại phản hồi"
                              onClick={() => handleRegenerate(turn)}
                            >
                              <Icon name="refresh" />
                              <span>Tạo lại</span>
                            </button>
                          )}
                        </div>
                        {(turn.response.provider || turn.response.latencyMs) && (
                          <small className="chat-meta">
                            {turn.response.model ? compactModelName(turn.response.model) : 'ai'}
                            {turn.response.latencyMs ? `, ${turn.response.latencyMs}ms` : ''}
                          </small>
                        )}
                      </footer>
                    </div>
                  </article>
                )
              })}

              {pendingTurn && (
                <article className="chat-turn chat-turn-pending">
                  <div className="chat-user-lane">
                    <div className="chat-bubble-user">
                      {pendingTurn.skill && (
                        <code className="chat-user-skill">{pendingTurn.skill.command}</code>
                      )}
                      <span className="chat-user-text">{pendingTurn.message}</span>
                    </div>
                    <time className="chat-bubble-time" dateTime={pendingTurn.createdAt}>
                      {formatTurnTime(pendingTurn.createdAt)}
                    </time>
                  </div>

                  <div className="chat-assistant-lane">
                    <header className="chat-assistant-head">
                      <span className="chat-assistant-brand">
                        <PapaMark size={18} />
                        <strong>PAPA</strong>
                      </span>
                      {pendingTurn.status === 'streaming' && pendingTurn.statusLine && (
                        <small className="chat-meta" role="status">
                          {pendingTurn.statusLine}
                        </small>
                      )}
                    </header>

                    {pendingTurn.steps.length > 0 && (
                      <details className="harness-steps" open={pendingTurn.status === 'streaming'}>
                        <summary>
                          {pendingTurn.status === 'streaming'
                            ? `Đang kiểm tra (${pendingTurn.steps.length} bước)`
                            : `Đã kiểm tra ${pendingTurn.steps.length} bước`}
                        </summary>
                        <ul>
                          {pendingTurn.steps.map((s, i) => (
                            <li key={`${s.label}-${i}`}>
                              <span>{s.label}</span>
                              {s.detail && <span className="harness-step-detail">{s.detail}</span>}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}

                    {pendingTurn.text && (
                      <div className="chat-md">
                        <AssistantAnswer text={pendingTurn.text} />
                      </div>
                    )}

                    {pendingTurn.widgets.length > 0 && (
                      <WidgetRegistry
                        widgets={pendingTurn.widgets}
                        onSendPrompt={(p) => void sendMessage(p, null, { preserveComposer: true })}
                        onPrefillPrompt={(p) => setInput(p)}
                      />
                    )}

                    {pendingTurn.status === 'error' && pendingTurn.errorMessage && (
                      <div role="alert" className="chat-error-inline">
                        <p>{pendingTurn.errorMessage}</p>
                        <div className="chat-error-actions">
                          <button
                            type="button"
                            className="chat-action-btn chat-action-btn-primary"
                            onClick={handleRetryPending}
                          >
                            <Icon name="refresh" />
                            <span>Thử lại</span>
                          </button>
                          <button
                            type="button"
                            className="chat-action-btn"
                            onClick={handleRestorePending}
                          >
                            <span>Sửa tin nhắn</span>
                          </button>
                          {byokReady === false && (
                            <button type="button" className="chat-action-btn" onClick={openHub}>
                              <span>Mở BYOK</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </article>
              )}

              <div ref={endRef} className="chat-scroll-anchor" />
            </div>
          )}
        </div>
      </div>

      <div className="hero-composer-dock">
        <div ref={composerInnerRef} className="hero-composer-inner">
          {showJumpBottom && !slashOpen && (
            <button
              type="button"
              className="chat-jump-bottom"
              onClick={() => scrollToBottom('smooth')}
            >
              <Icon name="arrowDown" />
              <span>Tin mới nhất</span>
            </button>
          )}

          {slashOpen && (
            <div
              id="papa-slash-listbox"
              className="slash-palette"
              role="listbox"
              aria-label="Danh sách skill có sẵn"
            >
              <div className="slash-palette-head">
                <span>Skills có sẵn ({matchingSkills.length})</span>
                <span className="slash-palette-hint">↑↓ chọn, Enter chạy, Tab gắn</span>
              </div>
              <div className="slash-palette-scroll">
                {matchingSkills.map((item, idx) => (
                  <button
                    key={item.id}
                    ref={(node) => {
                      if (node) slashItemRefs.current.set(idx, node)
                      else slashItemRefs.current.delete(idx)
                    }}
                    id={`papa-slash-opt-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={idx === slashIndex}
                    className="slash-item"
                    data-active={idx === slashIndex ? 'true' : undefined}
                    onMouseMove={() => {
                      if (slashNavMode !== 'pointer') setSlashNavMode('pointer')
                      if (slashIndex !== idx) setSlashIndex(idx)
                    }}
                    onClick={() => handleSelectSkill(item)}
                  >
                    <code className="papa-code">{item.command}</code>
                    <span className="slash-item-copy">
                      <strong>{item.label}</strong>
                      <small>{item.description}</small>
                    </span>
                    <span className="slash-item-cat">
                      {item.source === 'private' ? 'Riêng' : item.category}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="harness-composer" data-demo-composer="true">
            {activeSkill && (
              <div className="composer-skill-row">
                <span className="composer-skill-pill">
                  <code>{activeSkill.command}</code>
                  <span>{activeSkill.label}</span>
                  <button
                    type="button"
                    className="composer-skill-remove"
                    aria-label={`Bỏ skill ${activeSkill.command}`}
                    onClick={() => {
                      setActiveSkill(null)
                      inputRef.current?.focus()
                    }}
                  >
                    <Icon name="close" />
                  </button>
                </span>
              </div>
            )}

            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              disabled={busy}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={slashOpen}
              aria-controls={slashOpen ? 'papa-slash-listbox' : undefined}
              aria-activedescendant={
                slashOpen && matchingSkills.length
                  ? `papa-slash-opt-${Math.min(slashIndex, matchingSkills.length - 1)}`
                  : undefined
              }
              onChange={(e) => {
                const next = e.target.value
                setInput(next)
                if (
                  slashPaletteForced &&
                  !(next.trimStart().startsWith('/') && !/\s/.test(next.trimStart()))
                ) {
                  setSlashPaletteForced(false)
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder={placeholderText}
              aria-label="Nhập tin nhắn cho PAPA"
            />
            <div className="harness-composer-bar">
              <div className="harness-composer-left">
                <button
                  type="button"
                  className="harness-composer-tool"
                  aria-label="Mở danh sách skill (/)"
                  aria-pressed={slashOpen}
                  title="Skills có sẵn (/)"
                  onClick={() => {
                    if (slashOpen) {
                      setSlashPaletteForced(false)
                      if (input.trimStart().startsWith('/') && !/\s/.test(input.trimStart())) {
                        setInput('')
                      }
                    } else {
                      setSlashPaletteForced(true)
                    }
                    inputRef.current?.focus()
                  }}
                >
                  <Icon name="plus" />
                </button>
                <button
                  type="button"
                  className="harness-model-chip"
                  data-ready={byokReady === false ? 'false' : 'true'}
                  onClick={openHub}
                  title="Cấu hình nhà cung cấp AI & BYOK"
                >
                  <span>
                    {byokReady === null ? 'Đang kiểm tra model…' : compactModelName(activeModel)}
                  </span>
                </button>
              </div>

              {busy ? (
                <button
                  type="button"
                  className="harness-send-btn harness-stop-btn"
                  aria-label="Dừng phản hồi"
                  title="Dừng phản hồi"
                  onClick={() => abortRef.current?.abort()}
                >
                  <Icon name="stop" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="harness-send-btn"
                  disabled={!input.trim() && !(activeSkill && !activeSkill.requiresArgs)}
                  aria-label="Gửi tin nhắn"
                  title="Gửi (Enter)"
                >
                  <Icon name="send" />
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </section>
  )
}
