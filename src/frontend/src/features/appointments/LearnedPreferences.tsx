import { useEffect, useState } from 'react'

type LearnedPreference = {
  id: string
  field: string
  group: 'shopping' | 'personal' | 'workshop' | 'study' | 'finance'
  label: string
  value: string
  version: number
  evidenceQuote: string | null
  source: 'conversation' | 'adaptive_choice'
  updatedAt: string
}

const endpoint = '/api/appointments/learned-preferences'
const groupLabels: Record<LearnedPreference['group'], string> = {
  shopping: 'Mua sắm',
  personal: 'Cá nhân & Lịch',
  workshop: 'Sự kiện',
  study: 'Học tập',
  finance: 'Tài chính',
}

export function LearnedPreferences({ ready }: { ready: boolean }) {
  const [items, setItems] = useState<LearnedPreference[]>([])
  const [available, setAvailable] = useState(false)
  const [busyField, setBusyField] = useState<string | null>(null)
  const [status, setStatus] = useState('')

  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    fetch(endpoint, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (!controller.signal.aborted) {
          setItems(Array.isArray(data.items) ? data.items : [])
          setAvailable(Boolean(data.available))
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('Mình chưa đọc được các thói quen đã ghi nhớ.')
      })
    return () => controller.abort()
  }, [ready])

  async function remove(field: string) {
    setBusyField(field)
    setStatus('')
    try {
      const response = await fetch(`${endpoint}?field=${encodeURIComponent(field)}`, {
        method: 'DELETE',
      })
      if (!response.ok) throw new Error()
      const data = await response.json()
      setItems(Array.isArray(data.items) ? data.items : [])
      setStatus('Đã xóa mục đã ghi nhớ.')
    } catch {
      setStatus('Mình chưa xóa được mục này. Bạn có thể thử lại.')
    } finally {
      setBusyField(null)
    }
  }

  return (
    <section
      className="learned-preferences"
      id="task-learned-preferences"
      aria-labelledby="task-learned-preferences-title"
    >
      <h2 id="task-learned-preferences-title">Sở thích & thói quen PAPA đã học</h2>
      <p className="calendar-empty">
        Chỉ ghi nhận thông tin phục vụ mua sắm, di chuyển và sự kiện từ lựa chọn hoặc câu nhắn của
        bạn (không lưu PII hay số dư).
      </p>
      {ready && !available && !status && (
        <p className="calendar-empty">Chưa kết nối cơ sở dữ liệu cho thói quen đã học.</p>
      )}
      {available && items.length === 0 && (
        <p className="calendar-empty">Chưa có thói quen nào được ghi nhớ trong phiên này.</p>
      )}
      {items.length > 0 && (
        <ul
          style={{
            listStyle: 'none',
            padding: 0,
            margin: '.65rem 0 0',
            display: 'grid',
            gap: '.5rem',
          }}
        >
          {items.map((item) => (
            <li
              key={item.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '.75rem',
                paddingBlock: '.35rem',
                borderBottom: '1px solid var(--line)',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <strong>
                  {groupLabels[item.group]} · {item.label}:
                </strong>{' '}
                <span>{item.value}</span>{' '}
                <small style={{ color: 'var(--muted)' }}>(v{item.version})</small>
                {item.evidenceQuote && (
                  <div>
                    <small style={{ color: 'var(--muted)' }}>Căn cứ: “{item.evidenceQuote}”</small>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="secondary"
                disabled={busyField === item.field}
                onClick={() => void remove(item.field)}
              >
                {busyField === item.field ? 'Đang xóa…' : 'Xóa'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {status && <p role="status">{status}</p>}
    </section>
  )
}
