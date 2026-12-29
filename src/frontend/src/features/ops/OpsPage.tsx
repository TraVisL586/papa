import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  createGoal,
  deleteGoal,
  evaluateGoal,
  fetchGoals,
  fetchSilentLog,
  updateGoal,
} from '../../shared/proactive/api'
import type {
  GoalPriority,
  LifeDomain,
  SilentLogEntry,
  StandingGoal,
} from '../../shared/proactive/types'
import { WatchersPanel } from './WatchersPanel'

const kindLabel = {
  'appointment-reminder': 'Nhắc cuộc hẹn',
  'adaptive-review': 'Cá nhân hóa · Sở thích & thói quen',
}
const stateLabel = {
  queued: 'Đang chờ',
  running: 'Đang chạy',
  completed: 'Đã hoàn tất',
  cancelled: 'Đã dừng',
  failed: 'Chạy lỗi',
}
const reasons: Record<string, string> = {
  'notice-already-sent': 'Hộp thư đã có tin cho lần nhắc này.',
  'appointment-cancelled': 'Cuộc hẹn đã hủy.',
  'appointment-expired': 'Cuộc hẹn đã qua.',
  'appointment-changed': 'Thông tin cuộc hẹn đã đổi.',
  'appointment-plan-updated': 'Đã tính lại phương án đi.',
  'appointment-decision-saved': 'Bạn đã chốt phương án.',
  'appointment-reminder-changed': 'Bạn đã đổi cài đặt nhắc.',
  'appointment-departure-notified': 'Đã báo quá giờ nên xuất phát.',
  'appointment-call-fallback': 'Đã chuyển sang hỗ trợ qua chat.',
  'appointment-retry': 'Sẽ kiểm tra lại.',
  'calendar-disconnected': 'Quyền đọc lịch đã ngắt.',
  'calendar-unavailable': 'Chưa đọc được Calendar. Hệ thống sẽ thử lại.',
  'adaptive-insufficient-evidence': 'Đã xem nhưng chưa đủ bằng chứng lặp lại để lưu.',
  'adaptive-origin-unavailable': 'Đã xem nhưng lượt chat nguồn không còn khả dụng.',
  'adaptive-already-reviewed': 'Đã xem trước đó, chưa có thay đổi mới.',
  'adaptive-reviewed': 'Đã xem nhưng chưa có sở thích mới cần cập nhật.',
  'worker-failed': 'Tiến trình nền gặp lỗi và đã hết lượt thử lại.',
}

const DECISION_LABEL: Record<SilentLogEntry['decision'], string> = {
  notified: 'Đã gửi',
  silent: 'Im lặng',
  deferred_quiet_hours: 'Giờ yên lặng',
  deferred_meeting: 'Đang họp',
  capped_daily_budget: 'Chạm trần ngày',
  cooldown_briefing_only: 'Gộp Briefing',
}

type Job = {
  id: string
  resourceId: string
  resourceLabel?: string | null
  kind: keyof typeof kindLabel
  state: keyof typeof stateLabel
  scheduledAt: string
  updatedAt: string
  reason: string | null
  watchActive: boolean
  delivery: 'notified' | 'silent' | 'none'
  noticePath: string | null
  adaptive?: {
    title: string
    detail: string
    activityLabel: string
    outcome: string
    change: string
  }
}

const timestamp = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
})

type OpsFilter = 'all' | keyof typeof kindLabel
const filterOptions: { id: OpsFilter; label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'appointment-reminder', label: 'Cá nhân · Nhắc hẹn' },
  { id: 'adaptive-review', label: 'Cá nhân hóa' },
]

