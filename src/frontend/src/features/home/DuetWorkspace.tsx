import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import type { Account } from '../auth/account'
import type { ProactiveBriefing } from '../../shared/proactive/types'
import { Icon } from '../../shared/ui/Icon'
import { LivingBriefing } from './LivingBriefing'

export type CanvasTab = 'shopping' | 'finance' | 'calendar' | 'workshop' | 'ops'

const FinanceStudio = lazy(() =>
  import('../wallet/FinanceStudio').then((mod) => ({ default: mod.FinanceStudio })),
)
const Calendar = lazy(() =>
  import('../appointments/Calendar').then((mod) => ({ default: mod.Calendar })),
)
const WorkshopListPage = lazy(() =>
  import('../workshop/WorkshopPage').then((mod) => ({ default: mod.WorkshopListPage })),
)
const OpsPage = lazy(() => import('../ops/OpsPage').then((mod) => ({ default: mod.OpsPage })))

const CANVAS_TABS: {
  id: CanvasTab
  label: string
  icon: 'bag' | 'wallet' | 'calendar' | 'ticket' | 'clock'
}[] = [
  { id: 'shopping', label: 'Giỏ & Chi tiêu', icon: 'bag' },
  { id: 'finance', label: 'Ví & Dòng tiền', icon: 'wallet' },
  { id: 'calendar', label: 'Lịch hôm nay', icon: 'calendar' },
  { id: 'workshop', label: 'Sự kiện', icon: 'ticket' },
  { id: 'ops', label: 'Tự chủ & Hoàn tác', icon: 'clock' },
]

export function DuetWorkspace({
  chatNode,
  shoppingCanvasNode,
  account,
  activeCanvas,
  onSelectCanvas,
  onBriefingChange,
}: {
  chatNode: ReactNode
  shoppingCanvasNode: ReactNode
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
            <LivingBriefing onBriefingChange={onBriefingChange} onSelectCanvas={switchCanvas} />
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
              {activeCanvas === 'shopping' && shoppingCanvasNode}
              {activeCanvas === 'finance' && <FinanceStudio />}
              {activeCanvas === 'calendar' && <Calendar account={account} />}
              {activeCanvas === 'workshop' && <WorkshopListPage />}
              {activeCanvas === 'ops' && <OpsPage />}
            </Suspense>
          </div>
        </section>
      </div>
    </div>
  )
}
