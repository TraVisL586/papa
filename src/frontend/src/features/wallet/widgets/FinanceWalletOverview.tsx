import type { FinanceWalletOverviewWidget } from '../../../shared/genui/types'
import { vnd } from '../ledger'

const money = (value: number | null) => (value === null ? 'Chưa có số liệu' : vnd.format(value))
const day = (date: string) => date.split('-').reverse().join('/')

export function FinanceWalletOverview({ widget }: { widget: FinanceWalletOverviewWidget }) {
  const {
    balanceVnd,
    pendingIncomingVnd,
    fromDate,
    through,
    postedCount,
    incomeVnd,
    expenseVnd,
    netVnd,
  } = widget.data
  return (
    <div className="genui-budget">
      <dl className="genui-totals">
        <div>
          <dt>Số dư đã ghi sổ</dt>
          <dd className={balanceVnd !== null && balanceVnd < 0 ? 'genui-expense' : undefined}>
            {money(balanceVnd)}
          </dd>
        </div>
        <div>
          <dt>Tiền chờ về</dt>
          <dd>{money(pendingIncomingVnd)}</dd>
        </div>
      </dl>
      <p className="genui-muted">
        {day(fromDate)} đến {day(through)} · {postedCount} giao dịch đã ghi sổ
      </p>
      {postedCount > 0 ? (
        <dl className="genui-totals">
          <div>
            <dt>Tổng thu</dt>
            <dd className="genui-income">{money(incomeVnd)}</dd>
          </div>
          <div>
            <dt>Tổng chi</dt>
            <dd className="genui-expense">{money(expenseVnd)}</dd>
          </div>
          <div>
            <dt>Thu trừ chi</dt>
            <dd className={netVnd !== null && netVnd < 0 ? 'genui-expense' : undefined}>
              {money(netVnd)}
            </dd>
          </div>
        </dl>
      ) : (
        <p>Chưa có giao dịch đã ghi sổ trong kỳ.</p>
      )}
    </div>
  )
}
