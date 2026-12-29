import { useEffect, useState } from 'react'
import { post } from '../../shared/http'

type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
export function MobilePushSetup({ publicKey }: { publicKey?: string | null }) {
  const [message, setMessage] = useState('Đang kiểm tra khả năng nhận trên thiết bị này…')
  const [busy, setBusy] = useState(false)
  const [installed, setInstalled] = useState(() => matchMedia('(display-mode: standalone)').matches)
  const [install, setInstall] = useState<InstallPrompt>()
  const supported =
    typeof Notification !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window
  useEffect(() => {
    const capture = (event: Event) => {
      event.preventDefault()
      setInstall(event as InstallPrompt)
    }
    const done = () => {
      setInstalled(true)
      setInstall(undefined)
    }
    window.addEventListener('beforeinstallprompt', capture)
    window.addEventListener('appinstalled', done)
    let active = true
    async function check() {
      if (!isSecureContext) {
        setMessage(
          'Cần mở địa chỉ HTTPS của PAPA trên điện thoại. Địa chỉ IP mạng nội bộ dùng HTTP không nhận được push.',
        )
        return
      }
      if (!supported) {
        setMessage('Trình duyệt này chưa hỗ trợ nhận push. Trên Android hãy mở bằng Chrome.')
        return
      }
      if (publicKey === undefined) return
      if (!publicKey) {
        setMessage('Máy chủ chưa cấu hình Web Push. Chưa thể nhận khi đóng app.')
        return
      }
      if (Notification.permission === 'denied') {
        setMessage(
          'Thông báo đang bị chặn. Mở Chrome → Cài đặt trang web → Thông báo và cho phép PAPA.',
        )
        return
      }
      try {
        const registration = await navigator.serviceWorker.register('/sw.js')
        const subscription = await registration.pushManager.getSubscription()
        if (!subscription || Notification.permission !== 'granted') {
          if (active) setMessage('Chưa bật trên thiết bị này. Bấm bên dưới rồi chọn Cho phép.')
          return
        }
        const response = await fetch('/api/inbox/subscriptions', post(subscription.toJSON()))
        if (!response.ok) throw new Error()
        const status = await (await fetch('/api/inbox/push-status')).json()
        if (active)
          setMessage(
            status.registered
              ? 'Thiết bị đã đăng ký với máy chủ cho ví đang dùng. Có thể nhận khi đóng giao diện, nếu Chrome và Android cho phép.'
              : 'Thiết bị chưa được máy chủ ghi nhận. Hãy bật lại.',
          )
      } catch {
        if (active) setMessage('Chưa kiểm tra được đăng ký thiết bị. Hãy thử bật lại khi có mạng.')
      }
    }
    void check()
    return () => {
      active = false
      window.removeEventListener('beforeinstallprompt', capture)
      window.removeEventListener('appinstalled', done)
    }
  }, [publicKey, supported])
  async function enable() {
    if (!supported || !publicKey || !isSecureContext) return
    setBusy(true)
    try {
      if ((await Notification.requestPermission()) !== 'granted') {
        setMessage('Chưa được cấp quyền. Tin vẫn được giữ trong Hộp thư.')
        return
      }
      await navigator.serviceWorker.register('/sw.js')
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('worker_timeout')), 15000),
        ),
      ])
      const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
        c.charCodeAt(0),
      )
      let subscription = await registration.pushManager.getSubscription()
      const oldKey = subscription?.options.applicationServerKey
      if (
        subscription &&
        oldKey &&
        new Uint8Array(oldKey).some((value, index) => value !== key[index])
      ) {
        await subscription.unsubscribe()
        subscription = null
      }
      subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      })
      if (!(await fetch('/api/inbox/subscriptions', post(subscription.toJSON()))).ok)
        throw new Error('save_failed')
      const response = await fetch('/api/inbox/push-status')
      if (!response.ok || !(await response.json()).registered) throw new Error('not_registered')
      setMessage(
        'Đã đăng ký thiết bị với ví này. Bạn có thể khóa màn hình hoặc đóng giao diện để thử tin mới.',
      )
    } catch {
      setMessage(
        'Chưa bật được push. Kiểm tra kết nối, quyền thông báo của Chrome và cấu hình máy chủ rồi thử lại.',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel mobile-push-setup" aria-label="Thông báo trên điện thoại">
      <h2>Nhận trên điện thoại</h2>
      <p role="status">{message}</p>
      <div className="actions">
        <button
          disabled={busy || !supported || !publicKey || !isSecureContext}
          onClick={() => void enable()}
        >
          {busy ? 'Đang đăng ký…' : 'Bật thông báo điện thoại'}
        </button>
        {!installed && install && (
          <button
            className="secondary"
            onClick={async () => {
              await install.prompt()
              await install.userChoice
              setInstall(undefined)
            }}
          >
            Cài PAPA
          </button>
        )}
      </div>
      {!installed && (
        <small>
          Android: mở bằng Chrome. Có thể chọn ⋮ → Thêm vào màn hình chính / Cài ứng dụng.
        </small>
      )}
      <small>
        Máy chủ phải tiếp tục chạy. Điện thoại cần mạng; âm thanh tùy quyền thông báo và chế độ im
        lặng.
      </small>
    </section>
  )
}
