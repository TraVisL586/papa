import { vnd } from './ledger'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import { HistorySummary, type HistoryAnalysis } from './HistorySummary'

export type CashflowForecast = {
  balanceVnd: number | null
  amountVnd: number
  pendingIncomingVnd: number
  shortfallVnd: number | null
  maximumPurchaseVnd: number | null
  status: 'short' | 'enough' | 'incomplete'
  through: string
  timeline: {
    id: string
    label: string
    dueDate: string
    amountVnd: number | null
    projectedBalanceVnd: number | null
    overdue: boolean
  }[]
  missingFacts: { id: string; label: string }[]
  history?: HistoryAnalysis
}
export type FinancePreview = { forecast: CashflowForecast }
const money = (value: number | null) => (value === null ? 'Chưa xác minh' : vnd.format(value))

export function FinanceSummary({ forecast }: { forecast: CashflowForecast }) {
  return (
    <section className="panel finance-forecast" aria-label="Dự báo dòng tiền">
      <header>
        <h3>Dòng tiền đến {forecast.through}</h3>
        <SourceLabel source="simulated" />
      </header>
      <p className={forecast.shortfallVnd ? 'finance-error' : undefined}>
        {forecast.status === 'incomplete'
          ? 'Chưa đủ dữ kiện để kết luận khả năng chi.'
          : forecast.shortfallVnd
            ? `Dự kiến thiếu ${money(forecast.shortfallVnd)} cho các khoản đã biết.`
            : 'Ví dự kiến đủ cho các hóa đơn đã biết.'}
      </p>
      <dl>
        <div>
          <dt>Số dư đã ghi nhận</dt>
          <dd>{money(forecast.balanceVnd)}</dd>
        </div>
        {!!forecast.amountVnd && (
          <div>
            <dt>Khoản chi giả lập</dt>
            <dd>{money(forecast.amountVnd)}</dd>
          </div>
        )}
        {!!forecast.pendingIncomingVnd && (
          <div>
            <dt>Chờ ghi sổ, chưa cộng vào số dư</dt>
            <dd>{money(forecast.pendingIncomingVnd)}</dd>
          </div>
        )}
        {forecast.maximumPurchaseVnd !== null && (
          <div>
            <dt>
              {forecast.history?.estimatedForecast
                ? 'Còn sau hóa đơn đã nhập · chưa trừ khoản ước tính'
                : 'Có thể chi thêm theo dữ kiện hiện có'}
            </dt>
            <dd>{money(forecast.maximumPurchaseVnd)}</dd>
          </div>
        )}
      </dl>
      {!!forecast.timeline.length && (
        <ul>
          {forecast.timeline.map((bill) => (
            <li key={bill.id}>
              <strong>{bill.label}</strong> · {bill.dueDate}
              {bill.overdue ? ' · Quá hạn, chưa trả' : ''} · {money(bill.amountVnd)}
            </li>
          ))}
        </ul>
      )}
      {!!forecast.missingFacts.length && (
        <p>
          Còn thiếu số tiền hoặc hạn: {forecast.missingFacts.map((bill) => bill.label).join(', ')}.
        </p>
      )}
      <small>
        Phương án dựa trên hóa đơn đã biết; khoản chi chưa gồm phí. Không phải lệnh chuyển tiền.
      </small>
      {forecast.history && <HistorySummary analysis={forecast.history} />}
    </section>
  )
}
