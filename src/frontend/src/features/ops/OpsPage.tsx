import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { post } from '../../shared/http'
import { WatchersPanel } from './WatchersPanel'

const kindLabel = {
  'shopping-stock': 'Kiểm tồn Abby',
  'appointment-reminder': 'Nhắc cuộc hẹn',
  'repayment-review': 'Tài chính · Rà soát khoản ứng',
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
  'no-stock-transition': 'Tồn kho chưa đổi.',
  'watch-changed': 'Giỏ hoặc lượt theo dõi đã đổi.',
  'watch-stopped': 'Bạn đã dừng lượt theo dõi.',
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
  'repayment-no-longer-due': 'Đã rà soát, chưa có gì mới cần nhắc.',
  'adaptive-insufficient-evidence': 'Đã xem nhưng chưa đủ bằng chứng lặp lại để lưu.',
  'adaptive-origin-unavailable': 'Đã xem nhưng lượt chat nguồn không còn khả dụng.',
  'adaptive-already-reviewed': 'Đã xem trước đó, chưa có thay đổi mới.',
  'adaptive-reviewed': 'Đã xem nhưng chưa có sở thích mới cần cập nhật.',
  'worker-failed': 'Tiến trình nền gặp lỗi và đã hết lượt thử lại.',
}

type AdaptiveFlow = 'shopping' | 'finance' | 'personal' | 'workshop' | 'general'
type AdaptiveOutcome = 'queued' | 'running' | 'updated' | 'no-change' | 'failed' | 'cancelled'
type AdaptiveChange = 'learned' | 'updated' | 'skill-updated' | 'none'

type AdaptiveMeta = {
  flow: AdaptiveFlow
  flows: AdaptiveFlow[]
  flowLabel: string
  activity: 'memory' | 'review'
  activityLabel: string
  outcome: AdaptiveOutcome
  change: AdaptiveChange
  outcomeLabel: string
  title: string
  detail: string
  preferencesPath: string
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
  preferencesPath?: string | null
  adaptive?: AdaptiveMeta
}

const defaultPreferencesPath = '/ca-nhan#workshop-preferences-title'
const adaptiveFlowLabels: Record<AdaptiveFlow, string> = {
  shopping: 'Mua sắm',
  finance: 'Tài chính',
  personal: 'Cá nhân',
  workshop: 'Sự kiện',
  general: 'Cá nhân hóa',
}

function fallbackAdaptiveMeta(job: Job): AdaptiveMeta {
  const match = /^adaptive-(learned|updated|skill-updated|no-change|failed):([a-z+]+)$/.exec(
    job.reason ?? '',
  )
  const rawFlows = match
    ? match[2].split('+').filter((token): token is AdaptiveFlow => token in adaptiveFlowLabels)
    : []
  const flows: AdaptiveFlow[] = rawFlows.length ? rawFlows : ['general']
  const flow = flows[0]
  const flowLabel = flows.map((item) => adaptiveFlowLabels[item]).join(', ')
  const preferencesPath = defaultPreferencesPath

  if (job.state === 'failed' || match?.[1] === 'failed' || job.reason === 'worker-failed') {
    return {
      flow,
      flows,
      flowLabel,
      activity: 'review',
      activityLabel: 'Cá nhân hóa',
      outcome: 'failed',
      change: 'none',
      outcomeLabel: 'Chạy lỗi',
      title: `${flowLabel} · Chạy lỗi`,
      detail: 'Tiến trình nền gặp lỗi khi xử lý lượt này và đã dừng thử lại.',
      preferencesPath,
    }
  }
  if (job.state === 'queued' || job.state === 'running' || job.state === 'cancelled') {
    return {
      flow,
      flows,
      flowLabel,
      activity: 'review',
      activityLabel: 'Cá nhân hóa',
      outcome: job.state,
      change: 'none',
      outcomeLabel: stateLabel[job.state],
      title: `${flowLabel} · ${stateLabel[job.state]}`,
      detail:
        job.state === 'queued'
          ? 'Lượt kiểm tra sở thích đang chờ chạy nền.'
          : job.state === 'running'
            ? 'Tiến trình đang kiểm tra sở thích từ lượt gần nhất.'
            : 'Lượt xử lý đã dừng trước khi hoàn tất.',
      preferencesPath,
    }
  }
  if (match?.[1] === 'learned' || match?.[1] === 'updated') {
    return {
      flow,
      flows,
      flowLabel,
      activity: 'memory',
      activityLabel: 'Ghi nhớ sở thích',
      outcome: 'updated',
      change: match[1],
      outcomeLabel: 'Đã cập nhật sở thích',
      title: `${flowLabel} · Đã cập nhật sở thích`,
      detail:
        match[1] === 'learned'
          ? 'Đã ghi nhớ sở thích mới. Xem chi tiết tại trang Cá nhân.'
          : 'Đã cập nhật sở thích đã lưu. Xem chi tiết tại trang Cá nhân.',
      preferencesPath,
    }
  }
  if (match?.[1] === 'skill-updated') {
    return {
      flow,
      flows,
      flowLabel,
      activity: 'review',
      activityLabel: `Đánh giá ${flowLabel}`,
      outcome: 'updated',
      change: 'skill-updated',
      outcomeLabel: 'Đã cập nhật hướng dẫn',
      title: `${flowLabel} · Đã cập nhật hướng dẫn`,
      detail: 'Đã cập nhật hướng dẫn riêng cho luồng này.',
      preferencesPath,
    }
  }
  return {
    flow,
    flows,
    flowLabel,
    activity: 'review',
    activityLabel: 'Adaptive',
    outcome: 'no-change',
    change: 'none',
    outcomeLabel: 'Đã xem, chưa có gì mới',
    title: `${flowLabel} · Đã xem, chưa có gì mới`,
    detail:
      (job.reason && reasons[job.reason]) || 'Đã xem nhưng chưa có sở thích mới cần cập nhật.',
    preferencesPath,
  }
}

