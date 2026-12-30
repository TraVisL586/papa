import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { LiveNotifications } from '../features/inbox/LiveNotifications'
import { newHomeChatHref } from '../features/home/ChatHome'
import type { Account } from '../features/auth/account'
import { setAccountPassword, signOut, startGoogleAuth } from '../features/auth/account'
import { fetchAiUsageBudget, fetchChatConversations, fetchGoals } from '../shared/proactive/api'
import { useConfirmDialog } from '../shared/proactive/ConfirmDialog'
import { useUndoToast } from '../shared/proactive/UndoToast'
import type {
  AiUsageBudgetStatus,
  ChatConversationSummary,
  SignalSeverity,
  StandingGoal,
} from '../shared/proactive/types'
import { Icon } from '../shared/ui/Icon'
import { PapaMark } from '../shared/ui/PapaMark'
import { usePageRestore } from '../shared/usePageRestore'
import { AmbientSignalButton } from './AmbientSignalButton'
import { AppLink, navigate } from './router'

type WorkbenchTab = 'calendar' | 'study' | 'expenses' | 'hub' | 'ops' | 'briefing'

const DOMAIN_SHORT: Record<string, string> = {
  study: 'Học',
  finance: 'Chi',
  personal: 'Lịch',
  mcp: 'MCP',
  os: 'OS',
  calendar: 'Lịch',
}

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`
  return String(value)
}

function formatSidebarUsage(usage: AiUsageBudgetStatus): string {
  if (usage.effectiveMode === 'spend_usd') {
    return `$${usage.estimatedCostUsdToday.toFixed(2)}/$${usage.dailySpendLimitUsd.toFixed(2)}`
  }
  if (usage.effectiveMode === 'tokens') {
    return `${formatCompactTokens(usage.totalTokensToday)}/${formatCompactTokens(usage.dailyTokenLimit)}`
  }
  if (usage.effectiveMode === 'unlimited') {
    return `Local · ${usage.usedToday}`
  }
  return `${usage.usedToday}/${usage.dailyBudget}`
}

function relativeTime(iso: string): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000))
  if (diffMin < 2) return 'vừa xong'
  if (diffMin < 60) return `${diffMin}p`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}g`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 30) return `${diffDay}d`
  return `${Math.floor(diffDay / 30)}th`
}

