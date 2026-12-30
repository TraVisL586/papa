import { useEffect, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'
import { usePageRestore } from '../../shared/usePageRestore'
import { notifyCalendarDisconnected } from '../appointments/calendar-capabilities'
import { onboardingStorageKey } from '../appointments/OnboardingPermissions'
import { MobilePushSetup } from '../inbox/MobilePushSetup'
import {
  closeAccountNotifications,
  notifyAccountChanged,
  setAccountPassword,
  signOut,
  startGoogleAuth,
  type AccountState,
} from './account'

const receiptKey = 'papa-deletion-receipt'
const reauthPath = '/dang-nhap?returnTo=%2Ftai-khoan'
const dateTime = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' })
type Device = { id: string; current: boolean; lastSeenAt: string | null; expiresAt: string }
type Settings = {
  sessions: Device[]
  calendarConnected: boolean
  calendarRevocation: 'pending' | 'complete' | 'needs-attention' | null
}
const revocationText = {
  pending: 'PAPA đang chờ Google xác nhận thu hồi quyền Calendar.',
  complete: 'Quyền Calendar đã được thu hồi tại Google.',
  'needs-attention':
    'PAPA chưa xác nhận được việc thu hồi. Bạn có thể gỡ PAPA trong Tài khoản Google.',
  'not-required': 'Tài khoản không có quyền Calendar cần thu hồi.',
}

function accountError(code: string) {
  if (code === 'reauth-required') return 'Hãy đăng nhập lại rồi thử thao tác này.'
  if (code === 'invalid-password') return 'Chọn mật khẩu dài ít nhất 15 ký tự và khó đoán hơn.'
  if (code === 'password-required')
    return 'Hãy đặt mật khẩu để còn cách đăng nhập trước khi gỡ Google.'
  if (code === 'policy-version-changed')
    return 'Điều khoản hoặc Chính sách đã cập nhật. Hãy tải lại trang để xem phiên bản mới.'
  return 'PAPA chưa thực hiện được thao tác này. Bạn có thể thử lại.'
}

async function requestAuth(path: string, body: object) {
  const response = await fetch('/api/auth/' + path, post(body))
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(data.code ?? 'request-failed')
  }
  return response
}