function outcomeBadgeStyle(tone: 'success' | 'neutral' | 'danger' | 'active'): CSSProperties {
  if (tone === 'success') {
    return {
      color: 'var(--ds-success)',
      borderColor: 'color-mix(in srgb, var(--ds-success) 32%, transparent)',
      background: 'color-mix(in srgb, var(--ds-success) 10%, var(--surface))',
    }
  }
  if (tone === 'danger') {
    return {
      color: 'var(--ds-danger)',
      borderColor: 'color-mix(in srgb, var(--ds-danger) 35%, transparent)',
      background: 'color-mix(in srgb, var(--ds-danger) 10%, var(--tint))',
    }
  }
  if (tone === 'active') {
    return {
      color: 'var(--primary)',
      borderColor: 'var(--primary-border)',
      background: 'var(--primary-soft)',
    }
  }
  return {
    color: 'var(--muted)',
    borderColor: 'var(--line)',
    background: 'var(--surface)',
  }
}

function adaptiveBadge(meta: AdaptiveMeta): { label: string; style: CSSProperties } {
  if (meta.outcome === 'updated') {
    return {
      label: meta.change === 'learned' ? 'Đã ghi nhớ' : 'Đã cập nhật',
      style: outcomeBadgeStyle('success'),
    }
  }
  if (meta.outcome === 'no-change') {
    return { label: 'Không có gì mới', style: outcomeBadgeStyle('neutral') }
  }
  if (meta.outcome === 'failed') {
    return { label: 'Chạy lỗi', style: outcomeBadgeStyle('danger') }
  }
  if (meta.outcome === 'running') {
    return { label: 'Đang chạy', style: outcomeBadgeStyle('active') }
  }
  return { label: stateLabel[meta.outcome], style: outcomeBadgeStyle('neutral') }
}

function nonAdaptiveBadge(job: Job): { label: string; style?: CSSProperties } {
  if (job.state === 'failed') return { label: 'Chạy lỗi', style: outcomeBadgeStyle('danger') }
  if (job.kind === 'repayment-review' && job.state === 'completed') {
    return job.delivery === 'notified'
      ? { label: 'Đã gửi nhắc', style: outcomeBadgeStyle('success') }
      : { label: 'Không có gì mới', style: outcomeBadgeStyle('neutral') }
  }
  if (job.state === 'running')
    return { label: stateLabel.running, style: outcomeBadgeStyle('active') }
  return { label: stateLabel[job.state] }
}

function recordPath(job: Job) {
  if (job.kind === 'shopping-stock') return '/gio-theo-doi/' + job.resourceId
  if (job.kind === 'appointment-reminder' && job.reason !== 'calendar-disconnected')
    return '/ca-nhan/cuoc-hen/' + job.resourceId + '?trong-chat=1'
  if (job.kind === 'repayment-review') return '/tai-chinh/doi-soat/' + job.resourceId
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
  { id: 'shopping-stock', label: 'Mua sắm · Abby' },
  { id: 'repayment-review', label: 'Tài chính · Đối soát' },
  { id: 'adaptive-review', label: 'Cá nhân hóa' },
]

