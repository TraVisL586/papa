import type { FinanceBudgetBarWidget } from '../../../shared/genui/types'
import { vnd } from '../ledger'

const money = (value: number | null) => (value === null ? 'Chưa xác minh' : vnd.format(value))

const verdictLabels: Record<string, { label: string; cls: string; fillCls: string }> = {
  safe: { label: 'An toàn', cls: 'genui-tag-ok', fillCls: 'genui-budget-fill-safe' },
  tight: { label: 'Sát ví', cls: 'genui-tag-warn', fillCls: 'genui-budget-fill-warn' },
  bill_risk: { label: 'Rủi ro hóa đơn', cls: 'genui-tag-bad', fillCls: 'genui-budget-fill-short' },
  estimated_shortfall: {
    label: 'Có thể thiếu theo ước tính',
    cls: 'genui-tag-warn',
    fillCls: 'genui-budget-fill-warn',
  },
  over_budget: { label: 'Vượt trần chi', cls: 'genui-tag-warn', fillCls: 'genui-budget-fill-warn' },
  insufficient_balance: {
    label: 'Không đủ số dư',
    cls: 'genui-tag-bad',
    fillCls: 'genui-budget-fill-short',
  },
  unknown: { label: 'Chưa đủ dữ kiện', cls: '', fillCls: '' },
}

