import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  createGoal,
  deleteGoal,
  evaluateGoal,
  fetchGoals,
  fetchRpdBudget,
  fetchSilentLog,
  updateGoal,
} from '../../shared/proactive/api'
import type {
  GoalPriority,
  LifeDomain,
  RpdBudgetStatus,
  SilentLogEntry,
  StandingGoal,
} from '../../shared/proactive/types'
import { WatchersPanel } from './WatchersPanel'

const kindLabel = {
  'appointment-reminder': 'Nhắc cuộc hẹn',
  'adaptive-review': 'Cá nhân hóa',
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
  { id: 'appointment-reminder', label: 'Nhắc hẹn' },
  { id: 'adaptive-review', label: 'Cá nhân hóa' },
]

export function OpsPage({ embedded = false }: { embedded?: boolean }) {
  const [jobs, setJobs] = useState<Job[]>()
  const [goals, setGoals] = useState<StandingGoal[]>([])
  const [silentLog, setSilentLog] = useState<SilentLogEntry[]>([])
  const [rpd, setRpd] = useState<RpdBudgetStatus | null>(null)
  const [filter, setFilter] = useState<OpsFilter>('all')
  const [report, setReport] = useState('')
  const [goalNotice, setGoalNotice] = useState('')
  const [busyGoalId, setBusyGoalId] = useState<string | null>(null)

  const [newTitle, setNewTitle] = useState('')
  const [newDomain, setNewDomain] = useState<LifeDomain>('study')
  const [newPriority, setNewPriority] = useState<GoalPriority>('medium')

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const [response, goalList, silentEntries, rpdStatus] = await Promise.all([
        fetch('/api/ops/jobs', { signal }),
        fetchGoals().catch(() => [] as StandingGoal[]),
        fetchSilentLog(15).catch(() => [] as SilentLogEntry[]),
        fetchRpdBudget().catch(() => null),
      ])
      if (response.ok) {
        const data: { jobs: Job[] } = await response.json()
        if (!signal?.aborted) setJobs(data.jobs)
      }
      if (!signal?.aborted) {
        setGoals(goalList)
        setSilentLog(silentEntries)
        setRpd(rpdStatus)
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
    window.addEventListener('papa:rpd-refresh', onWake)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('papa:attention-refresh', onWake)
      window.removeEventListener('papa:briefing-refresh', onWake)
      window.removeEventListener('papa:goals-refresh', onWake)
      window.removeEventListener('papa:rpd-refresh', onWake)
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
      setGoalNotice(`"${goal.title}" (${result.decision.decision}): ${result.decision.reason}`)
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:rpd-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice(err instanceof Error ? err.message : 'Chưa đánh giá được mục tiêu.')
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleToggleGoal(goal: StandingGoal) {
    setBusyGoalId(goal.id)
    setGoalNotice('')
    try {
      await updateGoal(goal.id, { status: goal.status === 'paused' ? 'active' : 'paused' })
      window.dispatchEvent(new Event('papa:goals-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice(err instanceof Error ? err.message : 'Chưa cập nhật được trạng thái mục tiêu.')
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleDeleteGoal(goal: StandingGoal) {
    setBusyGoalId(goal.id)
    setGoalNotice('')
    try {
      await deleteGoal(goal.id)
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice(err instanceof Error ? err.message : 'Chưa xóa được mục tiêu.')
    } finally {
      setBusyGoalId(null)
    }
  }

  const shownJobs = jobs
    ? filter === 'all'
      ? jobs
      : jobs.filter((job) => job.kind === filter)
    : undefined

  const rpdPct = rpd && rpd.dailyBudget > 0 ? Math.min(1, rpd.usedToday / rpd.dailyBudget) : 0
  const rpdTone = rpdPct >= 0.9 ? 'danger' : rpdPct >= 0.7 ? 'warn' : 'primary'

  return (
    <main className={embedded ? 'ops-page papa-canvas' : 'ops-page ops-fluid papa-canvas'}>
      {!embedded && (
        <header className="ops-fluid-header">
          <div>
            <h1>Mục tiêu dài hạn &amp; Hoạt động nền</h1>
            <p className="papa-card-desc">
              Theo dõi Standing Goals, hạn mức OpenRouter RPD, Watchers và nhật ký chặn nhiễu.
            </p>
          </div>
          <a className="secondary-link" href="/hop-thu">
            Về Hộp thư
          </a>
        </header>
      )}

      <div className={embedded ? 'ops-grid-embedded' : 'ops-fluid-grid'}>
        <div className="papa-canvas">
          {/* RPD Budget Pacer */}
          {rpd && (
            <section className="papa-card">
              <header className="papa-card-head">
                <div>
                  <h2 className="papa-section-title">Nhịp hạn mức AI hàng ngày (RPD)</h2>
                  <p className="papa-card-desc">
                    Tự động giữ {rpd.chatReservePct}% ({rpd.chatReserve} lượt) dự phòng cho hội
                    thoại trực tiếp; phần còn lại dùng cho quét nền và 2-pass self-critic.
                  </p>
                </div>
                <span
                  className={`papa-pill papa-pill-mono ${
                    rpd.canRunBackgroundSweep ? 'papa-pill-primary' : 'papa-pill-warn'
                  }`}
                >
                  {rpd.canRunBackgroundSweep ? 'Đang quét nền' : 'Đang giữ cho Chat'}
                </span>
              </header>

              <div className="papa-kpi-grid">
                <div className="papa-kpi-tile">
                  <span className="papa-kpi-label">Đã dùng hôm nay</span>
                  <strong
                    className="papa-kpi-value"
                    data-tone={rpdTone === 'primary' ? undefined : rpdTone}
                  >
                    {rpd.usedToday}/{rpd.dailyBudget}
                  </strong>
                </div>
                <div className="papa-kpi-tile">
                  <span className="papa-kpi-label">Chat trực tiếp</span>
                  <strong className="papa-kpi-value">{rpd.chatUsedToday}</strong>
                </div>
                <div className="papa-kpi-tile">
                  <span className="papa-kpi-label">Quét nền còn lại</span>
                  <strong className="papa-kpi-value" data-tone="primary">
                    {rpd.remainingBackground}
                  </strong>
                </div>
              </div>

              <div className="papa-progress">
                <div className="papa-progress-head">
                  <span>Tiến độ sử dụng ({rpd.provider})</span>
                  <span className="papa-pill-mono">
                    Reset lúc{' '}
                    {new Date(rpd.resetAtUtcIso).toLocaleTimeString('vi-VN', {
                      hour: '2-digit',
                      minute: '2-digit',
                      timeZone: 'Asia/Ho_Chi_Minh',
                    })}{' '}
                    VN
                  </span>
                </div>
                <div className="papa-progress-track">
                  <div
                    className="papa-progress-fill"
                    data-tone={rpdTone}
                    style={{ transform: `scaleX(${rpdPct})` }}
                  />
                </div>
              </div>
            </section>
          )}

          {/* Standing Goals */}
          <section className="papa-card">
            <header className="papa-card-head">
              <div>
                <h2 className="papa-card-title">Mục tiêu dài hạn (Standing Goals)</h2>
                <p className="papa-card-desc">
                  Mỗi mục tiêu tự đánh giá qua <code className="papa-code">worth_acting_on()</code>{' '}
                  và tự hẹn <code className="papa-code">wait_until</code> để tránh làm phiền.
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
                Chưa có Standing Goal nào. Thêm mục tiêu ở trên hoặc chạy kịch bản Demo.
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
                            <strong>{g.lastDecision ?? 'chưa rõ'}:</strong> {g.lastReason}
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
        </div>

        <div className="papa-canvas">
          <WatchersPanel />

          <section className="papa-card">
            <header className="papa-card-head">
              <div>
                <h2 className="papa-section-title">Nhật ký chặn nhiễu ({silentLog.length})</h2>
                <p className="papa-card-desc">
                  Bằng chứng minh bạch những tín hiệu PAPA chủ động giữ im lặng hoặc gộp lại.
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
                      <span className="papa-pill papa-pill-mono">
                        {DECISION_LABEL[entry.decision]}
                      </span>
                    </div>
                    <span>{entry.reason}</span>
                    <small className="papa-pill-mono">
                      {entry.domain}, {timestamp.format(new Date(entry.createdAt))}
                    </small>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="papa-card">
            <header className="ops-heading">
              <div>
                <h2 className="papa-section-title">Hoạt động nền</h2>
                <p className="papa-card-desc">
                  Chỉ lưu loại hoạt động và kết quả, không lưu nội dung chat hay dữ liệu ví.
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
                      : `${kindLabel[job.kind]}${job.resourceLabel ? `: ${job.resourceLabel}` : ''}`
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
                          {detail ? `. ${detail}` : ''}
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
        </div>
      </div>
    </main>
  )
}
