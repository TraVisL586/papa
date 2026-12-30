import { useEffect, useRef, useState } from 'react'
import { navigate } from '../../app/router'
import { resetDemoAccount, runDemoScenario } from '../../shared/proactive/api'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import type { DemoScenarioId } from '../../shared/proactive/types'
import { useUndoToast } from '../../shared/proactive/UndoToast'
import { Icon } from '../../shared/ui/Icon'

export type V3CanvasTab = 'calendar' | 'study' | 'expenses' | 'hub' | 'ops'

interface DemoMission {
  id: DemoScenarioId
  title: string
  desc: string
  route: string
  canvas: V3CanvasTab
}

const MISSIONS: DemoMission[] = [
  {
    id: 'study-calendar-triage',
    title: '1. Mục tiêu thường trực & lịch .ics',
    desc: 'Nạp mục tiêu có wait_until, deadline CS329/SE373, trích dẫn và hội thoại mẫu.',
    route: '/',
    canvas: 'study',
  },
  {
    id: 'expense-budget-guard',
    title: '2. Cảnh báo ngân sách 88% & hóa đơn',
    desc: 'Giao dịch thực vượt ngưỡng 80% hạn mức và hóa đơn định kỳ sắp đến hạn 48 giờ.',
    route: '/',
    canvas: 'expenses',
  },
  {
    id: 'mcp-hitl-safety',
    title: '3. Giờ yên lặng, L2 Hoàn tác & Khóa L3',
    desc: 'Đệm giờ mưa tự động L2, gợi ý GitHub MCP đúng lúc và khóa cứng gửi tin L3.',
    route: '/',
    canvas: 'hub',
  },
  {
    id: 'adaptive-watcher-memory',
    title: '4. Watcher tùy chỉnh & thăng hạng L1→L2',
    desc: 'Tạo Watcher theo dõi .ics, nhật ký chặn nhiễu và đề xuất lên L2.',
    route: '/',
    canvas: 'ops',
  },
]

export default function DemoMissionDrawer({
  onSelectCanvas,
  sidebar = false,
}: {
  onSelectCanvas?: (tab: V3CanvasTab) => void
  sidebar?: boolean
}) {
  const { pushToast } = useUndoToast()
  const confirm = useConfirmDialog()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<DemoScenarioId | null>(null)
  const [modalError, setModalError] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      setModalError('')
      if (!dialog.open) {
        dialog.showModal()
        closeBtnRef.current?.focus()
      }
    } else if (dialog.open) {
      dialog.close()
      window.setTimeout(() => triggerRef.current?.focus(), 0)
    }
  }, [open])

  async function runMission(mission: DemoMission) {
    setBusyId(mission.id)
    setModalError('')
    try {
      await runDemoScenario(mission.id)
      setActiveId(mission.id)
      setOpen(false)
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
      navigate(mission.route)
      onSelectCanvas?.(mission.canvas)
      window.setTimeout(
        () =>
          window.dispatchEvent(
            new CustomEvent('papa:select-canvas', { detail: { tab: mission.canvas } }),
          ),
        0,
      )
      pushToast({
        title: `Đã chạy: ${mission.title}`,
        tone: 'emerald',
        durationMs: 3800,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Vui lòng thử lại.'
      setModalError(`Không thể chạy kịch bản Demo: ${msg}`)
      pushToast({
        title: 'Không thể chạy kịch bản Demo',
        detail: msg,
        tone: 'danger',
        durationMs: 4500,
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleReset() {
    dialogRef.current?.close()
    setOpen(false)
    triggerRef.current?.focus()
    const ok = await confirm({
      title: 'Đặt lại dữ liệu Demo?',
      body: 'Xóa mục tiêu, tín hiệu, hộp thư, hội thoại và kịch bản mẫu trong tài khoản sandbox demo@papa.local.',
      confirmLabel: 'Đặt lại Demo',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    setBusyId('reset')
    try {
      await resetDemoAccount()
      setActiveId(null)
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
      pushToast({
        title: 'Đã đặt lại môi trường Demo',
        tone: 'emerald',
        durationMs: 3500,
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
        ref={triggerRef}
        type="button"
        className={sidebar ? 'harness-row harness-row-demo' : 'secondary papa-btn-sm'}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-demo-launcher="true"
        onClick={() => setOpen(true)}
      >
        <Icon name="bolt" />
        <span className="harness-row-label">Kịch bản Demo</span>
        <span className="harness-row-meta">Sandbox</span>
      </button>

      <dialog
        ref={dialogRef}
        className="demo-modal-backdrop"
        aria-labelledby="demo-modal-title"
        onCancel={(e) => {
          e.preventDefault()
          setOpen(false)
        }}
      >
        <button
          type="button"
          tabIndex={-1}
          className="papa-dialog-scrim"
          aria-label="Đóng cửa sổ kịch bản Demo"
          onClick={() => setOpen(false)}
        />
        <div className="demo-modal-card">
          <div className="demo-drawer-head">
            <div>
              <h2 id="demo-modal-title">Kịch bản Demo (Sandbox)</h2>
              <p>Tài khoản cô lập demo@papa.local, 4 kịch bản thực tế</p>
            </div>
            <button
              ref={closeBtnRef}
              type="button"
              className="harness-icon-btn"
              aria-label="Đóng"
              onClick={() => setOpen(false)}
            >
              <Icon name="close" />
            </button>
          </div>

          <div className="demo-mission-list">
            {modalError && (
              <p role="alert" className="papa-alert papa-alert-danger demo-modal-error">
                {modalError}
              </p>
            )}
            {MISSIONS.map((mission) => (
              <div
                key={mission.id}
                className="demo-mission-card"
                data-active={activeId === mission.id ? 'true' : undefined}
              >
                <div className="demo-mission-title">
                  <strong>{mission.title}</strong>
                </div>
                <p>{mission.desc}</p>
                <div className="demo-mission-foot">
                  <button
                    type="button"
                    className="papa-btn-sm"
                    disabled={busyId !== null}
                    onClick={() => void runMission(mission)}
                  >
                    {busyId === mission.id ? 'Đang chạy…' : 'Chạy kịch bản'}
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="demo-drawer-footer">
            <span className="source-label source-label-sandbox">
              <strong>Dữ liệu thử nghiệm</strong>
            </span>
            <button
              type="button"
              className="secondary papa-btn-sm"
              disabled={busyId !== null}
              onClick={() => void handleReset()}
            >
              {busyId === 'reset' ? 'Đang đặt lại…' : 'Đặt lại Demo'}
            </button>
          </div>
        </div>
      </dialog>
    </>
  )
}
