import { Mascot } from '../../shared/ui/Mascot'
import { SourceLabel } from '../../shared/ui/SourceLabel'

export type SpendWarning = {
  budgetShortVnd: number | null
  balanceShortVnd: number | null
  bills: { id: string; label: string; dueDate: string; shortfallVnd: number }[]
  estimated: boolean
}

const money = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })
const date = (value: string) => value.split('-').reverse().join('/')

export function SpendAlert({
  warning,
  onOpenCart,
  demoTrial,
}: {
  warning: SpendWarning
  onOpenCart: () => void
  demoTrial?: boolean
}) {
  const { balanceShortVnd, budgetShortVnd, bills, estimated } = warning
  const readsWallet = balanceShortVnd !== null || bills.length > 0
  const title =
    balanceShortVnd !== null
      ? 'Ví thử chưa đủ cho giỏ này'
      : bills.length > 0
        ? 'Mình thấy có hóa đơn cần chừa tiền'
        : 'Giỏ đang vượt mức bạn đặt'

  return (
    <section
      className="turn assistant spend-warning"
      aria-labelledby="spend-warning-title"
      data-demo-spend-warning={demoTrial ? '' : undefined}
    >
      <header className="spend-warning-heading">
        <Mascot variant="avatar" />
        <h3 id="spend-warning-title">{title}</h3>
      </header>
      <div className="spend-warning-body">
        {balanceShortVnd !== null && (
          <p>
            Bạn còn thiếu <strong>{money.format(balanceShortVnd)}</strong> để mua giỏ này.
          </p>
        )}
        {budgetShortVnd !== null && (
          <p>
            Tiền hàng vượt mức bạn đặt <strong>{money.format(budgetShortVnd)}</strong>.
          </p>
        )}
        {bills.map((bill) => (
          <p key={bill.id}>
            Nếu mua giỏ này, bạn sẽ thiếu <strong>{money.format(bill.shortfallVnd)}</strong> để trả{' '}
            {bill.label.toLowerCase()} hạn {date(bill.dueDate)}.
          </p>
        ))}
        {estimated && <small>Mình tính theo tiền hàng, chưa gồm phí.</small>}
        <div className="spend-warning-footer">
          {readsWallet ? (
            <>
              <SourceLabel source="simulated" detail="Ví thử" />
              <a href="/tai-chinh" className="spend-warning-action">
                Xem ví thử <span aria-hidden="true">→</span>
              </a>
            </>
          ) : (
            <button type="button" className="secondary spend-warning-action" onClick={onOpenCart}>
              Xem lại giỏ <span aria-hidden="true">→</span>
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