function pageTitleForPath(path: string): string {
  if (path === '/hop-thu') return 'Hộp thư'
  if (path === '/hoat-dong-nen') return 'Tự chủ & Mục tiêu'
  if (path === '/ket-noi') return 'Kết nối & BYOK'
  if (path === '/hoc-tap') return 'Học tập (.ics)'
  if (path === '/chi-tieu' || path === '/tai-chinh') return 'Chi tiêu & Hóa đơn'
  if (path === '/ca-nhan') return 'Lịch cá nhân'
  if (path === '/tai-khoan') return 'Tài khoản & Riêng tư'
  if (path.startsWith('/ca-nhan/cuoc-hen/')) return 'Chi tiết cuộc hẹn'
  if (path.startsWith('/viec/')) return 'Hồ sơ thử'
  return 'Trò chuyện'
}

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
  demoSlot,
  activeConversationId,
  activeWorkbenchTab,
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
  demoSlot?: ReactNode
  activeConversationId?: string
  activeWorkbenchTab?: WorkbenchTab | null
}) {
  const googleNoteId = useId()
  const confirm = useConfirmDialog()
  const { pushToast } = useUndoToast()
  const shell = useRef<HTMLDivElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const drawerTriggerRef = useRef<HTMLElement | null>(null)
  const prevMobileDrawerRef = useRef(false)
  const accountMenu = useRef<HTMLDetailsElement>(null)
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  )
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false)
  const [goals, setGoals] = useState<StandingGoal[]>([])
  const [conversations, setConversations] = useState<ChatConversationSummary[]>([])
  const [aiUsage, setAiUsage] = useState<AiUsageBudgetStatus | null>(null)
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

  const loadSidebarData = useCallback(async () => {
    if (!proactiveReady) return
    const [g, c, b] = await Promise.all([
      fetchGoals().catch(() => [] as StandingGoal[]),
      fetchChatConversations().catch(() => [] as ChatConversationSummary[]),
      fetchAiUsageBudget().catch(() => null),
    ])
    setGoals(g.filter((item) => item.status !== 'completed'))
    setConversations(c)
    setAiUsage(b)
  }, [proactiveReady])

  useEffect(() => {
    void loadSidebarData()
    let refreshTimer: number | null = null
    const onRefresh = () => {
      if (refreshTimer !== null) return
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null
        void loadSidebarData()
      }, 0)
    }
    window.addEventListener('papa:goals-refresh', onRefresh)
    window.addEventListener('papa:conversations-refresh', onRefresh)
    window.addEventListener('papa:ai-usage-refresh', onRefresh)
    window.addEventListener('papa:rpd-refresh', onRefresh)
    window.addEventListener('papa:briefing-refresh', onRefresh)
    return () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      window.removeEventListener('papa:goals-refresh', onRefresh)
      window.removeEventListener('papa:conversations-refresh', onRefresh)
      window.removeEventListener('papa:ai-usage-refresh', onRefresh)
      window.removeEventListener('papa:rpd-refresh', onRefresh)
      window.removeEventListener('papa:briefing-refresh', onRefresh)
    }
  }, [loadSidebarData])

  useEffect(() => {
    setMobileDrawerOpen(false)
  }, [path, activeConversationId])

  useEffect(() => {
    const wasOpen = prevMobileDrawerRef.current
    prevMobileDrawerRef.current = mobileDrawerOpen
    if (mobileDrawerOpen && !wasOpen) {
      window.setTimeout(() => {
        const firstFocusable = sidebarRef.current?.querySelector<HTMLElement>(
          'a[href], button:not([disabled]), summary',
        )
        firstFocusable?.focus()
      }, 0)
    } else if (!mobileDrawerOpen && wasOpen) {
      window.setTimeout(() => drawerTriggerRef.current?.focus(), 0)
    }
  }, [mobileDrawerOpen])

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
    return () => {
      viewport.removeEventListener('resize', update)
      frame.style.removeProperty('--visible-height')
    }
  }, [chat])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const menu = accountMenu.current
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) {
        menu.open = false
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector('dialog[open]')
      ) {
        return
      }
      const menu = accountMenu.current
      if (menu?.open) {
        menu.open = false
        menu.querySelector('summary')?.focus()
      } else if (mobileDrawerOpen) {
        setMobileDrawerOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [account, mobileDrawerOpen])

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

  async function deleteConversation(conv: ChatConversationSummary) {
    const ok = await confirm({
      title: 'Xóa cuộc trò chuyện?',
      body: `Cuộc trò chuyện "${conv.title}" sẽ bị xóa khỏi lịch sử của bạn.`,
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    try {
      const res = await fetch(
        `/api/chat/conversations/${encodeURIComponent(conv.conversationId)}`,
        {
          method: 'DELETE',
        },
      )
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        pushToast({
          title: 'Không thể xóa cuộc trò chuyện',
          detail: data.error || `Yêu cầu thất bại (HTTP ${res.status}).`,
          tone: 'danger',
          durationMs: 4200,
        })
        return
      }
      window.dispatchEvent(new Event('papa:conversations-refresh'))
      if (inHome && conv.conversationId === activeConversationId) {
        navigate('/')
        window.dispatchEvent(new Event('papa:chat-reload'))
      }
    } catch (error) {
      pushToast({
        title: 'Không thể xóa cuộc trò chuyện',
        detail: error instanceof Error ? error.message : 'Vui lòng thử lại.',
        tone: 'danger',
        durationMs: 4200,
      })
    }
  }

  function openTool(tab: WorkbenchTab, fallbackRoute: string) {
    setMobileDrawerOpen(false)
    if (chat) {
      window.dispatchEvent(new CustomEvent('papa:select-canvas', { detail: { tab } }))
      return
    }
    navigate(fallbackRoute)
    if (tab === 'briefing') {
      window.setTimeout(
        () => window.dispatchEvent(new CustomEvent('papa:select-canvas', { detail: { tab } })),
        0,
      )
    }
  }

  function toggleSidebar() {
    if (window.innerWidth < 1024) {
      if (!mobileDrawerOpen && document.activeElement instanceof HTMLElement) {
        drawerTriggerRef.current = document.activeElement
      }
      setMobileDrawerOpen((prev) => !prev)
    } else {
      setSidebarOpen((prev) => !prev)
    }
  }

  const inHome =
    path === '/' ||
    (path.startsWith('/ca-nhan/cuoc-hen/') &&
      new URLSearchParams(location.search).get('trong-chat') === '1')
  const inInbox = path === '/hop-thu'
  const inOps = path === '/hoat-dong-nen'
  const inHub = path === '/ket-noi'
  const inStudy = path === '/hoc-tap'
  const inExpenses = path === '/chi-tieu' || path === '/tai-chinh'
  const inCalendar = path === '/ca-nhan'
  const inAccount = path === '/tai-khoan'

  const activeConv = conversations.find((c) => c.conversationId === activeConversationId)
  const topTitle = inHome ? (activeConv?.title ?? 'Cuộc trò chuyện mới') : pageTitleForPath(path)
  const usageLabel = aiUsage ? formatSidebarUsage(aiUsage) : null
  const usageTooltip = aiUsage
    ? [
        `${aiUsage.provider}${aiUsage.activeModel ? ` / ${aiUsage.activeModel}` : ''}`,
        `Token: ${aiUsage.promptTokensToday.toLocaleString('vi-VN')} vào / ${aiUsage.completionTokensToday.toLocaleString('vi-VN')} ra`,
        aiUsage.billingTier === 'paid'
          ? `Ước tính: ~$${aiUsage.estimatedCostUsdToday.toFixed(4)} / $${aiUsage.dailySpendLimitUsd.toFixed(2)}`
          : `Chi phí: $0.00 (${aiUsage.billingTier === 'local' ? 'Local' : 'Free tier'})`,
        `Dự phòng chat: ${aiUsage.chatReservePct}%`,
      ].join(' · ')
    : ''

  return (
    <div
      ref={shell}
      className={chat ? 'harness-shell chat-shell' : 'harness-shell'}
      data-sidebar={sidebarOpen ? 'open' : 'closed'}
      data-mobile-drawer={mobileDrawerOpen ? 'open' : 'closed'}
    >
      {mobileDrawerOpen && (
        <button
          type="button"
          className="harness-scrim"
          aria-label="Đóng thanh điều hướng"
          onClick={() => setMobileDrawerOpen(false)}
        />
      )}

      <aside
        ref={sidebarRef}
        className="harness-sidebar"
        role={mobileDrawerOpen ? 'dialog' : undefined}
        aria-modal={mobileDrawerOpen ? 'true' : undefined}
        aria-label={mobileDrawerOpen ? 'Menu điều hướng' : 'Điều hướng PAPA'}
      >
        <div className="harness-sidebar-top">
          <AppLink
            className="harness-brand"
            to="/"
            aria-label="PAPA Trang chủ"
            onClick={() => setMobileDrawerOpen(false)}
          >
            <PapaMark size={22} />
            <strong>PAPA</strong>
          </AppLink>
          <div className="harness-sidebar-utils">
            <button
              type="button"
              className="harness-icon-btn"
              aria-label="Tìm nhanh (Ctrl+K)"
              title="Tìm nhanh (Ctrl+K)"
              onClick={onOpenCommandBar}
            >
              <Icon name="search" />
            </button>
            <button
              type="button"
              className="harness-icon-btn"
              aria-label={
                theme === 'dark' ? 'Chuyển sang giao diện Sáng' : 'Chuyển sang giao diện Tối'
              }
              title={theme === 'dark' ? 'Sáng' : 'Tối'}
              onClick={onToggleTheme}
            >
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
            </button>
            <button
              type="button"
              className="harness-icon-btn"
              aria-label="Thu gọn thanh bên"
              title="Thu gọn thanh bên"
              onClick={toggleSidebar}
            >
              <Icon name="sidebar" />
            </button>
          </div>
        </div>

        <div className="harness-sidebar-cta">
          <button
            type="button"
            className="harness-new-chat"
            onClick={() => {
              setMobileDrawerOpen(false)
              navigate(newHomeChatHref())
            }}
          >
            <Icon name="plus" />
            <span>Cuộc trò chuyện mới</span>
          </button>
        </div>

        <div className="harness-sidebar-scroll">
          <nav className="harness-nav-group" aria-label="Điều hướng chính">
            <button
              type="button"
              className="harness-row"
              data-active={inHome && activeWorkbenchTab === 'briefing' ? 'true' : undefined}
              onClick={() => openTool('briefing', '/')}
            >
              <Icon name="bell" />
              <span className="harness-row-label">Đề xuất chủ động</span>
              {pendingCount > 0 && <span className="harness-row-count">{pendingCount}</span>}
            </button>
            <button
              type="button"
              className="harness-row"
              data-active={inOps || (inHome && activeWorkbenchTab === 'ops') ? 'true' : undefined}
              onClick={() => openTool('ops', '/hoat-dong-nen')}
            >
              <Icon name="clock" />
              <span className="harness-row-label">Tự chủ &amp; Mục tiêu</span>
            </button>
            <button
              type="button"
              className="harness-row"
              data-active={inHub || (inHome && activeWorkbenchTab === 'hub') ? 'true' : undefined}
              onClick={() => openTool('hub', '/ket-noi')}
            >
              <Icon name="settings" />
              <span className="harness-row-label">Kết nối &amp; BYOK</span>
            </button>
            <AppLink
              className="harness-row"
              to="/hop-thu"
              aria-current={inInbox ? 'page' : undefined}
              data-active={inInbox ? 'true' : undefined}
              onClick={() => setMobileDrawerOpen(false)}
            >
              <Icon name="inbox" />
              <span className="harness-row-label">Hộp thư</span>
            </AppLink>
          </nav>

          <div className="harness-nav-group">
            <div className="harness-section-head">
              <span>Công cụ nhanh</span>
            </div>
            <button
              type="button"
              className="harness-row"
              data-active={
                inCalendar || (inHome && activeWorkbenchTab === 'calendar') ? 'true' : undefined
              }
              onClick={() => openTool('calendar', '/ca-nhan')}
            >
              <Icon name="calendar" />
              <span className="harness-row-label">Lịch cá nhân</span>
            </button>
            <button
              type="button"
              className="harness-row"
              data-active={
                inStudy || (inHome && activeWorkbenchTab === 'study') ? 'true' : undefined
              }
              onClick={() => openTool('study', '/hoc-tap')}
            >
              <Icon name="tag" />
              <span className="harness-row-label">Học tập (.ics)</span>
            </button>
            <button
              type="button"
              className="harness-row"
              data-active={
                inExpenses || (inHome && activeWorkbenchTab === 'expenses') ? 'true' : undefined
              }
              onClick={() => openTool('expenses', '/chi-tieu')}
            >
              <Icon name="wallet" />
              <span className="harness-row-label">Chi tiêu &amp; Hóa đơn</span>
            </button>
          </div>

          {goals.length > 0 && (
            <div className="harness-nav-group">
              <div className="harness-section-head">
                <span>Mục tiêu đang canh</span>
                <span className="harness-section-count">{goals.length}</span>
              </div>
              {goals.slice(0, 5).map((goal) => (
                <button
                  key={goal.id}
                  type="button"
                  className="harness-row harness-row-compact"
                  title={goal.title}
                  onClick={() => openTool('ops', '/hoat-dong-nen')}
                >
                  <span className="harness-row-label">{goal.title}</span>
                  <span className="harness-row-meta">
                    {goal.lastDecision === 'wait_until'
                      ? 'Chờ'
                      : (DOMAIN_SHORT[goal.domain] ?? goal.domain)}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="harness-nav-group">
            <div className="harness-section-head">
              <span>Cuộc trò chuyện</span>
              <button
                type="button"
                className="harness-inline-add"
                aria-label="Mở cuộc trò chuyện mới"
                onClick={() => {
                  setMobileDrawerOpen(false)
                  navigate(newHomeChatHref())
                }}
              >
                <Icon name="plus" />
              </button>
            </div>
            {conversations.length === 0 ? (
              <p className="harness-rail-empty">Chưa có cuộc trò chuyện gần đây.</p>
            ) : (
              conversations.slice(0, 12).map((conv) => {
                const isActive = inHome && conv.conversationId === activeConversationId
                return (
                  <div key={conv.conversationId} className="harness-conv-item">
                    <button
                      type="button"
                      className="harness-row harness-row-compact"
                      data-active={isActive ? 'true' : undefined}
                      title={conv.title}
                      onClick={() => {
                        setMobileDrawerOpen(false)
                        if (isActive) {
                          window.dispatchEvent(new Event('papa:chat-reload'))
                        } else {
                          navigate(`/?cuoc-tro-chuyen=${encodeURIComponent(conv.conversationId)}`)
                        }
                      }}
                    >
                      <span className="harness-row-label">{conv.title}</span>
                      <span className="harness-row-meta">{relativeTime(conv.updatedAt)}</span>
                    </button>
                    <button
                      type="button"
                      className="harness-conv-del"
                      aria-label={`Xóa cuộc trò chuyện ${conv.title}`}
                      title="Xóa cuộc trò chuyện"
                      onClick={() => void deleteConversation(conv)}
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                )
              })
            )}
          </div>
        </div>

        <div className="harness-sidebar-foot">
          {usageLabel && (
            <button
              type="button"
              className="harness-row harness-row-compact"
              onClick={() => openTool('ops', '/hoat-dong-nen')}
              title={usageTooltip}
            >
              <Icon name="activity" />
              <span className="harness-row-label">Sử dụng AI</span>
              <span className="harness-row-meta font-mono">{usageLabel}</span>
            </button>
          )}

          {demoSlot}

          {(account || onOpenOnboarding) && (
            <details ref={accountMenu} className="harness-account-menu">
              <summary className="harness-row" data-active={inAccount ? 'true' : undefined}>
                <Icon name="person" />
                <span className="harness-row-label">
                  {account ? account.username || account.email : 'Tài khoản'}
                </span>
              </summary>
              <div className="panel harness-account-popover">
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
                            <span>{linkingGoogle ? 'Đang mở Google…' : 'Liên kết Google'}</span>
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
      </aside>

      <main className="harness-main">
        <header className="harness-topbar">
          <div className="harness-topbar-left">
            <button
              type="button"
              className="harness-icon-btn harness-reopen-btn"
              aria-label="Mở thanh bên"
              title="Mở thanh bên"
              onClick={toggleSidebar}
            >
              <Icon name="sidebar" />
            </button>
            <span className="harness-topbar-title">{topTitle}</span>
          </div>

          <div className="harness-topbar-right">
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
            <LiveNotifications path={path} hideTrigger={inHome} />
            {inHome && (
              <button
                type="button"
                className="harness-icon-btn"
                aria-label={activeWorkbenchTab ? 'Đóng ngăn công cụ' : 'Mở ngăn công cụ'}
                title={activeWorkbenchTab ? 'Đóng ngăn công cụ' : 'Mở ngăn công cụ'}
                onClick={() => window.dispatchEvent(new CustomEvent('papa:toggle-workbench'))}
              >
                <Icon name="panel" />
              </button>
            )}
          </div>
        </header>

        <div className="harness-content" data-chat={chat ? 'true' : 'false'}>
          {children}
        </div>
      </main>
    </div>
  )
}
