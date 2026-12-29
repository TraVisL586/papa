import { useEffect, useId, useRef, useState } from 'react'
import { connectGoogleCalendar, post } from '../../shared/http'
import { Icon } from '../../shared/ui/Icon'
import { Mascot } from '../../shared/ui/Mascot'
import { usePageRestore } from '../../shared/usePageRestore'
import { useCalendarCapabilities } from './calendar-capabilities'

export const openOnboardingEvent = 'papa-open-onboarding'
const onboardingKeyPrefix = 'papa-onboarding-done:'

export function onboardingStorageKey(accountId: string) {
  return onboardingKeyPrefix + accountId
}

export function isOnboardingDone(accountId?: string | null): boolean {
  if (!accountId) return true
  try {
    return localStorage.getItem(onboardingStorageKey(accountId)) === '1'
  } catch {
    return false
  }
}

export function markOnboardingDone(accountId?: string | null) {
  if (!accountId) return
  try {
    localStorage.setItem(onboardingStorageKey(accountId), '1')
  } catch {
    /* Dismissing still closes the modal for the current page view. */
  }
  window.dispatchEvent(new Event('papa-onboarding-closed'))
}

export function requestOpenOnboarding() {
  window.dispatchEvent(new Event(openOnboardingEvent))
}

export function shouldAutoOpenOnboarding(
  accountId: string | null | undefined,
  path: string,
  search: string,
): boolean {
  if (!accountId) return false
  const query = new URLSearchParams(search)
  if (query.get('onboarding') === '1') return true
  if (isOnboardingDone(accountId)) return false
  if (path !== '/' && path !== '/ca-nhan') return false
  if (
    query.has('nhac-thu') ||
    query.has('thu') ||
    query.has('tuy-chon') ||
    query.has('tao-lich') ||
    query.has('sua-lich') ||
    query.has('calendar') ||
    query.has('auth_error')
  ) {
    return false
  }
  return true
}

type PushState =
  'checking' | 'unsupported' | 'unconfigured' | 'ready' | 'retry' | 'granted' | 'denied'
const calendarSetupErrors = new Map([
  ['denied', 'Bạn chưa cấp quyền đọc Google Calendar. Lịch PAPA vẫn dùng được.'],
  ['write-denied', 'Chưa có quyền chỉnh sửa. Bạn có thể tiếp tục dùng quyền đọc Google Calendar.'],
  ['invalid', 'Yêu cầu cấp quyền đã hết hạn hoặc đã được thay thế. Hãy thử lại từ cửa sổ này.'],
  ['failed', 'Google chưa hoàn tất cấp quyền lịch. Bạn có thể thử lại hoặc dùng Lịch PAPA.'],
])

