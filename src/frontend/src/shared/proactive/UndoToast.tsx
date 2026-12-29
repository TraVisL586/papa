import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { undoAction } from './api'

export interface ToastEntry {
  id: string
  title: string
  detail?: string
  actionId?: string
  onUndo?: () => Promise<void> | void
  tone?: 'emerald' | 'warn' | 'danger'
  durationMs: number
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastEntry, 'id' | 'durationMs'> & { durationMs?: number }) => void
}

const ToastContext = createContext<ToastContextValue>({
  pushToast: () => {},
})

export function useUndoToast(): ToastContextValue {
  return useContext(ToastContext)
}

export function UndoToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([])
  const timersRef = useRef<Map<string, number>>(new Map())

  const dismiss = useCallback((id: string) => {
    const timer = timersRef.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timersRef.current.delete(id)
    }
    setToasts((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const pushToast = useCallback(
    (input: Omit<ToastEntry, 'id' | 'durationMs'> & { durationMs?: number }) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const durationMs = input.durationMs ?? 10_000
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id)
        setToasts((prev) => prev.filter((item) => item.id !== id))
      }, durationMs)
      timersRef.current.set(id, timer)
      setToasts((prev) => {
        const next = [...prev, { ...input, id, durationMs }]
        if (next.length > 4) {
          const evicted = next.splice(0, next.length - 4)
          for (const item of evicted) {
            const oldTimer = timersRef.current.get(item.id)
            if (oldTimer !== undefined) {
              window.clearTimeout(oldTimer)
              timersRef.current.delete(item.id)
            }
          }
        }
        return next
      })
    },
    [],
  )

  useEffect(() => {
    const timers = timersRef.current
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer)
      timers.clear()
    }
  }, [])

  useEffect(() => {
    const onGlobal = (event: Event) => {
      const detail = (
        event as CustomEvent<Omit<ToastEntry, 'id' | 'durationMs'> & { durationMs?: number }>
      ).detail
      if (detail?.title) pushToast(detail)
    }
    window.addEventListener('papa:undo-toast', onGlobal)
    return () => window.removeEventListener('papa:undo-toast', onGlobal)
  }, [pushToast])

  async function handleUndo(item: ToastEntry) {
    dismiss(item.id)
    try {
      if (item.onUndo) {
        await item.onUndo()
      } else if (item.actionId) {
        await undoAction(item.actionId)
        window.dispatchEvent(new Event('papa:briefing-refresh'))
      }
      pushToast({
        title: 'Đã hoàn tác',
        detail: item.title,
        tone: 'emerald',
        durationMs: 4000,
      })
    } catch {
      pushToast({
        title: 'Chưa thể hoàn tác',
        detail: 'Hành động có thể đã hết hạn hoàn tác hoặc đã thay đổi.',
        tone: 'danger',
        durationMs: 5000,
      })
    }
  }

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      {toasts.length > 0 && (
        <div className="papa-toast-stack" aria-live="polite" aria-atomic="false">
          {toasts.map((item) => (
            <div
              key={item.id}
              className="papa-undo-toast"
              data-tone={item.tone ?? 'emerald'}
              role="status"
            >
              <div className="papa-undo-toast-body">
                <strong>{item.title}</strong>
                {item.detail && <span>{item.detail}</span>}
              </div>
              <div className="papa-undo-toast-actions">
                {(item.actionId || item.onUndo) && (
                  <button
                    type="button"
                    className="papa-undo-btn"
                    onClick={() => void handleUndo(item)}
                  >
                    Hoàn tác
                  </button>
                )}
                <button
                  type="button"
                  className="papa-undo-dismiss"
                  aria-label="Đóng thông báo"
                  onClick={() => dismiss(item.id)}
                >
                  ×
                </button>
              </div>
              <span
                className="papa-undo-bar"
                style={{ animationDuration: `${item.durationMs}ms` }}
                aria-hidden="true"
              />
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  )
}
