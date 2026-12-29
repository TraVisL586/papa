import {
  cloneElement,
  isValidElement,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { navigate } from '../../app/router'
import type { Account } from '../auth/account'
import { fetchChatConversations, fetchGoals, fetchRpdBudget } from '../../shared/proactive/api'
import type { LayoutMode } from '../../shared/layout/useLayoutMode'
import type {
  ChatConversationSummary,
  ProactiveBriefing,
  RpdBudgetStatus,
  StandingGoal,
} from '../../shared/proactive/types'
import { Icon } from '../../shared/ui/Icon'
import { newHomeChatHref } from './ChatHome'
import { LivingBriefing } from './LivingBriefing'

export type CanvasTab = 'calendar' | 'study' | 'expenses' | 'hub' | 'ops' | 'briefing'

const Calendar = lazy(() =>
  import('../appointments/Calendar').then((mod) => ({ default: mod.Calendar })),
)
const StudyCanvas = lazy(() =>
  import('../study/StudyCanvas').then((mod) => ({ default: mod.StudyCanvas })),
)
const ExpensesCanvas = lazy(() =>
  import('../expenses/ExpensesCanvas').then((mod) => ({ default: mod.ExpensesCanvas })),
)
const HubCanvas = lazy(() => import('../hub/HubCanvas').then((mod) => ({ default: mod.HubCanvas })))
const OpsPage = lazy(() => import('../ops/OpsPage').then((mod) => ({ default: mod.OpsPage })))

const CANVAS_TABS: {
  id: Exclude<CanvasTab, 'briefing'>
  label: string
  icon: 'calendar' | 'inbox' | 'wallet' | 'settings' | 'clock'
}[] = [
  { id: 'calendar', label: 'Lịch', icon: 'calendar' },
  { id: 'study', label: 'Học tập', icon: 'inbox' },
  { id: 'expenses', label: 'Chi tiêu', icon: 'wallet' },
  { id: 'hub', label: 'Kết nối', icon: 'settings' },
  { id: 'ops', label: 'Mục tiêu & Ops', icon: 'clock' },
]

export function DuetWorkspace({
  chatNode,
  account,
  layoutMode = 'canvas',
  activeCanvas,
  onSelectCanvas,
  onBriefingChange,
}: {
  chatNode: ReactNode
  account?: Account | null
  layoutMode?: LayoutMode
  activeCanvas: Exclude<CanvasTab, 'briefing'>
  onSelectCanvas: (tab: Exclude<CanvasTab, 'briefing'>) => void
  onBriefingChange?: (briefing: ProactiveBriefing | null) => void
}) {
  const [drawerTab, setDrawerTab] = useState<CanvasTab | null>(null)
  const [railOpen, setRailOpen] = useState(true)
  const [splitRightOpen, setSplitRightOpen] = useState(true)
  const [goals, setGoals] = useState<StandingGoal[]>([])
  const [conversations, setConversations] = useState<ChatConversationSummary[]>([])
  const [rpd, setRpd] = useState<RpdBudgetStatus | null>(null)

  const loadRail = useCallback(async () => {
    const [g, c, b] = await Promise.all([
      fetchGoals().catch(() => [] as StandingGoal[]),
      fetchChatConversations().catch(() => [] as ChatConversationSummary[]),
      fetchRpdBudget().catch(() => null),
    ])
    setGoals(g.filter((item) => item.status !== 'completed'))
    setConversations(c)
    setRpd(b)
  }, [])

  useEffect(() => {
    void loadRail()
    const onRefresh = () => void loadRail()
    window.addEventListener('papa:goals-refresh', onRefresh)
    window.addEventListener('papa:conversations-refresh', onRefresh)
    window.addEventListener('papa:rpd-refresh', onRefresh)
    window.addEventListener('papa:briefing-refresh', onRefresh)
    return () => {
      window.removeEventListener('papa:goals-refresh', onRefresh)
      window.removeEventListener('papa:conversations-refresh', onRefresh)
      window.removeEventListener('papa:rpd-refresh', onRefresh)
      window.removeEventListener('papa:briefing-refresh', onRefresh)
    }
  }, [loadRail])

  const openCanvas = useCallback(
    (tab: CanvasTab) => {
      if (tab !== 'briefing') onSelectCanvas(tab)
      if (layoutMode === 'split' && tab !== 'briefing') {
        setSplitRightOpen(true)
        setDrawerTab(null)
      } else {
        setDrawerTab(tab)
      }
    },
    [layoutMode, onSelectCanvas],
  )

  useEffect(() => {
    const onSelect = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: CanvasTab }>).detail?.tab
      if (!tab) return
      openCanvas(tab)
    }
    const onOpenBriefing = () => setDrawerTab('briefing')
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && drawerTab) setDrawerTab(null)
    }
    window.addEventListener('papa:select-canvas', onSelect)
    window.addEventListener('papa:open-briefing', onOpenBriefing)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('papa:select-canvas', onSelect)
      window.removeEventListener('papa:open-briefing', onOpenBriefing)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [drawerTab, openCanvas])

  function renderCanvasContent(tab: CanvasTab) {
    if (tab === 'briefing') {
      return (
        <LivingBriefing
          mode="drawer"
          onBriefingChange={onBriefingChange}
          onSelectCanvas={(next) => openCanvas(next)}
        />
      )
    }
    return (
      <Suspense
        fallback={
          <p role="status" className="papa-empty">
            Đang mở công cụ…
          </p>
        }
      >
        {tab === 'calendar' && <Calendar account={account} embedded />}
        {tab === 'study' && <StudyCanvas />}
        {tab === 'expenses' && <ExpensesCanvas />}
        {tab === 'hub' && <HubCanvas />}
        {tab === 'ops' && <OpsPage embedded />}
      </Suspense>
    )
  }

  function enhanceChat(extra: { headerSlot?: ReactNode; inlineStreamSlot?: ReactNode }): ReactNode {
    if (!isValidElement(chatNode)) return chatNode
    return cloneElement(
      chatNode as ReactElement<{
        headerSlot?: ReactNode
        inlineStreamSlot?: ReactNode
        onSelectCanvas?: (tab: Exclude<CanvasTab, 'briefing'>) => void
        onOpenBriefing?: () => void
      }>,
      {
        ...extra,
        onSelectCanvas: (tab) => openCanvas(tab),
        onOpenBriefing: () => openCanvas('briefing'),
      },
    )
  }

  const rpdLabel = rpd ? `${rpd.usedToday}/${rpd.dailyBudget} RPD` : null

  return (
    <div
      className="stage-shell"
      data-layout={layoutMode}
      data-rail={railOpen ? 'open' : 'closed'}
      data-split-right={splitRightOpen ? 'open' : 'closed'}
      data-drawer={drawerTab ? 'open' : 'closed'}
    >
      {/* ---------- Layout A: Slim Collapsible Left Rail ---------- */}
      {layoutMode === 'canvas' && (
        <aside className="stage-rail" aria-label="Thanh điều hướng nhanh">
          <div className="stage-rail-top">
            <button
              type="button"
              className="stage-new-chat"
              onClick={() => navigate(newHomeChatHref())}
            >
              <Icon name="plus" />
              <span>Chat mới</span>
            </button>
            <button
              type="button"
              className="papa-icon-btn stage-rail-toggle"
              aria-label={railOpen ? 'Thu gọn thanh bên' : 'Mở thanh bên'}
              onClick={() => setRailOpen((prev) => !prev)}
            >
              <Icon name="sidebar" />
            </button>
          </div>

          <div className="stage-rail-scroll">
            <div className="stage-rail-group">
              <div className="stage-rail-title">Công cụ</div>
              <button
                type="button"
                className="stage-rail-item"
                data-active={drawerTab === 'briefing' ? 'true' : undefined}
                onClick={() => openCanvas('briefing')}
              >
                <Icon name="bell" />
                <span>Đề xuất chủ động</span>
              </button>
              {CANVAS_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className="stage-rail-item"
                  data-active={drawerTab === tab.id ? 'true' : undefined}
                  onClick={() => openCanvas(tab.id)}
                >
                  <Icon name={tab.icon} />
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            {goals.length > 0 && (
              <div className="stage-rail-group">
                <div className="stage-rail-title">Mục tiêu đang canh ({goals.length})</div>
                {goals.slice(0, 4).map((goal) => (
                  <button
                    key={goal.id}
                    type="button"
                    className="stage-rail-item"
                    onClick={() => openCanvas('ops')}
                  >
                    <span className="stage-rail-truncate">{goal.title}</span>
                  </button>
                ))}
              </div>
            )}

            {conversations.length > 0 && (
              <div className="stage-rail-group">
                <div className="stage-rail-title">Gần đây</div>
                {conversations.slice(0, 6).map((conv) => {
                  const id = conv.conversationId
                  return (
                    <button
                      key={id}
                      type="button"
                      className="stage-rail-item"
                      onClick={() => navigate(`/?cuoc-tro-chuyen=${encodeURIComponent(id)}`)}
                    >
                      <span className="stage-rail-truncate">{conv.title}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {rpdLabel && (
            <button
              type="button"
              className="stage-rpd-pill"
              onClick={() => openCanvas('ops')}
              title={`Chat reserve: ${rpd?.chatReserve ?? 0}, còn lại nền: ${rpd?.remainingBackground ?? 0}`}
            >
              <span>Quota ngày</span>
              <strong className="font-mono">{rpdLabel}</strong>
            </button>
          )}
        </aside>
      )}

      {/* ---------- Center Hero Chat Stage ---------- */}
      <div className="stage-center">
        {layoutMode === 'canvas' &&
          enhanceChat({
            headerSlot: (
              <div className="stage-chat-topbar">
                {!railOpen && (
                  <button
                    type="button"
                    className="papa-icon-btn"
                    aria-label="Mở thanh bên"
                    onClick={() => setRailOpen(true)}
                  >
                    <Icon name="sidebar" />
                  </button>
                )}
                <LivingBriefing
                  mode="whisper"
                  onBriefingChange={onBriefingChange}
                  onSelectCanvas={(next) => openCanvas(next)}
                  onOpenDrawer={() => openCanvas('briefing')}
                />
              </div>
            ),
          })}

        {layoutMode === 'stream' &&
          enhanceChat({
            headerSlot: (
              <div className="stream-toolbar" role="toolbar" aria-label="Công cụ nhanh">
                {CANVAS_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    className="secondary papa-btn-sm"
                    onClick={() => openCanvas(tab.id)}
                  >
                    <Icon name={tab.icon} />
                    <span>{tab.label}</span>
                  </button>
                ))}
                {rpdLabel && <span className="papa-pill papa-pill-mono">{rpdLabel}</span>}
              </div>
            ),
            inlineStreamSlot: (
              <LivingBriefing
                mode="inline-stream"
                onBriefingChange={onBriefingChange}
                onSelectCanvas={(next) => openCanvas(next)}
              />
            ),
          })}

        {layoutMode === 'split' &&
          enhanceChat({
            headerSlot: (
              <div className="split-chat-head">
                <LivingBriefing
                  mode="compact-bar"
                  onBriefingChange={onBriefingChange}
                  onSelectCanvas={(next) => openCanvas(next)}
                />
                {!splitRightOpen && (
                  <button
                    type="button"
                    className="secondary papa-btn-sm"
                    onClick={() => setSplitRightOpen(true)}
                  >
                    Mở Canvas
                  </button>
                )}
              </div>
            ),
          })}
      </div>

      {/* ---------- Layout C: Calm Right Split Pane ---------- */}
      {layoutMode === 'split' && splitRightOpen && (
        <section className="stage-split-right" aria-label="Canvas công cụ">
          <div className="duet-canvas-bar" role="tablist" aria-label="Chọn Canvas">
            {CANVAS_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeCanvas === tab.id}
                className="duet-canvas-tab"
                onClick={() => onSelectCanvas(tab.id)}
              >
                <Icon name={tab.icon} />
                <span>{tab.label}</span>
              </button>
            ))}
            <button
              type="button"
              className="papa-icon-btn stage-split-close"
              aria-label="Thu gọn Canvas"
              onClick={() => setSplitRightOpen(false)}
            >
              <Icon name="close" />
            </button>
          </div>
          <div className="duet-canvas-body">{renderCanvasContent(activeCanvas)}</div>
        </section>
      )}

      {/* ---------- On-Demand Right Artifact Sheet (Layout A & B) ---------- */}
      {drawerTab && (layoutMode !== 'split' || drawerTab === 'briefing') && (
        <aside className="stage-artifact-sheet" aria-label="Ngăn công cụ">
          <div className="stage-sheet-head">
            <div className="duet-canvas-bar" role="tablist" aria-label="Chọn nội dung ngăn">
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'briefing'}
                className="duet-canvas-tab"
                onClick={() => setDrawerTab('briefing')}
              >
                <Icon name="bell" />
                <span>Đề xuất</span>
              </button>
              {CANVAS_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === tab.id}
                  className="duet-canvas-tab"
                  onClick={() => openCanvas(tab.id)}
                >
                  <Icon name={tab.icon} />
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="papa-icon-btn"
              aria-label="Đóng ngăn công cụ"
              onClick={() => setDrawerTab(null)}
            >
              <Icon name="close" />
            </button>
          </div>
          <div className="duet-canvas-body">{renderCanvasContent(drawerTab)}</div>
        </aside>
      )}
    </div>
  )
}
