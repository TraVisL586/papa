import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'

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

const SOURCE_NAMES: Record<WatcherItem['sourceKind'], string> = {
  study_ics: 'Lịch học .ics',
  expenses: 'Chi tiêu & hóa đơn',
  calendar: 'Lịch hẹn',
  mcp_tool: 'MCP tool',
}

export function WatchersPanel() {
  const confirm = useConfirmDialog()
  const [watchers, setWatchers] = useState<WatcherItem[]>([])
  const [name, setName] = useState('')
  const [sourceKind, setSourceKind] = useState<'study_ics' | 'expenses' | 'calendar'>('study_ics')
  const [intervalMinutes, setIntervalMinutes] = useState('60')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; tone: 'success' | 'danger' } | null>(null)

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
    setMessage(null)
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
      setMessage({ text: 'Đã tạo Proactive Watcher mới.', tone: 'success' })
      await load()
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : 'Lỗi tạo watcher.',
        tone: 'danger',
      })
    } finally {
      setBusy(false)
    }
  }

  async function runNow(id: string) {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/watchers/${encodeURIComponent(id)}/run`, post({}))
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || `Chưa chạy được watcher (HTTP ${res.status}).`)
      }
      setMessage({ text: data.summary || 'Đã chạy watcher.', tone: 'success' })
      await load()
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : 'Chưa chạy được watcher.',
        tone: 'danger',
      })
    } finally {
      setBusy(false)
    }
  }

  async function toggle(w: WatcherItem) {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/watchers/${encodeURIComponent(w.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !w.enabled }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Chưa cập nhật được trạng thái watcher.')
      }
      await load()
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : 'Chưa cập nhật được trạng thái watcher.',
        tone: 'danger',
      })
    } finally {
      setBusy(false)
    }
  }

  async function remove(w: WatcherItem) {
    const ok = await confirm({
      title: `Xóa watcher "${w.name}"?`,
      body: 'PAPA sẽ ngừng kiểm tra định kỳ theo cấu hình này.',
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/watchers/${encodeURIComponent(w.id)}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Chưa xóa được watcher.')
      }
      setMessage({ text: `Đã xóa watcher "${w.name}".`, tone: 'success' })
      await load()
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : 'Chưa xóa được watcher.',
        tone: 'danger',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="papa-card">
      <header className="papa-card-head">
        <div>
          <h2 className="papa-section-title">Proactive Watchers tùy chỉnh ({watchers.length})</h2>
          <p className="papa-card-desc">
            Tác vụ theo dõi định kỳ (L0–L1) trên lịch học .ics, ngân sách, lịch hẹn hoặc MCP
            chỉ-đọc. Mọi cảnh báo đi qua Attention Gate &amp; Giờ yên lặng.
          </p>
        </div>
      </header>

      <form className="papa-form-inline" onSubmit={(e) => void createWatcher(e)}>
        <input
          type="text"
          required
          aria-label="Tên watcher"
          placeholder="Tên watcher (vd: Nhắc deadline 48h)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <select
          aria-label="Nguồn dữ liệu"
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
          aria-label="Chu kỳ phút"
          value={intervalMinutes}
          onChange={(e) => setIntervalMinutes(e.target.value)}
          placeholder="Phút"
        />
        <button type="submit" disabled={busy}>
          Thêm
        </button>
      </form>

      {message && (
        <p
          role={message.tone === 'danger' ? 'alert' : 'status'}
          className={`papa-alert ${message.tone === 'danger' ? 'papa-alert-danger' : 'papa-alert-success'}`}
        >
          {message.text}
        </p>
      )}

      {watchers.length === 0 ? (
        <p className="papa-empty">Chưa có Watcher tùy chỉnh nào.</p>
      ) : (
        <ul className="papa-list">
          {watchers.map((w) => (
            <li key={w.id} className="papa-row">
              <div className="papa-row-main">
                <div className="papa-row-title">
                  <strong>{w.name}</strong>
                  <span className="papa-pill">{SOURCE_NAMES[w.sourceKind]}</span>
                  <span
                    className={`papa-pill papa-pill-mono ${w.enabled ? 'papa-pill-primary' : ''}`}
                  >
                    {w.enabled ? `Mỗi ${w.intervalMinutes}p` : 'Tạm dừng'}
                  </span>
                </div>
                {w.lastSummary && <span className="papa-row-sub">{w.lastSummary}</span>}
              </div>
              <div className="papa-row-actions">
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
                  onClick={() => void remove(w)}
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
