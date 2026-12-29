import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../shared/ui/Icon'
import { ModeLabel, type ChatMode } from './ChatModes'
import './conversation-history.css'

export type ConversationSummary = { id: string; title: string; mode?: ChatMode }

const wideLayout = window.matchMedia('(min-width: 56rem)')
const preferenceKey = 'papa:chat-history-open'

function wasOpen() {
  try {
    return sessionStorage.getItem(preferenceKey) === '1'
  } catch {
    return false
  }
}

export function ConversationHistory({
  conversations,
  selectedId,
  status,
  hrefFor,
  onNew,
}: {
  conversations: ConversationSummary[]
  selectedId: string
  status: 'loading' | 'error' | 'replying' | 'ready'
  hrefFor: (id: string) => string
  onNew: () => void
}) {
  const [wide, setWide] = useState(wideLayout.matches)
  const [desktopOpen, setDesktopOpen] = useState(wasOpen)
  const [mobileOpen, setMobileOpen] = useState(false)
  const sidebar = useRef<HTMLElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const open = wide ? desktopOpen : mobileOpen

  useEffect(() => {
    function resize() {
      if (wideLayout.matches && dialog.current?.open) dialog.current.close()
      if (!wideLayout.matches && sidebar.current?.contains(document.activeElement)) {
        trigger.current?.focus({ preventScroll: true })
      }
      setWide(wideLayout.matches)
      setMobileOpen(false)
    }
    wideLayout.addEventListener('change', resize)
    return () => wideLayout.removeEventListener('change', resize)
  }, [])

  useEffect(() => {
    const panel = dialog.current
    if (mobileOpen && panel && !panel.open) panel.showModal()
  }, [mobileOpen])

  function toggleDesktop(next: boolean) {
    setDesktopOpen(next)
    try {
      sessionStorage.setItem(preferenceKey, next ? '1' : '0')
    } catch {
      /* The panel still works in this page. */
    }
    if (!next) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }

  function togglePanel() {
    if (wide) toggleDesktop(!open)
    else {
      trigger.current?.focus({ preventScroll: true })
      setMobileOpen(true)
    }
  }

  const panel = (
    <>
      <header className="chat-history-heading">
        <h2 id="chat-history-title">Lịch sử chat</h2>
        {wide ? (
          <button
            type="button"
            className="secondary chat-history-toggle"
            aria-label="Thu gọn lịch sử"
            title="Thu gọn lịch sử"
            onClick={() => toggleDesktop(false)}
          >
            <Icon name="sidebar" />
          </button>
        ) : (
          <button
            type="button"
            className="secondary chat-history-close"
            aria-label="Đóng lịch sử chat"
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
        )}
      </header>
      <button
        type="button"
        className="secondary chat-history-new"
        disabled={status !== 'ready'}
        onClick={onNew}
      >
        <Icon name="plus" />
        <span>Chat mới</span>
      </button>
      {status !== 'ready' && (
        <p className="chat-history-status" role="status">
          {status === 'loading'
            ? 'Đang tải lịch sử…'
            : status === 'error'
              ? 'Chưa tải được lịch sử. Bạn có thể thử lại trong khung chat.'
              : 'Đợi PAPA trả lời xong để chuyển chat.'}
        </p>
      )}
      <ul className="chat-history-list">
        {conversations.map(({ id, title, mode }) => {
          const label = (
            <>
              {title}
              {mode && <ModeLabel mode={mode} />}
            </>
          )
          if (id === selectedId) {
            const activeItem = wide ? (
              <span className="chat-history-item" aria-current="true">
                {label}
              </span>
            ) : (
              <button
                className="chat-history-item"
                type="button"
                aria-current="true"
                onClick={() => dialog.current?.close()}
              >
                {label}
              </button>
            )
            return <li key={id}>{activeItem}</li>
          }
          return (
            <li key={id}>
              {status === 'ready' ? (
                <a className="chat-history-item" href={hrefFor(id)}>
                  {label}
                </a>
              ) : (
                <button className="chat-history-item" type="button" disabled>
                  {label}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )

  return (
    <>
      <div className="chat-history-toolbar" data-desktop-open={desktopOpen ? 'true' : 'false'}>
        <button
          ref={trigger}
          type="button"
          className="secondary chat-history-toggle"
          aria-expanded={open}
          aria-controls={open ? 'chat-history-panel' : undefined}
          aria-haspopup={wide ? undefined : 'dialog'}
          title="Lịch sử chat"
          onClick={togglePanel}
        >
          <Icon name="sidebar" />
          <span className="sr-only">Lịch sử chat</span>
        </button>
        <button
          type="button"
          className="secondary chat-history-quick-new"
          disabled={status !== 'ready'}
          title="Tạo hội thoại mới"
          onClick={onNew}
        >
          <Icon name="plus" />
          <span>Hội thoại mới</span>
        </button>
      </div>
      {wide ? (
        desktopOpen && (
          <aside
            ref={sidebar}
            id="chat-history-panel"
            className="chat-history-panel"
            aria-labelledby="chat-history-title"
          >
            {panel}
          </aside>
        )
      ) : (
        <dialog
          ref={dialog}
          id="chat-history-panel"
          className="chat-history-panel chat-history-dialog"
          aria-labelledby="chat-history-title"
          onClose={() => {
            setMobileOpen(false)
            trigger.current?.focus({ preventScroll: true })
          }}
        >
          {panel}
        </dialog>
      )}
    </>
  )
}
