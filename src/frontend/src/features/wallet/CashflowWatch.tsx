import { useEffect, useState } from 'react'
import { post } from '../../shared/http'
import type { CashflowForecast } from './FinanceSummary'

type Watch = {
  available: boolean
  id: string | null
  enabled: boolean
  revision: number
  days: number
  artifact?: CashflowForecast | null
}

export function CashflowWatch({
  walletRevision,
  watchId,
  onEnabledChange,
  onWatchForecast,
}: {
  walletRevision: number
  watchId?: string
  onEnabledChange?: (enabled: boolean) => void
  onWatchForecast?: (forecast: CashflowForecast | null | undefined) => void
}) {
  const [data, setData] = useState<Watch>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  async function refresh(signal?: AbortSignal) {
    const response = await fetch('/api/finance/watch', { signal })
    if (!response.ok) throw new Error('Chưa đọc được trạng thái theo dõi.')
    const next = await response.json()
    setData(next)
    onEnabledChange?.(next.enabled)
    window.dispatchEvent(
      new CustomEvent('papa-finance-watch-changed', { detail: { enabled: Boolean(next.enabled) } }),
    )
  }

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal).catch(() => {
      if (!controller.signal.aborted) {
        setError('Chưa đọc được trạng thái theo dõi. Bạn thử tải lại nhé.')
      }
    })
    const onRefresh = () => void refresh(controller.signal).catch(() => {})
    window.addEventListener('papa:wallet-refresh', onRefresh)
    window.addEventListener('papa:attention-refresh', onRefresh)
    document.addEventListener('visibilitychange', onRefresh)
    return () => {
      window.removeEventListener('papa:wallet-refresh', onRefresh)
      window.removeEventListener('papa:attention-refresh', onRefresh)
      document.removeEventListener('visibilitychange', onRefresh)
      controller.abort()
    }
  }, [walletRevision])

  const watchedForecast = watchId && data?.id === watchId ? (data.artifact ?? null) : undefined
  useEffect(() => {
    onWatchForecast?.(watchedForecast)
  }, [watchedForecast, onWatchForecast])

  async function toggle() {
    if (!data || busy) return
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      const response = await fetch(
        '/api/finance/watch',
        post({ revision: data.revision, enabled: !data.enabled, days: data.days }),
      )
      const next = await response.json()
      if (!response.ok) {
        if (response.status === 409) setData(next)
        throw new Error(next.error || 'Chưa lưu được lựa chọn.')
      }
      setData(next)
      onEnabledChange?.(next.enabled)
      window.dispatchEvent(
        new CustomEvent('papa-finance-watch-changed', {
          detail: { enabled: Boolean(next.enabled) },
        }),
      )
      setFeedback(
        next.enabled
          ? 'Đã bật theo dõi. Mình sẽ báo khi có thiếu hụt đủ căn cứ.'
          : 'Đã tắt theo dõi dòng tiền.',
      )
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Bạn thử lại nhé.')
    } finally {
      setBusy(false)
    }
  }

  if (data && watchId && watchId !== data.id) {
    return (
      <section className="panel">
        <p>Không tìm thấy hồ sơ dòng tiền trong phiên này.</p>
      </section>
    )
  }

  return (
    <section className="panel finance-watch" aria-label="Theo dõi dòng tiền">
      <h2>Theo dõi dòng tiền</h2>
      {data?.available && (
        <p className="studio-muted" role="status">
          {data.enabled ? 'Đang theo dõi ví' : 'Chưa bật theo dõi'}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={busy || !data?.available}
          aria-pressed={data?.enabled ?? false}
          onClick={() => void toggle()}
        >
          {busy ? 'Đang lưu…' : data?.enabled ? 'Tắt theo dõi ví' : 'Bật theo dõi ví'}
        </button>
      </div>
      {data?.available === false && <p>Theo dõi dòng tiền chưa sẵn sàng ở môi trường này.</p>}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
