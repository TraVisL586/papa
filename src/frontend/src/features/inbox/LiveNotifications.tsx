import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppLink } from '../../app/router'
import { Icon } from '../../shared/ui/Icon'
import { readInbox } from './inbox-request'
import type { Notice } from './InboxPage'
import { chime, freshNotices, setSound, soundEnabled } from './notice-delivery'
import './inbox.css'

export function LiveNotifications({
  path,
  hideTrigger = false,
}: {
  path: string
  hideTrigger?: boolean
}) {
  const seen = useRef<Set<string> | undefined>(undefined)
  const [notice, setNotice] = useState<Notice>()
  const [count, setCount] = useState(0)
  const [pulse, setPulse] = useState(0)

  useEffect(() => {
    if (path === '/hop-thu') setNotice(undefined)
  }, [path])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(undefined), 8000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    let disposed = false
    let loading = false
    let lastSignature = ''
    let lastFetchedAt = 0

    async function refresh(force = false) {
      if (loading || document.visibilityState !== 'visible') return
      if (!force && Date.now() - lastFetchedAt < 2500) return
      loading = true
      try {
        const data = await readInbox()
        if (disposed || !data.available) return
        lastFetchedAt = Date.now()
        const items: Notice[] = data.items
        const fresh = freshNotices(items, seen.current)
        seen.current = new Set([...(seen.current ?? []), ...items.map((item) => item.id)])
        const sig = items
          .map(
            (item) =>
              `${item.id}:${item.presentation?.status ?? ''}:${item.presentation?.message ?? ''}`,
          )
          .join('|')
        if (sig !== lastSignature) {
          lastSignature = sig
          window.dispatchEvent(new CustomEvent('papa-inbox-update', { detail: data }))
        }
        setNotice((previous) => {
          if (!previous) return undefined
          const next = items.find(
            (item) => item.id === previous.id && item.presentation?.status !== 'closed',
          )
          if (!next) return undefined
          if (
            next.presentation?.status === previous.presentation?.status &&
            next.presentation?.message === previous.presentation?.message
          ) {
            return previous
          }
          return next
        })
        if (fresh.length) {
          const currentPath = window.location.pathname
          const activeCaseMatch = /^\/ca-nhan\/cuoc-hen\/([a-f0-9-]{36})$/i.exec(currentPath)?.[1]
          const suppressToast =
            currentPath === '/hop-thu' ||
            ((currentPath === '/' || Boolean(activeCaseMatch)) &&
              (fresh[0].title === 'PAPA hỏi qua chat' ||
                (activeCaseMatch ? fresh[0].path.includes(activeCaseMatch) : false)))
          if (!suppressToast) setNotice(fresh[0])
          setCount((value) => value + fresh.length)
          setPulse((value) => value + 1)
          const play = () => {
            try {
              const key = 'papa-sounded:' + fresh[0].id
              if (!localStorage.getItem(key) && chime()) localStorage.setItem(key, '1')
            } catch {
              // Storage or audio unavailable.
            }
          }
          if (navigator.locks) void navigator.locks.request('papa-notice-sound', play)
          else play()
        }
      } catch {
        // Inbox retries on next SSE event or window focus.
      } finally {
        loading = false
      }
    }

    const activateAudio = () => {
      if (soundEnabled()) void setSound(true).catch(() => {})
    }
    const passive = () => void refresh(false)
    const forced = () => void refresh(true)

    void refresh(true)
    document.addEventListener('visibilitychange', passive)
    window.addEventListener('focus', passive)
    window.addEventListener('papa-inbox-refresh', forced)
    window.addEventListener('papa:attention-refresh', forced)
    window.addEventListener('pointerdown', activateAudio, { once: true })
    navigator.serviceWorker?.addEventListener('message', forced)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', passive)
      window.removeEventListener('focus', passive)
      window.removeEventListener('papa-inbox-refresh', forced)
      window.removeEventListener('papa:attention-refresh', forced)
      window.removeEventListener('pointerdown', activateAudio)
      navigator.serviceWorker?.removeEventListener('message', forced)
    }
  }, [])

  return (
    <>
      {!hideTrigger && (
        <AppLink
          className="nav-icon-link nav-inbox-link"
          to="/hop-thu"
          aria-label={count > 0 ? `Thông báo (${count} mới)` : 'Thông báo'}
          title={count > 0 ? `Thông báo (${count} mới)` : 'Thông báo'}
          data-has-unread={count > 0 ? 'true' : undefined}
          aria-current={path === '/hop-thu' ? 'page' : undefined}
          onClick={() => setCount(0)}
        >
          <span key={pulse} className={pulse > 0 ? 'nav-inbox-icon is-ringing' : 'nav-inbox-icon'}>
            <Icon name="bell" />
          </span>
          {count > 0 && (
            <span key={`badge-${count}`} className="notice-count" aria-label={count + ' tin mới'}>
              {count > 9 ? '9+' : count}
            </span>
          )}
        </AppLink>
      )}
      {notice &&
        path !== '/hop-thu' &&
        createPortal(
          <aside className="live-notice" role="status" aria-live="polite">
            <div>
              <strong>PAPA</strong>
              <p>{notice.presentation?.message ?? notice.body.replace(/^\[[^\]]+\]\s*/, '')}</p>
              <AppLink
                to={
                  notice.path.startsWith('/ca-nhan/cuoc-hen/') &&
                  !notice.path.includes('trong-chat=')
                    ? `${notice.path}${notice.path.includes('?') ? '&' : '?'}trong-chat=1`
                    : notice.path
                }
                onClick={() => {
                  setNotice(undefined)
                  setCount(0)
                }}
              >
                Xem chi tiết →
              </AppLink>
            </div>
            <button
              className="secondary"
              aria-label="Đóng thông báo"
              onClick={() => setNotice(undefined)}
            >
              ×
            </button>
          </aside>,
          document.body,
        )}
    </>
  )
}
