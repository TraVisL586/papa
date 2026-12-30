import { useEffect, useRef, useState } from 'react'
import { navigate } from '../../app/router'
import { Icon } from '../../shared/ui/Icon'
import { readInbox } from './inbox-request'
import { inboxThreads } from './inbox-model'
import { chime, setSound, soundEnabled } from './notice-delivery'
import './inbox.css'

export type Notice = {
  id: string
  sentAt: string
  title: string
  body: string
  path: string
  caseKind?: string
  presentation?: {
    subject: string
    message: string
    source: string
    status: 'open' | 'closed'
    actionLabel: string
    hidden?: boolean
  } | null
}
export type InboxData = { items: Notice[]; available: boolean; publicKey?: string | null }

const time = (value: string) =>
  new Date(value).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
const content = (body: string) => body.replace(/^\[Mô phỏng(?: · [^\]]+)?\]\s*/, '')
const action = (item: Notice) =>
  item.presentation?.actionLabel ??
  {
    appointment: 'Xem cuộc hẹn',
    finance: 'Xem dự báo',
    repayment: 'Xem đối soát',
    study: 'Mở lịch học',
    workshop: 'Xem đăng ký',
  }[item.caseKind ?? ''] ??
  'Xem chi tiết'

export function InboxPage() {
  const selectedParam = new URLSearchParams(location.search).get('tin')
  const [data, setData] = useState<InboxData>()
  const [activePath, setActivePath] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [sound, setSoundPreference] = useState(soundEnabled)
  const [loadError, setLoadError] = useState('')
  const [filter, setFilter] = useState<'all' | 'open'>('all')
  const requestNumber = useRef(0)
  const controller = useRef<AbortController | undefined>(undefined)
  const detailPaneRef = useRef<HTMLElement>(null)

  async function refresh() {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    const number = ++requestNumber.current
    try {
      const next = await readInbox(selectedParam, current.signal)
      if (number === requestNumber.current && !current.signal.aborted) {
        setData(next)
        setLoadError('')
      }
    } catch {
      if (number === requestNumber.current && !current.signal.aborted)
        setLoadError('Chưa tải được tin nhắn. Bạn thử làm mới nhé.')
    }
  }

  useEffect(() => {
    void refresh()
    const update = (event: Event) => {
      if (selectedParam) {
        void refresh()
        return
      }
      setData((event as CustomEvent<InboxData>).detail)
      setLoadError('')
    }
    window.addEventListener('papa-inbox-update', update)
    return () => {
      controller.current?.abort()
      window.removeEventListener('papa-inbox-update', update)
    }
  }, [selectedParam])

  const threads = inboxThreads(data?.items ?? [])
  const messages = threads.filter(
    ({ item }) => item.caseKind !== 'demo' && !item.presentation?.hidden,
  )
  const suppressed = threads.filter(({ item }) => item.presentation?.hidden)
  const shown = messages.filter(
    ({ item }) => filter === 'all' || item.presentation?.status !== 'closed',
  )
  const system = threads.filter(({ item }) => item.caseKind === 'demo')

  const activeThread =
    shown.find(({ item }) => item.path === activePath) ??
    shown.find(({ history }) =>
      Boolean(selectedParam && history.some((h) => h.id === selectedParam)),
    ) ??
    shown[0] ??
    null

  function openInChat(subject: string, message: string) {
    const prompt = `Cùng xem lại thông báo "${subject}": ${message}`
    navigate(`/?prefill=${encodeURIComponent(prompt)}`)
  }

  return (
    <div className="inbox-page">
      <header className="inbox-header">
        <div>
          <h1>Hộp thư</h1>
          <p>Những thông báo chủ động và lịch sử xử lý của PAPA.</p>
        </div>
        <div className="papa-row-actions">
          <a className="secondary-link" href="/hoat-dong-nen">
            Mở hoạt động nền
          </a>
          <button type="button" className="secondary" onClick={() => void refresh()}>
            Làm mới
          </button>
        </div>
      </header>

      <div className="inbox-controls-row">
        <div className="inbox-filters" role="group" aria-label="Lọc tin nhắn">
          <button
            type="button"
            className="secondary"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            Tất cả ({messages.length})
          </button>
          <button
            type="button"
            className="secondary"
            aria-pressed={filter === 'open'}
            onClick={() => setFilter('open')}
          >
            Cần xem lại
          </button>
        </div>

        <details className="inbox-settings">
          <summary>Thông báo &amp; âm báo</summary>
          <div className="inbox-settings-body">
            <p>Tin mới tự hiện khi bạn đang dùng PAPA. Tin cũ không phát lại âm báo.</p>
            <button
              type="button"
              className="secondary papa-btn-sm"
              aria-pressed={sound}
              onClick={async () => {
                try {
                  await setSound(!sound)
                  setSoundPreference(!sound)
                  if (!sound) chime()
                  setStatus(!sound ? 'Đã bật âm báo cho tin mới.' : 'Đã tắt âm báo.')
                } catch {
                  setStatus(
                    'Trình duyệt chưa cho phát âm thanh. Hãy thử bật lại trong tab đang mở.',
                  )
                }
              }}
            >
              {sound ? 'Tắt âm báo' : 'Bật âm báo'}
            </button>
            <small>
              Nhận tin khi đóng tab: <a href="/tai-khoan">Cài đặt thông báo trong Tài khoản</a>
            </small>
          </div>
        </details>
      </div>

      {status && <p role="status">{status}</p>}
      {selectedParam &&
        data?.available &&
        !data.items.some((item) => item.id === selectedParam) && (
          <p role="status">Tin này không còn trong Hộp thư.</p>
        )}
      {loadError && <p role="alert">{loadError}</p>}
      {!data && !loadError && <p role="status">Đang mở hộp thư…</p>}
      {data?.available === false && (
        <p role="alert">Hộp thư tạm chưa sẵn sàng. Bạn có thể thử làm mới.</p>
      )}

      {data?.available && (
        <div className="inbox-master-detail">
          <section className="inbox-master-list" aria-label="Danh sách thông báo">
            {!shown.length ? (
              <div className="panel inbox-empty">
                <h2>
                  {filter === 'open' && messages.length > 0
                    ? 'Không có tin nào cần xem lại'
                    : 'Chưa có việc cần nhắc'}
                </h2>
                <p>
                  {filter === 'open' && messages.length > 0
                    ? 'Các thông báo hiện tại đều đã được xử lý. Chọn "Tất cả" để xem lại lịch sử.'
                    : 'Khi có điều cần bạn xem lại, PAPA sẽ lưu ở đây.'}
                </p>
                {filter === 'open' && messages.length > 0 ? (
                  <button type="button" className="secondary" onClick={() => setFilter('all')}>
                    Xem tất cả tin
                  </button>
                ) : (
                  <a className="secondary-link" href="/">
                    Về Trang chủ
                  </a>
                )}
              </div>
            ) : (
              <ul className="inbox-thread-list">
                {shown.map(({ item, history }) => {
                  const presentation = item.presentation
                  const subject = presentation?.subject ?? item.title
                  const message = presentation?.message ?? content(item.body)
                  const isActive = activeThread?.item.path === item.path
                  const simulated =
                    presentation?.source === 'simulated' || item.body.startsWith('[Mô phỏng')
                  return (
                    <li key={item.path}>
                      <button
                        type="button"
                        className="inbox-thread-item"
                        aria-current={isActive ? 'true' : undefined}
                        onClick={() => {
                          setActivePath(item.path)
                          if (window.innerWidth <= 900) {
                            window.setTimeout(() => {
                              detailPaneRef.current?.scrollIntoView({
                                behavior: 'smooth',
                                block: 'start',
                              })
                            }, 0)
                          }
                        }}
                      >
                        <div className="inbox-thread-top">
                          <strong>{subject}</strong>
                          <time dateTime={item.sentAt}>{time(item.sentAt)}</time>
                        </div>
                        <p className="inbox-thread-preview">{message}</p>
                        <div className="inbox-thread-badges">
                          {simulated && <span className="inbox-source">Dữ liệu thử</span>}
                          {presentation?.status === 'closed' && (
                            <span className="inbox-resolved">Đã xử lý</span>
                          )}
                          {history.length > 1 && (
                            <span className="papa-pill papa-pill-mono">{history.length} tin</span>
                          )}
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

            {!!suppressed.length && (
              <details className="inbox-system">
                <summary>Tin cũ đang kiểm lại / đã dừng ({suppressed.length})</summary>
                {suppressed.map(({ item, history }) => (
                  <details key={item.id}>
                    <summary>{item.presentation?.subject}</summary>
                    <p>{item.presentation?.message}</p>
                    <ul>
                      {history.map((prior) => (
                        <li key={prior.id}>
                          {time(prior.sentAt)}, {content(prior.body)}
                        </li>
                      ))}
                    </ul>
                  </details>
                ))}
              </details>
            )}

            {!!system.length && (
              <details className="inbox-system">
                <summary>Tin kiểm thử hệ thống ({system.length})</summary>
                <ul>
                  {system.map(({ item }) => (
                    <li key={item.id}>
                      <a href={item.path}>{item.title}</a> ({time(item.sentAt)})
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <section
            ref={detailPaneRef}
            className="panel inbox-detail-pane"
            aria-label="Chi tiết thông báo"
            data-empty={activeThread ? undefined : 'true'}
          >
            {activeThread ? (
              (() => {
                const { item, history } = activeThread
                const presentation = item.presentation
                const subject = presentation?.subject ?? item.title
                const message = presentation?.message ?? content(item.body)
                const simulated =
                  presentation?.source === 'simulated' || item.body.startsWith('[Mô phỏng')
                const workshopSuggestion =
                  item.caseKind === 'workshop' &&
                  history.some((prior) => prior.title.startsWith('Gợi ý sự kiện hợp gu · '))
                const targetHref = item.path.startsWith('/ca-nhan/cuoc-hen/')
                  ? item.path + '?trong-chat=1'
                  : item.path
                return (
                  <article className="inbox-detail-article">
                    <header className="inbox-detail-head">
                      <div>
                        <div className="briefing-card-meta">
                          <span className="papa-pill papa-pill-primary">PAPA</span>
                          {simulated && <span className="inbox-source">Dữ liệu thử</span>}
                          {presentation?.status === 'closed' && (
                            <span className="inbox-resolved">Đã xử lý</span>
                          )}
                        </div>
                        <h2>{subject}</h2>
                      </div>
                      <time className="papa-card-meta" dateTime={item.sentAt}>
                        {time(item.sentAt)}
                      </time>
                    </header>

                    <p className="inbox-message-text">{message}</p>

                    <div className="papa-row-actions">
                      <button type="button" onClick={() => openInChat(subject, message)}>
                        <Icon name="message" />
                        <span>Mở trong Chat</span>
                      </button>
                      <a
                        className="secondary-link"
                        data-workshop-suggestion-link={workshopSuggestion ? '' : undefined}
                        href={targetHref}
                      >
                        {action(item)}
                      </a>
                    </div>

                    {history.length > 1 && (
                      <details className="inbox-history" open>
                        <summary>Lịch sử tin đã gửi ({history.length})</summary>
                        <ol>
                          {history.map((prior) => (
                            <li key={prior.id}>
                              <time dateTime={prior.sentAt}>{time(prior.sentAt)}</time>
                              <p>{content(prior.body)}</p>
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                  </article>
                )
              })()
            ) : (
              <div className="inbox-empty">
                <Icon name="inbox" />
                <h2>Chọn một thông báo để xem chi tiết</h2>
                <p>Bạn có thể mở thẳng vào Chat hoặc đi tới hồ sơ liên quan.</p>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
