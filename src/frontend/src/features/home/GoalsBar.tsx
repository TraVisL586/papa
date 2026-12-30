import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  createGoal,
  deleteGoal,
  evaluateGoal,
  fetchGoals,
  updateGoal,
} from '../../shared/proactive/api'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import type { GoalPriority, LifeDomain, StandingGoal } from '../../shared/proactive/types'
import { useUndoToast } from '../../shared/proactive/UndoToast'

const DOMAIN_OPTIONS: { id: LifeDomain; label: string }[] = [
  { id: 'study', label: 'Học tập' },
  { id: 'finance', label: 'Chi tiêu' },
  { id: 'personal', label: 'Cá nhân' },
  { id: 'mcp', label: 'MCP' },
  { id: 'os', label: 'OS' },
  { id: 'system', label: 'Hệ thống' },
]

const SOURCE_OPTIONS = ['study_ics', 'calendar', 'expenses', 'os_notifications', 'mcp'] as const

const SOURCE_LABEL: Record<string, string> = {
  study_ics: 'Học tập .ics',
  calendar: 'Lịch',
  expenses: 'Chi tiêu',
  os_notifications: 'Thông báo OS',
  mcp: 'MCP',
}

function formatShortDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  })
}

function goalBadge(goal: StandingGoal): { label: string; waiting?: boolean; acting?: boolean } {
  if (goal.status === 'paused') return { label: 'Tạm dừng' }
  if (goal.nextCheckAt && Date.parse(goal.nextCheckAt) > Date.now() + 60_000) {
    return { label: `Chờ ${formatShortDate(goal.nextCheckAt)}`, waiting: true }
  }
  if (goal.lastDecision === 'act') return { label: 'Đã đề xuất', acting: true }
  return { label: 'Đang canh' }
}

