import { useEffect, useRef, useState } from 'react'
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
    shopping: 'Xem giỏ',
    finance: 'Xem dự báo',
    repayment: 'Xem đối soát',
    workshop: 'Xem đăng ký',
  }[item.caseKind ?? ''] ??
  'Xem chi tiết'

export function InboxPage() {
  const selected = new URLSearchParams(location.search).get('tin')
  const [data, setData] = useState<InboxData>()
  const [status, setStatus] = useState('')
  const [sound, setSoundPreference] = useState(soundEnabled)
  const [loadError, setLoadError] = useState('')
  const [filter, setFilter] = useState<'all' | 'open'>('all')
  const requestNumber = useRef(0)
  const controller = useRef<AbortController | undefined>(undefined)
  async function refresh() {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    const number = ++requestNumber.current
    try {
      const next = await readInbox(selected)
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
      if (selected) {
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
  }, [selected])

  const threads = inboxThreads(data?.items ?? [])
  const messages = threads.filter(
    ({ item }) => item.caseKind !== 'demo' && !item.presentation?.hidden,
  )
  const suppressed = threads.filter(({ item }) => item.presentation?.hidden)
  const shown = messages.filter(
    ({ item }) => filter === 'all' || item.presentation?.status !== 'closed',
  )
  const system = threads.filter(({ item }) => item.caseKind === 'demo')
  return (
    <main className="inbox-page">
      <header className="inbox-header">
        <div>
          <h1>Hộp thư</h1>
          <p>Những việc PAPA đang nhắc bạn.</p>
        </div>
        <div className="actions">
          <button className="secondary" onClick={() => void refresh()}>
            Làm mới
          </button>
        </div>
      </header>
      <section className="panel inbox-ops-banner" aria-label="Hoạt động nền">
        <div className="inbox-ops-copy">
          <span className="inbox-ops-icon" aria-hidden="true">
            <Icon name="activity" />
          </span>
          <div>
            <h2>Hoạt động nền</h2>
            <p>
              Xem tiến trình PAPA tự kiểm tra lịch hẹn, hàng Abby, dòng tiền và sở thích đã học.
            </p>
          </div>
        </div>
        <a className="primary-link" href="/hoat-dong-nen">
          Mở hoạt động nền →
        </a>
      </section>
      <details className="inbox-settings">
        <summary>Thông báo & âm báo</summary>
        <p>Tin mới tự hiện khi bạn đang dùng PAPA. Tin cũ không phát lại âm báo.</p>
        <button
          className="secondary"
          aria-pressed={sound}
          onClick={async () => {
            try {
              await setSound(!sound)
              setSoundPreference(!sound)
              if (!sound) chime()
              setStatus(!sound ? 'Đã bật âm báo cho tin mới.' : 'Đã tắt âm báo.')
            } catch {
              setStatus('Trình duyệt chưa cho phát âm thanh. Hãy thử bật lại trong tab đang mở.')
            }
          }}
        >
          {sound ? 'Tắt âm báo' : 'Bật âm báo'}
        </button>
        <small>
          Muốn nhận tin khi đóng tab?{' '}
          <a href="/tai-khoan">Cài đặt thông báo điện thoại trong Tài khoản →</a>
        </small>
      </details>
      <div className="inbox-filters" role="group" aria-label="Lọc tin nhắn">
        <button
          className="secondary"
          aria-pressed={filter === 'all'}
          onClick={() => setFilter('all')}
        >
          Tất cả
        </button>
        <button
          className="secondary"
          aria-pressed={filter === 'open'}
          onClick={() => setFilter('open')}
        >
          Cần xem lại
        </button>
      </div>
      {status && <p role="status">{status}</p>}
      {selected && data?.available && !data.items.some((item) => item.id === selected) && (
        <p role="status">Tin này không còn trong Hộp thư.</p>
      )}
      {loadError && <p role="alert">{loadError}</p>}
      {!data && !loadError && <p role="status">Đang mở hộp thư…</p>}
      {data?.available === false && (
        <p role="alert">Hộp thư tạm chưa sẵn sàng. Bạn có thể thử làm mới.</p>
      )}
      {data?.available && !shown.length && (
        <section className="panel inbox-empty">
          <h2>
            {filter === 'open' && messages.length > 0
              ? 'Không có tin nào cần xem lại'
              : 'Chưa có việc cần nhắc'}
          </h2>
          <p>
            {filter === 'open' && messages.length > 0
              ? 'Các thông báo hiện tại đều đã được xử lý. Chọn "Tất cả" để xem lại lịch sử.'
              : 'Khi có điều cần bạn xem lại, mình sẽ nhắn ở đây.'}
          </p>
          {filter === 'open' && messages.length > 0 ? (
            <button type="button" className="secondary" onClick={() => setFilter('all')}>
              Xem tất cả tin
            </button>
          ) : (
            <a className="secondary-link" href="/tai-chinh">
              Xem ví của bạn
            </a>
          )}
        </section>
      )}
      <ul className="inbox-conversations">
        {shown.map(({ item, history }) => {
          const presentation = item.presentation
          const message = presentation?.message ?? content(item.body)
          const simulated =
            presentation?.source === 'simulated' || item.body.startsWith('[Mô phỏng')
          const workshopSuggestion =
            item.caseKind === 'workshop' &&
            history.some((prior) => prior.title.startsWith('Gợi ý sự kiện hợp gu · '))
          return (
            <li
              key={item.path}
              className="inbox-message panel"
              aria-current={history.some((prior) => prior.id === selected) ? true : undefined}
            >
              <header>
                <strong>PAPA</strong>
                <time dateTime={item.sentAt}>{time(item.sentAt)}</time>
                {simulated && <span className="inbox-source">Dữ liệu thử</span>}
                {presentation?.status === 'closed' && (
                  <span className="inbox-resolved">Đã xử lý</span>
                )}
              </header>
              <span className="inbox-subject">{presentation?.subject ?? item.title}</span>
              <p className="inbox-message-text">{message}</p>
              <footer>
                <a
                  className="primary-link"
                  data-workshop-suggestion-link={workshopSuggestion ? '' : undefined}
                  href={
                    item.path.startsWith('/ca-nhan/cuoc-hen/')
                      ? item.path + '?trong-chat=1'
                      : item.path
                  }
                >
                  {action(item)} →
                </a>
                {presentation && <small>Theo hồ sơ hiện tại</small>}
              </footer>
              {(history.length > 1 || (presentation && content(item.body) !== message)) && (
                <details className="inbox-history">
                  <summary>Tin đã gửi · {history.length}</summary>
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
            </li>
          )
        })}
      </ul>
      {!!suppressed.length && (
        <details className="inbox-system">
          <summary>Tin cũ đang kiểm lại / đã dừng · {suppressed.length}</summary>
          <p>
            Những khoản này chưa đủ căn cứ cần hoàn. Mình giữ lịch sử để bạn kiểm, không tiếp tục
            nhắc.
          </p>
          {suppressed.map(({ item, history }) => (
            <details key={item.id}>
              <summary>{item.presentation?.subject}</summary>
              <p>{item.presentation?.message}</p>
              <ul>
                {history.map((prior) => (
                  <li key={prior.id}>
                    {time(prior.sentAt)} · {content(prior.body)}
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </details>
      )}
      {!!system.length && (
        <details className="inbox-system">
          <summary>Tin kiểm thử hệ thống · {system.length}</summary>
          <ul>
            {system.map(({ item }) => (
              <li key={item.id}>
                <a href={item.path}>{item.title}</a> · {time(item.sentAt)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </main>
  )
}