export function FinanceBudgetBar({ widget }: { widget: FinanceBudgetBarWidget }) {
  const d = widget.data
  const h = d.historyProjection
  const totalCost = d.itemCostVnd !== null ? d.itemCostVnd + (d.feeVnd ?? 0) : null
  const ratio =
    d.balanceVnd && d.balanceVnd > 0 && totalCost !== null
      ? Math.min(100, Math.max(8, Math.round((totalCost / d.balanceVnd) * 100)))
      : 0
  const meta = verdictLabels[d.verdict] ?? verdictLabels.unknown
  const overview = d.overview

  return (
    <div className="genui-budget">
      <div className="genui-subject">
        <strong>{overview ? 'Các khoản đã biết' : d.subjectLabel}</strong>
        <span className={`genui-tag ${meta.cls}`}>{meta.label}</span>
      </div>

      {!overview && d.balanceVnd !== null && totalCost !== null && (
        <div className="genui-budget-meter" aria-hidden="true">
          <div className={`genui-budget-fill ${meta.fillCls}`} style={{ width: `${ratio}%` }} />
        </div>
      )}

      <dl className="genui-totals">
        {!overview && (
          <>
            <div>
              <dt>Số dư đã ghi sổ</dt>
              <dd className={d.balanceVnd !== null && d.balanceVnd < 0 ? 'genui-expense' : ''}>
                {money(d.balanceVnd)}
              </dd>
            </div>
            <div>
              <dt>{d.estimated ? 'Khoản chi ước tính' : 'Khoản chi dự kiến'}</dt>
              <dd>{money(totalCost)}</dd>
            </div>
            {d.budgetCapVnd !== null && (
              <div>
                <dt>Trần chi</dt>
                <dd>{money(d.budgetCapVnd)}</dd>
              </div>
            )}
            <div>
              <dt>Còn lại sau chi</dt>
              <dd
                className={
                  d.remainingAfterSpendVnd !== null && d.remainingAfterSpendVnd < 0
                    ? 'genui-expense'
                    : ''
                }
              >
                {money(d.remainingAfterSpendVnd)}
              </dd>
            </div>
          </>
        )}
        <div>
          <dt>
            {overview
              ? 'Hóa đơn đến hạn và quá hạn'
              : 'Hóa đơn ' + d.dueBillsWindowDays + ' ngày tới'}
          </dt>
          <dd>{money(d.dueBillsTotalVnd)}</dd>
        </div>
        <div>
          <dt>Sau hóa đơn đã biết</dt>
          <dd
            className={
              d.remainingAfterBillsVnd === null
                ? ''
                : d.remainingAfterBillsVnd < 0
                  ? 'genui-expense'
                  : 'genui-income'
            }
          >
            {money(d.remainingAfterBillsVnd)}
          </dd>
        </div>
      </dl>

      {overview ? (
        <p className={overview.firstShortfallDate ? 'genui-expense' : 'genui-muted'}>
          {overview.firstShortfallDate && overview.firstShortfallVnd != null
            ? 'Dự kiến bắt đầu thiếu ' +
              money(overview.firstShortfallVnd) +
              ' ngày ' +
              overview.firstShortfallDate +
              '.'
            : overview.status === 'incomplete'
              ? 'Cần bổ sung dữ liệu để xác định khả năng chi trả.'
              : 'Các hóa đơn đã biết chưa làm ví thiếu tiền trong kỳ.'}
        </p>
      ) : d.verdict === 'insufficient_balance' && d.remainingAfterSpendVnd !== null ? (
        <p className="genui-expense">
          Ví hiện thiếu {money(-d.remainingAfterSpendVnd)} cho khoản chi dự kiến.
        </p>
      ) : d.verdict === 'over_budget' &&
        d.budgetCapVnd !== null &&
        totalCost !== null &&
        totalCost > d.budgetCapVnd ? (
        <p className="genui-expense">Khoản chi vượt trần {money(totalCost - d.budgetCapVnd)}.</p>
      ) : d.verdict === 'estimated_shortfall' ? (
        <p className="genui-expense">
          Nhánh ước tính từ lịch sử cho thấy có khả năng thiếu tiền trong kỳ.
        </p>
      ) : (
        <p className={d.shortfallVnd ? 'genui-expense' : 'genui-muted'}>
          {d.verdict === 'unknown'
            ? 'Chưa đủ dữ kiện để kết luận khả năng chi.'
            : d.shortfallVnd
              ? `Dự kiến thiếu ${money(d.shortfallVnd)} cho các khoản đã biết.`
              : `Chưa thấy thiếu tiền cho các hóa đơn đã biết trong ${d.dueBillsWindowDays} ngày.`}
        </p>
      )}

      {d.budgetCapVnd !== null &&
        totalCost !== null &&
        totalCost > d.budgetCapVnd &&
        d.verdict !== 'over_budget' && (
          <p className="genui-expense">Khoản chi vượt trần {money(totalCost - d.budgetCapVnd)}.</p>
        )}
      {!overview && d.pendingIncomingVnd > 0 && (
        <p className="genui-muted">
          Chờ ghi sổ {money(d.pendingIncomingVnd)} · chưa cộng vào số dư.
        </p>
      )}
      {!!d.missingFacts?.length && (
        <p className="genui-muted">Còn thiếu thông tin: {d.missingFacts.join(', ')}.</p>
      )}

      {h && (
        <aside className="genui-history">
          <strong>Ước tính từ lịch sử · {h.asOf}</strong>
          <p className={h.status === 'short' ? 'genui-expense' : undefined}>
            {h.status === 'incomplete'
              ? 'Nhánh lịch sử cũng chưa đủ dữ kiện.'
              : h.status === 'short'
                ? h.firstShortfallDate && h.firstShortfallVnd != null
                  ? `Nếu các khoản lặp tiếp tục, ví có thể bắt đầu thiếu ${money(h.firstShortfallVnd)} vào ${h.firstShortfallDate}.`
                  : `Nếu các khoản lặp tiếp tục, ví có thể thiếu đến ${money(h.shortfallVnd)} trong kỳ.`
                : 'Chưa thấy thiếu tiền trong nhánh ước tính từ lịch sử.'}
          </p>
          <small>
            Dựa trên {h.evidenceIds.length} giao dịch làm căn cứ; không phải khoản thu/chi chắc
            chắn.
          </small>
        </aside>
      )}

      {d.dueBills.length > 0 && (
        <details className="genui-transactions">
          <summary>
            Hóa đơn trong {d.dueBillsWindowDays} ngày · {d.dueBills.length} khoản
          </summary>
          <ul>
            {d.dueBills.map((bill) => (
              <li key={bill.id}>
                <div className="genui-subject">
                  <strong>{bill.label}</strong>
                  <span className={bill.status === 'short' ? 'genui-expense' : ''}>
                    {money(bill.amountVnd)}
                  </span>
                </div>
                {bill.dueDate && <small className="genui-muted">Hạn {bill.dueDate}</small>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {overview ? (
        <small className="genui-muted">Dự báo đến {d.through}. Tiền chờ về chưa được tính.</small>
      ) : (
        <small className="genui-muted">
          Chưa gồm phí chưa xác minh. Đây là dự báo, không phải lệnh thanh toán.
        </small>
      )}
    </div>
  )
}
