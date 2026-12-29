import { vnd } from './ledger'

export type RecurringCandidate = {
  key: string
  counterparty: string
  frequency: string
  amountVnd: number
  previousAmountVnd: number
  changeVnd: number
  nextDate: string
  evidenceIds: string[]
  occurrences: number
  state: 'estimated' | 'confirmed' | 'dismissed'
  active: boolean
  explanation: string
}
export type HistoryAnalysis = {
  asOf?: string
  observedTransactions?: number
  candidates: RecurringCandidate[]
  totalCandidates?: number
  truncated?: boolean
  estimatedForecast: null | {
    status: 'short' | 'enough' | 'incomplete'
    through: string
    shortfallVnd: number | null
    firstShortfallDate: string | null
    firstShortfallVnd?: number | null
    peakShortfallDate?: string | null
    lowestBalanceVnd: number | null
    projectedBalanceVnd: number | null
    truncated?: boolean
    totalEvents?: number
    timeline: {
      id: string
      date: string
      label: string
      amountVnd: number | null
      source: string
      projectedBalanceVnd: number | null
      evidenceIds: string[]
    }[]
  }
  spendingChange?: null | {
    recentDailyVnd: number
    baselineDailyVnd: number
    recentDays: number
    baselineDays: number
    evidenceIds: string[]
  }
}
export const shortDate = (value: string) =>
  new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }).format(
    new Date(value + 'T12:00:00+07:00'),
  )
const money = (value: number | null) => (value === null ? 'Chưa xác minh' : vnd.format(value))
export function HistorySummary({ analysis }: { analysis: HistoryAnalysis }) {
  const forecast = analysis.estimatedForecast
  return (
    <section className="history-summary" aria-label="Ước tính từ lịch sử">
      <header>
        <h3>Nhìn trước từ lịch sử</h3>
        <span className="studio-badge">Ước tính · Mô phỏng</span>
      </header>
      {analysis.asOf && (
        <p className="studio-muted">
          Ngày phân tích: {shortDate(analysis.asOf)} · {analysis.observedTransactions ?? 0} giao
          dịch đã ghi sổ
        </p>
      )}
      {analysis.truncated && (
        <p>
          Đang hiển thị 30/{analysis.totalCandidates} chu kỳ; phép tính vẫn xét toàn bộ chu kỳ có
          căn cứ.
        </p>
      )}
      {forecast ? (
        <>
          <p className={forecast.status === 'short' ? 'finance-expense' : undefined}>
            {forecast.status === 'short'
              ? forecast.firstShortfallDate && forecast.firstShortfallVnd != null
                ? `Có thể bắt đầu thiếu ${money(forecast.firstShortfallVnd)} vào ${shortDate(forecast.firstShortfallDate)} nếu các khoản lặp tiếp tục.`
                : `Có thể thiếu đến ${money(forecast.shortfallVnd)} trong kỳ nếu các khoản lặp tiếp tục.`
              : forecast.status === 'incomplete'
                ? 'Dữ kiện còn thiếu, chưa thể kết luận từ lịch sử.'
                : 'Chưa thấy thiếu hụt trong nhánh ước tính từ lịch sử.'}
          </p>
          <dl className="studio-stats">
            <div>
              <dt>Số dư cuối ngày thấp nhất</dt>
              <dd>{money(forecast.lowestBalanceVnd)}</dd>
            </div>
            <div>
              <dt>Dự kiến cuối kỳ</dt>
              <dd>{money(forecast.projectedBalanceVnd)}</dd>
            </div>
          </dl>
          <details>
            <summary>Xem dòng tiền và căn cứ</summary>
            {forecast.truncated && (
              <p>
                Hiển thị 120/{forecast.totalEvents} mốc; tổng và đáy số dư đã tính trên toàn bộ dữ
                kiện.
              </p>
            )}
            <ul>
              {forecast.timeline.map((item) => (
                <li key={item.id}>
                  <strong>
                    {shortDate(item.date)} · {item.label}
                  </strong>{' '}
                  · {money(item.amountVnd)} → còn {money(item.projectedBalanceVnd)}
                  <small>
                    {item.source === 'history'
                      ? `Ước tính từ ${item.evidenceIds.length} giao dịch trước`
                      : 'Hóa đơn đã nhập'}
                  </small>
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : (
        <p>Chưa có chu kỳ đủ căn cứ trong lịch sử này để dự báo.</p>
      )}
      {analysis.spendingChange && (
        <p className="studio-insight">
          Chi sinh hoạt {analysis.spendingChange.recentDays} ngày gần đây trung bình{' '}
          {money(analysis.spendingChange.recentDailyVnd)}/ngày, so với{' '}
          {money(analysis.spendingChange.baselineDailyVnd)}/ngày của{' '}
          {analysis.spendingChange.baselineDays} ngày trước đó. Đây là thay đổi mức chi, chưa phải
          hóa đơn có hạn.
        </p>
      )}
      {analysis.candidates.some((item) => item.changeVnd > 0 && item.amountVnd < 0) && (
        <p>
          Khoản tăng so với lịch sử:{' '}
          {analysis.candidates
            .filter((item) => item.changeVnd > 0 && item.amountVnd < 0)
            .map((item) => `${item.counterparty} tăng ${money(item.changeVnd)}`)
            .join('; ')}
          .
        </p>
      )}
      <small>
        Lịch sử không bảo đảm khoản thu sẽ về hay khoản chi sẽ lặp. Tiền chờ ghi sổ không được cộng
        vào số dư. <a href="/tai-chinh/du-lieu">Xem và chỉnh căn cứ</a>
      </small>
    </section>
  )
}
