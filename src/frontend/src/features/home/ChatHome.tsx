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
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { WidgetRegistry } from '../../shared/genui/WidgetRegistry'
import type { GenerativeWidget } from '../../shared/genui/types'
import { readNdjson } from '../../shared/ndjson'
import { Icon } from '../../shared/ui/Icon'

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
    provider?: string
    model?: string
    latencyMs?: number
  }
}

type SlashCommand = {
  cmd: string
  label: string
  desc: string
  action: 'canvas' | 'prompt'
  canvas?: 'calendar' | 'study' | 'expenses' | 'hub' | 'ops' | 'briefing'
  prompt?: string
}

const SLASH_COMMANDS: SlashCommand[] = [
  {
    cmd: '/muc-tieu',
    label: 'Mục tiêu dài hạn',
    desc: 'Mở Standing Goals & tự hẹn lịch wait_until',
    action: 'canvas',
    canvas: 'ops',
  },
  {
    cmd: '/lich',
    label: 'Lịch hôm nay',
    desc: 'Xem lịch 7 ngày tới và thêm cuộc hẹn',
    action: 'canvas',
    canvas: 'calendar',
  },
  {
    cmd: '/hoc-tap',
    label: 'Học tập (.ics)',
    desc: 'Quản lý deadline Moodle / Courses UIT',
    action: 'canvas',
    canvas: 'study',
  },
  {
    cmd: '/chi-tieu',
    label: 'Chi tiêu & Hóa đơn',
    desc: 'Xem tiến độ hạn mức tháng và hóa đơn định kỳ',
    action: 'canvas',
    canvas: 'expenses',
  },
  {
    cmd: '/ket-noi',
    label: 'BYOK, MCP & Đẩy chủ động',
    desc: 'Cấu hình OpenRouter :free, MCP server, Telegram',
    action: 'canvas',
    canvas: 'hub',
  },
  {
    cmd: '/tu-chu',
    label: 'Đề xuất chủ động',
    desc: 'Mở bảng tóm tắt & duyệt nhanh L1/L3',
    action: 'canvas',
    canvas: 'briefing',
  },
  {
    cmd: '/kiem-tra',
    label: 'Rà soát ngay',
    desc: 'Hỏi PAPA tổng hợp deadline, chi tiêu và việc ưu tiên',
    action: 'prompt',
    prompt: 'Rà soát ngay tất cả deadline 72h, mục tiêu đang canh và hóa đơn sắp đến hạn.',
  },
]

const STARTER_PROMPTS = [
  'Kiểm tra deadline .ics & ưu tiên tuần này',
  'Tổng quan chi tiêu tháng & hóa đơn 48h',
  'Tạo mục tiêu theo dõi tiến độ đồ án',
  'Rà thông báo mới qua OS Companion',
]

function compactModelName(model: string | null): string {
  if (!model) return 'Chưa có key AI'
  const parts = model.split('/')
  return parts[parts.length - 1] ?? model
}

