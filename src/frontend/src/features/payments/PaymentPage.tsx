import { useCallback, useEffect, useRef, useState } from 'react'
import { post } from '../../shared/http'
import { usePageRestore } from '../../shared/usePageRestore'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import { shoppingReturnHref } from './shopping-return'

type PaymentStatus = 'pending' | 'paid' | 'cancelled' | 'expired' | 'mismatch'

type PaymentRecord = {
  paymentId: string
  caseKind: string
  caseId: string
  description: string
  amountVnd: number
  currency: string
  stripeCheckoutSessionId: string | null
  status: PaymentStatus
  walletTransactionId: string | null
  walletApplied: boolean | null
  failureReason: string | null
  paidAt: string | null
  createdAt: string
  updatedAt: string
  source: 'sandbox'
}

type PaymentConfig = {
  available: boolean
  walletConnected: boolean
  sampleAmountVnd: number
  source: 'sandbox'
}

type WalletSummary = {
  balanceVnd: number | null
}

const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })
const datetime = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'Asia/Ho_Chi_Minh',
})

export function paymentIdFromPath(pathname: string): string | null {
  const match = /^\/thanh-toan\/([^/]+)\/?$/.exec(pathname)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

function statusHeading(payment: PaymentRecord, queryResult: string | null): string {
  switch (payment.status) {
    case 'paid':
      return 'Đã thanh toán thử thành công'
    case 'cancelled':
      return 'Đã hủy thanh toán thử'
    case 'expired':
      return 'Phiên thanh toán thử đã hết hạn'
    case 'mismatch':
      return 'Dữ liệu xác minh chưa khớp'
    default:
      return queryResult === 'success'
        ? 'Đang chờ xác minh từ Stripe'
        : 'Phiên thanh toán thử đang chờ xử lý'
  }
}

function statusDescription(payment: PaymentRecord, queryResult: string | null): string {
  switch (payment.status) {
    case 'paid':
      if (payment.walletApplied === true) {
        return 'Stripe Sandbox đã xác minh thanh toán và mình đã ghi một khoản chi thử vào ví của bạn.'
      }
      if (payment.walletApplied === false && payment.failureReason === 'insufficient_balance') {
        return 'Stripe Sandbox đã xác minh thanh toán, nhưng số dư ví thử hiện không đủ nên số dư ví được giữ nguyên.'
      }
      return 'Stripe Sandbox đã xác minh thanh toán. Phần ghi chi vào ví thử sẽ tự đồng bộ khi module ví (TH05) được nối.'
    case 'cancelled':
      return 'Bạn đã hủy ở bước thanh toán. Số dư ví thử của bạn được giữ nguyên.'
    case 'expired':
      return 'Phiên Stripe Checkout đã hết hạn trước khi hoàn tất. Số dư ví thử của bạn được giữ nguyên.'
    case 'mismatch':
      return `Mình phát hiện dữ liệu webhook không khớp (${payment.failureReason ?? 'mismatch'}) nên đã chặn ghi chi và giữ nguyên ví thử.`
    default:
      return queryResult === 'success'
        ? 'Mình chưa tự trừ ví khi chuyển hướng về trang này. Hệ thống đang chờ webhook Stripe xác minh hợp lệ.'
        : 'Phiên thanh toán chưa hoàn tất. Số dư ví thử hiện được giữ nguyên.'
  }
}

export function PaymentResultPage({ id }: { id: string }) {
  const queryResult = new URLSearchParams(window.location.search).get('result')
  const [payment, setPayment] = useState<PaymentRecord | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  usePageRestore(() => {
    setBusy(false)
  })
  const [pollCount, setPollCount] = useState(0)
  const cancelTriggered = useRef(false)

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      setBusy(true)
      try {
        const response = await fetch(`/api/payments/${encodeURIComponent(id)}`, { signal })
        if (response.status === 404) {
          setPayment(null)
          setError('Hồ sơ thanh toán không có hoặc không thuộc phiên trình duyệt này.')
          return null
        }
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          throw new Error(data.error || 'Chưa tải được trạng thái thanh toán thử.')
        }
        setError('')
        setPayment(data as PaymentRecord)
        return data as PaymentRecord
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : 'Chưa tải được trạng thái thanh toán thử.')
        }
        return null
      } finally {
        if (!signal?.aborted) setBusy(false)
      }
    },
    [id],
  )

  const reconcileNow = useCallback(async () => {
    setBusy(true)
    try {
      const response = await fetch(`/api/payments/${encodeURIComponent(id)}/reconcile`, post({}))
      if (response.status === 404) {
        setPayment(null)
        setError('Hồ sơ thanh toán không có hoặc không thuộc phiên trình duyệt này.')
        return
      }
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.error || 'Chưa đối chiếu được trạng thái từ Stripe.')
      }
      setError('')
      setPayment(data as PaymentRecord)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa đối chiếu được trạng thái từ Stripe.')
    } finally {
      setBusy(false)
    }
  }, [id])

  useEffect(() => {
    const controller = new AbortController()
    cancelTriggered.current = false
    setPollCount(0)

    async function loadInitial() {
      const current = await refresh(controller.signal)
      if (controller.signal.aborted || !current) return
      if (current.status === 'pending' && queryResult === 'cancelled' && !cancelTriggered.current) {
        cancelTriggered.current = true
        try {
          const response = await fetch(`/api/payments/${encodeURIComponent(id)}/cancel`, {
            ...post({}),
            signal: controller.signal,
          })
          if (response.ok) {
            setPayment((await response.json()) as PaymentRecord)
          }
        } catch {
          // Ignore cancel network errors; status remains safe and pending without debiting wallet.
        }
      }
    }

    void loadInitial()
    return () => controller.abort()
  }, [id, queryResult, refresh])

  useEffect(() => {
    if (
      !payment ||
      payment.status !== 'pending' ||
      queryResult === 'cancelled' ||
      pollCount >= 15
    ) {
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void refresh(controller.signal).finally(() => {
        if (!controller.signal.aborted) {
          setPollCount((count) => count + 1)
        }
      })
    }, 2000)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [payment, pollCount, queryResult, refresh])

  const isWorkshopCase = payment?.caseKind === 'workshop'
  const backHref = isWorkshopCase
    ? `/workshop/${encodeURIComponent(payment.caseId)}`
    : shoppingReturnHref(id)
  const backLabel = isWorkshopCase ? '← Về hồ sơ Sự kiện' : '← Về giỏ nguyên liệu'

  return (
    <main className="narrow payment-page">
      <a className="case-back" href={backHref}>
        {backLabel}
      </a>
      <h1>Kết quả thanh toán thử</h1>
      <p>
        <SourceLabel source="sandbox" detail="Stripe Checkout Test Mode" />
      </p>

      {error && (
        <section className="panel" role="alert">
          <p>{error}</p>
          <div className="payment-links">
            <a href={backHref}>{isWorkshopCase ? 'Về hồ sơ Sự kiện' : 'Về giỏ nguyên liệu'}</a>
            <a href="/tai-chinh">Mở ví thử</a>
            <a href="/">Về Trợ lý</a>
          </div>
        </section>
      )}

      {!error && !payment && <p role="status">Đang tải hồ sơ thanh toán thử…</p>}

      {payment && (
        <section className="panel" aria-live="polite">
          <h2 className={`payment-status payment-status-${payment.status}`}>
            {statusHeading(payment, queryResult)}
          </h2>
          <p>{statusDescription(payment, queryResult)}</p>

          <div className="total">
            <span>Số tiền</span>
            <strong>{vnd.format(payment.amountVnd)}</strong>
          </div>

          <dl className="payment-meta">
            <div>
              <dt>Khoản thanh toán</dt>
              <dd>{payment.description}</dd>
            </div>
            <div>
              <dt>Mã thanh toán nội bộ</dt>
              <dd>
                <code>{payment.paymentId}</code>
              </dd>
            </div>
            <div>
              <dt>Hồ sơ nghiệp vụ</dt>
              <dd>
                {payment.caseKind} · <code>{payment.caseId}</code>
              </dd>
            </div>
            {payment.stripeCheckoutSessionId && (
              <div>
                <dt>Phiên Stripe Checkout</dt>
                <dd>
                  <code>{payment.stripeCheckoutSessionId}</code>
                </dd>
              </div>
            )}
            {payment.paidAt && (
              <div>
                <dt>Thời điểm xác nhận</dt>
                <dd>{datetime.format(new Date(payment.paidAt))}</dd>
              </div>
            )}
            {payment.walletTransactionId && (
              <div>
                <dt>Mã giao dịch ví thử</dt>
                <dd>
                  <code>{payment.walletTransactionId}</code>
                </dd>
              </div>
            )}
          </dl>

          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void (payment.status === 'pending' ? reconcileNow() : refresh())}
            >
              {payment.status === 'pending' ? 'Đối chiếu lại từ Stripe' : 'Kiểm tra lại trạng thái'}
            </button>
            <a
              className="primary-link"
              href={
                payment.walletTransactionId
                  ? '/tai-chinh#' +
                    new URLSearchParams({ 'giao-dich': payment.walletTransactionId })
                  : '/tai-chinh'
              }
            >
              {payment.walletTransactionId ? 'Xem giao dịch trong ví →' : 'Xem ví thử →'}
            </a>
          </div>

          <div className="payment-links">
            {isWorkshopCase ? (
              <a href={`/workshop/${encodeURIComponent(payment.caseId)}`}>
                Mở lại hồ sơ Sự kiện (ghi lịch)
              </a>
            ) : (
              <a href={shoppingReturnHref(id)}>Về giỏ nguyên liệu</a>
            )}
            <a href="/demo/thanh-toan">Thử lại thanh toán mẫu</a>
            <a href="/">Về Trợ lý</a>
          </div>
        </section>
      )}
    </main>
  )
}

