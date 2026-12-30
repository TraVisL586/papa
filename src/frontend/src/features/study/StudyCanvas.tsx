import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'

type StudyFeed = {
  id: string
  label: string
  feedUrl: string | null
  sourceKind: 'url' | 'uploaded_ics'
  lastSyncedAt: string | null
  lastError: string | null
  eventCount: number
}

type StudyDeadline = {
  id: string
  courseName: string
  title: string
  dueAt: string
  status: 'upcoming' | 'completed' | 'dismissed'
  sourceLabel: string
}

function deadlineUrgency(dueAt: string): { label: string; cls: string } {
  const hours = (Date.parse(dueAt) - Date.now()) / 3_600_000
  if (Number.isNaN(hours)) return { label: 'Chưa rõ hạn', cls: 'papa-pill' }
  if (hours < 0) return { label: 'Quá hạn', cls: 'papa-pill papa-pill-danger' }
  if (hours <= 24)
    return { label: `Còn ${Math.max(1, Math.round(hours))}h`, cls: 'papa-pill papa-pill-danger' }
  if (hours <= 72)
    return { label: `Còn ${Math.round(hours / 24)} ngày`, cls: 'papa-pill papa-pill-warn' }
  return { label: `Còn ${Math.round(hours / 24)} ngày`, cls: 'papa-pill papa-pill-primary' }
}

