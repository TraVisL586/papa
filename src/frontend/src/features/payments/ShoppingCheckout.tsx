import { useEffect, useId, useRef, useState } from 'react'
import { post } from '../../shared/http'
import { usePageRestore } from '../../shared/usePageRestore'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import type { SpendWarning } from '../shopping/SpendAlert'
import { rememberShoppingReturn } from './shopping-return'

const money = (amount: number) =>
  new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(amount)

export function ShoppingCheckout({
  revision,
  total,
  warning,
  disabled = false,
  returnTo,
  onRefreshPrices,
}: {
  revision: number
  total: number
  warning?: SpendWarning | null
  disabled?: boolean
  returnTo?: string
  onRefreshPrices: () => Promise<void>
}) {
  const checkoutNoteId = useId()
  const [available, setAvailable] = useState(false)
  const [balanceKnown, setBalanceKnown] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [priceConflict, setPriceConflict] = useState(false)
  const [paymentPath, setPaymentPath] = useState('')
  const [error, setError] = useState('')
  const locked = useRef(false)
  usePageRestore(() => {
    locked.current = false
    setBusy(false)
  })
  useEffect(() => {
    const request = new AbortController()
    fetch('/api/payments/config', { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) return
        const config = await response.json()
        if (!request.signal.aborted) setAvailable(config.shoppingAvailable === true)
      })
      .catch(() => {})
    fetch('/api/wallet', { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) return
        const wallet = await response.json()
        if (!request.signal.aborted) setBalanceKnown(typeof wallet.balanceVnd === 'number')
      })
      .catch(() => {})
    return () => request.abort()
  }, [])

  const shortage = warning?.balanceShortVnd
  async function checkout() {
    if (disabled || !available || !confirm || shortage != null || locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setPaymentPath('')
    setPriceConflict(false)
    try {
      const response = await fetch(
        '/api/payments/checkout',
        post({ mode: 'shopping', revision, expectedAmountVnd: total }),
      )
      const data = await response.json()
      if (!response.ok) {
        setPriceConflict(
          data.code === 'cart_price_changed' ||
            data.code === 'cart_amount_conflict' ||
            data.code === 'cart_revision_conflict',
        )
        if (typeof data.path === 'string' && /^\/thanh-toan\/[a-f0-9-]+$/.test(data.path)) {
          saveReturn(data.path.split('/').at(-1)!)
          setPaymentPath(data.path)
        }
        throw new Error(data.error || 'Chưa mở được thanh toán thử.')
      }
      if (typeof data.paymentId === 'string') saveReturn(data.paymentId)
      window.location.assign(data.checkoutUrl)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Chưa mở được thanh toán thử.')
      locked.current = false
      setBusy(false)
    }
  }

  function saveReturn(paymentId: string) {
    try {
      rememberShoppingReturn(
        paymentId,
        returnTo ?? window.location.pathname + window.location.search,
      )
    } catch {
      // Checkout remains accessible if the browser blocks session storage.
    }
  }

  async function refreshPrices() {
    setBusy(true)
    try {
      await onRefreshPrices()
      setConfirm(false)
      setPriceConflict(false)
      setError('')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Chưa cập nhật được giá.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="shopping-artifact shopping-checkout" aria-label="Thanh toán thử giỏ Abby">
      <div className="total">
        <span>Tiền hàng</span>
        <strong>{money(total)}</strong>
      </div>
      <SourceLabel source="sandbox" detail="Stripe Test Mode" />
      {!available ? (
        <p>Thanh toán thử chưa sẵn sàng trong môi trường này.</p>
      ) : shortage != null ? (
        <p>
          Ví thử thiếu <strong>{money(shortage)}</strong> để thanh toán.{' '}
          <a href="/tai-chinh">Xem ví thử</a>
        </p>
      ) : confirm ? (
        <>
          {warning?.budgetShortVnd != null && (
            <p>Vượt mức bạn đặt {money(warning.budgetShortVnd)}.</p>
          )}
          {warning?.bills.map((bill) => (
            <p key={bill.id}>
              Nếu mua giỏ này, bạn có thể thiếu {money(bill.shortfallVnd)} để trả{' '}
              {bill.label.toLowerCase()}.
            </p>
          ))}
          <p>
            {balanceKnown
              ? 'Kiểm chi dựa trên dữ kiện ví thử hiện có.'
              : 'Chưa có số dư ví thử để kiểm khả năng chi trả.'}{' '}
            Biên nhận Sandbox do PAPA ghi nhận.
          </p>
          <p className="source-note" id={checkoutNoteId}>
            Stripe mở trang thanh toán thử cho giỏ này. Bạn sẽ không bị trừ tiền thật.
          </p>
          <div className="actions">
            <button
              type="button"
              disabled={busy || disabled}
              aria-describedby={checkoutNoteId}
              onClick={() => void checkout()}
            >
              {busy ? 'Đang mở Stripe…' : 'Xác nhận và mở Stripe'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || disabled}
              onClick={() => setConfirm(false)}
            >
              Quay lại
            </button>
          </div>
        </>
      ) : (
        <div className="actions">
          <button type="button" disabled={disabled} onClick={() => setConfirm(true)}>
            Thanh toán thử
          </button>
        </div>
      )}
      {priceConflict && (
        <button
          className="secondary"
          type="button"
          disabled={busy || disabled}
          onClick={() => void refreshPrices()}
        >
          Cập nhật giá và xem lại giỏ
        </button>
      )}
      {error && (
        <p role="alert">
          {error}
          {paymentPath && (
            <>
              {' '}
              <a href={paymentPath}>Xem phiên thanh toán đang chờ</a>
            </>
          )}
        </p>
      )}
    </section>
  )
}