export function PaymentDemoPage() {
  const [config, setConfig] = useState<PaymentConfig | null>(null)
  const [walletBalance, setWalletBalance] = useState<number | null | undefined>(undefined)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  usePageRestore(() => {
    setBusy(false)
  })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller

    fetch('/api/payments/config', { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Chưa đọc được cấu hình thanh toán thử.')
        setConfig((await response.json()) as PaymentConfig)
      })
      .catch((err) => {
        if (!signal.aborted) {
          setError(err instanceof Error ? err.message : 'Chưa tải được trang thử thanh toán.')
        }
      })

    fetch('/api/wallet', { signal })
      .then(async (response) => {
        if (!response.ok) return null
        const data = (await response.json()) as WalletSummary
        return data.balanceVnd ?? null
      })
      .then((balance) => {
        if (!signal.aborted) setWalletBalance(balance)
      })
      .catch(() => {
        if (!signal.aborted) setWalletBalance(undefined)
      })

    return () => controller.abort()
  }, [])

  async function startSampleCheckout() {
    if (busy) return
    setBusy(true)
    setError('')
    let redirecting = false
    try {
      const response = await fetch('/api/payments/checkout', post({ mode: 'sample' }))
      const data = await response.json().catch(() => ({}))
      if (!response.ok || typeof data.checkoutUrl !== 'string') {
        throw new Error(data.error || 'Chưa tạo được phiên Stripe Checkout Test Mode.')
      }
      redirecting = true
      window.location.assign(data.checkoutUrl)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa tạo được phiên thanh toán thử.')
    } finally {
      if (!redirecting) setBusy(false)
    }
  }

  return (
    <main className="narrow payment-page">
      <a className="case-back" href="/">
        ← Về Trợ lý
      </a>
      <h1>Thanh toán thử Stripe Sandbox</h1>
      <p>
        <SourceLabel source="sandbox" detail="Môi trường kiểm thử độc lập" />
      </p>

      {error && <p role="alert">{error}</p>}

      <section className="panel">
        <h2>Ca thử mẫu giỏ nguyên liệu Abby</h2>
        <p>
          Bạn có thể kiểm tra trọn vòng đời Stripe Checkout Test Mode và xác minh webhook với một
          giỏ mẫu trị giá 120.000 ₫. Số dư ví thử chỉ cập nhật sau khi backend xác minh chữ ký
          webhook hợp lệ.
        </p>

        <div className="total">
          <span>Giỏ mẫu thử</span>
          <strong>{vnd.format(config?.sampleAmountVnd ?? 120_000)}</strong>
        </div>

        <dl className="payment-meta">
          <div>
            <dt>Số dư ví thử hiện tại</dt>
            <dd>
              {walletBalance === undefined
                ? 'Chưa đọc được ví thử (hoặc chưa chạy migration)'
                : walletBalance === null
                  ? 'Chưa đặt số dư'
                  : vnd.format(walletBalance)}
            </dd>
          </div>
          <div>
            <dt>Trạng thái Stripe Test Mode</dt>
            <dd>
              {config
                ? config.available
                  ? 'Đã sẵn sàng tạo Checkout'
                  : 'Chưa cấu hình STRIPE_SECRET_KEY hoặc PostgreSQL'
                : 'Đang kiểm tra…'}
            </dd>
          </div>
        </dl>

        <div className="actions">
          <button
            type="button"
            disabled={busy || !config?.available}
            onClick={() => void startSampleCheckout()}
          >
            {busy ? 'Đang chuyển sang Stripe…' : 'Thanh toán thử giỏ mẫu 120.000 ₫'}
          </button>
          <a className="secondary-link" href="/tai-chinh">
            Chỉnh số dư ví thử (500.000 ₫)
          </a>
        </div>
      </section>

      <section className="panel">
        <h2>Hướng dẫn thẻ test Sandbox</h2>
        <ul className="payment-tips">
          <li>
            Số thẻ test thành công: <code>4242 4242 4242 4242</code>
          </li>
          <li>
            Ngày hết hạn: tháng/năm bất kỳ trong tương lai (ví dụ <code>12/30</code>), CVC bất kỳ 3
            chữ số (ví dụ <code>424</code>).
          </li>
          <li>
            Khi chạy trên máy local, cần bật kèm{' '}
            <code>
              stripe listen --events checkout.session.completed,checkout.session.expired
              --forward-to http://127.0.0.1:3000/api/payments/stripe/webhook
            </code>{' '}
            để nhận webhook.
          </li>
        </ul>
      </section>
    </main>
  )
}
