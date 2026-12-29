import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'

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
  const [summary, setSummary] = useState<ExpenseSummary | null>(null)
  const [entries, setEntries] = useState<ExpenseEntry[]>([])
  const [bills, setBills] = useState<RecurringBill[]>([])
  const [amount, setAmount] = useState('')
  const [kind, setKind] = useState<'expense' | 'income'>('expense')
  const [category, setCategory] = useState('food')
  const [note, setNote] = useState('')
  const [budgetInput, setBudgetInput] = useState('')
  const [billLabel, setBillLabel] = useState('')
  const [billAmount, setBillAmount] = useState('')
  const [billDate, setBillDate] = useState(() => {
    const d = new Date()
    d.setDate(d.getDate() + 5)
    return d.toISOString().slice(0, 10)
  })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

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
        if (s.budgetLimitVnd) setBudgetInput(String(s.budgetLimitVnd))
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
    if (!Number.isInteger(limitVnd) || limitVnd <= 0) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/expenses/budgets', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: '__total__', limitVnd }),
      })
      if (!res.ok) throw new Error('Chưa lưu được hạn mức.')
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
    if (!Number.isInteger(amountVnd) || amountVnd <= 0) return
    setBusy(true)
    setError('')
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
      setMessage('Đã thêm hóa đơn định kỳ.')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa tạo được hóa đơn.')
    } finally {
      setBusy(false)
    }
  }

  async function markBillPaid(bill: RecurringBill) {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(
        `/api/expenses/bills/${bill.id}/mark-paid`,
        post({ version: bill.version }),
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Xung đột phiên bản hóa đơn.')
      }
      setMessage(`Đã đánh dấu thanh toán "${bill.label}" và chuyển kỳ sau.`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi thanh toán hóa đơn.')
    } finally {
      setBusy(false)
    }
  }

  const pct = Math.min(100, summary?.budgetUtilizationPct ?? 0)
  const barColor =
    (summary?.budgetUtilizationPct ?? 0) >= 100
      ? 'var(--danger, #b42318)'
      : (summary?.budgetUtilizationPct ?? 0) >= 80
        ? 'var(--warning, #b54708)'
        : 'var(--primary)'

  const content = (
    <div style={{ display: 'grid', gap: '16px' }}>
      <section className="panel" style={{ display: 'grid', gap: '12px' }}>
        <header
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}
        >
          <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: '1.25rem' }}>
            Chi tiêu thực tế &amp; Hóa đơn định kỳ
          </h2>
          {summary && (
            <small style={{ color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
              Tháng {summary.monthKey}
            </small>
          )}
        </header>

        {summary && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: '8px',
            }}
          >
            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: '10px',
                padding: '10px 12px',
              }}
            >
              <small style={{ color: 'var(--muted)' }}>Đã chi</small>
              <div
                style={{ fontSize: '1.15rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
              >
                {fmtVnd(summary.expenseVnd)}
              </div>
            </div>
            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: '10px',
                padding: '10px 12px',
              }}
            >
              <small style={{ color: 'var(--muted)' }}>Thu nhập</small>
              <div
                style={{
                  fontSize: '1.15rem',
                  fontWeight: 700,
                  color: 'var(--primary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {fmtVnd(summary.incomeVnd)}
              </div>
            </div>
            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: '10px',
                padding: '10px 12px',
              }}
            >
              <small style={{ color: 'var(--muted)' }}>Hóa đơn 14 ngày</small>
              <div
                style={{ fontSize: '1.15rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
              >
                {fmtVnd(summary.upcomingBillsTotalVnd)}
              </div>
            </div>
          </div>
        )}

        {summary?.budgetLimitVnd && (
          <div style={{ display: 'grid', gap: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem' }}>
              <span>Tiến độ hạn mức tháng</span>
              <strong style={{ color: barColor, fontVariantNumeric: 'tabular-nums' }}>
                {summary.budgetUtilizationPct}% / {fmtVnd(summary.budgetLimitVnd)}
              </strong>
            </div>
            <div
              style={{
                height: '8px',
                borderRadius: '999px',
                background: 'var(--border)',
                overflow: 'hidden',
              }}
            >
              <div style={{ width: `${pct}%`, height: '100%', background: barColor }} />
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => void saveBudget(e)}
          style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}
        >
          <input
            type="number"
            min={1000}
            step={1000}
            placeholder="Hạn mức chi tháng (VND)"
            value={budgetInput}
            onChange={(e) => setBudgetInput(e.target.value)}
            style={{ flex: '1 1 180px' }}
          />
          <button type="submit" className="secondary" disabled={busy}>
            Lưu hạn mức
          </button>
        </form>

        {error && (
          <p role="alert" style={{ margin: 0, color: 'var(--danger, #b42318)' }}>
            {error}
          </p>
        )}
        {message && (
          <p role="status" style={{ margin: 0, color: 'var(--primary)' }}>
            {message}
          </p>
        )}
      </section>

      <section className="panel" style={{ display: 'grid', gap: '10px' }}>
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Ghi nhanh thu / chi</h3>
        <form onSubmit={(e) => void addEntry(e)} style={{ display: 'grid', gap: '8px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
            <select value={kind} onChange={(e) => setKind(e.target.value as 'expense' | 'income')}>
              <option value="expense">Chi tiêu</option>
              <option value="income">Thu nhập</option>
            </select>
            <input
              type="number"
              required
              min={1}
              placeholder="Số tiền VND"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <input
              type="text"
              required
              placeholder="Danh mục (vd: food)"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              type="text"
              placeholder="Ghi chú ngắn"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="submit" disabled={busy}>
              Ghi
            </button>
          </div>
        </form>
      </section>

      <section className="panel" style={{ display: 'grid', gap: '10px' }}>
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Hóa đơn định kỳ ({bills.length})</h3>
        <form
          onSubmit={(e) => void addBill(e)}
          style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr auto', gap: '8px' }}
        >
          <input
            type="text"
            required
            placeholder="Tên (vd: Tiền trọ / Internet)"
            value={billLabel}
            onChange={(e) => setBillLabel(e.target.value)}
          />
          <input
            type="number"
            required
            min={1}
            placeholder="VND"
            value={billAmount}
            onChange={(e) => setBillAmount(e.target.value)}
          />
          <input
            type="date"
            required
            value={billDate}
            onChange={(e) => setBillDate(e.target.value)}
          />
          <button type="submit" className="secondary" disabled={busy}>
            Thêm
          </button>
        </form>
        {bills.map((b) => (
          <div
            key={b.id}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px',
              padding: '8px 10px',
              border: '1px solid var(--border)',
              borderRadius: '8px',
            }}
          >
            <div>
              <strong>{b.label}</strong>
              <div
                style={{
                  fontSize: '0.8rem',
                  color: 'var(--muted)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {fmtVnd(b.amountVnd)} · Hạn: {b.nextDueDate}
              </div>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void markBillPaid(b)}
            >
              Đã trả
            </button>
          </div>
        ))}
      </section>

      <section className="panel" style={{ display: 'grid', gap: '8px' }}>
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Giao dịch gần đây ({entries.length})</h3>
        {entries.length === 0 ? (
          <p className="empty" style={{ margin: 0 }}>
            Chưa có giao dịch nào. Ghi nhanh bên trên hoặc nhắn trực tiếp cho PAPA.
          </p>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '6px' }}>
            {entries.map((e) => (
              <li
                key={e.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  borderBottom: '1px solid var(--border)',
                }}
              >
                <div>
                  <strong>{e.note || e.category}</strong>
                  <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                    {e.category} · {e.source}
                  </div>
                </div>
                <strong
                  style={{
                    color: e.kind === 'income' ? 'var(--primary)' : 'var(--ink)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {e.kind === 'income' ? '+' : '-'}
                  {fmtVnd(e.amountVnd)}
                </strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )

  return standalone ? <main className="narrow">{content}</main> : content
}
