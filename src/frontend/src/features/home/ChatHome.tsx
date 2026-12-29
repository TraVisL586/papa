import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { navigate } from '../../app/router'
import { WidgetRegistry } from '../../shared/genui/WidgetRegistry'
import type { GenerativeWidget } from '../../shared/genui/types'
import { readNdjson } from '../../shared/ndjson'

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

const STARTER_PROMPTS = [
  'Kiểm tra deadline .ics & mục tiêu cần ưu tiên tuần này',
  'Tổng quan chi tiêu tháng này & hóa đơn sắp tới',
  'Tạo mục tiêu dài hạn theo dõi tiến độ đồ án',
  'Kiểm tra thông báo/cửa sổ đang mở qua OS Companion',
]

export function ChatHome({
  conversationId,
  appointmentId,
}: {
  conversationId: string
  appointmentId?: string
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
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  const checkByok = useCallback(async () => {
    try {
      const res = await fetch('/api/byok/providers', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        providers?: unknown[]
        serverFallbackAvailable?: boolean
      }
      setByokReady(Boolean((data.providers?.length ?? 0) > 0 || data.serverFallbackAvailable))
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
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turns.length, streamingText, streamingWidgets.length, streamingSteps.length])

  async function sendMessage(rawText?: string) {
    const message = (rawText ?? input).trim()
    if (!message || busy) return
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
        if (data.code === 'byok-required') setByokReady(false)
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

  return (
    <section className="chat-surface" aria-label="Hội thoại với PAPA">
      {byokReady === false && (
        <div role="status" className="chat-byok-banner">
          <span>
            Chưa có API key AI (BYOK). Thêm OpenRouter <code className="papa-code">:free</code>,
            Gemini, OpenAI, Claude hoặc Ollama để chat trực tiếp.
          </span>
          <button
            type="button"
            className="secondary papa-btn-sm"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent('papa:select-canvas', { detail: { tab: 'hub' } }),
              )
              navigate('/')
            }}
          >
            Mở BYOK &amp; MCP Hub
          </button>
        </div>
      )}

      <div className="chat-thread">
        {turns.length === 0 && !busy && (
          <div className="chat-welcome-card">
            <h3>Hỏi hoặc giao việc dài hạn cho PAPA</h3>
            <p>
              Kết nối Lịch, Học tập (.ics), Chi tiêu, Standing Goals và Dynamic MCP Hub với cơ chế
              tự chủ L0–L3 minh bạch.
            </p>
            <div className="chat-starter-grid">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="chat-starter-chip"
                  onClick={() => void sendMessage(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn) => (
          <article key={turn.id} className="chat-turn">
            <div className="chat-bubble-user">{turn.message}</div>
            <div className="chat-bubble-assistant">
              {turn.steps && turn.steps.length > 0 && (
                <details className="chat-steps">
                  <summary>▸ Đã kiểm tra {turn.steps.length} bước</summary>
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
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.response.answer}</ReactMarkdown>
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
                  {turn.response.provider ?? 'ai'} · {turn.response.model ?? ''}
                  {turn.response.latencyMs ? ` · ${turn.response.latencyMs}ms` : ''}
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
              <details className="chat-steps" open>
                <summary>▸ Đang kiểm tra ({streamingSteps.length} bước)</summary>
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

      {error && (
        <p role="alert" className="papa-alert papa-alert-danger">
          {error}
        </p>
      )}

      <form onSubmit={handleSubmit} className="chat-composer">
        <input
          ref={inputRef}
          type="text"
          value={input}
          disabled={busy}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Nhắn PAPA — lịch, deadline .ics, mục tiêu, hoặc MCP…"
          aria-label="Nhập tin nhắn cho PAPA"
        />
        <button type="submit" disabled={busy || !input.trim()}>
          {busy ? 'Đang gửi…' : 'Gửi'}
        </button>
      </form>
    </section>
  )
}
