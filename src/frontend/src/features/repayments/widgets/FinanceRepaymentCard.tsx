import type { FinanceRepaymentCardWidget } from '../../../shared/genui/types'
import { vnd } from '../../wallet/ledger'
const money = (value: number | null) => (value === null ? 'Chưa rõ' : vnd.format(value))
export function FinanceRepaymentCard({ widget }: { widget: FinanceRepaymentCardWidget }) {
  const d = widget.data
  const groups = [
    [
      'Đã ghép',
      d.matchedTransactions,
      d.transactionCounts?.matched ?? d.matchedTransactions.length,
    ],
    [
      'Cần xác nhận',
      d.needsReviewTransactions,
      d.transactionCounts?.needsReview ?? d.needsReviewTransactions.length,
    ],
    ['Chờ ghi sổ', d.pendingTransactions ?? [], d.pendingTransactionsCount],
  ] as const
  return (
    <div className="genui-repayment">
      <div className="genui-subject">
        <strong>{d.advance.label}</strong>
        <span className="genui-expense">−{money(d.advance.amountVnd)}</span>
      </div>
      {d.advance.memo && <p className="genui-muted">{d.advance.memo}</p>}
      <dl className="genui-totals">
        <div>
          <dt>Theo phần đã xác nhận</dt>
          <dd>{money(d.expectedVnd)}</dd>
        </div>
        <div>
          <dt>Đã ghép</dt>
          <dd className="genui-income">{money(d.receivedVnd)}</dd>
        </div>
        <div>
          <dt>Chưa đối soát đủ</dt>
          <dd>{money(d.remainingVnd)}</dd>
        </div>
      </dl>
      {d.detection?.state === 'rejected' || d.detection?.state === 'needs_revalidation' ? (
        <p>Khoản này chưa có căn cứ cần hoàn. Mình đã dừng lời nhắc.</p>
      ) : d.status === 'settled' || d.status === 'archived' ? (
        <p>Hồ sơ đã dừng nhắc.</p>
      ) : d.remainingVnd === 0 ? (
        <p>Sổ đã đối soát đủ. Bạn có thể xác nhận đã nhận đủ để kết thúc hồ sơ.</p>
      ) : (
        <p>
          {d.expectedVnd === null
            ? 'Chưa biết phần của riêng bạn nên chưa kết luận còn thiếu bao nhiêu.'
            : d.needsReviewTransactions.length
              ? 'Có tiền về chưa đủ căn cứ ghép; chưa thể kết luận người kia chưa trả.'
              : 'Số tiền theo phần đã xác nhận; bạn xem lại trước khi chọn.'}
        </p>
      )}
      {groups.map(
        ([label, rows, count]) =>
          count > 0 && (
            <details key={label} className="genui-transactions">
              <summary>
                {label} · {count} khoản
              </summary>
              <ul>
                {rows.map((row) => (
                  <li key={row.id}>
                    <div className="genui-subject">
                      <strong>{row.senderLabel || 'Khoản chuyển lại'}</strong>
                      <span className={row.status === 'pending' ? '' : 'genui-income'}>
                        +{money(row.amountVnd)}
                      </span>
                    </div>
                    <small>
                      {new Date(row.occurredAt).toLocaleString('vi-VN', {
                        timeZone: 'Asia/Ho_Chi_Minh',
                      })}
                    </small>
                    {row.memo && <p>{row.memo}</p>}
                    <small>Mã tham chiếu: {row.reference || 'Không có'}</small>
                    <p>{row.reason}</p>
                  </li>
                ))}
              </ul>
              {count > rows.length && (
                <small>
                  Đang hiện {rows.length}/{count} khoản; mở hồ sơ để xem đầy đủ.
                </small>
              )}
            </details>
          ),
      )}
      {!!d.participants.length && (
        <details>
          <summary>Phần chia đã xác nhận · {d.participants.length} người</summary>
          <p>Phần của bạn: {money(d.ownShareVnd ?? null)}</p>
          <ul>
            {d.participants.map((person, i) => (
              <li key={i}>
                <strong>{person.label}</strong>
                <p>
                  Phần cần chuyển lại {money(person.expectedVnd)} · đã ghép{' '}
                  <span className="genui-income">{money(person.receivedVnd)}</span> · chưa đối soát{' '}
                  {money(person.remainingVnd ?? null)}.
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {d.documents?.length ? (
        <details>
          <summary>Chứng từ · {d.documents.length}</summary>
          <ul>
            {d.documents.map((doc, i) => (
              <li key={i}>
                <strong>{doc.label}</strong>
                {doc.invoiceId && (
                  <p>
                    Hóa đơn {doc.invoiceId}
                    {doc.workLabel ? ' · ' + doc.workLabel : ''}
                  </p>
                )}
                {doc.statementId && (
                  <p>
                    Bản kê {doc.statementId} ·{' '}
                    {(
                      {
                        not_submitted: 'Chưa nộp',
                        submitted: 'Đã nộp',
                        reimbursed: 'Đã hoàn ứng',
                      } as Record<string, string>
                    )[doc.submissionStatus ?? ''] || 'Chưa xác minh trạng thái nộp'}
                  </p>
                )}
                {doc.eligible !== undefined && (
                  <p>
                    Quyền đề nghị hoàn:{' '}
                    {doc.eligible === true
                      ? 'Đã xác nhận'
                      : doc.eligible === false
                        ? 'Không có'
                        : 'Chưa rõ'}
                  </p>
                )}
                {doc.receiptId && (
                  <p>
                    Biên nhận {doc.receiptId} · được hoàn:{' '}
                    {doc.refundable === true
                      ? 'Có'
                      : doc.refundable === false
                        ? 'Không'
                        : 'Chưa rõ'}
                  </p>
                )}
                {doc.returnConfirmationId && (
                  <p>
                    Xác nhận trả đồ {doc.returnConfirmationId}
                    {doc.returnedAt
                      ? ' · ' +
                        new Date(doc.returnedAt).toLocaleString('vi-VN', {
                          timeZone: 'Asia/Ho_Chi_Minh',
                        })
                      : ''}
                  </p>
                )}
                {doc.confirmationId && <p>Xác nhận chia phần: {doc.confirmationId}</p>}
                {doc.deductedAsFee && <p>Cọc đã được trừ vào phí.</p>}
                {doc.dueAt && (
                  <p>
                    Hạn theo chứng từ:{' '}
                    {new Date(doc.dueAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {d.messageDraft && (
        <details>
          <summary>Bản nháp để bạn tự gửi</summary>
          <p>{d.messageDraft}</p>
        </details>
      )}
    </div>
  )
}
