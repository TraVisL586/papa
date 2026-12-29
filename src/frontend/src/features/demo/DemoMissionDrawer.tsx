import { useState } from 'react'
import { navigate } from '../../app/router'
import { resetDemoAccount, runDemoScenario } from '../../shared/proactive/api'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import type { DemoScenarioId } from '../../shared/proactive/types'
import { useUndoToast } from '../../shared/proactive/UndoToast'
import { Icon } from '../../shared/ui/Icon'

interface DemoMission {
  id: DemoScenarioId
  titleEn: string
  titleVi: string
  descEn: string
  descVi: string
  route: string
  canvas?: 'shopping' | 'finance' | 'calendar' | 'workshop' | 'ops'
}

const MISSIONS: DemoMission[] = [
  {
    id: 'proactive-triage',
    titleEn: 'Proactive Inbox & Ripple Triage',
    titleVi: 'Tổng hợp chủ động & Duyệt theo lô',
    descEn:
      'Triggers a cashflow shortfall ripple + 72h repayment L1 batch cards + silent log proof.',
    descVi: 'Tạo cảnh báo hụt ngân sách liên miền + thẻ L1 duyệt theo lô + bằng chứng im lặng.',
    route: '/',
    canvas: 'finance',
  },
  {
    id: 'genui-shopping',
    titleEn: 'Duet Shopping & L2 Auto-Undo',
    titleVi: 'Duet Mua sắm & Tự xử lý kèm Hoàn tác',
    descEn:
      'Seeds a brownie cart with an L2 branch restock swap and active 24h Undo handle via SSE.',
    descVi: 'Tạo giỏ brownie kèm đổi chi nhánh tự động L2 và nút Hoàn tác 24h đẩy qua SSE.',
    route: '/',
    canvas: 'shopping',
  },
  {
    id: 'hitl-calendar',
    titleEn: 'Quiet Hours, Live Call & L3 Safety',
    titleVi: 'Giờ yên lặng, Cuộc gọi khẩn & Khóa L3',
    descEn:
      'Shows meeting deferral, urgent rain departure breakthrough, and hard-locked L3 confirmation.',
    descVi: 'Hiển thị hoãn khi đang họp, báo gấp trời mưa và thẻ khóa cứng L3 ghi lịch ngoài.',
    route: '/',
    canvas: 'calendar',
  },
  {
    id: 'adaptive-memory',
    titleEn: 'Memory Cascade & Earned Autonomy',
    titleVi: 'Lan truyền bộ nhớ & Tự chủ tích lũy',
    descEn: 'Seeds baking preference memory + matched workshop card + L1→L2 promotion offer.',
    descVi: 'Tạo sở thích làm bánh + gợi ý sự kiện phù hợp + đề nghị nâng quyền L1→L2.',
    route: '/',
    canvas: 'workshop',
  },
]

export default function DemoMissionDrawer({
  onSelectCanvas,
}: {
  onSelectCanvas?: (tab: 'shopping' | 'finance' | 'calendar' | 'workshop' | 'ops') => void
}) {
  const { pushToast } = useUndoToast()
  const confirm = useConfirmDialog()
  const [open, setOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<DemoScenarioId | null>(null)

  async function runMission(mission: DemoMission) {
    setBusyId(mission.id)
    try {
      await runDemoScenario(mission.id)
      setActiveId(mission.id)
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:attention-refresh'))
      window.dispatchEvent(new Event('papa:cart-refresh'))
      window.dispatchEvent(new Event('papa:wallet-refresh'))
      window.dispatchEvent(new Event('papa:calendar-refresh'))
      navigate(mission.route)
      if (mission.canvas && onSelectCanvas) onSelectCanvas(mission.canvas)
      pushToast({
        title: `Đã chạy: ${mission.titleVi}`,
        detail: mission.titleEn,
        tone: 'emerald',
        durationMs: 4500,
      })
    } catch (error) {
      pushToast({
        title: 'Không thể chạy kịch bản Demo',
        detail: (error as Error).message,
        tone: 'danger',
        durationMs: 4500,
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleReset() {
    const ok = await confirm({
      title: 'Đặt lại dữ liệu Demo? · Reset Demo?',
      body: 'Xóa toàn bộ tín hiệu, biên lai L2 và kịch bản mẫu chỉ trong tài khoản sandbox demo@papa.local.',
      confirmLabel: 'Đặt lại Demo',
      cancelLabel: 'Hủy',
    })
    if (!ok) return
    setBusyId('reset')
    try {
      await resetDemoAccount()
      setActiveId(null)
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:attention-refresh'))
      window.dispatchEvent(new Event('papa:cart-refresh'))
      window.dispatchEvent(new Event('papa:wallet-refresh'))
      window.dispatchEvent(new Event('papa:calendar-refresh'))
      pushToast({
        title: 'Đã đặt lại môi trường Demo',
        detail: 'Sandbox demo@papa.local đã sạch dữ liệu.',
        tone: 'emerald',
        durationMs: 4000,
      })
    } catch {
      pushToast({ title: 'Chưa thể đặt lại Demo', tone: 'danger', durationMs: 4000 })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <button
        type="button"
        className="demo-fab"
        aria-expanded={open}
        data-demo-launcher="true"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Icon name="sparkles" />
        <span>Demo Missions</span>
      </button>

      {open && (
        <aside className="demo-drawer" aria-label="Interactive Demo Missions">
          <div className="demo-drawer-head">
            <div>
              <h2>Interactive Demo · Sandbox</h2>
              <p>Isolated account demo@papa.local · 4 guided scenarios</p>
            </div>
            <button
              type="button"
              className="papa-undo-dismiss"
              aria-label="Close Demo Drawer"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </div>

          <div className="demo-mission-list">
            {MISSIONS.map((mission, idx) => (
              <div
                key={mission.id}
                className="demo-mission-card"
                data-active={activeId === mission.id ? 'true' : undefined}
              >
                <div className="demo-mission-title">
                  <strong>
                    {idx + 1}. {mission.titleEn}
                  </strong>
                </div>
                <p style={{ color: 'var(--ink-primary)', fontWeight: 500 }}>{mission.titleVi}</p>
                <p>{mission.descEn}</p>
                <p>{mission.descVi}</p>
                <div className="demo-mission-foot">
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void runMission(mission)}
                  >
                    {busyId === mission.id ? 'Đang chạy…' : 'Run Scenario'}
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="demo-drawer-footer">
            <span className="source-label source-label-sandbox">
              <span className="source-label-dot" aria-hidden="true" />
              <strong>Sandbox</strong>
            </span>
            <button
              type="button"
              className="secondary"
              disabled={busyId !== null}
              style={{ fontSize: '0.78rem' }}
              onClick={() => void handleReset()}
            >
              {busyId === 'reset' ? 'Đang đặt lại…' : 'Reset Demo'}
            </button>
          </div>
        </aside>
      )}
    </>
  )
}
