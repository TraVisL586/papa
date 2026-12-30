import { useEffect, useId, useState } from 'react'
import { connectGoogleCalendar, post } from '../../shared/http'
import { usePageRestore } from '../../shared/usePageRestore'
import { CalendarWeek, type CalendarEvent } from './CalendarWeek'
import { PersonalProfile } from './PersonalProfile'
import { CalendarChange } from './CalendarChange'
import { Icon } from '../../shared/ui/Icon'
import {
  calendarDisconnectedKey,
  notifyCalendarDisconnected,
  useCalendarCapabilities,
  type CalendarCapabilities,
} from './calendar-capabilities'
import type { Account } from '../auth/account'

const endpoint = '/api/appointments/calendar'
const outcomes = {
  connected: 'Đã kết nối Google Calendar.',
  denied: 'Bạn chưa cấp quyền đọc Google Calendar.',
  failed: 'Mình chưa kết nối được Google Calendar. Bạn có thể thử lại.',
  invalid: 'Không xác minh được phiên kết nối. Hãy kết nối lại Google Calendar.',
  'write-connected': 'Đã cấp quyền chỉnh sửa Google Calendar.',
  'write-denied': 'Bạn chưa cấp quyền chỉnh sửa Google Calendar.',
  'event-updated': 'Đã cập nhật cuộc hẹn trong Google Calendar.',
  'event-cancelled': 'Đã hủy cuộc hẹn trong Google Calendar.',
}
type CalendarData = {
  source: 'sample' | 'google'
  status: 'connected' | 'disconnected' | 'unavailable' | 'reauthorize'
  canConnect: boolean
  canWrite?: boolean
  events: CalendarEvent[]
}
type ExtendedCapabilities = CalendarCapabilities & {
  localCalendar?: boolean
  trial?: boolean
}