export function OpsPage({ embedded = false }: { embedded?: boolean }) {
  const [jobs, setJobs] = useState<Job[]>()
  const [goals, setGoals] = useState<StandingGoal[]>([])
  const [silentLog, setSilentLog] = useState<SilentLogEntry[]>([])
  const [filter, setFilter] = useState<OpsFilter>('all')
  const [report, setReport] = useState('')
  const [goalNotice, setGoalNotice] = useState('')
  const [busyGoalId, setBusyGoalId] = useState<string | null>(null)

  const [newTitle, setNewTitle] = useState('')
  const [newDomain, setNewDomain] = useState<LifeDomain>('study')
  const [newPriority, setNewPriority] = useState<GoalPriority>('medium')

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const [response, goalList, silentEntries] = await Promise.all([
        fetch('/api/ops/jobs', { signal }),
        fetchGoals().catch(() => [] as StandingGoal[]),
        fetchSilentLog(15).catch(() => [] as SilentLogEntry[]),
      ])
      if (response.ok) {
        const data: { jobs: Job[] } = await response.json()
        if (!signal?.aborted) setJobs(data.jobs)
      }
      if (!signal?.aborted) {
        setGoals(goalList)
        setSilentLog(silentEntries)
      }
    } catch {
      if (!signal?.aborted) setReport('Chưa tải được hoạt động nền. Hãy thử lại.')
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [refresh])

  useEffect(() => {
    const controller = new AbortController()
    const onWake = () => void refresh(controller.signal)
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('papa:attention-refresh', onWake)
    window.addEventListener('papa:briefing-refresh', onWake)
    window.addEventListener('papa:goals-refresh', onWake)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('papa:attention-refresh', onWake)
      window.removeEventListener('papa:briefing-refresh', onWake)
      window.removeEventListener('papa:goals-refresh', onWake)
    }
  }, [refresh])

  async function handleAddGoal(e: FormEvent) {
    e.preventDefault()
    if (!newTitle.trim()) return
    setBusyGoalId('new')
    setGoalNotice('')
    try {
      const created = await createGoal({
        title: newTitle.trim(),
        description: '',
        domain: newDomain,
        priority: newPriority,
        linkedSources: ['study_ics', 'calendar', 'expenses'],
        contextNotes: '',
      })
      setNewTitle('')
      setGoalNotice(`Đã tạo mục tiêu "${created.title}".`)
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice(err instanceof Error ? err.message : 'Chưa tạo được mục tiêu.')
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleEvaluateGoal(goal: StandingGoal) {
    setBusyGoalId(goal.id)
    setGoalNotice('')
    try {
      const result = await evaluateGoal(goal.id)
      setGoalNotice(`"${goal.title}" → ${result.decision.decision}: ${result.decision.reason}`)
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice(err instanceof Error ? err.message : 'Chưa đánh giá được mục tiêu.')
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleToggleGoal(goal: StandingGoal) {
    setBusyGoalId(goal.id)
    try {
      await updateGoal(goal.id, { status: goal.status === 'paused' ? 'active' : 'paused' })
      window.dispatchEvent(new Event('papa:goals-refresh'))
      await refresh()
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleDeleteGoal(goal: StandingGoal) {
    setBusyGoalId(goal.id)
    try {
      await deleteGoal(goal.id)
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await refresh()
    } finally {
      setBusyGoalId(null)
    }
  }

  const shownJobs = jobs
    ? filter === 'all'
      ? jobs
      : jobs.filter((job) => job.kind === filter)
    : undefined

  return (
    <main className="narrow ops-page papa-canvas papa-canvas-standalone">
      {!embedded && (
        <a className="case-back" href="/hop-thu">
          ← Về Hộp thư
        </a>
      )}

      {/* Standing Goals & Self-Scheduled Wait Queue */}
      <section className="papa-card">
        <header className="papa-card-head">
          <div>
            <h1 className="papa-card-title">
              Mục tiêu dài hạn (Standing Goals) &amp; Lịch chờ tự động
            </h1>
            <p className="papa-card-desc">
              Mỗi mục tiêu tự đánh giá qua <code className="papa-code">worth_acting_on()</code> và
              có thể tự đặt <code className="papa-code">wait_until</code> để tránh làm phiền bạn.
            </p>
          </div>
          <span className="papa-pill papa-pill-primary papa-pill-mono">
            {goals.filter((g) => g.status === 'active').length} đang canh
          </span>
        </header>

        <form className="papa-form-inline" onSubmit={(e) => void handleAddGoal(e)}>
          <input
            type="text"
            required
            aria-label="Tên mục tiêu"
            placeholder="Mục tiêu mới (vd: Theo dõi deadline Gói 6)"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <select
            aria-label="Lĩnh vực"
            value={newDomain}
            onChange={(e) => setNewDomain(e.target.value as LifeDomain)}
          >
            <option value="study">Học tập</option>
            <option value="finance">Chi tiêu</option>
            <option value="personal">Cá nhân</option>
            <option value="mcp">MCP</option>
            <option value="os">OS</option>
            <option value="system">Hệ thống</option>
          </select>
          <select
            aria-label="Ưu tiên"
            value={newPriority}
            onChange={(e) => setNewPriority(e.target.value as GoalPriority)}
          >
            <option value="high">Cao</option>
            <option value="medium">Trung bình</option>
            <option value="low">Thấp</option>
          </select>
          <button type="submit" disabled={busyGoalId === 'new'}>
            Thêm
          </button>
        </form>

        {goalNotice && (
          <p role="status" className="papa-alert papa-alert-success">
            {goalNotice}
          </p>
        )}

        {goals.length === 0 ? (
          <p className="papa-empty">
            Chưa có Standing Goal nào. Thêm mục tiêu trên đây hoặc chạy Demo Scenario.
          </p>
        ) : (
          <ul className="papa-list">
            {goals.map((g) => {
              const isWaiting = Boolean(
                g.nextCheckAt && Date.parse(g.nextCheckAt) > Date.now() + 60_000,
              )
              return (
                <li key={g.id} className="papa-row">
                  <div className="papa-row-main">
                    <div className="papa-row-title">
                      <strong>{g.title}</strong>
                      <span className="papa-pill papa-domain-pill" data-domain={g.domain}>
                        {g.domain}
                      </span>
                      <span
                        className={`papa-pill papa-pill-mono ${
                          isWaiting
                            ? 'papa-pill-info'
                            : g.status === 'active'
                              ? 'papa-pill-primary'
                              : ''
                        }`}
                      >
                        {g.status === 'paused'
                          ? 'Tạm dừng'
                          : isWaiting && g.nextCheckAt
                            ? `wait_until ${timestamp.format(new Date(g.nextCheckAt))}`
                            : 'Đang canh'}
                      </span>
                    </div>
                    {g.lastReason && (
                      <span className="papa-row-sub">
                        <strong>{g.lastDecision ?? '—'}:</strong> {g.lastReason}
                      </span>
                    )}
                  </div>
                  <div className="papa-row-actions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={busyGoalId === g.id}
                      onClick={() => void handleEvaluateGoal(g)}
                    >
                      Đánh giá
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busyGoalId === g.id}
                      onClick={() => void handleToggleGoal(g)}
                    >
                      {g.status === 'paused' ? 'Bật' : 'Dừng'}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busyGoalId === g.id}
                      onClick={() => void handleDeleteGoal(g)}
                    >
                      Xóa
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <WatchersPanel />

      {/* Silent Log (Why Silent?) */}
      <section className="papa-card">
        <header className="papa-card-head">
          <div>
            <h2 className="papa-section-title">
              Nhật ký chặn nhiễu · Why Silent? ({silentLog.length})
            </h2>
            <p className="papa-card-desc">
              Bằng chứng minh bạch những tín hiệu PAPA đã chủ động giữ im lặng hoặc gộp vào Briefing
              để bảo vệ sự tập trung.
            </p>
          </div>
        </header>
        {silentLog.length === 0 ? (
          <p className="papa-empty">Chưa có quyết định chặn nhiễu nào được ghi nhận.</p>
        ) : (
          <ul className="silent-log-list">
            {silentLog.map((entry) => (
              <li key={entry.id} className="silent-log-item" data-decision={entry.decision}>
                <div className="silent-log-head">
                  <strong>{entry.title || entry.signalType}</strong>
                  <span className="papa-pill papa-pill-mono">{DECISION_LABEL[entry.decision]}</span>
                </div>
                <span>{entry.reason}</span>
                <small className="papa-pill-mono">
                  {entry.domain} · {timestamp.format(new Date(entry.createdAt))}
                </small>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Background Jobs */}
      <section className="papa-card">
        <header className="ops-heading">
          <div>
            <h2 className="papa-section-title">Hoạt động nền</h2>
            <p className="papa-card-desc">
              Lượt nhắc hẹn và cập nhật cá nhân hóa. Nhật ký chỉ lưu loại hoạt động và kết quả.
            </p>
          </div>
          <button
            type="button"
            className="secondary papa-btn-sm"
            onClick={() => {
              setReport('')
              void refresh()
            }}
          >
            Làm mới
          </button>
        </header>

        {!!jobs?.length && (
          <div className="ops-filters" role="group" aria-label="Lọc theo nhóm nghiệp vụ">
            {filterOptions.map((option) => {
              const count =
                option.id === 'all'
                  ? jobs.length
                  : jobs.filter((job) => job.kind === option.id).length
              return (
                <button
                  key={option.id}
                  type="button"
                  className="secondary papa-btn-sm"
                  aria-pressed={filter === option.id}
                  onClick={() => setFilter(option.id)}
                >
                  <span>{option.label}</span>
                  <span className="ops-filter-count">{count}</span>
                </button>
              )
            })}
          </div>
        )}

        {report && (
          <p role="status" className="papa-alert papa-alert-danger">
            {report}
          </p>
        )}
        {!jobs && !report && <p role="status">Đang tải hoạt động nền…</p>}
        {jobs?.length === 0 && <p className="papa-empty">Tài khoản chưa có hoạt động nền.</p>}
        {!!jobs?.length && shownJobs?.length === 0 && (
          <p className="papa-empty">
            Chưa có lượt chạy nền thuộc nhóm này. Chọn “Tất cả” để xem các miền khác.
          </p>
        )}
        {!!shownJobs?.length && (
          <ul className="papa-list">
            {shownJobs.map((job) => {
              const timeIso = job.state === 'queued' ? job.scheduledAt : job.updatedAt
              const formattedTime = timestamp.format(new Date(timeIso))
              const title =
                job.kind === 'adaptive-review' && job.adaptive
                  ? job.adaptive.title
                  : `${kindLabel[job.kind]}${job.resourceLabel ? ` · ${job.resourceLabel}` : ''}`
              const detail =
                job.kind === 'adaptive-review' && job.adaptive
                  ? job.adaptive.detail
                  : job.delivery === 'notified'
                    ? 'Đã lưu tin vào Hộp thư.'
                    : job.delivery === 'silent'
                      ? `Hoàn tất im lặng. ${(job.reason && reasons[job.reason]) || ''}`
                      : (job.reason && reasons[job.reason]) || ''
              const recordHref =
                job.kind === 'appointment-reminder' && job.reason !== 'calendar-disconnected'
                  ? `/ca-nhan/cuoc-hen/${job.resourceId}?trong-chat=1`
                  : undefined
              return (
                <li key={job.id} className="papa-row">
                  <div className="papa-row-main">
                    <div className="papa-row-title">
                      <strong>{title}</strong>
                      <span
                        className={`papa-pill papa-pill-mono ${
                          job.state === 'failed'
                            ? 'papa-pill-danger'
                            : job.state === 'running'
                              ? 'papa-pill-primary'
                              : ''
                        }`}
                      >
                        {stateLabel[job.state]}
                      </span>
                    </div>
                    <span className="papa-row-sub">
                      <time dateTime={timeIso}>{formattedTime}</time>
                      {detail ? ` · ${detail}` : ''}
                    </span>
                  </div>
                  {(job.noticePath || recordHref) && (
                    <div className="papa-row-actions">
                      {job.noticePath && (
                        <a className="secondary-link" href={job.noticePath}>
                          Xem tin
                        </a>
                      )}
                      {recordHref && (
                        <a className="secondary-link" href={recordHref}>
                          Mở hồ sơ
                        </a>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </main>
  )
}
