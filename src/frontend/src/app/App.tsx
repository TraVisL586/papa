import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChatHome, readConversationId } from '../features/home/ChatHome'
import { DuetWorkspace, type CanvasTab } from '../features/home/DuetWorkspace'
import { InboxPage, type Notice } from '../features/inbox/InboxPage'
import { LoginPage } from '../features/auth/LoginPage'
import { useAccount } from '../features/auth/account'
import { ConfirmDialogProvider } from '../shared/proactive/ConfirmDialog'
import { fetchCurrentBriefing, fetchDemoStatus } from '../shared/proactive/api'
import type { DemoScenarioId, ProactiveBriefing, SignalSeverity } from '../shared/proactive/types'
import { UndoToastProvider, useUndoToast } from '../shared/proactive/UndoToast'
import { useProactiveEvents } from '../shared/proactive/useProactiveEvents'
import { CaseLayout } from '../shared/ui/CaseLayout'
import { SourceLabel } from '../shared/ui/SourceLabel'
import {
  OnboardingPermissions,
  openOnboardingEvent,
  shouldAutoOpenOnboarding,
} from '../features/appointments/OnboardingPermissions'
import { AppLink, navigate, useGlobalSpaLinkInterceptor, useRoute } from './router'
import { AppShell } from './AppShell'
import { CommandBar } from './CommandBar'
import './app.css'
import '../styles/papa-harness.css'

const StudyCanvas = lazy(() =>
  import('../features/study/StudyCanvas').then((m) => ({ default: m.StudyCanvas })),
)
const ExpensesCanvas = lazy(() =>
  import('../features/expenses/ExpensesCanvas').then((m) => ({ default: m.ExpensesCanvas })),
)
const HubCanvas = lazy(() =>
  import('../features/hub/HubCanvas').then((m) => ({ default: m.HubCanvas })),
)
const AppointmentDetailPage = lazy(() =>
  import('../features/appointments/Appointment').then((m) => ({
    default: m.AppointmentDetailPage,
  })),
)
const Calendar = lazy(() =>
  import('../features/appointments/Calendar').then((m) => ({ default: m.Calendar })),
)
const OpsPage = lazy(() => import('../features/ops/OpsPage').then((m) => ({ default: m.OpsPage })))
const AccountSettings = lazy(() =>
  import('../features/auth/AccountSettings').then((m) => ({ default: m.AccountSettings })),
)
const AccountPolicy = lazy(() =>
  import('../features/auth/AccountSettings').then((m) => ({ default: m.AccountPolicy })),
)
const AccountDeletionStatus = lazy(() =>
  import('../features/auth/AccountSettings').then((m) => ({ default: m.AccountDeletionStatus })),
)
const DemoMissionDrawer = lazy(() => import('../features/demo/DemoMissionDrawer'))

const time = (value: string) =>
  new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })

function Case({ id }: { id: string }) {
  const [notice, setNotice] = useState<Notice>()
  const [error, setError] = useState('')
  useEffect(() => {
    fetch(`/api/cases/${encodeURIComponent(id)}`)
      .then(async (response) => {
        if (response.status === 404) {
          setError('Hồ sơ không có hoặc bạn chưa được cấp quyền truy cập.')
          return
        }
        if (!response.ok) throw new Error()
        setNotice(await response.json())
      })
      .catch(() => setError('Chưa tải được hồ sơ.'))
  }, [id])
  return (
    <CaseLayout title="Hồ sơ thử">
      <section className="panel">
        {error ? (
          <p role="alert">{error}</p>
        ) : notice ? (
          <>
            <SourceLabel source="simulated" detail="Hồ sơ thử của Hộp thư" />
            <p>Bạn đã hẹn PAPA gửi tin để kiểm tra hộp thư.</p>
            <p>Tin đến lúc {time(notice.sentAt)}.</p>
          </>
        ) : (
          <p role="status">Đang mở hồ sơ…</p>
        )}
      </section>
    </CaseLayout>
  )
}

function readInitialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem('papa-theme')
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Ignore storage restriction.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function AppContent() {
  useGlobalSpaLinkInterceptor()
  const route = useRoute()
  const { pathname: path, search: searchStr } = route
  const search = new URLSearchParams(searchStr)

  const { state: session, error: sessionError, refresh: refreshSession } = useAccount()
  const { pushToast } = useUndoToast()
  const [theme, setTheme] = useState<'light' | 'dark'>(readInitialTheme)
  const [commandOpen, setCommandOpen] = useState(false)
  const commandOpenRef = useRef(false)
  commandOpenRef.current = commandOpen
  const [ambientOpen, setAmbientOpen] = useState(false)
  const [activeCanvas, setActiveCanvas] = useState<Exclude<CanvasTab, 'briefing'>>('study')
  const [activeWorkbenchTab, setActiveWorkbenchTab] = useState<CanvasTab | null>(null)
  const [briefingState, setBriefingState] = useState<SignalSeverity>('calm')
  const [pendingCount, setPendingCount] = useState(0)
  const [demoMode, setDemoMode] = useState(false)
  const [onboardingMode, setOnboardingMode] = useState<'auto' | 'open' | 'closed'>('auto')
  const [returningToOnboarding] = useState(() => search.get('onboarding') === '1')
  const onboardingAccount = useRef<string | null>(null)

  const proactiveReady = Boolean(
    session && (!session.required || (session.account && session.policyComplete !== false)),
  )
  const isDemoAccount =
    demoMode &&
    Boolean(
      session?.account
        ? session.account.email === 'demo@papa.local' || session.account.username === 'demo'
        : session && !session.required,
    )
  const sse = useProactiveEvents(proactiveReady)

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    try {
      window.localStorage.setItem('papa-theme', theme)
    } catch {
      // Ignore storage error.
    }
  }, [theme])

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const target = (event as CustomEvent<string>).detail
      if (typeof target === 'string' && target.startsWith('/')) navigate(target)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        if (!commandOpenRef.current && document.querySelector('dialog[open]')) {
          return
        }
        event.preventDefault()
        setCommandOpen((open) => {
          const next = !open
          if (next) setAmbientOpen(false)
          return next
        })
      }
    }
    window.addEventListener('papa:navigate', onNavigate)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('papa:navigate', onNavigate)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    if (session?.demoMode === true || session?.demoAvailable === true) {
      setDemoMode(true)
      return
    }
    void fetchDemoStatus().then((status) => {
      if (!cancelled) setDemoMode(status.enabled === true)
    })
    return () => {
      cancelled = true
    }
  }, [session?.demoMode, session?.demoAvailable])

  useEffect(() => {
    if (!proactiveReady) return
    const syncBriefing = () => {
      void fetchCurrentBriefing()
        .then((b) => {
          if (!b) return
          setBriefingState(b.ambientState)
          setPendingCount(b.pulse.pendingDecisions)
        })
        .catch(() => {})
    }
    syncBriefing()
    window.addEventListener('papa:briefing-refresh', syncBriefing)
    return () => window.removeEventListener('papa:briefing-refresh', syncBriefing)
  }, [proactiveReady])

  const handleBriefingChange = useCallback((b: ProactiveBriefing | null) => {
    if (!b) return
    setBriefingState(b.ambientState)
    setPendingCount(b.pulse.pendingDecisions)
  }, [])

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
  }, [])

  const handleDemoScenario = useCallback(
    (id: DemoScenarioId) => {
      void import('../shared/proactive/api')
        .then(({ runDemoScenario }) => runDemoScenario(id))
        .then(() => {
          window.dispatchEvent(new Event('papa:briefing-refresh'))
          window.dispatchEvent(new Event('papa:goals-refresh'))
          window.dispatchEvent(new Event('papa:conversations-refresh'))
          window.dispatchEvent(new Event('papa:attention-refresh'))
          window.dispatchEvent(new Event('papa:study-refresh'))
          window.dispatchEvent(new Event('papa:expenses-refresh'))
          window.dispatchEvent(new Event('papa:calendar-refresh'))
          window.dispatchEvent(new Event('papa:outbound-refresh'))
          window.dispatchEvent(new Event('papa:ai-usage-refresh'))
          window.dispatchEvent(new Event('papa:demo-reset'))
          navigate('/')
          const nextCanvas =
            id === 'study-calendar-triage'
              ? 'study'
              : id === 'expense-budget-guard'
                ? 'expenses'
                : id === 'mcp-hitl-safety'
                  ? 'hub'
                  : id === 'adaptive-watcher-memory'
                    ? 'ops'
                    : null
          if (nextCanvas) {
            setActiveCanvas(nextCanvas)
            window.setTimeout(
              () =>
                window.dispatchEvent(
                  new CustomEvent('papa:select-canvas', { detail: { tab: nextCanvas } }),
                ),
              0,
            )
          }
        })
        .catch((error: unknown) => {
          pushToast({
            title: 'Không thể chạy kịch bản Demo',
            detail: error instanceof Error ? error.message : 'Vui lòng thử lại.',
            tone: 'danger',
            durationMs: 4500,
          })
        })
    },
    [pushToast],
  )

  useEffect(() => {
    const accountId = session?.account?.id ?? null
    if (onboardingAccount.current !== accountId) {
      onboardingAccount.current = accountId
      setOnboardingMode('auto')
    }
  }, [session?.account?.id])

  useEffect(() => {
    const open = () => setOnboardingMode('open')
    window.addEventListener(openOnboardingEvent, open)
    return () => window.removeEventListener(openOnboardingEvent, open)
  }, [])

  if (path === '/tai-khoan/da-xoa') {
    return (
      <Suspense
        fallback={
          <main className="narrow auth-page">
            <p role="status">Đang tải…</p>
          </main>
        }
      >
        <AccountDeletionStatus />
      </Suspense>
    )
  }
  if (!session) {
    return (
      <main className="narrow auth-page">
        {sessionError ? (
          <>
            <p role="alert">Chưa kiểm tra được phiên đăng nhập.</p>
            <button onClick={refreshSession}>Thử lại</button>
          </>
        ) : (
          <p role="status">Đang khôi phục phiên…</p>
        )}
      </main>
    )
  }

  if (path === '/dang-nhap' || (session.required && !session.account)) {
    return (
      <LoginPage
        available={session.available}
        passwordAvailable={session.passwordAvailable}
        emailLinkAvailable={session.emailLinkAvailable}
        googleAvailable={session.googleAvailable}
        accountEmail={session.account?.email ?? session.account?.username ?? undefined}
        demoMode={demoMode}
      />
    )
  }

  if (session.account && session.policyComplete === false && path !== '/tai-khoan') {
    return (
      <Suspense
        fallback={
          <main className="narrow auth-page">
            <p role="status">Đang tải…</p>
          </main>
        }
      >
        <AccountPolicy version={session.policyVersion ?? ''} onComplete={refreshSession} />
      </Suspense>
    )
  }

  const appointmentId = /^\/ca-nhan\/cuoc-hen\/([a-f0-9-]{36})$/i.exec(path)?.[1]
  const openAppointmentInChat = Boolean(appointmentId && search.get('trong-chat') === '1')
  const overview = path === '/' || openAppointmentInChat
  const homeConversationId = readConversationId(searchStr)

  let screen: ReactNode
  if (overview) {
    screen = (
      <DuetWorkspace
        account={session.account}
        activeCanvas={activeCanvas}
        onSelectCanvas={setActiveCanvas}
        onWorkbenchChange={setActiveWorkbenchTab}
        onBriefingChange={handleBriefingChange}
        chatNode={
          <ChatHome
            key={homeConversationId + ':' + (openAppointmentInChat ? appointmentId : '')}
            conversationId={homeConversationId}
            appointmentId={openAppointmentInChat ? appointmentId : undefined}
          />
        }
      />
    )
  } else if (appointmentId) {
    screen = (
      <div className="page-main narrow calendar-page">
        <div className="actions" style={{ justifyContent: 'space-between', marginBottom: '12px' }}>
          <AppLink to="/ca-nhan" className="case-back">
            ← Về Cá nhân
          </AppLink>
          <AppLink to={`/ca-nhan/cuoc-hen/${appointmentId}?trong-chat=1`} className="case-back">
            Hỏi &amp; xử lý trên Trợ lý →
          </AppLink>
        </div>
        <AppointmentDetailPage id={appointmentId} />
      </div>
    )
  } else if (path === '/hoc-tap') {
    screen = <StudyCanvas standalone />
  } else if (path === '/chi-tieu' || path === '/tai-chinh') {
    screen = <ExpensesCanvas standalone />
  } else if (path === '/ket-noi') {
    screen = <HubCanvas standalone />
  } else if (path === '/hop-thu') {
    screen = <InboxPage />
  } else if (path === '/hoat-dong-nen') {
    screen = <OpsPage />
  } else if (path === '/ca-nhan') {
    screen = <Calendar account={session.account} />
  } else if (path === '/tai-khoan' && session.account) {
    screen = <AccountSettings session={session} refresh={refreshSession} />
  } else if (path === '/tai-khoan') {
    screen = (
      <div className="page-main narrow auth-page">
        <section className="panel papa-local-account-card" aria-labelledby="local-account-title">
          <div className="briefing-card-meta">
            <span className="papa-pill papa-pill-primary">Chế độ cục bộ / Sandbox Demo</span>
          </div>
          <h1 id="local-account-title">Chế độ cục bộ / Sandbox Demo</h1>
          <p className="papa-card-desc">
            Phiên hiện tại đang chạy không yêu cầu đăng nhập tài khoản. Bạn có thể quay về Trợ lý,
            cấu hình nhà cung cấp AI &amp; MCP, hoặc đăng nhập để quản lý phiên và đồng bộ dữ liệu
            riêng.
          </p>
          <div className="papa-row-actions">
            <AppLink to="/dang-nhap" className="primary-link">
              Đăng nhập
            </AppLink>
            <AppLink to="/ket-noi" className="secondary-link">
              Kết nối &amp; BYOK
            </AppLink>
            <AppLink to="/" className="secondary-link">
              Về Trợ lý
            </AppLink>
          </div>
        </section>
      </div>
    )
  } else if (path.startsWith('/viec/')) {
    screen = <Case id={path.slice('/viec/'.length)} />
  } else {
    screen = (
      <div className="page-main narrow">
        <h1>Không tìm thấy trang</h1>
        <AppLink to="/" className="case-back">
          Về Trang chủ
        </AppLink>
      </div>
    )
  }

  const showOnboarding = Boolean(
    session.account &&
    session.policyComplete !== false &&
    path !== '/tai-khoan' &&
    (onboardingMode === 'open' ||
      (onboardingMode === 'auto' &&
        (returningToOnboarding ||
          (!demoMode && shouldAutoOpenOnboarding(session.account.id, path, searchStr))))),
  )

  return (
    <AppShell
      key={session.account?.id}
      path={path}
      chat={overview}
      account={session.account}
      googleAvailable={session.googleAvailable}
      onOpenOnboarding={session.account ? () => setOnboardingMode('open') : undefined}
      proactiveReady={proactiveReady}
      ambientState={briefingState}
      pendingCount={pendingCount}
      sseConnected={sse.connected}
      theme={theme}
      onToggleTheme={toggleTheme}
      onOpenCommandBar={() => {
        setAmbientOpen(false)
        setCommandOpen(true)
      }}
      ambientOpen={ambientOpen}
      onToggleAmbient={() => setAmbientOpen((prev) => !prev)}
      onCloseAmbient={() => setAmbientOpen(false)}
      activeConversationId={homeConversationId}
      activeWorkbenchTab={activeWorkbenchTab}
      demoSlot={
        isDemoAccount ? (
          <Suspense fallback={null}>
            <DemoMissionDrawer sidebar onSelectCanvas={setActiveCanvas} />
          </Suspense>
        ) : undefined
      }
    >
      <Suspense
        fallback={
          <div className="page-main narrow">
            <p role="status">Đang tải…</p>
          </div>
        }
      >
        {screen}
      </Suspense>

      <CommandBar
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        demoMode={isDemoAccount}
        proactiveReady={proactiveReady}
        onToggleTheme={toggleTheme}
        onOpenAmbient={() => setAmbientOpen(true)}
        onSelectCanvas={setActiveCanvas}
        onRunDemoScenario={isDemoAccount ? handleDemoScenario : undefined}
      />

      {session.account && (
        <OnboardingPermissions
          open={showOnboarding}
          accountId={session.account.id}
          onClose={() => setOnboardingMode('closed')}
        />
      )}
    </AppShell>
  )
}

export function App() {
  return (
    <UndoToastProvider>
      <ConfirmDialogProvider>
        <AppContent />
      </ConfirmDialogProvider>
    </UndoToastProvider>
  )
}