function OnboardingPermissionsBody({
  accountId,
  onDone,
}: {
  accountId?: string | null
  onDone: () => void
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const capabilities = useCalendarCapabilities(true)

  const [calendarBusy, setCalendarBusy] = useState(false)
  const [calendarError, setCalendarError] = useState(
    () => calendarSetupErrors.get(new URLSearchParams(location.search).get('calendar') ?? '') ?? '',
  )
  usePageRestore(() => {
    setCalendarBusy(false)
  })

  const [pushState, setPushState] = useState<PushState>('checking')
  const [pushKey, setPushKey] = useState<string | null>(null)
  const [pushBusy, setPushBusy] = useState(false)
  const [pushStatus, setPushStatus] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])

  useEffect(() => {
    const url = new URL(window.location.href)
    if (url.searchParams.has('onboarding')) {
      url.searchParams.delete('onboarding')
      url.searchParams.delete('calendar')
      window.history.replaceState(window.history.state, '', url)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller

    const canPush =
      window.isSecureContext &&
      'Notification' in window &&
      'serviceWorker' in navigator &&
      'PushManager' in window
    if (!canPush) {
      setPushState('unsupported')
    } else if (Notification.permission === 'denied') {
      setPushState('denied')
    } else {
      fetch('/api/inbox', { signal })
        .then(async (response) => {
          if (!response.ok) throw new Error()
          const data: { available?: boolean; publicKey?: string } = await response.json()
          if (signal.aborted) return
          if (!data.publicKey) {
            setPushState('unconfigured')
            return
          }
          setPushKey(data.publicKey)
          if (Notification.permission === 'granted') {
            try {
              const registration = await navigator.serviceWorker.getRegistration()
              const sub = await registration?.pushManager?.getSubscription()
              const status = sub ? await fetch('/api/inbox/push-status', { signal }) : null
              const registered = status?.ok && (await status.json()).registered === true
              if (!signal.aborted) setPushState(registered ? 'granted' : 'ready')
            } catch {
              if (!signal.aborted) setPushState('ready')
            }
          } else {
            setPushState('ready')
          }
        })
        .catch(() => {
          if (!signal.aborted) setPushState('unconfigured')
        })
    }

    return () => controller.abort()
  }, [])

  function finish(completed = false) {
    markOnboardingDone(accountId)
    if (completed) window.dispatchEvent(new Event('papa-demo-permissions-completed'))
    onDone()
  }

  async function handleConnectGoogle() {
    setCalendarBusy(true)
    setCalendarError('')
    try {
      const target = new URL(location.pathname === '/ca-nhan' ? '/ca-nhan' : '/', location.origin)
      target.searchParams.set('onboarding', '1')
      await connectGoogleCalendar(googleState === 'read', target.pathname + target.search)
    } catch {
      setCalendarError(
        'Mình chưa mở được trang cấp quyền Google Calendar. Bạn có thể thử lại hoặc dùng Lịch PAPA.',
      )
      setCalendarBusy(false)
    }
  }

  async function handleEnablePush() {
    if (
      !pushKey ||
      !('serviceWorker' in navigator) ||
      !('Notification' in window) ||
      !('PushManager' in window)
    ) {
      setPushState('unconfigured')
      setPushStatus('Thông báo đẩy chưa khả dụng trên trình duyệt này.')
      return
    }
    setPushState('ready')
    setPushBusy(true)
    setPushStatus('')
    try {
      const permission = await Notification.requestPermission()
      if (permission === 'denied') {
        setPushState('denied')
        setPushStatus(
          'Trình duyệt đang chặn thông báo. Nhắc hẹn vẫn hiển thị trong Home và Hộp thư.',
        )
        return
      }
      if (permission !== 'granted') {
        setPushState('retry')
        setPushStatus('Bạn chưa cấp quyền thông báo. Bạn vẫn nhận nhắc hẹn trong Hộp thư.')
        return
      }
      const registration = await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
      const base64 = pushKey.replace(/-/g, '+').replace(/_/g, '/')
      const key = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        }))
      const response = await fetch('/api/inbox/subscriptions', post(subscription.toJSON()))
      if (!response.ok) throw new Error()
      setPushState('granted')
      setPushStatus('Đã bật thông báo đẩy trên trình duyệt này.')
    } catch {
      setPushState('retry')
      setPushStatus(
        'Mình chưa bật được thông báo đẩy. Bạn có thể thử lại hoặc bấm Hoàn tất để tiếp tục.',
      )
    } finally {
      setPushBusy(false)
    }
  }

  const googleState = capabilities?.google
  const canConnectGoogle = googleState === 'connect' || googleState === 'read'
  const demoPermissionStep =
    capabilities === undefined
      ? undefined
      : googleState === 'connect'
        ? 'calendar'
        : pushState === 'checking'
          ? undefined
          : pushState === 'ready'
            ? 'push'
            : 'finish'

  return (
    <dialog
      ref={dialogRef}
      className="onboarding-dialog"
      data-demo-permission-step={demoPermissionStep}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        finish(false)
      }}
    >
      <header className="onboarding-header">
        <div className="onboarding-title-group">
          <span className="call-avatar" aria-hidden="true">
            <Mascot variant="avatar" />
          </span>
          <div>
            <h2 id={titleId}>Thiết lập quyền &amp; kết nối</h2>
            <p className="onboarding-subtitle">
              Chọn các quyền bạn muốn bật để PAPA chủ động quản lý lịch hẹn và gửi thông báo kịp
              thời. Mọi bước đều tùy chọn.
            </p>
          </div>
        </div>
        <button type="button" className="secondary onboarding-close" onClick={() => finish(false)}>
          Đóng
        </button>
      </header>

      <div className="onboarding-steps">
        <section className="onboarding-step" aria-labelledby="onboarding-calendar-title">
          <div className="onboarding-step-head">
            <span className="onboarding-step-icon" aria-hidden="true">
              <Icon name="calendar" />
            </span>
            <div>
              <h3 id="onboarding-calendar-title">1. Lịch hẹn</h3>
              <p>
                {googleState === 'read'
                  ? 'PAPA đã đọc được lịch để nhắc hẹn. Chỉ cần thêm quyền nếu bạn muốn tạo hoặc chỉnh sửa lịch Google từ PAPA.'
                  : 'Lưu, sửa và hủy cuộc hẹn ngay trên Lịch PAPA mặc định, hoặc đồng bộ với Google Calendar.'}
              </p>
            </div>
            <span
              className={
                googleState === 'write'
                  ? 'onboarding-badge onboarding-badge-ok'
                  : 'onboarding-badge'
              }
            >
              {googleState === 'write'
                ? 'Đã kết nối · có thể chỉnh sửa'
                : googleState === 'read'
                  ? 'Đã kết nối · chỉ đọc'
                  : 'Lịch PAPA'}
            </span>
          </div>
          {calendarError && <p role="alert">{calendarError}</p>}
          {canConnectGoogle && (
            <div className="calendar-actions">
              <button
                type="button"
                className="secondary"
                data-demo-permission-action="calendar"
                disabled={calendarBusy}
                onClick={() => void handleConnectGoogle()}
              >
                {calendarBusy
                  ? 'Đang mở Google…'
                  : googleState === 'read'
                    ? 'Cấp quyền chỉnh sửa Google Calendar (tùy chọn)'
                    : 'Kết nối Google Calendar'}
              </button>
            </div>
          )}
        </section>

        <section className="onboarding-step" aria-labelledby="onboarding-push-title">
          <div className="onboarding-step-head">
            <span className="onboarding-step-icon" aria-hidden="true">
              <Icon name="inbox" />
            </span>
            <div>
              <h3 id="onboarding-push-title">2. Thông báo đẩy</h3>
              <p>Nhận nhắc cuộc hẹn và cập nhật chủ động ngay cả khi bạn đang đóng tab PAPA.</p>
            </div>
            <span
              className={
                pushState === 'granted'
                  ? 'onboarding-badge onboarding-badge-ok'
                  : 'onboarding-badge'
              }
            >
              {pushState === 'granted'
                ? 'Đã bật'
                : pushState === 'denied'
                  ? 'Đang chặn'
                  : 'Tùy chọn'}
            </span>
          </div>
          {(pushState === 'ready' || pushState === 'retry') && (
            <div className="calendar-actions">
              <button
                type="button"
                className="secondary"
                data-demo-permission-action="push"
                disabled={pushBusy}
                onClick={() => void handleEnablePush()}
              >
                {pushBusy ? 'Đang bật…' : 'Bật thông báo đẩy'}
              </button>
            </div>
          )}
          {pushState === 'denied' && (
            <p className="onboarding-note">
              Trình duyệt đang chặn thông báo. Bạn có thể cấp lại quyền trong cài đặt trình duyệt.
            </p>
          )}
          {(pushState === 'unsupported' || pushState === 'unconfigured') && (
            <p className="onboarding-note">
              Web Push chưa khả dụng ở môi trường này. Nhắc hẹn vẫn hiển thị trong Home và Hộp thư.
            </p>
          )}
          {pushStatus && (
            <p role="status" className="onboarding-note">
              {pushStatus}
            </p>
          )}
        </section>
      </div>

      <footer className="onboarding-footer">
        <button type="button" className="secondary" onClick={() => finish(false)}>
          Để sau
        </button>
        <button type="button" data-demo-permission-action="finish" onClick={() => finish(true)}>
          Hoàn tất
        </button>
      </footer>
    </dialog>
  )
}

export function OnboardingPermissions({
  open,
  accountId,
  onClose,
}: {
  open: boolean
  accountId?: string | null
  onClose: () => void
}) {
  if (!open) return null
  return <OnboardingPermissionsBody accountId={accountId} onDone={onClose} />
}
