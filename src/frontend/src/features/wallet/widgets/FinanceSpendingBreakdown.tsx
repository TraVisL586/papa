import type { FinanceSpendingBreakdownWidget } from '../../../shared/genui/types'
import { vnd } from '../ledger'

const day = (date: string) => date.split('-').reverse().join('/')

export function FinanceSpendingBreakdown({ widget }: { widget: FinanceSpendingBreakdownWidget }) {
  const { fromDate, through, totalVnd, groups, groupCount } = widget.data
  return (
    <div className="genui-budget">
      <p className="genui-muted">
        {day(fromDate)} đến {day(through)} · Theo bên nhận hoặc nhãn giao dịch
      </p>
      {groups.length ? (
        <>
          <div className="genui-subject">
            <strong>Tổng chi đã ghi sổ</strong>
            <strong>{vnd.format(totalVnd)}</strong>
          </div>
          <ol className="genui-ws-list">
            {groups.map((group) => (
              <li className="genui-ws-item" key={group.label}>
                <div className="genui-subject">
                  <strong>{group.label}</strong>
                  <strong className="genui-expense">{vnd.format(group.amountVnd)}</strong>
                </div>
                <small className="genui-muted">
                  {group.count} giao dịch
                  {totalVnd > 0
                    ? ` · ${Math.round((100 * group.amountVnd) / totalVnd)}% tổng chi`
                    : ''}
                </small>
              </li>
            ))}
          </ol>
          {groupCount > groups.length && (
            <small className="genui-muted">
              Hiện {groups.length} nhóm chi lớn nhất trong {groupCount} nhóm.
            </small>
          )}
        </>
      ) : (
        <p>Chưa có khoản chi đã ghi sổ trong kỳ này.</p>
      )}
    </div>
  )
}
