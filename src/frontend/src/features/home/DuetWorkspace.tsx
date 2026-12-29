import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import type { Account } from '../auth/account'
import type { ProactiveBriefing } from '../../shared/proactive/types'
import { Icon } from '../../shared/ui/Icon'
import { LivingBriefing } from './LivingBriefing'

export type CanvasTab = 'calendar' | 'study' | 'expenses' | 'hub' | 'ops'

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
  id: CanvasTab
  label: string
  icon: 'calendar' | 'inbox' | 'wallet' | 'settings' | 'clock'
}[] = [
  { id: 'calendar', label: 'Lịch hôm nay', icon: 'calendar' },
  { id: 'study', label: 'Học tập (.ics)', icon: 'inbox' },
  { id: 'expenses', label: 'Chi tiêu', icon: 'wallet' },
  { id: 'hub', label: 'BYOK & MCP', icon: 'settings' },
  { id: 'ops', label: 'Tự chủ & Watchers', icon: 'clock' },
]

export function DuetWorkspace({
  chatNode,
  account,
  activeCanvas,
  onSelectCanvas,
  onBriefingChange,
}: {
  chatNode: ReactNode
  account?: Account | null
  activeCanvas: CanvasTab
  onSelectCanvas: (tab: CanvasTab) => void
  onBriefingChange?: (briefing: ProactiveBriefing | null) => void
}) {
  const [mobilePane, setMobilePane] = useState<'chat' | 'canvas'>('chat')

  useEffect(() => {
    const onSelect = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: CanvasTab }>).detail?.tab
      if (tab && CANVAS_TABS.some((t) => t.id === tab)) {
        onSelectCanvas(tab)
      }
    }
    window.addEventListener('papa:select-canvas', onSelect)
    return () => window.removeEventListener('papa:select-canvas', onSelect)
  }, [onSelectCanvas])

  function switchCanvas(tab: CanvasTab) {
    onSelectCanvas(tab)
    setMobilePane('canvas')
  }

  return (
    <div className="duet-workspace" data-pane={mobilePane}>
      <div className="duet-mobile-tabs" role="group" aria-label="Chuyển vùng làm việc">
        <button
          type="button"
          aria-pressed={mobilePane === 'chat'}
          onClick={() => setMobilePane('chat')}
        >
          Briefing &amp; Chat
        </button>
        <button
          type="button"
          aria-pressed={mobilePane === 'canvas'}
          onClick={() => setMobilePane('canvas')}
        >
          Canvas · {CANVAS_TABS.find((t) => t.id === activeCanvas)?.label}
        </button>
      </div>

      <div className="duet-grid">
        <section className="duet-left-pane" aria-label="Living Briefing và Trợ lý">
          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <LivingBriefing
              onBriefingChange={onBriefingChange}
              onSelectCanvas={switchCanvas as never}
            />
            <div
              style={{
                flex: '1 0 auto',
                display: 'flex',
                flexDirection: 'column',
                minHeight: '22rem',
              }}
            >
              {chatNode}
            </div>
          </div>
        </section>

        <section className="duet-right-pane" aria-label="Live Artifact Canvas">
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
          </div>

          <div className="duet-canvas-body">
            <Suspense
              fallback={
                <p role="status" className="empty">
                  Đang mở Canvas…
                </p>
              }
            >
              {activeCanvas === 'calendar' && <Calendar account={account} />}
              {activeCanvas === 'study' && <StudyCanvas />}
              {activeCanvas === 'expenses' && <ExpensesCanvas />}
              {activeCanvas === 'hub' && <HubCanvas />}
              {activeCanvas === 'ops' && <OpsPage />}
            </Suspense>
          </div>
        </section>
      </div>
    </div>
  )
}
