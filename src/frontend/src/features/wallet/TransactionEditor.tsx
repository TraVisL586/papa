import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { WalletEntry } from './ledger'
import { cells } from './studio-sheet'

export function TransactionEditor({
  entry,
  readOnly,
  busy,
  draftOnly = false,
  viewOnly = false,
  onPost,
  onSave,
  onRemove,
  onClose,
}: {
  entry: WalletEntry
  draftOnly?: boolean
  viewOnly?: boolean
  readOnly: boolean
  busy: boolean
  onSave(entry: WalletEntry): Promise<string | undefined>
  onPost?(): Promise<string | undefined>
  onRemove?(): Promise<string | undefined>
  onClose(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [label, setLabel] = useState(entry.label)
  const [date, setDate] = useState(cells(entry)[0])
  const [direction, setDirection] = useState(entry.amountVnd > 0 ? 'income' : 'expense')
  const [amount, setAmount] = useState(String(Math.abs(entry.amountVnd)))
  const [memo, setMemo] = useState(entry.memo ?? '')
  const [reference, setReference] = useState(entry.reference ?? '')
  const [status, setStatus] = useState(entry.status ?? 'posted')
  const [error, setError] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || readOnly) return
    const value = Number(amount)
    if (!label.trim()) {
      setError('Nhập tên người hoặc đơn vị của giao dịch.')
      return
    }
    if (!Number.isFinite(Date.parse(date + 'T08:00:00+07:00'))) {
      setError('Chọn ngày giao dịch hợp lệ.')
      return
    }
    if (!Number.isSafeInteger(value) || value <= 0) {
      setError('Nhập số tiền nguyên lớn hơn 0.')
      return
    }
    const result = await onSave({
      ...entry,
      label: label.trim(),
      senderId: label.trim() === entry.label ? entry.senderId : label.trim(),
      amountVnd: direction === 'income' ? value : -value,
      occurredAt: date === cells(entry)[0] ? entry.occurredAt : date + 'T08:00:00+07:00',
      memo: memo.trim() || null,
      reference: reference.trim() || null,
      status,
    })
    if (result) setError(result)
    else dialog.current?.close()
  }
  return (
    <dialog
      ref={dialog}
      className="finance-editor"
      aria-labelledby="transaction-editor-title"
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
    >
      <form onSubmit={(event) => void save(event)}>
        <header>
          <h2 id="transaction-editor-title">
            {readOnly ? 'Chi tiết giao dịch' : 'Chỉnh sửa giao dịch'}
          </h2>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            aria-label="Đóng chỉnh sửa"
            onClick={() => dialog.current?.close()}
          >
            Đóng
          </button>
        </header>
        <p>
          {readOnly
            ? viewOnly
              ? 'Thông tin giao dịch trong ví. Lịch sử đã kích hoạt chỉ dùng để xem.'
              : 'Giao dịch đang làm căn cứ đối soát nên được giữ nguyên.'
            : draftOnly
              ? 'Lưu vào bản nháp. Ví đang dùng chưa thay đổi.'
              : 'Lưu sẽ cập nhật lịch sử và số dư ví thử.'}
        </p>
        {readOnly && status === 'pending' && onPost && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              const result = await onPost()
              if (result) setError(result)
              else dialog.current?.close()
            }}
          >
            Ghi sổ khoản tiền này
          </button>
        )}
        <div className="finance-editor-fields">
          <label>
            Người / đơn vị
            <input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              required
              maxLength={160}
              readOnly={readOnly}
              disabled={busy}
            />
          </label>
          <label>
            Ngày giao dịch
            <input
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              required
              readOnly={readOnly}
              disabled={busy}
            />
          </label>
          <label>
            Loại giao dịch
            <select
              value={direction}
              onChange={(event) => setDirection(event.target.value)}
              disabled={busy || readOnly}
            >
              <option value="income">Tiền vào</option>
              <option value="expense">Tiền ra</option>
            </select>
          </label>
          <label>
            Số tiền · VND
            <input
              type="number"
              min="1"
              step="1"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              required
              readOnly={readOnly}
              disabled={busy}
            />
          </label>
          <label>
            Trạng thái
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value as 'posted' | 'pending')}
              disabled={busy || readOnly}
            >
              <option value="posted">Đã ghi sổ</option>
              <option value="pending">Chờ ghi sổ</option>
            </select>
          </label>
          <label>
            Mã tham chiếu
            <input
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              maxLength={160}
              readOnly={readOnly}
              disabled={busy}
            />
          </label>
          <label className="finance-editor-note">
            Ghi chú
            <textarea
              value={memo}
              onChange={(event) => setMemo(event.target.value)}
              maxLength={160}
              readOnly={readOnly}
              disabled={busy}
              rows={3}
            />
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          {!readOnly && onRemove && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={async () => {
                const result = await onRemove()
                if (result) setError(result)
                else dialog.current?.close()
              }}
            >
              Xóa giao dịch
            </button>
          )}
          {!readOnly && <button disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu giao dịch'}</button>}
        </footer>
      </form>
    </dialog>
  )
}
