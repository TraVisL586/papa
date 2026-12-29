import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { LiveNotifications } from '../features/inbox/LiveNotifications'
import { newHomeChatHref } from '../features/home/ChatHome'
import type { Account } from '../features/auth/account'
import { setAccountPassword, signOut, startGoogleAuth } from '../features/auth/account'
import type { SignalSeverity } from '../shared/proactive/types'
import type { LayoutMode } from '../shared/layout/useLayoutMode'
import { Icon } from '../shared/ui/Icon'
import { PapaMark } from '../shared/ui/PapaMark'
import { usePageRestore } from '../shared/usePageRestore'
import { AmbientSignalButton } from './AmbientSignalButton'
import { AppLink, navigate } from './router'

export function AppShell({
  path,
  chat,
  children,
  account,
  googleAvailable,
  onOpenOnboarding,
  proactiveReady = false,
  ambientState = 'calm',
  pendingCount = 0,
  sseConnected = false,
  theme,
  onToggleTheme,
  onOpenCommandBar,
  ambientOpen,
  onToggleAmbient,
  onCloseAmbient,
  layoutMode = 'canvas',
  onChangeLayoutMode,
  demoSlot,
}: {
  path: string
  chat: boolean
  children: ReactNode
  account?: Account | null
  googleAvailable?: boolean
  onOpenOnboarding?: () => void
  proactiveReady?: boolean
  ambientState?: SignalSeverity
  pendingCount?: number
  sseConnected?: boolean
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  onOpenCommandBar: () => void
  ambientOpen: boolean
  onToggleAmbient: () => void
  onCloseAmbient: () => void
  layoutMode?: LayoutMode
  onChangeLayoutMode?: (next: LayoutMode) => void
  demoSlot?: ReactNode
}) {
  const googleNoteId = useId()
  const [brandHref] = useState(() => (chat ? newHomeChatHref() : '/'))
  const shell = useRef<HTMLDivElement>(null)
  const accountMenu = useRef<HTMLDetailsElement>(null)
  const [signingOut, setSigningOut] = useState(false)
  const [linkingGoogle, setLinkingGoogle] = useState(false)
  const [passwordFormOpen, setPasswordFormOpen] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [savingPassword, setSavingPassword] = useState(false)
  const [passwordSaved, setPasswordSaved] = useState(false)
  const [accountError, setAccountError] = useState('')

  usePageRestore(() => {
    setSigningOut(false)
    setLinkingGoogle(false)
    setSavingPassword(false)
  })

  async function logOut() {
    setSigningOut(true)
    setAccountError('')
    try {
      await signOut()
    } catch {
      setAccountError('Chưa đăng xuất được. Hãy thử lại.')
      setSigningOut(false)
    }
  }

  async function linkGoogle() {
    setLinkingGoogle(true)
    setAccountError('')
    try {
      await startGoogleAuth('link', location.pathname + location.search + location.hash)
    } catch (error) {
      setAccountError(
        (error as Error).message === 'reauth-required'
          ? 'Mở Tài khoản để đăng nhập lại rồi liên kết Google.'
          : 'Chưa mở được trang liên kết Google. Hãy thử lại.',
      )
      setLinkingGoogle(false)
    }
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSavingPassword(true)
    setAccountError('')
    try {
      await setAccountPassword(newPassword)
      setNewPassword('')
      setPasswordFormOpen(false)
      setPasswordSaved(true)
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === 'password-already-set') {
        setPasswordFormOpen(false)
        setAccountError('Tài khoản đã có mật khẩu.')
      } else if (code === 'invalid-password') {
        setAccountError('Chọn mật khẩu dài ít nhất 15 ký tự và khó đoán hơn.')
      } else if (code === 'reauth-required') {
        setAccountError('Mở Tài khoản để đăng nhập lại rồi đặt mật khẩu.')
      } else {
        setAccountError('Chưa đặt được mật khẩu. Hãy thử lại.')
      }
    } finally {
      setSavingPassword(false)
    }
  }

  useEffect(() => {
    const viewport = window.visualViewport
    const frame = shell.current
    if (!chat || !viewport || !frame) return
    const resize = () => frame.style.setProperty('--visible-height', `${viewport.height}px`)
    const update = () => {
      if (viewport.scale === 1) resize()
      else frame.style.removeProperty('--visible-height')
    }
    update()
    viewport.addEventListener('resize', update)
    return () => viewport.removeEventListener('resize', update)
  }, [chat])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const menu = accountMenu.current
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) {
        menu.open = false
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const menu = accountMenu.current
      if (menu?.open) {
        menu.open = false
        menu.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [account])

  const inHome =
    path === '/' ||
    (path.startsWith('/ca-nhan/cuoc-hen/') &&
      new URLSearchParams(location.search).get('trong-chat') === '1')
  const inInbox = path === '/hop-thu'
  const inOps = path === '/hoat-dong-nen'
  const inAccount = path === '/tai-khoan'

  return (
    <div ref={shell} className={chat ? 'app-shell chat-shell' : 'app-shell'}>
      <header className="top">
        <div className="top-inner">
          <div className="top-brand-group">
            <AppLink
              className="brand"
              to={chat ? brandHref : '/'}
              aria-label={chat ? 'PAPA · Mở chat mới' : 'PAPA'}
              onClick={() => {
                if (path.startsWith('/ca-nhan/cuoc-hen/')) {
                  try {
                    for (let i = sessionStorage.length - 1; i >= 0; i--) {
                      const key = sessionStorage.key(i)
                      if (key?.startsWith('papa-outbox:') && key.endsWith(':focus')) {
                        sessionStorage.removeItem(key)
                      }
                    }
                  } catch {
                    // Storage unavailable.
                  }
                }
              }}
            >
              <PapaMark size={30} />
              <span className="brand-copy">
                <strong className="brand-title">PAPA</strong>
                <span>Trợ lý AI chủ động</span>
              </span>
            </AppLink>
          </div>

          <nav className="top-nav-links" aria-label="Điều hướng chính">
            <AppLink className="nav-assistant" to="/" aria-current={inHome ? 'page' : undefined}>
              <Icon name="home" /> <span>Trang chủ</span>
            </AppLink>
            <AppLink
              className="nav-pill-link"
              to="/hop-thu"
              aria-current={inInbox ? 'page' : undefined}
            >
              <Icon name="inbox" /> <span>Hộp thư</span>
            </AppLink>
            <AppLink
              className="nav-pill-link"
              to="/hoat-dong-nen"
              aria-current={inOps ? 'page' : undefined}
            >
              <Icon name="clock" /> <span>Hoạt động</span>
            </AppLink>

            {onChangeLayoutMode && inHome && (
              <div className="layout-switcher" role="group" aria-label="Chế độ bố cục">
                {(
                  [
                    { id: 'canvas', code: 'A', title: 'A: Chat + Thanh bên + Ngăn công cụ' },
                    { id: 'stream', code: 'B', title: 'B: Luồng chat thống nhất' },
                    { id: 'split', code: 'C', title: 'C: Chia đôi 60/40' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={layoutMode === item.id}
                    title={item.title}
                    aria-label={item.title}
                    onClick={() => onChangeLayoutMode(item.id)}
                  >
                    {item.code}
                  </button>
                ))}
              </div>
            )}

            <span className="nav-divider" aria-hidden="true" />

            <div className="papa-top-controls">
              <button
                type="button"
                className="papa-icon-btn papa-cmd-btn"
                aria-label="Mở thanh lệnh nhanh (Ctrl+K)"
                onClick={onOpenCommandBar}
              >
                <Icon name="search" />
                <span className="papa-kbd">⌘K</span>
              </button>

              <button
                type="button"
                className="papa-icon-btn"
                aria-label={
                  theme === 'dark' ? 'Chuyển sang giao diện Sáng' : 'Chuyển sang giao diện Tối'
                }
                title={theme === 'dark' ? 'Atelier Ivory (Light)' : 'Obsidian (Dark)'}
                onClick={onToggleTheme}
              >
                <span className="papa-theme-glyph" aria-hidden="true">
                  {theme === 'dark' ? '☀' : '☾'}
                </span>
              </button>

              {demoSlot}

              {proactiveReady && (
                <AmbientSignalButton
                  ambientState={ambientState}
                  pendingCount={pendingCount}
                  connected={sseConnected}
                  open={ambientOpen}
                  onToggleOpen={onToggleAmbient}
                  onClose={onCloseAmbient}
                />
              )}

              <div className="nav-utility">
                <LiveNotifications path={path} hideTrigger={inHome} />
                {(account || onOpenOnboarding) && (
                  <details ref={accountMenu} className="nav-menu account-menu">
                    <summary data-active={inAccount ? 'true' : undefined}>Tài khoản</summary>
                    <div className="panel nav-menu-panel account-menu-panel">
                      {account && (
                        <>
                          <div className="account-menu-header">
                            <span className="account-avatar" aria-hidden="true">
                              {(account.username || account.email || 'P').slice(0, 1).toUpperCase()}
                            </span>
                            <div className="account-identity">
                              <p
                                className="account-name"
                                title={account.username || account.email || undefined}
                              >
                                <strong>{account.username || account.email}</strong>
                              </p>
                              {account.googleLinked && (
                                <span className="account-google-badge">
                                  <Icon name="check" />
                                  <span>Đã liên kết Google</span>
                                </span>
                              )}
                            </div>
                          </div>
                          <hr className="nav-menu-divider" />
                        </>
                      )}
                      <div className="account-menu-list">
                        {account && (
                          <AppLink
                            className="account-menu-item"
                            to="/tai-khoan"
                            aria-current={inAccount ? 'page' : undefined}
                            onClick={() => {
                              if (accountMenu.current) accountMenu.current.open = false
                            }}
                          >
                            <Icon name="settings" />
                            <span>Cài đặt tài khoản</span>
                          </AppLink>
                        )}
                        <button
                          type="button"
                          className="account-menu-item"
                          onClick={() => {
                            if (accountMenu.current) accountMenu.current.open = false
                            navigate('/ca-nhan')
                          }}
                        >
                          <Icon name="calendar" />
                          <span>Lịch cá nhân</span>
                        </button>
                        <button
                          type="button"
                          className="account-menu-item"
                          onClick={() => {
                            if (accountMenu.current) accountMenu.current.open = false
                            navigate('/hoc-tap')
                          }}
                        >
                          <Icon name="inbox" />
                          <span>Học tập (.ics)</span>
                        </button>
                        <button
                          type="button"
                          className="account-menu-item"
                          onClick={() => {
                            if (accountMenu.current) accountMenu.current.open = false
                            navigate('/chi-tieu')
                          }}
                        >
                          <Icon name="wallet" />
                          <span>Chi tiêu &amp; Hóa đơn</span>
                        </button>
                        <button
                          type="button"
                          className="account-menu-item"
                          onClick={() => {
                            if (accountMenu.current) accountMenu.current.open = false
                            navigate('/ket-noi')
                          }}
                        >
                          <Icon name="settings" />
                          <span>BYOK &amp; MCP Hub</span>
                        </button>
                        {onOpenOnboarding && (
                          <button
                            type="button"
                            className="account-menu-item account-onboarding-btn"
                            disabled={signingOut || linkingGoogle || savingPassword}
                            onClick={() => {
                              if (accountMenu.current) accountMenu.current.open = false
                              onOpenOnboarding()
                            }}
                          >
                            <Icon name="sliders" />
                            <span>Thiết lập quyền &amp; kết nối</span>
                          </button>
                        )}
                        {account && (
                          <>
                            {!account.googleLinked && googleAvailable && (
                              <>
                                <button
                                  type="button"
                                  className="account-menu-item"
                                  disabled={linkingGoogle || signingOut || savingPassword}
                                  aria-describedby={googleNoteId}
                                  onClick={() => void linkGoogle()}
                                >
                                  <Icon name="external" />
                                  <span>
                                    {linkingGoogle ? 'Đang mở Google…' : 'Liên kết Google'}
                                  </span>
                                </button>
                                <p className="account-inline-note" id={googleNoteId}>
                                  Google có thể hỏi thêm quyền đọc và chỉnh sửa lịch.
                                </p>
                              </>
                            )}
                            {account.hasPassword === false &&
                              !passwordSaved &&
                              (!passwordFormOpen ? (
                                <button
                                  type="button"
                                  className="account-menu-item"
                                  disabled={signingOut || linkingGoogle || savingPassword}
                                  onClick={() => {
                                    setAccountError('')
                                    setPasswordFormOpen(true)
                                  }}
                                >
                                  <Icon name="lock" />
                                  <span>Đặt mật khẩu</span>
                                </button>
                              ) : (
                                <form
                                  className="auth-form account-password-form"
                                  onSubmit={submitPassword}
                                >
                                  <label htmlFor="papa-set-password">
                                    <span>Mật khẩu mới</span>
                                    <input
                                      id="papa-set-password"
                                      name="password"
                                      type="password"
                                      autoComplete="new-password"
                                      required
                                      minLength={15}
                                      maxLength={128}
                                      value={newPassword}
                                      onChange={(event) => setNewPassword(event.target.value)}
                                    />
                                  </label>
                                  <div className="account-password-actions">
                                    <button
                                      type="submit"
                                      disabled={savingPassword || signingOut || linkingGoogle}
                                    >
                                      {savingPassword ? 'Đang lưu…' : 'Lưu mật khẩu'}
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary"
                                      disabled={savingPassword}
                                      onClick={() => {
                                        setPasswordFormOpen(false)
                                        setNewPassword('')
                                        setAccountError('')
                                      }}
                                    >
                                      Hủy
                                    </button>
                                  </div>
                                </form>
                              ))}
                            {passwordSaved && (
                              <p className="account-inline-note" role="status">
                                Đã đặt mật khẩu đăng nhập.
                              </p>
                            )}
                            {accountError && (
                              <p className="account-inline-error" role="alert">
                                {accountError}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                      {account && (
                        <>
                          <hr className="nav-menu-divider" />
                          <div className="account-menu-footer">
                            <button
                              type="button"
                              className="account-menu-item account-menu-danger"
                              disabled={signingOut || linkingGoogle || savingPassword}
                              onClick={() => void logOut()}
                            >
                              <Icon name="logout" />
                              <span>{signingOut ? 'Đang đăng xuất…' : 'Đăng xuất'}</span>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </details>
                )}
              </div>
            </div>
          </nav>
        </div>
      </header>
      <div className="app-workspace">
        <div className="app-main">
          {children}
          {!chat && path === '/' && (
            <footer aria-label="Thông tin về PAPA" className="home-policy-links">
              <a href="/privacy.html">Chính sách quyền riêng tư</a>
              <a href="/terms.html">Điều khoản sử dụng</a>
            </footer>
          )}
        </div>
      </div>
    </div>
  )
}