export function ChatHome({
  conversationId,
  appointmentId,
  headerSlot,
  onSelectCanvas,
  onOpenBriefing,
}: {
  conversationId: string
  appointmentId?: string
  headerSlot?: ReactNode
  onSelectCanvas?: (tab: 'calendar' | 'study' | 'expenses' | 'hub' | 'ops') => void
  onOpenBriefing?: () => void
}) {
  const [turns, setTurns] = useState<TurnItem[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [streamingSteps, setStreamingSteps] = useState<StepEntry[]>([])
  const [streamingWidgets, setStreamingWidgets] = useState<GenerativeWidget[]>([])
  const [statusLine, setStatusLine] = useState('')
  const [error, setError] = useState('')
  const [byokReady, setByokReady] = useState<boolean | null>(null)
  const [activeModel, setActiveModel] = useState<string | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const abortRef = useRef<AbortController | null>(null)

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

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch(`/api/chat/conversations/${encodeURIComponent(conversationId)}`, {
        cache: 'no-store',
      })
      if (!res.ok) return
      const data = (await res.json()) as { turns?: TurnItem[] }
      setTurns(Array.isArray(data.turns) ? data.turns : [])
    } catch {
      // Keep UI interactive even if history fails to load.
    }
  }, [conversationId])

  useEffect(() => {
    void loadHistory()
    void checkByok()
    const onByok = () => void checkByok()
    const onPrefill = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text
      if (typeof text === 'string' && text.trim()) {
        setInput(text)
        window.setTimeout(() => inputRef.current?.focus(), 0)
      }
    }
    window.addEventListener('papa:byok-refresh', onByok)
    window.addEventListener('papa:prefill-prompt', onPrefill)
    return () => {
      window.removeEventListener('papa:byok-refresh', onByok)
      window.removeEventListener('papa:prefill-prompt', onPrefill)
      abortRef.current?.abort()
    }
  }, [loadHistory, checkByok])

  useEffect(() => {
    const prefill = new URLSearchParams(window.location.search).get('prefill')
    if (prefill) setInput(prefill)
  }, [])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 148)}px`
  }, [input])

  useEffect(() => {
    if (turns.length === 0 && !busy) return
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turns.length, streamingText, streamingWidgets.length, streamingSteps.length, busy])

  const slashQuery = useMemo(() => {
    const trimmed = input.trimStart()
    if (!trimmed.startsWith('/')) return null
    const token = trimmed.split(/\s/)[0]
    if (trimmed.includes(' ')) return null
    return token.toLowerCase()
  }, [input])

  const matchingSlash = useMemo(() => {
    if (slashQuery === null) return []
    return SLASH_COMMANDS.filter(
      (item) =>
        item.cmd.startsWith(slashQuery) || item.label.toLowerCase().includes(slashQuery.slice(1)),
    )
  }, [slashQuery])

  useEffect(() => {
    setSlashIndex(0)
  }, [slashQuery])

  function openHub() {
    if (onSelectCanvas) onSelectCanvas('hub')
    else window.dispatchEvent(new CustomEvent('papa:select-canvas', { detail: { tab: 'hub' } }))
  }

  function runSlashCommand(item: SlashCommand) {
    setInput('')
    if (item.action === 'prompt' && item.prompt) {
      void sendMessage(item.prompt)
      return
    }
    if (item.canvas === 'briefing') {
      if (onOpenBriefing) onOpenBriefing()
      else window.dispatchEvent(new CustomEvent('papa:open-briefing'))
      return
    }
    if (item.canvas && onSelectCanvas) {
      onSelectCanvas(item.canvas)
    } else if (item.canvas) {
      window.dispatchEvent(new CustomEvent('papa:select-canvas', { detail: { tab: item.canvas } }))
    }
  }

  async function sendMessage(rawText?: string) {
    const message = (rawText ?? input).trim()
    if (!message || busy) return
    if (message.startsWith('/') && !message.includes(' ')) {
      const exact = SLASH_COMMANDS.find((c) => c.cmd === message.toLowerCase())
      if (exact) {
        runSlashCommand(exact)
        return
      }
    }
    setBusy(true)
    setError('')
    setInput('')
    setStreamingText('')
    setStreamingSteps([])
    setStreamingWidgets([])
    setStatusLine('Đang kết nối mô hình…')

    const controller = new AbortController()
    abortRef.current = controller
    const turnId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `00000000-0000-4000-8000-${Date.now().toString(16).slice(-12).padStart(12, '0')}`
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
          message: appointmentId ? `[Về cuộc hẹn ${appointmentId}] ${message}` : message,
          conversationId,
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
        let finalTurn: TurnItem | null = null
        await readNdjson(res, (chunk) => {
          const evt = chunk as {
            type?: string
            text?: string
            label?: string
            detail?: string
            message?: string
            widget?: GenerativeWidget
            turn?: TurnItem
          }
          if (evt.type === 'status' && evt.message) {
            setStatusLine(evt.message)
          } else if (evt.type === 'step' && evt.label) {
            const step = { label: evt.label, detail: evt.detail }
            collectedSteps.push(step)
            setStreamingSteps([...collectedSteps])
          } else if (evt.type === 'text' && evt.text) {
            setStatusLine('')
            setStreamingText((prev) => prev + evt.text)
          } else if (evt.type === 'widget' && evt.widget) {
            setStreamingWidgets((prev) =>
              prev.some((w) => w.id === evt.widget!.id) ? prev : [...prev, evt.widget!],
            )
          } else if (evt.type === 'error' && evt.message) {
            setError(evt.message)
          } else if (evt.type === 'done' && evt.turn) {
            finalTurn = { ...evt.turn, steps: collectedSteps.length ? collectedSteps : undefined }
          }
        })
        if (finalTurn) setTurns((prev) => [...prev, finalTurn!])
        else await loadHistory()
      } else {
        const turn = (await res.json()) as TurnItem
        setTurns((prev) => [...prev, turn])
      }
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:conversations-refresh'))
      window.dispatchEvent(new Event('papa:ai-usage-refresh'))
      window.dispatchEvent(new Event('papa:rpd-refresh'))
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Chưa gửi được tin nhắn.')
      }
    } finally {
      setStreamingText('')
      setStreamingSteps([])
      setStreamingWidgets([])
      setStatusLine('')
      setBusy(false)
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    void sendMessage()
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (matchingSlash.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashIndex((prev) => (prev + 1) % matchingSlash.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashIndex((prev) => (prev - 1 + matchingSlash.length) % matchingSlash.length)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        runSlashCommand(matchingSlash[slashIndex] ?? matchingSlash[0])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setInput('')
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void sendMessage()
    }
  }

  const slashOpen = matchingSlash.length > 0

  return (
    <section className="hero-chat" aria-label="Hội thoại với PAPA">
      {headerSlot}

      <div className="hero-chat-scroll">
        <div className="hero-chat-inner">
          {turns.length === 0 && !busy && (
            <div className="hero-greeting">
              <h1>Hôm nay mình giúp gì cho bạn?</h1>
              <p>
                Hỏi trực tiếp, giao mục tiêu dài hạn, hoặc gõ <code className="papa-code">/</code>{' '}
                để mở nhanh công cụ.
              </p>
              <div className="chat-starter-grid">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="chat-starter-chip"
                    onClick={() => void sendMessage(prompt)}
                  >
                    <span>{prompt}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="chat-thread">
            {turns.map((turn) => (
              <article key={turn.id} className="chat-turn">
                <div className="chat-bubble-user">{turn.message}</div>
                <div className="chat-bubble-assistant">
                  {turn.steps && turn.steps.length > 0 && (
                    <details className="harness-steps">
                      <summary>Đã kiểm tra {turn.steps.length} bước</summary>
                      <ul>
                        {turn.steps.map((s, i) => (
                          <li key={`${s.label}-${i}`}>
                            <span>{s.label}</span>
                            {s.detail && <span>{s.detail}</span>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <div className="chat-md">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {turn.response.answer}
                    </ReactMarkdown>
                  </div>
                  {turn.response.widgets && turn.response.widgets.length > 0 && (
                    <WidgetRegistry
                      widgets={turn.response.widgets}
                      onSendPrompt={(p) => void sendMessage(p)}
                      onPrefillPrompt={(p) => setInput(p)}
                    />
                  )}
                  {(turn.response.provider || turn.response.latencyMs) && (
                    <small className="chat-meta">
                      {turn.response.model ? compactModelName(turn.response.model) : 'ai'}
                      {turn.response.latencyMs ? `, ${turn.response.latencyMs}ms` : ''}
                    </small>
                  )}
                </div>
              </article>
            ))}

            {busy && (
              <article className="chat-bubble-assistant">
                {statusLine && (
                  <small className="chat-meta" role="status">
                    {statusLine}
                  </small>
                )}
                {streamingSteps.length > 0 && (
                  <details className="harness-steps" open>
                    <summary>Đang kiểm tra ({streamingSteps.length} bước)</summary>
                    <ul>
                      {streamingSteps.map((s, i) => (
                        <li key={`${s.label}-${i}`}>
                          <span>{s.label}</span>
                          {s.detail && <span>{s.detail}</span>}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {streamingText && (
                  <div className="chat-md">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingText}</ReactMarkdown>
                  </div>
                )}
                {streamingWidgets.length > 0 && <WidgetRegistry widgets={streamingWidgets} />}
              </article>
            )}
            <div ref={endRef} />
          </div>
        </div>
      </div>

      <div className="hero-composer-dock">
        <div className="hero-composer-inner">
          {error && (
            <p role="alert" className="papa-alert papa-alert-danger">
              {error}
            </p>
          )}

          {slashOpen && (
            <div
              id="papa-slash-listbox"
              className="slash-palette"
              role="listbox"
              aria-label="Lệnh nhanh"
            >
              {matchingSlash.map((item, idx) => (
                <button
                  key={item.cmd}
                  id={`papa-slash-opt-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={idx === slashIndex}
                  className="slash-item"
                  data-active={idx === slashIndex ? 'true' : undefined}
                  onMouseEnter={() => setSlashIndex(idx)}
                  onClick={() => runSlashCommand(item)}
                >
                  <code className="papa-code">{item.cmd}</code>
                  <span className="slash-item-copy">
                    <strong>{item.label}</strong>
                    <small>{item.desc}</small>
                  </span>
                </button>
              ))}
            </div>
          )}

          <form onSubmit={handleSubmit} className="harness-composer" data-demo-composer="true">
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              disabled={busy}
              role="combobox"
              aria-expanded={slashOpen}
              aria-controls={slashOpen ? 'papa-slash-listbox' : undefined}
              aria-activedescendant={slashOpen ? `papa-slash-opt-${slashIndex}` : undefined}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Nhắn PAPA hoặc gõ / để mở công cụ…"
              aria-label="Nhập tin nhắn cho PAPA"
            />
            <div className="harness-composer-bar">
              <div className="harness-composer-left">
                <button
                  type="button"
                  className="harness-composer-tool"
                  aria-label="Mở danh sách lệnh nhanh"
                  title="Lệnh nhanh (/)"
                  onClick={() => {
                    setInput('/')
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

              <button
                type="submit"
                className="harness-send-btn"
                disabled={busy || !input.trim()}
                aria-label={busy ? 'Đang gửi' : 'Gửi tin nhắn'}
                title="Gửi (Enter)"
              >
                <Icon name="send" />
              </button>
            </div>
          </form>
        </div>
      </div>
    </section>
  )
}