export function Calendar({
  account,
  embedded = false,
}: {
  account?: Account | null
  embedded?: boolean
}) {
  const disconnectNoteId = useId()
  const capabilities = useCalendarCapabilities() as ExtendedCapabilities | null | undefined
  const [data, setData] = useState<CalendarData>()
  const [sample, setSample] = useState(
    () => new URLSearchParams(location.search).get('source') === 'sample',
  )
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  usePageRestore(() => {
    setBusy(false)
  })
  const [creating, setCreating] = useState(() =>
    new URLSearchParams(window.location.search).has('tao-lich'),
  )

  const [feedback, setFeedback] = useState(() => {
    const query = new URLSearchParams(window.location.search)
    const outcome = query.get('calendar')
    if (outcome && Object.hasOwn(outcomes, outcome))
      return outcomes[outcome as keyof typeof outcomes]
    const authError = query.get('auth_error')
    if (authError === 'conflict')
      return 'Tài khoản Google này đã liên kết với một tài khoản PAPA khác.'
    if (authError === 'denied') return 'Bạn đã hủy bước liên kết Google.'
    if (authError === 'email_unverified') return 'Tài khoản Google này chưa xác minh email.'
    if (authError) return 'Chưa liên kết được tài khoản Google. Bạn có thể thử lại.'
    return ''
  })

  useEffect(() => {
    const url = new URL(window.location.href)
    if (url.searchParams.has('calendar') || url.searchParams.has('auth_error')) {
      url.searchParams.delete('calendar')
      url.searchParams.delete('auth_error')
      window.history.replaceState(window.history.state, '', url)
    }
  }, [])

  useEffect(() => {
    const syncSource = (event: StorageEvent) => {
      if (event.key === calendarDisconnectedKey) {
        setData(undefined)
        setError('')
        setRefresh((value) => value + 1)
      }
    }
    const onCalendarRefresh = () => {
      setRefresh((value) => value + 1)
    }
    window.addEventListener('storage', syncSource)
    window.addEventListener('papa:calendar-refresh', onCalendarRefresh)
    return () => {
      window.removeEventListener('storage', syncSource)
      window.removeEventListener('papa:calendar-refresh', onCalendarRefresh)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(sample ? endpoint + '?source=sample' : endpoint, {
          signal: controller.signal,
        })
        if (!response.ok) throw new Error()
        const next: CalendarData = await response.json()
        if (!controller.signal.aborted) {
          setData(next)
          if (next.status === 'reauthorize') notifyCalendarDisconnected()
        }
      } catch {
        if (!controller.signal.aborted) setError('Mình chưa tải được lịch. Bạn có thể thử lại.')
      }
    }
    void load()
    return () => controller.abort()
  }, [refresh, sample])

  const ready = Boolean(data)

  async function changeConnection(action: 'connect' | 'write' | 'disconnect') {
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      if (action === 'connect' || action === 'write') {
        await connectGoogleCalendar(action === 'write')
        return
      }
      const response = await fetch(endpoint + '/' + action, post({}))
      if (!response.ok) throw new Error()
      setData(undefined)
      setSample(false)
      setRefresh((value) => value + 1)
      notifyCalendarDisconnected()
      setFeedback(
        'Đã ngắt kết nối trong PAPA. Bạn có thể theo dõi việc thu hồi quyền trong mục Tài khoản.',
      )
    } catch (cause) {
      setError(
        (cause as Error).message === 'calendar-revocation-pending'
          ? 'Đang chờ Google thu hồi quyền cũ. Bạn có thể kết nối lại sau khi hoàn tất.'
          : action === 'disconnect'
            ? 'Mình chưa ngắt được kết nối.'
            : 'Mình chưa mở được trang cấp quyền của Google.',
      )
    } finally {
      setBusy(false)
    }
  }

  function selectSource(showSample: boolean) {
    setError('')
    setFeedback('')
    setData(undefined)
    if (showSample === sample) setRefresh((value) => value + 1)
    else setSample(showSample)
  }

  const connected = data?.status === 'connected' || data?.status === 'unavailable'
  const isGoogleActive = data?.source === 'google' && data.status === 'connected'
  const isGoogleUnavailable = data?.source === 'google' && data.status === 'unavailable'
  const canUseLocalCalendar = Boolean(capabilities?.practice || capabilities?.localCalendar)
  const canCreateInCalendar = Boolean(
    data && !isGoogleUnavailable && (isGoogleActive || canUseLocalCalendar),
  )

  return (
    <div
      className={embedded ? 'calendar-page calendar-embedded' : 'page-main narrow calendar-page'}
    >
      {!embedded && (
        <>
          <a href="/" className="case-back">
            ← Về Trợ lý
          </a>
          <header className="panel personal-hero">
            <span className="call-avatar">
              <Icon name="person" />
            </span>
            <div>
              <h1>Cá nhân</h1>
              <p>Thông tin cá nhân và lịch hẹn của bạn.</p>
            </div>
          </header>
        </>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}

      {!embedded && (
        <PersonalProfile ready={ready || Boolean(error)} accountEmail={account?.email} />
      )}

      {!data && !error && <p role="status">Đang tải lịch…</p>}
      {data?.status === 'reauthorize' && (
        <section className="panel">
          <h2>Kết nối lại lịch của bạn</h2>
          <p>
            Quyền đọc Google Calendar đã hết hạn. Bạn có thể kết nối lại hoặc tiếp tục dùng Lịch
            PAPA bên dưới.
          </p>
          <div className="calendar-actions">
            {data.canConnect && (
              <button disabled={busy} onClick={() => void changeConnection('connect')}>
                Kết nối Google Calendar
              </button>
            )}
          </div>
        </section>
      )}
      {data && (
        <>
          <section className="panel calendar-card-shell">
            {(data.source === 'sample' || connected) && data.status !== 'reauthorize' && (
              <div className="calendar-card-shell-head">
                <div>
                  <h2>Lịch của bạn</h2>
                  <p>
                    {data.source === 'sample'
                      ? 'Đang dùng Lịch PAPA mặc định. Bạn có thể thêm, sửa, hủy cuộc hẹn trực tiếp hoặc kết nối Google Calendar.'
                      : 'Đang đồng bộ với Google Calendar của bạn.'}
                  </p>
                </div>
                <div className="calendar-actions">
                  {connected ? (
                    <>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        data-calendar-source={data.source === 'google' ? 'sample' : 'google'}
                        onClick={() => selectSource(data.source === 'google')}
                      >
                        {data.source === 'google' ? 'Xem Lịch PAPA' : 'Về Google Calendar'}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        aria-describedby={disconnectNoteId}
                        onClick={() => void changeConnection('disconnect')}
                      >
                        Ngắt kết nối Google
                      </button>
                    </>
                  ) : (
                    data.canConnect && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void changeConnection('connect')}
                      >
                        Kết nối Google Calendar
                      </button>
                    )
                  )}
                </div>
              </div>
            )}
            {connected && data.status !== 'reauthorize' && (
              <p className="source-note" id={disconnectNoteId}>
                PAPA sẽ dừng đồng bộ, xóa hồ sơ lịch và các lượt chat gắn với kết nối, rồi gửi yêu
                cầu thu hồi quyền đến Google.
              </p>
            )}
            <CalendarWeek
              key={data.source}
              events={data.events}
              source={data.source}
              unavailable={isGoogleUnavailable}
            />
            {canCreateInCalendar && (
              <div className="calendar-card-footer">
                <div className="calendar-actions">
                  <button
                    type="button"
                    className={creating ? 'secondary' : undefined}
                    aria-expanded={creating}
                    aria-controls="calendar-create-panel"
                    onClick={() => setCreating((value) => !value)}
                  >
                    {creating ? 'Đóng' : 'Thêm sự kiện'}
                  </button>
                  {isGoogleActive && !data.canWrite && !creating && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void changeConnection('write')}
                    >
                      Cấp quyền chỉnh sửa Google Calendar
                    </button>
                  )}
                </div>
                {creating && (
                  <div id="calendar-create-panel" className="calendar-merged-create">
                    <CalendarChange
                      capabilities={capabilities}
                      preferredSource={isGoogleActive ? 'google' : 'practice'}
                      onSaved={(_outcome, saved) => {
                        setCreating(false)
                        setRefresh((value) => value + 1)
                        setFeedback(
                          saved.source === 'practice'
                            ? 'Đã tạo sự kiện trong Lịch PAPA.'
                            : 'Đã tạo sự kiện trong Google Calendar.',
                        )
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}
      {(error || isGoogleUnavailable) && (
        <button className="secondary" disabled={busy} onClick={() => selectSource(sample)}>
          Tải lại lịch
        </button>
      )}
    </div>
  )
}
