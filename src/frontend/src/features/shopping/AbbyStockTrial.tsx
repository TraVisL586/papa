import { useEffect, useRef, useState } from 'react'
import { post } from '../../shared/http'
import { loadWatch, watchPath, type WatchedCart } from './watch'
import { abbyTrialNoticeEvent } from './cart-events'

const stages = [
  { id: 'baseline', label: 'Đặt món về 0 tại chi nhánh đang theo dõi' },
  { id: 'other-branch', label: 'Cho đủ hàng ở chi nhánh khác' },
  { id: 'partial', label: 'Cho hàng về nhưng chưa đủ số gói' },
  { id: 'enough', label: 'Cho đủ số gói tại chi nhánh đang theo dõi' },
] as const

export type StockQuantity = { branch: string; id: number; quantity: number | null }
export type TrialStock = {
  branch: string
  otherBranch: string
  itemId: number
  quantity: number
  required: number
  changes: (StockQuantity & { previousQuantity: number | null })[]
}
type TrialWatch = WatchedCart<
  { branch: string },
  { items: { id: number; name: string; quantity: number }[] },
  {
    details: { id: number; quantity: number | null }[]
  }
>
type Job = {
  kind: string
  resourceId: string
  updatedAt: string
  delivery: string
  noticeId?: string
}
type Notice = { id: string; path: string }

export function AbbyStockTrial({
  watchId,
  draftPending,
  onApplied,
  onBusyChange,
}: {
  watchId: string
  draftPending?: boolean
  onApplied: (stock: TrialStock) => void
  onBusyChange: (busy: boolean) => void
}) {
  const [position, setPosition] = useState(0)
  const [stock, setStock] = useState<TrialStock>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [noticeId, setNoticeId] = useState('')
  const controller = useRef<AbortController | null>(null)
  const applied = useRef<{ checkedAt: string; stock: TrialStock } | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  async function run() {
    const stage = stages[position]
    if (!stage || controller.current || draftPending) return
    const request = new AbortController()
    controller.current = request
    const { signal } = request
    setBusy(true)
    onBusyChange(true)
    setError('')
    try {
      if (!applied.current) {
        const baseline = await loadWatch<TrialWatch>(watchId, signal)
        if (!baseline?.canStop)
          throw new Error('Giỏ đã dừng theo dõi. Quay lại bước theo dõi giỏ để đăng ký lại.')
        const response = await fetch('/api/demo/scenarios/genui-shopping', {
          ...post({ watchId, stage: stage.id }),
          signal,
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'Chưa cập nhật được tồn kho thử.')
        applied.current = { checkedAt: baseline.checkedAt, stock: result as TrialStock }
        setStock(applied.current.stock)
        onApplied(applied.current.stock)
      }
      const { stock: nextStock, checkedAt: previousCheck } = applied.current
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000))
        signal.throwIfAborted()
        const watch = await loadWatch<TrialWatch>(watchId, signal)
        if (!watch?.canStop) throw new Error('Giỏ đã dừng theo dõi trong lúc thử.')
        const checkedAt = Date.parse(watch.checkedAt)
        if (
          checkedAt <= Date.parse(previousCheck) ||
          watch.observation?.details.find((item) => item.id === nextStock.itemId)?.quantity !==
            nextStock.quantity
        )
          continue
        if (stage.id !== 'baseline') {
          const jobsResponse = await fetch('/api/ops/jobs', { signal })
          if (!jobsResponse.ok)
            throw new Error('Chưa đọc được kết quả kiểm tồn trong Hoạt động nền.')
          const { jobs } = (await jobsResponse.json()) as { jobs: Job[] }
          const matching = jobs.filter(
            (job) =>
              job.kind === 'shopping-stock' &&
              job.resourceId === watchId &&
              Date.parse(job.updatedAt) > Date.parse(previousCheck),
          )
          if (stage.id === 'enough') {
            const noticeIds = new Set(
              matching.flatMap((job) => (job.noticeId ? [job.noticeId] : [])),
            )
            const inboxResponse = await fetch('/api/inbox', { signal })
            if (!inboxResponse.ok) throw new Error('Chưa mở được Hộp thư để kiểm tra báo hàng về.')
            const { items } = (await inboxResponse.json()) as { items: Notice[] }
            const notice = items.find(
              (item) => noticeIds.has(item.id) && item.path === watchPath(watchId),
            )
            if (!notice) continue
            applied.current = null
            setPosition(position + 1)
            setNoticeId(notice.id)
            window.dispatchEvent(
              new CustomEvent(abbyTrialNoticeEvent, { detail: { watchId, noticeId: notice.id } }),
            )
            window.dispatchEvent(new Event('papa-inbox-refresh'))
            return
          }
          if (matching.some((job) => job.noticeId))
            throw new Error(
              'Có tin trong ca đáng lẽ im lặng. Kiểm tra lại Hộp thư trước khi tiếp tục.',
            )
          if (!matching.some((job) => job.delivery === 'silent')) continue
        }
        applied.current = null
        setPosition(position + 1)
        return
      }
      throw new Error('Chưa xác nhận được lượt kiểm tồn. Thử lại hoặc xem Hoạt động nền.')
    } catch (problem) {
      if (!signal.aborted)
        setError(problem instanceof Error ? problem.message : 'Chưa kiểm được tồn kho.')
    } finally {
      controller.current = null
      if (!signal.aborted) {
        setBusy(false)
        onBusyChange(false)
      }
    }
  }

  const lastResult =
    stock && position > 0 && !applied.current && !busy
      ? [
          `Abby ${stock.branch} đã được kiểm tra ở mức 0/${stock.required} gói.`,
          `Không gửi tin vì giỏ theo dõi Abby ${stock.branch}, còn Abby ${stock.otherBranch} mới là nơi có đủ hàng.`,
          `Không gửi tin vì giỏ vẫn thiếu ${stock.required - stock.quantity} gói tại Abby ${stock.branch}.`,
          `Đã có tin hàng về. Abby ${stock.branch} có đủ ${stock.required} gói cho giỏ.`,
        ][position - 1]
      : null

  return (
    <section
      id="abby-stock-trial"
      className="panel stock-scenario-picker"
      aria-labelledby="abby-stock-trial-title"
      data-demo-stock-result={lastResult ? '' : undefined}
    >
      <h2 id="abby-stock-trial-title">Thử báo hàng về cho giỏ đang theo dõi</h2>
      <p>
        {stock
          ? `Abby ${stock.branch} · Giỏ cần ${stock.required} gói brownie mini`
          : 'Thử tồn mô phỏng trên giỏ đang theo dõi.'}
      </p>
      <p role="status">{busy ? 'Đang chờ PAPA kiểm tra tồn…' : lastResult}</p>
      {draftPending && (
        <p>Nạp bản nháp và áp dụng kịch bản trong bảng trước khi thử báo hàng về.</p>
      )}
      {stages[position] && (
        <button
          key={stages[position].id}
          type="button"
          className="secondary"
          data-demo-stock-action={position + 1}
          disabled={busy || draftPending}
          onClick={() => void run()}
        >
          {busy
            ? 'Đang kiểm tồn…'
            : error && applied.current
              ? 'Kiểm tra lại kết quả'
              : position > 0
                ? `Tiếp tục · ${stages[position].label}`
                : stages[position].label}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {noticeId && (
        <a
          className="primary-link"
          data-demo-stock-action="5"
          href={`/hop-thu?tin=${encodeURIComponent(noticeId)}`}
        >
          Mở Hộp thư xem tin hàng về →
        </a>
      )}
    </section>
  )
}