export function OpsPage() {
  const [jobs, setJobs] = useState<Job[]>()
  const [filter, setFilter] = useState<OpsFilter>('all')
  const [report, setReport] = useState('')
  const [stopping, setStopping] = useState<string>()
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/ops/jobs', { signal })
      if (!response.ok) throw new Error('Ops unavailable')
      const data: { jobs: Job[] } = await response.json()
      if (!signal?.aborted) setJobs(data.jobs)
    } catch {
      if (!signal?.aborted) setReport('Chưa tải được hoạt động nền. Hãy thử lại.')
    }
  }, [])

  const hasPending = Boolean(jobs?.some((job) => job.state === 'queued' || job.state === 'running'))

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [refresh])

  useEffect(() => {
    const controller = new AbortController()
    let reading = false
    async function check() {
      if (document.hidden || reading) return
      reading = true
      try {
        await refresh(controller.signal)
      } finally {
        reading = false
      }
    }
    const onWake = () => void check()
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('papa:attention-refresh', onWake)
    window.addEventListener('papa:briefing-refresh', onWake)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('papa:attention-refresh', onWake)
      window.removeEventListener('papa:briefing-refresh', onWake)
    }
  }, [hasPending, refresh])

  async function stop(job: Job) {
    setStopping(job.resourceId)
    setReport('')
    try {
      const response = await fetch('/api/shopping/watches/' + job.resourceId + '/stop', post({}))
      if (!response.ok) throw new Error('Stop failed')
      await refresh()
      setReport('Đã dừng lượt theo dõi.')
    } catch {
      setReport('Chưa dừng được lượt theo dõi. Hãy thử lại.')
    } finally {
      setStopping(undefined)
    }
  }

  const shownJobs = jobs
    ? filter === 'all'
      ? jobs
      : jobs.filter((job) => job.kind === filter)
    : undefined

  return (
    <main className="narrow ops-page">
      <a className="case-back" href="/hop-thu">
        ← Về Hộp thư
      </a>
      <WatchersPanel />
      <header className="ops-heading">
        <div>
          <h1>Hoạt động nền</h1>
          <p>
            Theo dõi các lượt kiểm tra, nhắc hẹn và cập nhật cá nhân hóa của tài khoản. Nhật ký chỉ
            lưu loại hoạt động và kết quả, không lưu câu chat hay dữ liệu ví.
          </p>
        </div>
        <button
          type="button"
          className="secondary"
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
                className="secondary"
                aria-pressed={filter === option.id}
                data-has-runs={count > 0}
                onClick={() => setFilter(option.id)}
              >
                <span>{option.label}</span>
                <span className="ops-filter-count">{count}</span>
              </button>
            )
          })}
        </div>
      )}
      {report && <p role="status">{report}</p>}
      {!jobs && !report && <p role="status">Đang tải hoạt động nền…</p>}
      {jobs?.length === 0 && <p className="panel">Tài khoản chưa có hoạt động nền.</p>}
      {!!jobs?.length && shownJobs?.length === 0 && (
        <p className="panel">
          Chưa có lượt chạy nền thuộc nhóm này. Bạn có thể chọn “Tất cả” để xem các miền khác.
        </p>
      )}
      {!!shownJobs?.length && (
        <ul className="ops-runs">
          {shownJobs.map((job) => {
            const timeIso = job.state === 'queued' ? job.scheduledAt : job.updatedAt
            const formattedTime = timestamp.format(new Date(timeIso))

            if (job.kind === 'adaptive-review') {
              const adaptive = job.adaptive ?? fallbackAdaptiveMeta(job)
              const badge = adaptiveBadge(adaptive)
              return (
                <li
                  key={job.id}
                  className="panel ops-run"
                  data-kind={job.kind}
                  data-outcome={adaptive.outcome}
                >
                  <div className="ops-run-summary">
                    <h2>{adaptive.title}</h2>
                    <span
                      className="ops-status"
                      data-state={job.state}
                      data-outcome={adaptive.outcome}
                      style={badge.style}
                    >
                      {badge.label}
                    </span>
                  </div>
                  <small style={{ marginTop: '.4rem' }}>
                    Cá nhân hóa · {adaptive.activityLabel} ·{' '}
                    {job.state === 'queued' ? 'Dự kiến ' : 'Chạy lúc '}
                    <time dateTime={timeIso}>{formattedTime}</time>
                  </small>
                  <p>{adaptive.detail}</p>
                  <div className="actions">
                    <a className="secondary-link" href={defaultPreferencesPath}>
                      Mở trang Cá nhân
                    </a>
                  </div>
                </li>
              )
            }

            const path = recordPath(job)
            const badge = nonAdaptiveBadge(job)
            return (
              <li key={job.id} className="panel ops-run" data-kind={job.kind}>
                <div className="ops-run-summary">
                  <h2>
                    {kindLabel[job.kind]}
                    {job.resourceLabel ? ` · ${job.resourceLabel}` : ''}
                  </h2>
                  <span className="ops-status" data-state={job.state} style={badge.style}>
                    {badge.label}
                  </span>
                </div>
                <p>
                  {job.state === 'queued' ? 'Dự kiến ' : 'Cập nhật '}
                  <time dateTime={timeIso}>{formattedTime}</time>
                </p>
                {job.delivery === 'notified' && <p>Đã lưu tin vào Hộp thư.</p>}
                {job.delivery === 'silent' && (
                  <p>Hoàn tất im lặng. {job.reason && reasons[job.reason]}</p>
                )}
                {job.delivery === 'none' && job.reason && <p>{reasons[job.reason]}</p>}
                {job.watchActive && job.state === 'completed' && (
                  <p>Lượt theo dõi vẫn đang chạy.</p>
                )}
                <div className="actions">
                  {job.noticePath && (
                    <a className="secondary-link" href={job.noticePath}>
                      Xem tin
                    </a>
                  )}
                  {path && (
                    <a className="secondary-link" href={path}>
                      Mở hồ sơ
                    </a>
                  )}
                  {job.watchActive && ['queued', 'running', 'failed'].includes(job.state) && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={stopping === job.resourceId}
                      onClick={() => void stop(job)}
                    >
                      Dừng theo dõi
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}