export function AccountPolicy({
  version,
  onComplete,
}: {
  version: string
  onComplete: () => void
}) {
  const [terms, setTerms] = useState(false)
  const [privacy, setPrivacy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function accept(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await requestAuth('policy', { version, terms, privacy })
      notifyAccountChanged()
      onComplete()
    } catch (cause) {
      setError(accountError((cause as Error).message))
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="narrow auth-page">
      <section className="panel">
        <h1>Hoàn tất tài khoản</h1>
        <form className="auth-form" onSubmit={accept}>
          <label className="check-label">
            <input
              type="checkbox"
              checked={terms}
              onChange={(event) => setTerms(event.target.checked)}
              required
            />
            <span>
              Tôi chấp nhận{' '}
              <a href="/terms.html" target="_blank" rel="noopener">
                Điều khoản sử dụng
              </a>
              .
            </span>
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={privacy}
              onChange={(event) => setPrivacy(event.target.checked)}
              required
            />
            <span>
              Tôi đã đọc{' '}
              <a href="/privacy.html" target="_blank" rel="noopener">
                Chính sách quyền riêng tư
              </a>
              .
            </span>
          </label>
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={busy || !terms || !privacy}>
            {busy ? 'Đang lưu…' : 'Tiếp tục'}
          </button>
        </form>
        <div className="actions">
          <a className="secondary-link" href="/tai-khoan">
            Quản lý dữ liệu
          </a>
          <button
            type="button"
            className="secondary"
            onClick={() => void signOut().catch(() => setError(accountError('')))}
          >
            Đăng xuất
          </button>
        </div>
      </section>
    </main>
  )
}

export function AccountSettings({
  session,
  refresh,
}: {
  session: AccountState
  refresh: () => void
}) {
  const [settings, setSettings] = useState<Settings>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [password, setPassword] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [reload, setReload] = useState(0)
  const [pushPublicKey, setPushPublicKey] = useState<string | null | undefined>(undefined)
  const policyComplete = session.policyComplete !== false
  const authError = new URLSearchParams(location.search).get('auth_error')
  usePageRestore(() => setBusy(false))

  useEffect(() => {
    if (!policyComplete) return
    const controller = new AbortController()
    fetch('/api/auth/settings', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const value = await response.json()
        if (!controller.signal.aborted) setSettings(value)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Chưa đọc được cài đặt tài khoản.')
      })
    return () => controller.abort()
  }, [policyComplete, reload, session.account?.id])

  useEffect(() => {
    if (!policyComplete) return
    const controller = new AbortController()
    fetch('/api/inbox', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) {
          if (!controller.signal.aborted) setPushPublicKey(null)
          return
        }
        const value = await response.json()
        if (!controller.signal.aborted)
          setPushPublicKey(typeof value?.publicKey === 'string' ? value.publicKey : null)
      })
      .catch(() => {
        if (!controller.signal.aborted) setPushPublicKey(null)
      })
    return () => controller.abort()
  }, [policyComplete, session.account?.id])

  useEffect(() => {
    if (settings?.calendarRevocation !== 'pending') return
    const onWake = () => setReload((value) => value + 1)
    window.addEventListener('papa:attention-refresh', onWake)
    window.addEventListener('focus', onWake)
    return () => {
      window.removeEventListener('papa:attention-refresh', onWake)
      window.removeEventListener('focus', onWake)
    }
  }, [settings?.calendarRevocation])

  async function act(action: () => Promise<void>, done?: string) {
    if (busy) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await action()
      if (done) setMessage(done)
      notifyAccountChanged()
      refresh()
      setReload((value) => value + 1)
    } catch (cause) {
      const code = (cause as Error).message
      if (code === 'reauth-required') refresh()
      setError(accountError(code))
    } finally {
      setBusy(false)
    }
  }

  async function removeAccount() {
    const response = await requestAuth('data/delete', { confirm: true })
    const { receipt } = await response.json()
    if (session.account) {
      try {
        localStorage.removeItem(onboardingStorageKey(session.account.id))
      } catch {
        /* Storage can be disabled. */
      }
    }
    await closeAccountNotifications()
    notifyAccountChanged()
    try {
      sessionStorage.setItem(receiptKey, receipt)
    } catch {
      /* Show the local status on the next page when storage is available. */
    }
    // The fragment stays in the browser if session storage is unavailable.
    location.replace('/tai-khoan/da-xoa#' + encodeURIComponent(receipt))
  }

  async function downloadAccount() {
    const response = await fetch('/api/auth/data/export', { cache: 'no-store' })
    if (!response.ok)
      throw new Error((await response.json().catch(() => ({}))).code ?? 'export-failed')
    const url = URL.createObjectURL(await response.blob())
    const link = document.createElement('a')
    link.href = url
    link.download = 'papa-data.json'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="page-main narrow calendar-page">
      <a className="case-back" href="/">
        ← Về Trợ lý
      </a>
      <h1>Tài khoản</h1>
      {session.account && <p>{session.account.username}</p>}
      {authError && (
        <p role="alert">
          Chưa liên kết được Google. Hãy kiểm tra tài khoản bạn đã chọn và thử lại.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!session.recentAuthentication && (
        <p>
          <a href={reauthPath}>Đăng nhập lại</a> trước khi đổi thông tin bảo mật, tải hoặc xóa dữ
          liệu.
        </p>
      )}
      {!policyComplete && (
        <p>
          <a href="/">Về bước hoàn tất tài khoản</a>
        </p>
      )}
      {policyComplete && (
        <>
          <section className="panel" aria-labelledby="account-security">
            <h2 id="account-security">Đăng nhập và bảo mật</h2>
            <form
              className="auth-form"
              onSubmit={(event) => {
                event.preventDefault()
                void act(async () => {
                  await setAccountPassword(password, Boolean(session.account?.hasPassword))
                  setPassword('')
                }, 'Đã lưu mật khẩu và đăng xuất phiên khác.')
              }}
            >
              <label>
                Mật khẩu mới
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={15}
                  maxLength={128}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
              <button type="submit" disabled={busy || !session.recentAuthentication}>
                {session.account?.hasPassword ? 'Đổi mật khẩu' : 'Đặt mật khẩu'}
              </button>
            </form>
            <div className="actions">
              {session.account?.googleLinked ? (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || !session.recentAuthentication}
                  onClick={() =>
                    void act(async () => {
                      await requestAuth('google/unlink', {})
                    }, 'Đã gỡ Google khỏi phương thức đăng nhập.')
                  }
                >
                  Gỡ đăng nhập Google
                </button>
              ) : (
                session.googleAvailable && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || !session.recentAuthentication}
                    onClick={() => void act(() => startGoogleAuth('link', '/tai-khoan'))}
                  >
                    Liên kết Google
                  </button>
                )
              )}
            </div>
            {session.account?.googleLinked && !session.account.hasPassword && (
              <p className="source-note">
                Đặt mật khẩu trước khi gỡ Google để giữ một cách đăng nhập.
              </p>
            )}
          </section>
          <section className="panel" aria-labelledby="account-sessions">
            <h2 id="account-sessions">Phiên đăng nhập</h2>
            {settings ? (
              <ul className="account-sessions-list">
                {settings.sessions.map((device) => (
                  <li key={device.id}>
                    <span>
                      <strong>{device.current ? 'Phiên hiện tại' : 'Phiên khác'}</strong>
                      {device.lastSeenAt && (
                        <> · Lần dùng gần nhất {dateTime.format(new Date(device.lastSeenAt))}</>
                      )}
                    </span>
                    {!device.current && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy || !session.recentAuthentication}
                        onClick={() =>
                          void act(async () => {
                            await requestAuth('sessions/revoke', { id: device.id })
                          }, 'Đã đăng xuất phiên đã chọn.')
                        }
                      >
                        Đăng xuất phiên này
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p role="status">Đang tải phiên…</p>
            )}
          </section>
          <section className="panel" aria-labelledby="account-permissions">
            <h2 id="account-permissions">Quyền và cá nhân hóa</h2>
            <label className="check-label">
              <input
                type="checkbox"
                checked={session.aiMemoryEnabled === true}
                disabled={busy}
                onChange={(event) => {
                  const enabled = event.target.checked
                  void act(
                    async () => {
                      await requestAuth('memory', { enabled })
                    },
                    enabled ? 'Đã bật AI Memory.' : 'Đã tắt AI Memory và xóa phần PAPA đã học.',
                  )
                }}
              />{' '}
              Cho phép AI ghi nhớ sở thích
            </label>
            <p className="source-note">
              Khi tắt, PAPA dọn sở thích đã học và bản tóm tắt hội thoại. Lịch sử chat và các mục
              bạn tự lưu vẫn có thể xem trong ứng dụng.
            </p>
            <p>
              <a href="/ca-nhan">Xem hoặc sửa hồ sơ và quyền Google Calendar</a>
            </p>
            {settings?.calendarConnected && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const result = await fetch('/api/appointments/calendar/disconnect', post({}))
                    if (!result.ok) throw new Error('disconnect-failed')
                    notifyCalendarDisconnected()
                  }, 'Đã ngắt kết nối trong PAPA.')
                }
              >
                Ngắt kết nối Google Calendar
              </button>
            )}
            {settings?.calendarRevocation && !settings.calendarConnected && (
              <p role="status">{revocationText[settings.calendarRevocation]}</p>
            )}
          </section>
          <MobilePushSetup publicKey={pushPublicKey} />
        </>
      )}
      <section className="panel" aria-labelledby="account-data">
        <h2 id="account-data">Dữ liệu của bạn</h2>
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={busy || !session.recentAuthentication}
            onClick={() => void act(downloadAccount)}
          >
            Tải dữ liệu của tôi
          </button>
          {!confirmDelete && (
            <button
              type="button"
              className="secondary"
              disabled={busy || !session.recentAuthentication}
              onClick={() => setConfirmDelete(true)}
            >
              Xóa tài khoản
            </button>
          )}
        </div>
        {confirmDelete && (
          <div role="group" aria-label="Xác nhận xóa tài khoản">
            <p>
              PAPA sẽ xóa dữ liệu tài khoản trong ứng dụng, kết thúc mọi phiên và yêu cầu Google thu
              hồi quyền Calendar nếu còn kết nối. Dữ liệu bên dịch vụ khác có thể cần được xử lý
              riêng.
            </p>
            <div className="actions">
              <button
                type="button"
                disabled={busy || !session.recentAuthentication}
                onClick={() => void act(removeAccount)}
              >
                Xác nhận xóa tài khoản
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
              >
                Giữ tài khoản
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export function AccountDeletionStatus() {
  const [google, setGoogle] = useState<keyof typeof revocationText>()
  const [error, setError] = useState(false)
  useEffect(() => {
    let token = location.hash.slice(1)
    try {
      token ||= sessionStorage.getItem(receiptKey) ?? ''
      if (token) sessionStorage.setItem(receiptKey, token)
    } catch {
      /* The receipt is used only by this page. */
    }
    if (location.hash) history.replaceState(null, '', location.pathname)
    if (!token) return setError(true)
    let live = true
    const check = async () => {
      try {
        const response = await requestAuth('deletion/status', { token })
        const status = await response.json()
        if (live) {
          setGoogle(status.google)
          setError(false)
        }
      } catch {
        if (live) setError(true)
      }
    }
    void check()
    const onWake = () => void check()
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      live = false
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [])
  return (
    <main className="narrow auth-page">
      <section className="panel">
        <h1>{google ? 'Đã xóa tài khoản trong PAPA' : 'Trạng thái yêu cầu xóa'}</h1>
        <p role="status">
          {error
            ? 'Chưa xem được trạng thái của yêu cầu này.'
            : google
              ? revocationText[google]
              : 'Đang kiểm tra…'}
        </p>
        <a href="/dang-nhap">Về trang đăng nhập</a>
      </section>
    </main>
  )
}
