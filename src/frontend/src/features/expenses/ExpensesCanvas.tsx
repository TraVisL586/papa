import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'

const vnDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function defaultBillDateVn(offsetDays = 5): string {
  return vnDateFormatter.format(new Date(Date.now() + offsetDays * 86_400_000))
}

type ExpenseSummary = {
  monthKey: string
  incomeVnd: number
  expenseVnd: number
  netVnd: number
  budgetLimitVnd: number | null
  budgetUtilizationPct: number | null
  remainingBudgetVnd: number | null
  upcomingBillsTotalVnd: number
  categories: { category: string; amountVnd: number; count: number }[]
}

type ExpenseEntry = {
  id: string
  amountVnd: number
  kind: 'expense' | 'income'
  category: string
  note: string
  occurredAt: string
  source: string
}

type RecurringBill = {
  id: string
  label: string
  amountVnd: number
  category: string
  dueDay: number
  nextDueDate: string
  active: boolean
  version: number
}

const fmtVnd = (n: number) => `${Math.round(n).toLocaleString('vi-VN')}đ`

export function ExpensesCanvas({ standalone = false }: { standalone?: boolean }) {
  const budgetDirtyRef = useRef(false)
  const [summary, setSummary] = useState<ExpenseSummary | null>(null)
  const [entries, setEntries] = useState<ExpenseEntry[]>([])
  const [bills, setBills] = useState<RecurringBill[]>([])
  const [amount, setAmount] = useState('')
  const [kind, setKind] = useState<'expense' | 'income'>('expense')
  const [category, setCategory] = useState('Ăn uống')
  const [note, setNote] = useState('')
  const [budgetInput, setBudgetInput] = useState('')
  const [billLabel, setBillLabel] = useState('')
  const [billAmount, setBillAmount] = useState('')
  const [billDate, setBillDate] = useState(() => defaultBillDateVn(5))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [billMessage, setBillMessage] = useState('')
  const [billError, setBillError] = useState('')

  const load = useCallback(async () => {
    try {
      const [sRes, eRes, bRes] = await Promise.all([
        fetch('/api/expenses/summary', { cache: 'no-store' }),
        fetch('/api/expenses?limit=25', { cache: 'no-store' }),
        fetch('/api/expenses/bills', { cache: 'no-store' }),
      ])
      if (sRes.ok) {
        const s = (await sRes.json()) as ExpenseSummary
        setSummary(s)
        if (s.budgetLimitVnd && !budgetDirtyRef.current) {
          setBudgetInput(String(s.budgetLimitVnd))
        }
      }
      if (eRes.ok) setEntries(((await eRes.json()) as { entries: ExpenseEntry[] }).entries ?? [])
      if (bRes.ok) setBills(((await bRes.json()) as { bills: RecurringBill[] }).bills ?? [])
    } catch {
      setError('Chưa tải được dữ liệu chi tiêu.')
    }
  }, [])

  useEffect(() => {
    void load()
    const onRefresh = () => void load()
    window.addEventListener('papa:expenses-refresh', onRefresh)
    window.addEventListener('papa:attention-refresh', onRefresh)
    return () => {
      window.removeEventListener('papa:expenses-refresh', onRefresh)
      window.removeEventListener('papa:attention-refresh', onRefresh)
    }
  }, [load])

  async function addEntry(event: FormEvent) {
    event.preventDefault()
    const amountVnd = Number(amount)
    if (!Number.isInteger(amountVnd) || amountVnd <= 0) {
      setError('Nhập số tiền nguyên dương (VND).')
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const res = await fetch('/api/expenses', post({ amountVnd, kind, category, note }))
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Chưa lưu được giao dịch.')
      setAmount('')
      setNote('')
      setMessage(
        data.budgetSignalEmitted
          ? 'Đã ghi giao dịch & phát cảnh báo vượt ngưỡng ngân sách!'
          : 'Đã ghi giao dịch mới.',
      )
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa lưu được giao dịch.')
    } finally {
      setBusy(false)
    }
  }

  async function saveBudget(event: FormEvent) {
    event.preventDefault()
    const limitVnd = Number(budgetInput)
    if (!Number.isInteger(limitVnd) || limitVnd <= 0) {
      setMessage('')
      setError('Nhập hạn mức chi tháng nguyên dương (VND).')
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const res = await fetch('/api/expenses/budgets', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: '__total__', limitVnd }),
      })
      if (!res.ok) throw new Error('Chưa lưu được hạn mức.')
      budgetDirtyRef.current = false
      setMessage('Đã cập nhật hạn mức tháng.')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa lưu được hạn mức.')
    } finally {
      setBusy(false)
    }
  }

  async function addBill(event: FormEvent) {
    event.preventDefault()
    const amountVnd = Number(billAmount)
    if (!Number.isInteger(amountVnd) || amountVnd <= 0) {
      setBillMessage('')
      setBillError('Nhập số tiền hóa đơn nguyên dương (VND).')
      return
    }
    setBusy(true)
    setBillError('')
    setBillMessage('')
    try {
      const res = await fetch(
        '/api/expenses/bills',
        post({
          label: billLabel.trim(),
          amountVnd,
          category: 'bills',
          dueDay: Number(billDate.slice(8, 10)),
          nextDueDate: billDate,
        }),
      )
      if (!res.ok) throw new Error('Chưa tạo được hóa đơn định kỳ.')
      setBillLabel('')
      setBillAmount('')
      setBillMessage('Đã thêm hóa đơn định kỳ.')
      await load()
    } catch (err) {
      setBillError(err instanceof Error ? err.message : 'Chưa tạo được hóa đơn.')
    } finally {
      setBusy(false)
    }
  }

  async function markBillPaid(bill: RecurringBill) {
    setBusy(true)
    setBillError('')
    setBillMessage('')
    try {
      const res = await fetch(
        `/api/expenses/bills/${bill.id}/mark-paid`,
        post({ version: bill.version }),
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Xung đột phiên bản hóa đơn.')
      }
      setBillMessage(`Đã đánh dấu thanh toán "${bill.label}" và chuyển kỳ sau.`)
      await load()
    } catch (err) {
      setBillError(err instanceof Error ? err.message : 'Lỗi thanh toán hóa đơn.')
    } finally {
      setBusy(false)
    }
  }

  const rawPct = summary?.budgetUtilizationPct ?? 0
  const pct = Math.min(100, rawPct)
  const tone = rawPct >= 100 ? 'danger' : rawPct >= 80 ? 'warn' : 'primary'

  const content = (
    <div className="papa-canvas">
      <section className="papa-card">
        <header className="papa-card-head">
          <div>
            <h2 className="papa-card-title">Chi tiêu &amp; Hóa đơn định kỳ</h2>
            <p className="papa-card-desc">
              Theo dõi thực chi, hạn mức tháng và cảnh báo tự động trước hóa đơn sắp đến hạn.
            </p>
          </div>
          {summary && (
            <span className="papa-pill papa-pill-mono papa-domain-pill" data-domain="finance">
              Tháng {summary.monthKey}
            </span>
          )}
        </header>

        {summary && (
          <div className="papa-kpi-grid">
            <div className="papa-kpi-tile">
              <span className="papa-kpi-label">Đã chi</span>
              <strong className="papa-kpi-value" data-tone={tone === 'primary' ? undefined : tone}>
                {fmtVnd(summary.expenseVnd)}
              </strong>
            </div>
            <div className="papa-kpi-tile">
              <span className="papa-kpi-label">Thu nhập</span>
              <strong className="papa-kpi-value" data-tone="primary">
                {fmtVnd(summary.incomeVnd)}
              </strong>
            </div>
            <div className="papa-kpi-tile">
              <span className="papa-kpi-label">Hóa đơn 14 ngày</span>
              <strong className="papa-kpi-value">{fmtVnd(summary.upcomingBillsTotalVnd)}</strong>
            </div>
          </div>
        )}

        {summary?.budgetLimitVnd && (
          <div className="papa-progress">
            <div className="papa-progress-head">
              <span>Tiến độ hạn mức tháng</span>
              <strong
                className="papa-pill-mono"
                style={{
                  color:
                    tone === 'danger'
                      ? 'var(--danger)'
                      : tone === 'warn'
                        ? 'var(--warn)'
                        : 'var(--primary)',
                }}
              >
                {summary.budgetUtilizationPct}% / {fmtVnd(summary.budgetLimitVnd)}
              </strong>
            </div>
            <div className="papa-progress-track">
              <div
                className="papa-progress-fill"
                data-tone={tone}
                style={{ transform: `scaleX(${pct / 100})` }}
              />
            </div>
          </div>
        )}

        <form className="papa-input-row" onSubmit={(e) => void saveBudget(e)}>
          <input
            type="number"
            min={1000}
            step={1000}
            aria-label="Hạn mức chi tháng (VND)"
            placeholder="Hạn mức chi tháng (VND)"
            value={budgetInput}
            onChange={(e) => {
              budgetDirtyRef.current = true
              setBudgetInput(e.target.value)
            }}
          />
          <button type="submit" className="secondary" disabled={busy}>
            Lưu hạn mức
          </button>
        </form>

        {error && (
          <p role="alert" className="papa-alert papa-alert-danger">
            {error}
          </p>
        )}
        {message && (
          <p role="status" className="papa-alert papa-alert-success">
            {message}
          </p>
        )}
      </section>

      <section className="papa-card">
        <h3 className="papa-section-title">Ghi nhanh thu / chi</h3>
        <form className="papa-form" onSubmit={(e) => void addEntry(e)}>
          <div className="papa-form-grid-3">
            <select
              aria-label="Loại giao dịch"
              value={kind}
              onChange={(e) => setKind(e.target.value as 'expense' | 'income')}
            >
              <option value="expense">Chi tiêu</option>
              <option value="income">Thu nhập</option>
            </select>
            <input
              type="number"
              required
              min={1}
              aria-label="Số tiền VND"
              placeholder="Số tiền VND"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <input
              type="text"
              required
              aria-label="Danh mục"
              placeholder="Danh mục (vd: Ăn uống)"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          </div>
          <div className="papa-input-row">
            <input
              type="text"
              aria-label="Ghi chú ngắn"
              placeholder="Ghi chú ngắn"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <button type="submit" disabled={busy}>
              Ghi giao dịch
            </button>
          </div>
        </form>
      </section>

      <section className="papa-card">
        <h3 className="papa-section-title">Hóa đơn định kỳ ({bills.length})</h3>
        <form className="papa-form-inline" onSubmit={(e) => void addBill(e)}>
          <input
            type="text"
            required
            aria-label="Tên hóa đơn"
            placeholder="Tên (vd: Tiền trọ / Internet)"
            value={billLabel}
            onChange={(e) => setBillLabel(e.target.value)}
          />
          <input
            type="number"
            required
            min={1}
            aria-label="Số tiền hóa đơn"
            placeholder="VND"
            value={billAmount}
            onChange={(e) => setBillAmount(e.target.value)}
          />
          <input
            type="date"
            required
            aria-label="Ngày đến hạn"
            value={billDate}
            onChange={(e) => setBillDate(e.target.value)}
          />
          <button type="submit" className="secondary" disabled={busy}>
            Thêm
          </button>
        </form>
        {billError && (
          <p role="alert" className="papa-alert papa-alert-danger">
            {billError}
          </p>
        )}
        {billMessage && (
          <p role="status" className="papa-alert papa-alert-success">
            {billMessage}
          </p>
        )}
        {bills.length === 0 ? (
          <p className="papa-empty">Chưa có hóa đơn định kỳ nào.</p>
        ) : (
          <ul className="papa-list">
            {bills.map((b) => (
              <li key={b.id} className="papa-row">
                <div className="papa-row-main">
                  <strong className="papa-row-title">{b.label}</strong>
                  <span className="papa-row-sub papa-pill-mono">
                    {fmtVnd(b.amountVnd)} · Hạn: {b.nextDueDate}
                  </span>
                </div>
                <div className="papa-row-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void markBillPaid(b)}
                  >
                    Đã trả
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="papa-card">
        <h3 className="papa-section-title">Giao dịch gần đây ({entries.length})</h3>
        {entries.length === 0 ? (
          <p className="papa-empty">
            Chưa có giao dịch nào. Ghi nhanh bên trên hoặc nhắn trực tiếp cho PAPA.
          </p>
        ) : (
          <ul className="papa-list">
            {entries.map((e) => (
              <li key={e.id} className="papa-row">
                <div className="papa-row-main">
                  <strong className="papa-row-title">{e.note || e.category}</strong>
                  <span className="papa-row-sub">
                    {e.category} · {e.source}
                  </span>
                </div>
                <strong
                  className="papa-kpi-value"
                  data-tone={e.kind === 'income' ? 'primary' : undefined}
                >
                  {e.kind === 'income' ? '+' : '−'}
                  {fmtVnd(e.amountVnd)}
                </strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )

  return standalone ? (
    <div className="page-main narrow papa-canvas-standalone">{content}</div>
  ) : (
    content
  )
}
