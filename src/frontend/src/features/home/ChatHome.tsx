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

type TurnItem = {
  id: string
  message: string
  createdAt: string
  response: {
    answer: string
    widgets?: GenerativeWidget[]
    provider?: string
    model?: string
    latencyMs?: number
  }
}

const STARTER_PROMPTS = [
  'Kiểm tra các deadline .ics sắp đến hạn tuần này',
  'Tổng quan chi tiêu tháng này & hóa đơn sắp tới',
  'Soạn giúp mình tin nhắn Zalo xin phép nộp bài trễ 1 ngày',
  'Kiểm tra xem cửa sổ nào đang mở trên máy qua OS Companion',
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
  const [streamingWidgets, setStreamingWidgets] = useState<GenerativeWidget[]>([])
  const [statusLine, setStatusLine] = useState('')
  const [error, setError] = useState('')
  const [byokReady, setByokReady] = useState<boolean | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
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
      if (typeof text === 'string' && text.trim()) setInput(text)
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
  }, [turns.length, streamingText, streamingWidgets.length])

  async function sendMessage(rawText?: string) {
    const message = (rawText ?? input).trim()
    if (!message || busy) return
    setBusy(true)
    setError('')
    setInput('')
    setStreamingText('')
    setStreamingWidgets([])
    setStatusLine('Đang kết nối mô hình…')

    const controller = new AbortController()
    abortRef.current = controller
    const turnId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `00000000-0000-4000-8000-${Date.now().toString(16).slice(-12).padStart(12, '0')}`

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
            message?: string
            widget?: GenerativeWidget
            turn?: TurnItem
          }
          if (evt.type === 'status' && evt.message) setStatusLine(evt.message)
          else if (evt.type === 'text' && evt.text) {
            setStatusLine('')
            setStreamingText((prev) => prev + evt.text)
          } else if (evt.type === 'widget' && evt.widget) {
            setStreamingWidgets((prev) =>
              prev.some((w) => w.id === evt.widget!.id) ? prev : [...prev, evt.widget!],
            )
          } else if (evt.type === 'error' && evt.message) {
            setError(evt.message)
          } else if (evt.type === 'done' && evt.turn) {
            finalTurn = evt.turn
          }
        })
        if (finalTurn) setTurns((prev) => [...prev, finalTurn!])
        else await loadHistory()
      } else {
        const turn = (await res.json()) as TurnItem
        setTurns((prev) => [...prev, turn])
      }
      window.dispatchEvent(new Event('papa:briefing-refresh'))
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Chưa gửi được tin nhắn.')
      }
    } finally {
      setStreamingText('')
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
    <section
      className="home-chat-surface"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '16px',
        height: '100%',
      }}
    >
      {byokReady === false && (
        <div
          role="status"
          style={{
            border: '1px solid var(--primary)',
            borderRadius: '10px',
            padding: '10px 12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            background: 'var(--surface)',
          }}
        >
          <span style={{ fontSize: '0.86rem' }}>
            Chưa có API key AI (BYOK). Thêm key Gemini, OpenAI, Anthropic, OpenRouter hoặc Ollama để
            trò chuyện trực tiếp.
          </span>
          <button
            type="button"
            className="secondary"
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

      <div style={{ flex: 1, display: 'grid', gap: '14px', alignContent: 'start' }}>
        {turns.length === 0 && !busy && (
          <div style={{ display: 'grid', gap: '10px' }}>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.9rem' }}>
              PAPA v2 kết hợp công cụ lõi (Lịch, Học tập .ics, Chi tiêu, Watchers) và Dynamic MCP
              Hub. Thử nhanh một câu hỏi:
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="secondary"
                  style={{ fontSize: '0.82rem', textAlign: 'left' }}
                  onClick={() => void sendMessage(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn) => (
          <article key={turn.id} style={{ display: 'grid', gap: '8px' }}>
            <div
              style={{
                justifySelf: 'end',
                maxWidth: '85%',
                padding: '9px 13px',
                borderRadius: '14px 14px 4px 14px',
                background: 'var(--primary)',
                color: '#ffffff',
                fontSize: '0.92rem',
              }}
            >
              {turn.message}
            </div>
            <div
              style={{
                padding: '12px 14px',
                border: '1px solid var(--border)',
                borderRadius: '4px 14px 14px 14px',
                background: 'var(--surface)',
                display: 'grid',
                gap: '10px',
              }}
            >
              <div className="assistant-md" style={{ fontSize: '0.92rem', lineHeight: 1.55 }}>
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
                <small
                  style={{
                    color: 'var(--muted)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: '0.72rem',
                  }}
                >
                  {turn.response.provider ?? 'ai'} · {turn.response.model ?? ''}
                  {turn.response.latencyMs ? ` · ${turn.response.latencyMs}ms` : ''}
                </small>
              )}
            </div>
          </article>
        ))}

        {busy && (
          <article
            style={{
              padding: '12px 14px',
              border: '1px solid var(--border)',
              borderRadius: '12px',
              background: 'var(--surface)',
              display: 'grid',
              gap: '8px',
            }}
          >
            {statusLine && (
              <small style={{ color: 'var(--muted)' }} role="status">
                {statusLine}
              </small>
            )}
            {streamingText && (
              <div className="assistant-md" style={{ fontSize: '0.92rem', lineHeight: 1.55 }}>
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingText}</ReactMarkdown>
              </div>
            )}
            {streamingWidgets.length > 0 && <WidgetRegistry widgets={streamingWidgets} />}
          </article>
        )}
        <div ref={endRef} />
      </div>

      {error && (
        <p role="alert" style={{ margin: 0, color: 'var(--danger, #b42318)', fontSize: '0.86rem' }}>
          {error}
        </p>
      )}

      <form onSubmit={handleSubmit} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        <input
          type="text"
          value={input}
          disabled={busy}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Nhắn PAPA — hỏi lịch, deadline .ics, chi tiêu, hoặc bất kỳ MCP nào…"
          aria-label="Nhập tin nhắn cho PAPA"
          style={{ flex: 1, minHeight: '44px' }}
        />
        <button type="submit" disabled={busy || !input.trim()} style={{ minHeight: '44px' }}>
          {busy ? 'Đang trả lời…' : 'Gửi'}
        </button>
      </form>
    </section>
  )
}
