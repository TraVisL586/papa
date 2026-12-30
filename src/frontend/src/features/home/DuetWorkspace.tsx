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
import type { Account } from '../auth/account'
import type { ProactiveBriefing } from '../../shared/proactive/types'
import { Icon } from '../../shared/ui/Icon'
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

const WORKBENCH_TABS: {
  id: CanvasTab
  label: string
  icon: 'bell' | 'calendar' | 'tag' | 'wallet' | 'settings' | 'clock'
}[] = [
  { id: 'briefing', label: 'Đề xuất', icon: 'bell' },
  { id: 'study', label: 'Học tập', icon: 'tag' },
  { id: 'calendar', label: 'Lịch', icon: 'calendar' },
  { id: 'expenses', label: 'Chi tiêu', icon: 'wallet' },
  { id: 'hub', label: 'Kết nối', icon: 'settings' },
  { id: 'ops', label: 'Tự chủ', icon: 'clock' },
]

export function DuetWorkspace({
  chatNode,
  account,
  activeCanvas,
  onSelectCanvas,
  onWorkbenchChange,
  onBriefingChange,
}: {
  chatNode: ReactNode
  account?: Account | null
  activeCanvas: Exclude<CanvasTab, 'briefing'>
  onSelectCanvas: (tab: Exclude<CanvasTab, 'briefing'>) => void
  onWorkbenchChange?: (tab: CanvasTab | null) => void
  onBriefingChange?: (briefing: ProactiveBriefing | null) => void
}) {
  const [workbenchTab, setWorkbenchTab] = useState<CanvasTab | null>(null)

  const setTab = useCallback(
    (next: CanvasTab | null) => {
      setWorkbenchTab(next)
      if (next && next !== 'briefing') onSelectCanvas(next)
    },
    [onSelectCanvas],
  )

  useEffect(() => {
    onWorkbenchChange?.(workbenchTab)
  }, [onWorkbenchChange, workbenchTab])

  useEffect(() => {
    return () => {
      onWorkbenchChange?.(null)
    }
  }, [onWorkbenchChange])

  useEffect(() => {
    const onSelect = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: CanvasTab }>).detail?.tab
      if (!tab) return
      setTab(tab)
    }
    const onOpenBriefing = () => setTab('briefing')
    const onToggle = () => {
      setWorkbenchTab((prev) => (prev ? null : activeCanvas || 'briefing'))
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector('dialog[open]') &&
        workbenchTab
      ) {
        setTab(null)
      }
    }
    window.addEventListener('papa:select-canvas', onSelect)
    window.addEventListener('papa:open-briefing', onOpenBriefing)
    window.addEventListener('papa:toggle-workbench', onToggle)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('papa:select-canvas', onSelect)
      window.removeEventListener('papa:open-briefing', onOpenBriefing)
      window.removeEventListener('papa:toggle-workbench', onToggle)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [activeCanvas, setTab, workbenchTab])

  function renderWorkbench(tab: CanvasTab) {
    if (tab === 'briefing') {
      return (
        <LivingBriefing
          mode="drawer"
          onBriefingChange={onBriefingChange}
          onSelectCanvas={(next) => setTab(next)}
        />
      )
    }
    return (
      <Suspense
        fallback={
          <p role="status" className="papa-empty">
            Đang mở ngăn công cụ…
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

  const enhancedChat = isValidElement(chatNode)
    ? cloneElement(
        chatNode as ReactElement<{
          headerSlot?: ReactNode
          onSelectCanvas?: (tab: Exclude<CanvasTab, 'briefing'>) => void
          onOpenBriefing?: () => void
        }>,
        {
          headerSlot: (
            <div className="harness-whisper-wrap">
              <LivingBriefing
                mode="whisper"
                onBriefingChange={onBriefingChange}
                onSelectCanvas={(next) => setTab(next)}
                onOpenDrawer={() => setTab('briefing')}
              />
            </div>
          ),
          onSelectCanvas: (tab) => setTab(tab),
          onOpenBriefing: () => setTab('briefing'),
        },
      )
    : chatNode

  return (
    <div className="harness-workspace" data-workbench={workbenchTab ? 'open' : 'closed'}>
      <section className="harness-chat-pane" aria-label="Khung chat chính">
        {enhancedChat}
      </section>

      {workbenchTab && (
        <aside className="harness-workbench" aria-label="Ngăn công cụ PAPA">
          <div className="harness-workbench-head">
            <div className="harness-tab-strip" role="tablist" aria-label="Chọn ngăn công cụ">
              {WORKBENCH_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={workbenchTab === tab.id}
                  className="harness-tab"
                  onClick={() => setTab(tab.id)}
                >
                  <Icon name={tab.icon} />
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="harness-icon-btn harness-wb-close"
              aria-label="Đóng ngăn công cụ"
              title="Đóng (Esc)"
              onClick={() => setTab(null)}
            >
              <Icon name="close" />
            </button>
          </div>
          <div className="harness-workbench-body">{renderWorkbench(workbenchTab)}</div>
        </aside>
      )}
    </div>
  )
}
