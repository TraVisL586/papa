import { useEffect, useId, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'
import { fetchDemoStatus, loginDemoAccount } from '../../shared/proactive/api'
import { PapaMark } from '../../shared/ui/PapaMark'
import { usePageRestore } from '../../shared/usePageRestore'
import { startGoogleAuth } from './account'

const oauthErrorMessages: Record<string, string> = {
  denied: 'Bạn đã hủy bước đăng nhập với Google.',
  email_unverified: 'Tài khoản Google này chưa xác minh email nên chưa thể dùng để đăng nhập.',
  conflict:
    'Chưa dùng được Google với tài khoản này. Hãy đăng nhập bằng cách trước đó rồi liên kết Google trong Tài khoản.',
  invalid: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng thử lại.',
  failed: 'Chưa xác minh được đăng nhập Google. Vui lòng thử lại sau.',
}

const credentialErrors: Record<string, string> = {
  'username-taken': 'Tên tài khoản này đã được sử dụng.',
  'invalid-credentials': 'Sai tên tài khoản hoặc mật khẩu.',
  'invalid-registration': 'Kiểm tra tên tài khoản và chọn mật khẩu dài ít nhất 15 ký tự, khó đoán.',
  'rate-limited': 'Bạn thử quá nhiều lần. Vui lòng đợi ít phút rồi thử lại.',
  'auth-unavailable': 'Đăng nhập đang tạm thời không khả dụng.',
}

function readEmailToken() {
  if (location.pathname !== '/dang-nhap') return null
  const searchToken = new URLSearchParams(location.search).get('auth_token')
  if (searchToken) return searchToken
  const hashParams = new URLSearchParams(location.hash.slice(1))
  return hashParams.get('token') ?? hashParams.get('auth_token')
}

export function LoginPage({
  available,
  passwordAvailable,
  emailLinkAvailable,
  googleAvailable,
  accountEmail,
  demoMode,
}: {
  available?: boolean
  passwordAvailable?: boolean
  emailLinkAvailable?: boolean
  googleAvailable?: boolean
  accountEmail?: string
  demoMode?: boolean
}) {
  const googleNoteId = useId()
  const [token] = useState(readEmailToken)
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [emailPanelOpen, setEmailPanelOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [invalidLink, setInvalidLink] = useState(false)
  const [busy, setBusy] = useState(false)
  const [linkBusy, setLinkBusy] = useState(false)
  const [googleBusy, setGoogleBusy] = useState(false)
  const [demoBusy, setDemoBusy] = useState(false)
  const [demoAvailable, setDemoAvailable] = useState(demoMode === true)

  useEffect(() => {
    if (demoMode === true) {
      setDemoAvailable(true)
      return
    }
    let cancelled = false
    void fetchDemoStatus().then((status) => {
      if (!cancelled && status.enabled) setDemoAvailable(true)
    })
    return () => {
      cancelled = true
    }
  }, [demoMode])

  usePageRestore(() => {
    setBusy(false)
    setLinkBusy(false)
    setGoogleBusy(false)
    setDemoBusy(false)
  })

  const [error, setError] = useState(() => {
    const reason = new URLSearchParams(location.search).get('auth_error')
    return reason ? (oauthErrorMessages[reason] ?? oauthErrorMessages.failed) : ''
  })

  useEffect(() => {
    const url = new URL(window.location.href)
    let changed = false
    if (url.searchParams.has('auth_error')) {
      url.searchParams.delete('auth_error')
      changed = true
    }
    if (url.searchParams.has('auth_token')) {
      url.searchParams.delete('auth_token')
      changed = true
    }
    if (token && url.hash) {
      const hashParams = new URLSearchParams(url.hash.slice(1))
      if (hashParams.has('token') || hashParams.has('auth_token')) {
        url.hash = ''
        changed = true
      }
    }
    if (changed) history.replaceState(history.state, '', url.pathname + url.search + url.hash)
  }, [token])

  const showPassword = passwordAvailable !== false
  const showEmailLink = emailLinkAvailable === true
  const showGoogle = googleAvailable === true
  const canAuth = available !== false && (showPassword || showEmailLink || showGoogle)
  const anyBusy = busy || linkBusy || googleBusy || demoBusy
  const returnToPath = () => {
    if (location.pathname !== '/dang-nhap')
      return location.pathname + location.search + location.hash
    return new URLSearchParams(location.search).get('returnTo') === '/tai-khoan'
      ? '/tai-khoan'
      : '/'
  }

  function switchMode(next: 'login' | 'register') {
    setMode(next)
    setError('')
  }

  async function enterDemo() {
    setDemoBusy(true)
    setError('')
    try {
      await loginDemoAccount()
      try {
        localStorage.setItem('papa-account-changed', String(Date.now()))
      } catch {
        // Reload continues below.
      }
      location.replace('/')
    } catch {
      setError('Không khởi động được phiên Interactive Demo.')
      setDemoBusy(false)
    }
  }

  async function continueWithGoogle() {
    setGoogleBusy(true)
    setError('')
    try {
      await startGoogleAuth('login', returnToPath())
    } catch {
      setError('Chưa mở được trang đăng nhập Google. Hãy thử lại sau.')
      setGoogleBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login'
    try {
      const response = await fetch(endpoint, post({ username, password, returnTo: returnToPath() }))
      const payload = (await response.json().catch(() => ({}))) as {
        code?: string
        returnTo?: string
      }
      if (!response.ok) {
        if (response.status === 400 && payload.code === 'invalid-credentials') {
          setError(
            'Tên tài khoản tối thiểu 3 ký tự (chữ, số, ., _, -, @) và mật khẩu tối thiểu 4 ký tự.',
          )
          return
        }
        setError(
          (payload.code && credentialErrors[payload.code]) ||
            'Chưa đăng nhập được. Hãy thử lại sau.',
        )
        return
      }
      try {
        localStorage.setItem('papa-account-changed', String(Date.now()))
      } catch {
        // Reload continues below.
      }
      location.replace(payload.returnTo || '/')
    } catch {
      setError('Không kết nối được tới máy chủ đăng nhập.')
    } finally {
      setBusy(false)
    }
  }

  async function requestLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLinkBusy(true)
    setError('')
    try {
      const response = await fetch('/api/auth/link', post({ email, returnTo: returnToPath() }))
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { code?: string }
        if (response.status === 400 && payload.code === 'invalid-email') {
          setError('Vui lòng nhập địa chỉ email hợp lệ.')
          return
        }
        throw new Error('Delivery unavailable')
      }
      setSent(true)
    } catch {
      setError('Chưa gửi được liên kết. Hãy thử lại sau.')
    } finally {
      setLinkBusy(false)
    }
  }

  async function verify() {
    if (!token) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/auth/verify', post({ token }))
      if (response.status === 400) {
        setInvalidLink(true)
        if (showEmailLink) setEmailPanelOpen(true)
        setError('Liên kết đã hết hạn hoặc đã được sử dụng. Bạn có thể yêu cầu liên kết mới.')
        return
      }
      if (!response.ok) throw new Error('Sign-in unavailable')
      const { returnTo } = (await response.json()) as { returnTo?: string }
      try {
        localStorage.setItem('papa-account-changed', String(Date.now()))
      } catch {
        // Reload continues below.
      }
      location.replace(returnTo || '/')
    } catch {
      setError('Chưa xác minh được liên kết. Hãy thử lại.')
    } finally {
      setBusy(false)
    }
  }

  const verifyingLink = Boolean(token && !invalidLink)

  return (
    <main className="narrow auth-page">
      <section className="panel" aria-labelledby="login-title">
        <p
          className="auth-brand"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}
        >
          <PapaMark size={32} />
          <span style={{ fontFamily: 'var(--font-display)', fontSize: '1.25rem' }}>PAPA</span>
        </p>
        <h1 id="login-title" style={{ fontFamily: 'var(--font-display)', fontSize: '1.65rem' }}>
          {verifyingLink
            ? 'Xác nhận đăng nhập'
            : mode === 'register'
              ? 'Tạo tài khoản'
              : 'Đăng nhập PAPA'}
        </h1>

        {demoAvailable && !verifyingLink && (
          <div className="demo-login-banner" data-demo-login="true">
            <strong>Dùng thử Interactive Demo · Try Live Demo</strong>
            <p>
              Khám phá 4 kịch bản chủ động (Mục tiêu thường trực &amp; lịch .ics, Cảnh báo ngân sách
              88% &amp; hóa đơn, Giờ yên lặng &amp; khóa cứng L3, Watcher tùy chỉnh &amp; thăng hạng
              L1→L2) trên tài khoản sandbox cô lập <code>demo@papa.local</code>.
            </p>
            <button type="button" disabled={anyBusy} onClick={() => void enterDemo()}>
              {demoBusy ? 'Đang mở Sandbox Demo…' : 'Vào Interactive Demo'}
            </button>
          </div>
        )}

        {accountEmail && !verifyingLink && (
          <p className="auth-note" role="status">
            Bạn đang đăng nhập với <strong>{accountEmail}</strong>. <a href="/">← Về Trang chủ</a>
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {verifyingLink ? (
          <>
            <p>
              {accountEmail
                ? 'Thao tác này sẽ thay phiên đang mở trên thiết bị này.'
                : 'Xác nhận để mở tài khoản PAPA trên thiết bị này.'}
            </p>
            <button type="button" onClick={() => void verify()} disabled={anyBusy}>
              {busy ? 'Đang xác minh…' : 'Xác nhận đăng nhập'}
            </button>
          </>
        ) : (
          <>
            {showPassword && (
              <>
                <div className="auth-tabs" role="tablist" aria-label="Chế độ tài khoản">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'login'}
                    onClick={() => switchMode('login')}
                    disabled={anyBusy}
                  >
                    Đăng nhập
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'register'}
                    onClick={() => switchMode('register')}
                    disabled={anyBusy}
                  >
                    Đăng ký
                  </button>
                </div>
                <form className="auth-form" onSubmit={submit}>
                  <label htmlFor="papa-username">
                    <span>Tên tài khoản</span>
                    <input
                      id="papa-username"
                      name="username"
                      type="text"
                      autoComplete="username"
                      required
                      minLength={3}
                      maxLength={mode === 'login' ? 254 : 64}
                      pattern={'[A-Za-z0-9._@\\-]+'}
                      placeholder="vd: minhan"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                    />
                  </label>
                  <label htmlFor="papa-password">
                    <span>Mật khẩu</span>
                    <input
                      id="papa-password"
                      name="password"
                      type="password"
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      required
                      aria-describedby={mode === 'register' ? 'papa-password-hint' : undefined}
                      minLength={mode === 'register' ? 15 : 4}
                      maxLength={128}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                    {mode === 'register' && (
                      <small id="papa-password-hint" className="auth-field-hint">
                        Tối thiểu 15 ký tự.
                      </small>
                    )}
                  </label>
                  <button type="submit" disabled={anyBusy || !canAuth}>
                    {busy ? 'Đang xử lý…' : mode === 'register' ? 'Tạo tài khoản' : 'Đăng nhập'}
                  </button>
                </form>
              </>
            )}
            {showPassword && (showGoogle || showEmailLink) && (
              <p className="auth-divider" aria-hidden="true">
                <span>hoặc</span>
              </p>
            )}
            {(showGoogle || showEmailLink) && (
              <div className="auth-google">
                {showGoogle && (
                  <>
                    <button
                      type="button"
                      className="secondary auth-google-btn"
                      aria-describedby={googleNoteId}
                      onClick={() => void continueWithGoogle()}
                      disabled={anyBusy}
                    >
                      {googleBusy ? 'Đang chuyển tới Google…' : 'Tiếp tục với Google'}
                    </button>
                    <p className="auth-note" id={googleNoteId}>
                      Khi đăng nhập, Google có thể hỏi thêm quyền đọc và chỉnh sửa lịch.
                    </p>
                  </>
                )}
                {showEmailLink && (
                  <>
                    <button
                      type="button"
                      className="secondary auth-google-btn"
                      aria-expanded={emailPanelOpen}
                      onClick={() => {
                        setError('')
                        setEmailPanelOpen((open) => !open)
                      }}
                      disabled={anyBusy}
                    >
                      Đăng nhập bằng liên kết email
                    </button>
                    {emailPanelOpen &&
                      (sent ? (
                        <>
                          <p role="status">
                            Hãy kiểm tra hộp thư của <strong>{email}</strong>. Liên kết có hiệu lực
                            trong 15 phút.
                          </p>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setSent(false)}
                            disabled={anyBusy}
                          >
                            Gửi lại hoặc đổi email
                          </button>
                        </>
                      ) : (
                        <form className="auth-form" onSubmit={requestLink}>
                          <label htmlFor="papa-login-email">
                            <span>Email</span>
                            <input
                              id="papa-login-email"
                              name="email"
                              type="email"
                              autoComplete="email"
                              required
                              maxLength={254}
                              value={email}
                              onChange={(event) => setEmail(event.target.value)}
                            />
                          </label>
                          <button
                            type="submit"
                            className="secondary"
                            disabled={anyBusy || !canAuth}
                          >
                            {linkBusy ? 'Đang gửi…' : 'Gửi liên kết đăng nhập'}
                          </button>
                        </form>
                      ))}
                  </>
                )}
              </div>
            )}
            {!canAuth && <p role="status">Đăng nhập đang tạm thời không khả dụng.</p>}
          </>
        )}
      </section>
      <p className="auth-legal">
        <a href="/privacy.html">Quyền riêng tư</a> · <a href="/terms.html">Điều khoản</a>
      </p>
    </main>
  )
}
