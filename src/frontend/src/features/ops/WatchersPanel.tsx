import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'

type WatcherItem = {
  id: string
  name: string
  description: string
  sourceKind: 'study_ics' | 'expenses' | 'calendar' | 'mcp_tool'
  intervalMinutes: number
  enabled: boolean
  lastSummary: string | null
  runCount: number
}

export function WatchersPanel() {
  const [watchers, setWatchers] = useState<WatcherItem[]>([])
  const [name, setName] = useState('')
  const [sourceKind, setSourceKind] = useState<'study_ics' | 'expenses' | 'calendar'>('study_ics')
  const [intervalMinutes, setIntervalMinutes] = useState('60')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/watchers', { cache: 'no-store' })
      if (res.ok) setWatchers(((await res.json()) as { watchers: WatcherItem[] }).watchers ?? [])
    } catch {
      // Optional panel refresh.
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function createWatcher(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    setMessage('')
    try {
      const res = await fetch(
        '/api/watchers',
        post({
          name: name.trim(),
          sourceKind,
          intervalMinutes: Number(intervalMinutes) || 60,
          tier: 'L1',
          enabled: true,
        }),
      )
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        throw new Error(d.error || 'Chưa tạo được watcher.')
      }
      setName('')
      setMessage('Đã tạo Proactive Watcher mới.')
      await load()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Lỗi tạo watcher.')
    } finally {
      setBusy(false)
    }
  }

  async function runNow(id: string) {
    setBusy(true)
    setMessage('')
    try {
      const res = await fetch(`/api/watchers/${id}/run`, post({}))
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setMessage(data.summary || 'Đã chạy watcher.')
        await load()
      }
    } finally {
      setBusy(false)
    }
  }

  async function toggle(w: WatcherItem) {
    setBusy(true)
    try {
      await fetch(`/api/watchers/${w.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !w.enabled }),
      })
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    setBusy(true)
    try {
      await fetch(`/api/watchers/${id}`, { method: 'DELETE' })
      await load()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel" style={{ display: 'grid', gap: '10px', marginBottom: '16px' }}>
      <header>
        <h2 style={{ margin: 0, fontSize: '1.08rem' }}>Proactive Watchers tùy chỉnh</h2>
        <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: '0.84rem' }}>
          Tự định nghĩa tác vụ theo dõi chạy nền (L0–L1) trên lịch học .ics, ngân sách, lịch hẹn
          hoặc công cụ MCP chỉ-đọc. Mọi cảnh báo đi qua Attention Gate &amp; Giờ yên lặng.
        </p>
      </header>

      <form
        onSubmit={(e) => void createWatcher(e)}
        style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr auto', gap: '8px' }}
      >
        <input
          type="text"
          required
          placeholder="Tên watcher (vd: Nhắc deadline 48h)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <select
          value={sourceKind}
          onChange={(e) => setSourceKind(e.target.value as 'study_ics' | 'expenses' | 'calendar')}
        >
          <option value="study_ics">Lịch học .ics</option>
          <option value="expenses">Chi tiêu &amp; hóa đơn</option>
          <option value="calendar">Lịch hẹn</option>
        </select>
        <input
          type="number"
          min={5}
          max={10080}
          value={intervalMinutes}
          onChange={(e) => setIntervalMinutes(e.target.value)}
          placeholder="Phút"
        />
        <button type="submit" disabled={busy}>
          Thêm
        </button>
      </form>

      {message && (
        <p role="status" style={{ margin: 0, color: 'var(--primary)' }}>
          {message}
        </p>
      )}

      {watchers.length > 0 && (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '6px' }}>
          {watchers.map((w) => (
            <li
              key={w.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px',
                padding: '8px 10px',
                border: '1px solid var(--border)',
                borderRadius: '8px',
                flexWrap: 'wrap',
              }}
            >
              <div>
                <strong>{w.name}</strong>{' '}
                <small style={{ color: 'var(--muted)' }}>
                  ({w.sourceKind} · mỗi {w.intervalMinutes}p · {w.enabled ? 'Bật' : 'Tắt'})
                </small>
                {w.lastSummary && (
                  <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>{w.lastSummary}</div>
                )}
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void runNow(w.id)}
                >
                  Chạy thử
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void toggle(w)}
                >
                  {w.enabled ? 'Tạm dừng' : 'Bật'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void remove(w.id)}
                >
                  Xóa
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