export function StudyCanvas({ standalone = false }: { standalone?: boolean }) {
  const confirm = useConfirmDialog()
  const [feeds, setFeeds] = useState<StudyFeed[]>([])
  const [deadlines, setDeadlines] = useState<StudyDeadline[]>([])
  const [label, setLabel] = useState('Courses UIT')
  const [feedUrl, setFeedUrl] = useState('')
  const [rawIcs, setRawIcs] = useState('')
  const [inputMode, setInputMode] = useState<'url' | 'paste'>('url')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    try {
      const [fRes, dRes] = await Promise.all([
        fetch('/api/study/feeds', { cache: 'no-store' }),
        fetch('/api/study/deadlines', { cache: 'no-store' }),
      ])
      if (fRes.ok) setFeeds(((await fRes.json()) as { feeds: StudyFeed[] }).feeds ?? [])
      if (dRes.ok)
        setDeadlines(((await dRes.json()) as { deadlines: StudyDeadline[] }).deadlines ?? [])
    } catch {
      setError('Chưa tải được dữ liệu lịch học.')
    }
  }, [])

  useEffect(() => {
    void load()
    const onRefresh = () => void load()
    window.addEventListener('papa:study-refresh', onRefresh)
    window.addEventListener('papa:attention-refresh', onRefresh)
    return () => {
      window.removeEventListener('papa:study-refresh', onRefresh)
      window.removeEventListener('papa:attention-refresh', onRefresh)
    }
  }, [load])

  async function addFeed(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const body =
        inputMode === 'url' ? { label, feedUrl: feedUrl.trim() } : { label, rawIcs: rawIcs.trim() }
      const res = await fetch('/api/study/feeds', post(body))
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Không thêm được lịch .ics.')
      setFeedUrl('')
      setRawIcs('')
      setNotice(
        data.warning ||
          `Đã đồng bộ ${data.upserted ?? 0} mục (phát ${data.signaled ?? 0} tín hiệu deadline gần).`,
      )
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa thêm được lịch học.')
    } finally {
      setBusy(false)
    }
  }

  async function syncFeed(id: string) {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/study/feeds/${id}/sync`, post({}))
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Đồng bộ thất bại.')
      setNotice(`Đã cập nhật ${data.upserted ?? 0} mục từ lịch học.`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đồng bộ thất bại.')
    } finally {
      setBusy(false)
    }
  }

  async function deleteFeed(feed: StudyFeed) {
    const ok = await confirm({
      title: `Xóa lịch học "${feed.label}"?`,
      body: 'Các deadline đồng bộ từ nguồn .ics này sẽ ngừng được theo dõi.',
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/study/feeds/${encodeURIComponent(feed.id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Chưa xóa được lịch học.')
      }
      setNotice(`Đã xóa nguồn lịch "${feed.label}".`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa xóa được lịch học.')
    } finally {
      setBusy(false)
    }
  }

  async function markDeadline(id: string, status: 'completed' | 'dismissed') {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/study/deadlines/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Chưa cập nhật được trạng thái deadline.')
      }
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa cập nhật được trạng thái deadline.')
    } finally {
      setBusy(false)
    }
  }

  const upcomingCount = deadlines.filter((d) => d.status === 'upcoming').length
  const urgent72h = deadlines.filter((d) => {
    const h = (Date.parse(d.dueAt) - Date.now()) / 3_600_000
    return d.status === 'upcoming' && h > 0 && h <= 72
  }).length
  const totalEvents = feeds.reduce((sum, f) => sum + f.eventCount, 0)

  const content = (
    <div className="papa-canvas">
      <section className="papa-card">
        <header className="papa-card-head">
          <div>
            <h2 className="papa-card-title">Lịch học (.ics) · Courses UIT / Moodle</h2>
            <p className="papa-card-desc">
              Vào Moodle → Calendar → Export calendar → Copy link{' '}
              <code className="papa-code">.ics</code> (không cần token admin). PAPA quét deadline
              72h &amp; đối chiếu khung giờ trống.
            </p>
          </div>
          <span className="papa-pill papa-domain-pill" data-domain="study">
            Read-only .ics
          </span>
        </header>

        <div className="papa-kpi-grid">
          <div className="papa-kpi-tile">
            <span className="papa-kpi-label">Deadline sắp tới</span>
            <strong className="papa-kpi-value">{upcomingCount}</strong>
          </div>
          <div className="papa-kpi-tile">
            <span className="papa-kpi-label">Trong 72 giờ tới</span>
            <strong className="papa-kpi-value" data-tone={urgent72h > 0 ? 'warn' : 'primary'}>
              {urgent72h}
            </strong>
          </div>
          <div className="papa-kpi-tile">
            <span className="papa-kpi-label">Sự kiện đã đồng bộ</span>
            <strong className="papa-kpi-value">{totalEvents}</strong>
          </div>
        </div>

        <div className="papa-subtabs" role="tablist" aria-label="Cách nhập lịch học">
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === 'url'}
            className="papa-subtab"
            onClick={() => setInputMode('url')}
          >
            URL lịch .ics
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === 'paste'}
            className="papa-subtab"
            onClick={() => setInputMode('paste')}
          >
            Dán nội dung .ics
          </button>
        </div>

        <form className="papa-form" onSubmit={(e) => void addFeed(e)}>
          <div className={inputMode === 'url' ? 'papa-form-grid' : 'papa-form'}>
            <label className="papa-field">
              <span>Tên lịch học</span>
              <input
                type="text"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Ví dụ: Courses UIT HK1"
              />
            </label>

            {inputMode === 'url' ? (
              <label className="papa-field">
                <span>HTTPS URL (.ics)</span>
                <input
                  type="url"
                  required
                  value={feedUrl}
                  onChange={(e) => setFeedUrl(e.target.value)}
                  placeholder="https://courses.uit.edu.vn/calendar/export_execute.php?..."
                />
              </label>
            ) : (
              <label className="papa-field">
                <span>Nội dung VCALENDAR (.ics)</span>
                <textarea
                  rows={4}
                  required
                  value={rawIcs}
                  onChange={(e) => setRawIcs(e.target.value)}
                  placeholder="BEGIN:VCALENDAR&#10;..."
                />
              </label>
            )}
          </div>

          {error && (
            <p role="alert" className="papa-alert papa-alert-danger">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="papa-alert papa-alert-success">
              {notice}
            </p>
          )}

          <div className="papa-row-actions">
            <button type="submit" disabled={busy}>
              {busy ? 'Đang đồng bộ…' : 'Thêm & Đồng bộ ngay'}
            </button>
          </div>
        </form>
      </section>

      <section className="papa-card">
        <header className="papa-card-head">
          <h3 className="papa-section-title">Deadline sắp tới ({deadlines.length})</h3>
        </header>
        {deadlines.length === 0 ? (
          <p className="papa-empty">
            Chưa có deadline nào. Hãy thêm link .ics từ Courses UIT hoặc nạp Demo scenario.
          </p>
        ) : (
          <ul className="papa-list">
            {deadlines.map((d) => {
              const urgency = deadlineUrgency(d.dueAt)
              return (
                <li key={d.id} className="papa-row">
                  <div className="papa-row-main">
                    <div className="papa-row-title">
                      <span className="papa-pill papa-domain-pill" data-domain="study">
                        {d.courseName}
                      </span>
                      <strong>{d.title}</strong>
                      <span className={`${urgency.cls} papa-pill-mono`}>{urgency.label}</span>
                    </div>
                    <span className="papa-row-sub papa-pill-mono">
                      Hạn:{' '}
                      {new Date(d.dueAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}{' '}
                      · {d.sourceLabel}
                    </span>
                  </div>
                  <div className="papa-row-actions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void markDeadline(d.id, 'completed')}
                    >
                      Đánh dấu xong
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {feeds.length > 0 && (
        <section className="papa-card">
          <h3 className="papa-section-title">Nguồn .ics đã nối ({feeds.length})</h3>
          <ul className="papa-list">
            {feeds.map((f) => (
              <li key={f.id} className="papa-row">
                <div className="papa-row-main">
                  <strong className="papa-row-title">{f.label}</strong>
                  <span className="papa-row-sub papa-pill-mono">
                    {f.eventCount} sự kiện ·{' '}
                    {f.sourceKind === 'url' ? 'URL tự đồng bộ' : 'File dán'}
                    {f.lastError ? ` · Lỗi: ${f.lastError}` : ''}
                  </span>
                </div>
                <div className="papa-row-actions">
                  {f.sourceKind === 'url' && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void syncFeed(f.id)}
                    >
                      Đồng bộ
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void deleteFeed(f)}
                  >
                    Xóa
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )

  return standalone ? (
    <div className="page-main narrow papa-canvas-standalone">{content}</div>
  ) : (
    content
  )
}
