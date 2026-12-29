import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'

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

export function StudyCanvas({ standalone = false }: { standalone?: boolean }) {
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

  async function deleteFeed(id: string) {
    setBusy(true)
    try {
      await fetch(`/api/study/feeds/${id}`, { method: 'DELETE' })
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function markDeadline(id: string, status: 'completed' | 'dismissed') {
    setBusy(true)
    try {
      await fetch(`/api/study/deadlines/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      await load()
    } finally {
      setBusy(false)
    }
  }

  const content = (
    <div style={{ display: 'grid', gap: '16px' }}>
      <section className="panel" style={{ display: 'grid', gap: '12px' }}>
        <header style={{ display: 'grid', gap: '4px' }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: '1.25rem' }}>
            Đồng bộ lịch học (.ics) · Courses UIT / Moodle
          </h2>
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.86rem' }}>
            Vào Moodle / Courses UIT → Lịch (Calendar) → Export calendar → Copy link{' '}
            <code>.ics</code> (không cần token admin). PAPA tự quét deadline 48h &amp; đối chiếu
            lịch trống.
          </p>
        </header>

        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            className={inputMode === 'url' ? undefined : 'secondary'}
            onClick={() => setInputMode('url')}
          >
            URL lịch .ics
          </button>
          <button
            type="button"
            className={inputMode === 'paste' ? undefined : 'secondary'}
            onClick={() => setInputMode('paste')}
          >
            Dán nội dung .ics
          </button>
        </div>

        <form onSubmit={(e) => void addFeed(e)} style={{ display: 'grid', gap: '10px' }}>
          <label style={{ display: 'grid', gap: '4px', fontSize: '0.86rem' }}>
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
            <label style={{ display: 'grid', gap: '4px', fontSize: '0.86rem' }}>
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
            <label style={{ display: 'grid', gap: '4px', fontSize: '0.86rem' }}>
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

          {error && (
            <p role="alert" style={{ margin: 0, color: 'var(--danger, #b42318)' }}>
              {error}
            </p>
          )}
          {notice && (
            <p role="status" style={{ margin: 0, color: 'var(--primary)' }}>
              {notice}
            </p>
          )}

          <div>
            <button type="submit" disabled={busy}>
              {busy ? 'Đang đồng bộ…' : 'Thêm & Đồng bộ ngay'}
            </button>
          </div>
        </form>
      </section>

      <section className="panel" style={{ display: 'grid', gap: '10px' }}>
        <h3 style={{ margin: 0, fontSize: '1.02rem' }}>Deadline sắp tới ({deadlines.length})</h3>
        {deadlines.length === 0 ? (
          <p className="empty" style={{ margin: 0 }}>
            Chưa có deadline nào. Hãy thêm link .ics từ Courses UIT hoặc nạp Demo scenario.
          </p>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '8px' }}>
            {deadlines.map((d) => {
              const hoursLeft = (Date.parse(d.dueAt) - Date.now()) / 3_600_000
              const urgent = hoursLeft > 0 && hoursLeft <= 12
              return (
                <li
                  key={d.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '10px 12px',
                    border: '1px solid var(--border)',
                    borderRadius: '10px',
                  }}
                >
                  <div style={{ display: 'grid', gap: '2px', minWidth: 0 }}>
                    <div
                      style={{
                        display: 'flex',
                        gap: '8px',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          padding: '2px 7px',
                          borderRadius: '999px',
                          border: '1px solid var(--border)',
                          color: urgent ? 'var(--danger, #b42318)' : 'var(--primary)',
                        }}
                      >
                        {d.courseName}
                      </span>
                      <strong style={{ fontSize: '0.92rem' }}>{d.title}</strong>
                    </div>
                    <small style={{ color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
                      Hạn:{' '}
                      {new Date(d.dueAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}{' '}
                      · {d.sourceLabel}
                    </small>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void markDeadline(d.id, 'completed')}
                    >
                      Xong
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {feeds.length > 0 && (
        <section className="panel" style={{ display: 'grid', gap: '8px' }}>
          <h3 style={{ margin: 0, fontSize: '0.96rem' }}>Nguồn .ics đã nối ({feeds.length})</h3>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '8px' }}>
            {feeds.map((f) => (
              <li
                key={f.id}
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
                <div style={{ display: 'grid', gap: '2px', minWidth: 0 }}>
                  <strong>{f.label}</strong>
                  <small style={{ color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
                    {f.eventCount} sự kiện ·{' '}
                    {f.sourceKind === 'url' ? 'URL tự đồng bộ' : 'File dán'}
                    {f.lastError ? ` · Lỗi: ${f.lastError}` : ''}
                  </small>
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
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
                    onClick={() => void deleteFeed(f.id)}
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

  return standalone ? <main className="narrow">{content}</main> : content
}
