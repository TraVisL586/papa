import { useState } from 'react'
import { navigate } from '../../app/router'
import { resetDemoAccount, runDemoScenario } from '../../shared/proactive/api'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import type { DemoScenarioId } from '../../shared/proactive/types'
import { useUndoToast } from '../../shared/proactive/UndoToast'
import { Icon } from '../../shared/ui/Icon'

export type V3CanvasTab = 'calendar' | 'study' | 'expenses' | 'hub' | 'ops'

interface DemoMission {
  id: DemoScenarioId
  titleEn: string
  titleVi: string
  descEn: string
  descVi: string
  route: string
  canvas?: V3CanvasTab
}

const MISSIONS: DemoMission[] = [
  {
    id: 'study-calendar-triage',
    titleEn: 'Standing Goals, Dot Citations & .ics Triage',
    titleVi: 'Mục tiêu thường trực, trích dẫn & lịch .ics',
    descEn: 'Seeds 3 standing goals (with wait_until), epistemic gaps, citations & L1 micro-pills.',
    descVi: 'Nạp 3 mục tiêu (có wait_until), khoảng trống chưa xác minh, trích dẫn & micro-pills.',
    route: '/',
    canvas: 'study',
  },
  {
    id: 'expense-budget-guard',
    titleEn: 'Personal Budget 88% & Bill Guard',
    titleVi: 'Cảnh báo ngân sách 88% & Hóa đơn',
    descEn: 'Seeds real-schema expenses over 80% budget plus a recurring bill due in 48 hours.',
    descVi: 'Tạo giao dịch chi tiêu thực vượt 80% hạn mức và hóa đơn định kỳ sắp đến hạn.',
    route: '/',
    canvas: 'expenses',
  },
  {
    id: 'mcp-hitl-safety',
    titleEn: 'Quiet Hours, Receipts, Connector & L3 Lock',
    titleVi: 'Biên lai Notion 24h, Connector & Khóa L3',
    descEn: '3-line receipts + Undo 24h, just-in-time GitHub hint, and L3 hard-locked confirm.',
    descVi: 'Biên lai 3 dòng kèm Hoàn tác 24h, gợi ý nối GitHub đúng lúc và khóa cứng L3.',
    route: '/',
    canvas: 'hub',
  },
  {
    id: 'adaptive-watcher-memory',
    titleEn: 'Custom Watcher, Silent Log & Promotion',
    titleVi: 'Watcher tùy chỉnh, Chặn nhiễu & Thăng hạng L2',
    descEn: 'Seeds proactive watchers, Why Silent proof entries, and L1→L2 promotion offer.',
    descVi: 'Tạo Watcher, nhật ký chặn nhiễu minh bạch và đề xuất thăng hạng L1→L2.',
    route: '/',
    canvas: 'ops',
  },
]

export default function DemoMissionDrawer({
  onSelectCanvas,
  inline = false,
}: {
  onSelectCanvas?: (tab: V3CanvasTab) => void
  inline?: boolean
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
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:attention-refresh'))
      window.dispatchEvent(new Event('papa:study-refresh'))
      window.dispatchEvent(new Event('papa:expenses-refresh'))
      window.dispatchEvent(new Event('papa:calendar-refresh'))
      window.dispatchEvent(new Event('papa:outbound-refresh'))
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
      body: 'Xóa toàn bộ mục tiêu, tín hiệu, biên lai L2 và kịch bản mẫu chỉ trong tài khoản sandbox demo@papa.local.',
      confirmLabel: 'Đặt lại Demo',
      cancelLabel: 'Hủy',
    })
    if (!ok) return
    setBusyId('reset')
    try {
      await resetDemoAccount()
      setActiveId(null)
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:attention-refresh'))
      window.dispatchEvent(new Event('papa:study-refresh'))
      window.dispatchEvent(new Event('papa:expenses-refresh'))
      window.dispatchEvent(new Event('papa:calendar-refresh'))
      window.dispatchEvent(new Event('papa:outbound-refresh'))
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
    <div className={inline ? 'demo-inline-wrap' : undefined}>
      <button
        type="button"
        className={inline ? 'demo-header-btn' : 'demo-fab'}
        aria-expanded={open}
        data-demo-launcher="true"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Icon name="bolt" />
        <span>Demo</span>
      </button>

      {open && (
        <aside
          className={inline ? 'demo-drawer demo-drawer-top' : 'demo-drawer'}
          aria-label="Interactive Demo Missions"
        >
          <div className="demo-drawer-head">
            <div>
              <h2>Interactive Demo · PAPA v3</h2>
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
                <p className="demo-mission-vi">{mission.titleVi}</p>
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
              className="secondary papa-btn-sm"
              disabled={busyId !== null}
              onClick={() => void handleReset()}
            >
              {busyId === 'reset' ? 'Đang đặt lại…' : 'Reset Demo'}
            </button>
          </div>
        </aside>
      )}
    </div>
  )
}