export function GoalsBar({
  onOpenOps,
  compact = false,
}: {
  onOpenOps?: () => void
  compact?: boolean
}) {
  const { pushToast } = useUndoToast()
  const confirm = useConfirmDialog()
  const [goals, setGoals] = useState<StandingGoal[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [domain, setDomain] = useState<LifeDomain>('study')
  const [priority, setPriority] = useState<GoalPriority>('medium')
  const [linkedSources, setLinkedSources] = useState<string[]>(['study_ics', 'calendar'])

  const load = useCallback(async () => {
    try {
      const rows = await fetchGoals()
      setGoals(rows)
    } catch {
      // Keep prior goals on transient fetch failure.
    }
  }, [])

  useEffect(() => {
    void load()
    const onRefresh = () => void load()
    window.addEventListener('papa:goals-refresh', onRefresh)
    window.addEventListener('papa:briefing-refresh', onRefresh)
    return () => {
      window.removeEventListener('papa:goals-refresh', onRefresh)
      window.removeEventListener('papa:briefing-refresh', onRefresh)
    }
  }, [load])

  const activeGoals = goals.filter((g) => g.status !== 'completed')
  const selectedGoal = activeGoals.find((g) => g.id === selectedId) ?? null

  function toggleSource(src: string) {
    setLinkedSources((prev) =>
      prev.includes(src) ? prev.filter((item) => item !== src) : [...prev, src],
    )
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    if (!title.trim()) return
    setBusyId('create')
    try {
      const created = await createGoal({
        title: title.trim(),
        description: description.trim(),
        domain,
        priority,
        linkedSources,
        contextNotes: '',
      })
      setTitle('')
      setDescription('')
      setCreating(false)
      setSelectedId(created.id)
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:goals-refresh'))
      pushToast({
        title: 'Đã thêm mục tiêu thường trực',
        detail: created.title,
        tone: 'emerald',
        durationMs: 3800,
      })
    } catch (error) {
      pushToast({
        title: 'Chưa tạo được mục tiêu',
        detail: (error as Error).message,
        tone: 'danger',
        durationMs: 4200,
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleEvaluate(goal: StandingGoal) {
    setBusyId(goal.id)
    try {
      const result = await evaluateGoal(goal.id)
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:goals-refresh'))
      const dec = result.decision.decision
      const label =
        dec === 'act'
          ? 'Đã tạo đề xuất mới trong Briefing'
          : dec === 'wait_until'
            ? 'Đã tự hẹn lịch kiểm tra lại'
            : 'Chưa cần làm phiền (giữ im lặng)'
      pushToast({
        title: `${goal.title}: ${label}`,
        detail: result.decision.reason,
        tone: dec === 'act' ? 'emerald' : 'warn',
        durationMs: 4500,
      })
      await load()
    } catch (error) {
      pushToast({
        title: 'Chưa đánh giá được mục tiêu',
        detail: (error as Error).message,
        tone: 'danger',
        durationMs: 4200,
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleTogglePause(goal: StandingGoal) {
    setBusyId(goal.id)
    try {
      await updateGoal(goal.id, { status: goal.status === 'paused' ? 'active' : 'paused' })
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await load()
    } catch (error) {
      pushToast({
        title: 'Chưa cập nhật được trạng thái mục tiêu',
        detail: error instanceof Error ? error.message : 'Vui lòng thử lại.',
        tone: 'danger',
        durationMs: 4200,
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(goal: StandingGoal) {
    const ok = await confirm({
      title: `Xóa mục tiêu "${goal.title}"?`,
      body: 'PAPA sẽ ngừng theo dõi và đánh giá nền mục tiêu này.',
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    setBusyId(goal.id)
    try {
      await deleteGoal(goal.id)
      setSelectedId(null)
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await load()
    } catch (error) {
      pushToast({
        title: 'Chưa xóa được mục tiêu',
        detail: error instanceof Error ? error.message : 'Vui lòng thử lại.',
        tone: 'danger',
        durationMs: 4200,
      })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div
      className={compact ? 'goals-bar goals-bar-compact' : 'goals-bar'}
      aria-label="Mục tiêu thường trực"
      data-demo-goals="true"
    >
      <div className="goals-bar-head">
        <span className="goals-bar-label">Mục tiêu đang canh ({activeGoals.length})</span>
        <div className="papa-row-actions">
          {onOpenOps && activeGoals.length > 0 && (
            <button type="button" className="papa-btn-sm papa-btn-ghost" onClick={onOpenOps}>
              Quản lý
            </button>
          )}
          <button
            type="button"
            className="secondary papa-btn-sm"
            aria-expanded={creating}
            onClick={() => {
              setCreating((prev) => !prev)
              setSelectedId(null)
            }}
          >
            {creating ? 'Đóng' : '+ Mục tiêu'}
          </button>
        </div>
      </div>

      {activeGoals.length > 0 && (
        <div className="goals-scroll" role="list">
          {activeGoals.map((goal) => {
            const badge = goalBadge(goal)
            const selected = selectedId === goal.id
            return (
              <div key={goal.id} role="listitem" className="goal-pill-item">
                <button
                  type="button"
                  className="goal-pill"
                  data-selected={selected ? 'true' : undefined}
                  aria-expanded={selected}
                  onClick={() => {
                    setCreating(false)
                    setSelectedId((prev) => (prev === goal.id ? null : goal.id))
                  }}
                >
                  <span>{goal.title}</span>
                  <span
                    className="goal-wait-badge"
                    data-waiting={badge.waiting ? 'true' : undefined}
                    data-acting={badge.acting ? 'true' : undefined}
                  >
                    {badge.label}
                  </span>
                </button>
              </div>
            )
          })}
        </div>
      )}

      {creating && (
        <form className="goal-popover papa-form" onSubmit={(e) => void handleCreate(e)}>
          <div className="goal-detail-head">
            <h3>Tạo mục tiêu dài hạn mới</h3>
          </div>
          <label className="papa-field">
            <span>Tên mục tiêu</span>
            <input
              type="text"
              required
              maxLength={160}
              placeholder="Ví dụ: Theo dõi deadline Gói 6 & ôn thi giữa kỳ"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <div className="papa-form-grid">
            <label className="papa-field">
              <span>Lĩnh vực</span>
              <select value={domain} onChange={(e) => setDomain(e.target.value as LifeDomain)}>
                {DOMAIN_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="papa-field">
              <span>Ưu tiên</span>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as GoalPriority)}
              >
                <option value="high">Cao</option>
                <option value="medium">Trung bình</option>
                <option value="low">Thấp</option>
              </select>
            </label>
          </div>
          <label className="papa-field">
            <span>Tiêu chí cần canh (tùy chọn)</span>
            <textarea
              rows={2}
              maxLength={1000}
              placeholder="PAPA sẽ tự tổng hợp chứng cứ, quyết định lên tiếng hay hẹn chờ kiểm tra lại."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <div className="papa-field">
            <span>Nguồn bằng chứng liên kết</span>
            <div className="papa-model-chips">
              {SOURCE_OPTIONS.map((src) => {
                const active = linkedSources.includes(src)
                return (
                  <button
                    key={src}
                    type="button"
                    className="papa-model-chip"
                    aria-pressed={active}
                    data-recommended={active ? 'true' : undefined}
                    onClick={() => toggleSource(src)}
                  >
                    {active ? '✓ ' : ''}
                    {SOURCE_LABEL[src] ?? src}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="papa-row-actions">
            <button type="submit" disabled={busyId === 'create'}>
              {busyId === 'create' ? 'Đang lưu…' : 'Lưu mục tiêu'}
            </button>
            <button type="button" className="secondary" onClick={() => setCreating(false)}>
              Hủy
            </button>
          </div>
        </form>
      )}

      {selectedGoal && (
        <div className="goal-popover" role="region" aria-label={`Chi tiết ${selectedGoal.title}`}>
          <div className="goal-detail-head">
            <div className="papa-row-main">
              <h3>{selectedGoal.title}</h3>
              <div className="briefing-card-meta">
                <span className="papa-pill papa-domain-pill" data-domain={selectedGoal.domain}>
                  {selectedGoal.domain}
                </span>
                <span className="papa-pill papa-pill-mono">
                  {selectedGoal.nextCheckAt
                    ? `Kiểm tra lại: ${formatShortDate(selectedGoal.nextCheckAt)}`
                    : 'Đánh giá tức thì'}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="papa-undo-dismiss"
              aria-label="Đóng chi tiết mục tiêu"
              onClick={() => setSelectedId(null)}
            >
              ×
            </button>
          </div>
          {selectedGoal.description && (
            <p className="goal-detail-reason">{selectedGoal.description}</p>
          )}
          {selectedGoal.lastReason && (
            <p className="goal-detail-reason">
              <strong>Đánh giá gần nhất ({selectedGoal.lastDecision ?? '—'}):</strong>{' '}
              {selectedGoal.lastReason}
            </p>
          )}
          <div className="papa-row-actions">
            <button
              type="button"
              disabled={busyId === selectedGoal.id}
              onClick={() => void handleEvaluate(selectedGoal)}
            >
              {busyId === selectedGoal.id ? 'Đang đánh giá…' : 'Đánh giá ngay'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busyId === selectedGoal.id}
              onClick={() => void handleTogglePause(selectedGoal)}
            >
              {selectedGoal.status === 'paused' ? 'Tiếp tục' : 'Tạm dừng'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busyId === selectedGoal.id}
              onClick={() => void handleDelete(selectedGoal)}
            >
              Xóa
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
