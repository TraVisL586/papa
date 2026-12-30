import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  createGoal,
  deleteGoal,
  evaluateGoal,
  fetchAiUsageBudget,
  fetchDecisionGateStatus,
  fetchGoals,
  fetchSilentLog,
  updateAiUsageBudget,
  updateGoal,
} from '../../shared/proactive/api'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import type {
  AiUsageBudgetMode,
  AiUsageBudgetStatus,
  DecisionGateStatus,
  GoalPriority,
  LifeDomain,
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

const DOMAIN_LABEL: Record<string, string> = {
  study: 'Học tập',
  finance: 'Chi tiêu',
  personal: 'Cá nhân',
  mcp: 'MCP',
  os: 'OS',
  system: 'Hệ thống',
  calendar: 'Lịch',
  shopping: 'Mua sắm',
  workshop: 'Sự kiện',
}

const GOAL_DECISION_LABEL: Record<string, string> = {
  act: 'Đề xuất hành động',
  wait_until: 'Chờ đến lịch',
  silent: 'Giữ im lặng',
}

type NoticeBanner = { text: string; tone: 'success' | 'danger' }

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

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`
  return String(value)
}

const BUDGET_MODE_LABEL: Record<AiUsageBudgetMode, string> = {
  auto: 'Tự động theo API',
  spend_usd: 'Theo chi phí USD (Paid API)',
  requests: 'Theo lượt gọi/ngày (Free tier)',
  tokens: 'Theo token/ngày',
  unlimited: 'Không giới hạn (Local)',
}

const BILLING_TIER_LABEL: Record<AiUsageBudgetStatus['billingTier'], string> = {
  free: 'Miễn phí',
  paid: 'Trả phí',
  local: 'Local',
}

const GATE_STATUS_META: Record<DecisionGateStatus['status'], { label: string; tone: string }> = {
  ready: { label: 'Sẵn sàng', tone: 'papa-pill-primary' },
  degraded_cooldown: { label: 'Đang hạ nhiệt', tone: 'papa-pill-warn' },
  unconfigured: { label: 'Chưa có key · Dự phòng', tone: '' },
  disabled: { label: 'Đang tắt · Dự phòng', tone: '' },
}

export function OpsPage({ embedded = false }: { embedded?: boolean }) {
  const confirm = useConfirmDialog()
  const budgetDirtyRef = useRef(false)
  const [jobs, setJobs] = useState<Job[]>()
  const [goals, setGoals] = useState<StandingGoal[]>([])
  const [silentLog, setSilentLog] = useState<SilentLogEntry[]>([])
  const [usage, setUsage] = useState<AiUsageBudgetStatus | null>(null)
  const [decisionGate, setDecisionGate] = useState<DecisionGateStatus | null>(null)
  const [budgetModeInput, setBudgetModeInput] = useState<AiUsageBudgetMode>('auto')
  const [reqLimitInput, setReqLimitInput] = useState('900')
  const [spendLimitInput, setSpendLimitInput] = useState('1.00')
  const [tokenLimitInput, setTokenLimitInput] = useState('2000000')
  const [reservePctInput, setReservePctInput] = useState('15')
  const [savingBudget, setSavingBudget] = useState(false)
  const [budgetNotice, setBudgetNotice] = useState<NoticeBanner | null>(null)
  const [filter, setFilter] = useState<OpsFilter>('all')
  const [report, setReport] = useState('')
  const [goalNotice, setGoalNotice] = useState<NoticeBanner | null>(null)
  const [busyGoalId, setBusyGoalId] = useState<string | null>(null)

  const [newTitle, setNewTitle] = useState('')
  const [newDomain, setNewDomain] = useState<LifeDomain>('study')
  const [newPriority, setNewPriority] = useState<GoalPriority>('medium')

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const [response, goalList, silentEntries, usageStatus, gateStatus] = await Promise.all([
        fetch('/api/ops/jobs', { signal }),
        fetchGoals().catch(() => [] as StandingGoal[]),
        fetchSilentLog(15).catch(() => [] as SilentLogEntry[]),
        fetchAiUsageBudget().catch(() => null),
        fetchDecisionGateStatus().catch(() => null),
      ])
      if (response.ok) {
        const data: { jobs: Job[] } = await response.json()
        if (!signal?.aborted) {
          setJobs(data.jobs)
          setReport('')
        }
      } else if (!signal?.aborted) {
        setReport('Chưa tải được hoạt động nền. Hãy thử lại.')
      }
      if (!signal?.aborted) {
        setGoals(goalList)
        setSilentLog(silentEntries)
        setUsage(usageStatus)
        setDecisionGate(gateStatus)
        if (usageStatus && !budgetDirtyRef.current) {
          setBudgetModeInput(usageStatus.budgetMode)
          setReqLimitInput(String(usageStatus.dailyBudget))
          setSpendLimitInput(usageStatus.dailySpendLimitUsd.toFixed(2))
          setTokenLimitInput(String(usageStatus.dailyTokenLimit))
          setReservePctInput(String(usageStatus.chatReservePct))
        }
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
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh(controller.signal)
    }
    const onDemoReset = () => {
      budgetDirtyRef.current = false
      void refresh(controller.signal)
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('papa:attention-refresh', onWake)
    window.addEventListener('papa:briefing-refresh', onWake)
    window.addEventListener('papa:goals-refresh', onWake)
    window.addEventListener('papa:ai-usage-refresh', onWake)
    window.addEventListener('papa:rpd-refresh', onWake)
    window.addEventListener('papa:demo-reset', onDemoReset)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('papa:attention-refresh', onWake)
      window.removeEventListener('papa:briefing-refresh', onWake)
      window.removeEventListener('papa:goals-refresh', onWake)
      window.removeEventListener('papa:ai-usage-refresh', onWake)
      window.removeEventListener('papa:rpd-refresh', onWake)
      window.removeEventListener('papa:demo-reset', onDemoReset)
    }
  }, [refresh])

  async function handleAddGoal(e: FormEvent) {
    e.preventDefault()
    if (!newTitle.trim()) return
    setBusyGoalId('new')
    setGoalNotice(null)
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
      setGoalNotice({ text: `Đã tạo mục tiêu "${created.title}".`, tone: 'success' })
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice({
        text: err instanceof Error ? err.message : 'Chưa tạo được mục tiêu.',
        tone: 'danger',
      })
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleEvaluateGoal(goal: StandingGoal) {
    setBusyGoalId(goal.id)
    setGoalNotice(null)
    try {
      const result = await evaluateGoal(goal.id)
      const decisionLabel =
        GOAL_DECISION_LABEL[result.decision.decision] ?? result.decision.decision
      setGoalNotice({
        text: `"${goal.title}" (${decisionLabel}): ${result.decision.reason}`,
        tone: 'success',
      })
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      window.dispatchEvent(new Event('papa:ai-usage-refresh'))
      window.dispatchEvent(new Event('papa:rpd-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice({
        text: err instanceof Error ? err.message : 'Chưa đánh giá được mục tiêu.',
        tone: 'danger',
      })
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleToggleGoal(goal: StandingGoal) {
    setBusyGoalId(goal.id)
    setGoalNotice(null)
    try {
      await updateGoal(goal.id, { status: goal.status === 'paused' ? 'active' : 'paused' })
      window.dispatchEvent(new Event('papa:goals-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice({
        text: err instanceof Error ? err.message : 'Chưa cập nhật được trạng thái mục tiêu.',
        tone: 'danger',
      })
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleDeleteGoal(goal: StandingGoal) {
    const ok = await confirm({
      title: `Xóa mục tiêu "${goal.title}"?`,
      body: 'PAPA sẽ ngừng theo dõi và đánh giá nền mục tiêu này.',
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    setBusyGoalId(goal.id)
    setGoalNotice(null)
    try {
      await deleteGoal(goal.id)
      setGoalNotice({ text: `Đã xóa mục tiêu "${goal.title}".`, tone: 'success' })
      window.dispatchEvent(new Event('papa:goals-refresh'))
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await refresh()
    } catch (err) {
      setGoalNotice({
        text: err instanceof Error ? err.message : 'Chưa xóa được mục tiêu.',
        tone: 'danger',
      })
    } finally {
      setBusyGoalId(null)
    }
  }

  async function handleSaveBudget(e: FormEvent) {
    e.preventDefault()
    setSavingBudget(true)
    setBudgetNotice(null)
    try {
      const updated = await updateAiUsageBudget({
        budgetMode: budgetModeInput,
        dailyRequestLimit: Math.max(
          10,
          Math.min(100_000, Math.round(Number(reqLimitInput) || 900)),
        ),
        dailySpendLimitUsd: Math.max(0.01, Math.min(1000, Number(spendLimitInput) || 1)),
        dailyTokenLimit: Math.max(
          10_000,
          Math.min(1_000_000_000, Math.round(Number(tokenLimitInput) || 2_000_000)),
        ),
        chatReservePct: Math.max(0, Math.min(90, Math.round(Number(reservePctInput) || 15))),
      })
      budgetDirtyRef.current = false
      setUsage(updated)
      setBudgetModeInput(updated.budgetMode)
      setReqLimitInput(String(updated.dailyBudget))
      setSpendLimitInput(updated.dailySpendLimitUsd.toFixed(2))
      setTokenLimitInput(String(updated.dailyTokenLimit))
      setReservePctInput(String(updated.chatReservePct))
      setBudgetNotice({ text: 'Đã lưu ngân sách sử dụng AI.', tone: 'success' })
      window.dispatchEvent(new Event('papa:ai-usage-refresh'))
      window.dispatchEvent(new Event('papa:rpd-refresh'))
    } catch (err) {
      setBudgetNotice({
        text: err instanceof Error ? err.message : 'Chưa lưu được ngân sách AI.',
        tone: 'danger',
      })
    } finally {
      setSavingBudget(false)
    }
  }

  const shownJobs = jobs
    ? filter === 'all'
      ? jobs
      : jobs.filter((job) => job.kind === filter)
    : undefined

  const usagePct = usage ? Math.min(1, Math.max(0, usage.utilizationPct / 100)) : 0
  const usageTone = usagePct >= 0.9 ? 'danger' : usagePct >= 0.7 ? 'warn' : 'primary'
  const primaryKpiLabel = !usage
    ? 'Hôm nay'
    : usage.effectiveMode === 'spend_usd'
      ? 'Chi phí ước tính'
      : usage.effectiveMode === 'tokens'
        ? 'Token đã dùng'
        : usage.effectiveMode === 'unlimited'
          ? 'Chạy cục bộ'
          : 'Lượt gọi hôm nay'
  const primaryKpiValue = !usage
    ? '0'
    : usage.effectiveMode === 'spend_usd'
      ? `$${usage.estimatedCostUsdToday.toFixed(2)}/$${usage.dailySpendLimitUsd.toFixed(2)}`
      : usage.effectiveMode === 'tokens'
        ? `${formatCompactTokens(usage.totalTokensToday)}/${formatCompactTokens(usage.dailyTokenLimit)}`
        : usage.effectiveMode === 'unlimited'
          ? `${usage.usedToday} lượt`
          : `${usage.usedToday}/${usage.dailyBudget}`

  return (
    <div className={embedded ? 'ops-page papa-canvas' : 'ops-page ops-fluid papa-canvas'}>
      {!embedded && (
        <header className="ops-fluid-header">
          <div>
            <h1>Mục tiêu dài hạn &amp; Hoạt động nền</h1>
            <p className="papa-card-desc">
              Theo dõi Standing Goals, ngân sách sử dụng AI, Watchers và nhật ký chặn nhiễu.
            </p>
          </div>
          <a className="secondary-link" href="/hop-thu">
            Về Hộp thư
          </a>
        </header>
      )}

      <div className={embedded ? 'ops-grid-embedded' : 'ops-fluid-grid'}>
        <div className="papa-canvas">
          {/* Provider-agnostic AI Usage & Budget */}
          {usage && (
            <section className="papa-card">
              <header className="papa-card-head">
                <div>
                  <h2 className="papa-section-title">Mức sử dụng &amp; Ngân sách AI</h2>
                  <p className="papa-card-desc">
                    Theo dõi linh hoạt cả API miễn phí (lượt/ngày), API trả phí (token và chi phí
                    USD ước tính) lẫn mô hình Local. Luôn giữ {usage.chatReservePct}% cho chat trực
                    tiếp.
                  </p>
                </div>
                <span
                  className={`papa-pill papa-pill-mono ${
                    usage.canRunBackgroundSweep ? 'papa-pill-primary' : 'papa-pill-warn'
                  }`}
                >
                  {usage.canRunBackgroundSweep ? 'Đang quét nền' : 'Đang giữ cho Chat'}
                </span>
              </header>

              <div className="papa-kpi-grid papa-kpi-grid-2x2">
                <div className="papa-kpi-tile">
                  <span className="papa-kpi-label">{primaryKpiLabel}</span>
                  <strong
                    className="papa-kpi-value"
                    data-tone={usageTone === 'primary' ? undefined : usageTone}
                  >
                    {primaryKpiValue}
                  </strong>
                </div>
                <div className="papa-kpi-tile">
                  <span className="papa-kpi-label">Token hôm nay</span>
                  <strong className="papa-kpi-value">
                    {formatCompactTokens(usage.totalTokensToday)}
                  </strong>
                </div>
                <div className="papa-kpi-tile">
                  <span className="papa-kpi-label">Chat / Nền</span>
                  <strong className="papa-kpi-value">
                    {usage.chatUsedToday} / {usage.backgroundUsedToday}
                  </strong>
                </div>
                <div className="papa-kpi-tile">
                  <span className="papa-kpi-label">Dự phòng chat</span>
                  <strong className="papa-kpi-value" data-tone="primary">
                    {usage.chatReservePct}%
                  </strong>
                </div>
              </div>

              <div className="papa-progress">
                <div className="papa-progress-head">
                  <span>
                    {usage.provider}
                    {usage.activeModel ? ` (${usage.activeModel})` : ''},{' '}
                    {BILLING_TIER_LABEL[usage.billingTier]}
                    {usage.pricingEstimated ? ', giá ước tính' : ''}
                  </span>
                  <span className="papa-pill-mono">
                    Reset lúc{' '}
                    {new Date(usage.resetAtUtcIso).toLocaleTimeString('vi-VN', {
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
                    data-tone={usageTone}
                    style={{ transform: `scaleX(${usagePct})` }}
                  />
                </div>
              </div>

              <details className="papa-details">
                <summary>Tùy chỉnh ngân sách AI ({BUDGET_MODE_LABEL[usage.budgetMode]})</summary>
                <form className="papa-budget-form" onSubmit={(e) => void handleSaveBudget(e)}>
                  <label>
                    <span>Chế độ giới hạn</span>
                    <select
                      aria-label="Chế độ giới hạn ngân sách AI"
                      value={budgetModeInput}
                      onChange={(e) => {
                        budgetDirtyRef.current = true
                        setBudgetModeInput(e.target.value as AiUsageBudgetMode)
                      }}
                    >
                      <option value="auto">Tự động theo API</option>
                      <option value="spend_usd">Theo chi phí USD (Paid API)</option>
                      <option value="requests">Theo lượt gọi/ngày (Free tier)</option>
                      <option value="tokens">Theo token/ngày</option>
                      <option value="unlimited">Không giới hạn (Local)</option>
                    </select>
                  </label>
                  <label>
                    <span>Trần chi phí / ngày (USD)</span>
                    <input
                      type="number"
                      min="0.01"
                      max="1000"
                      step="0.01"
                      value={spendLimitInput}
                      onChange={(e) => {
                        budgetDirtyRef.current = true
                        setSpendLimitInput(e.target.value)
                      }}
                    />
                  </label>
                  <label>
                    <span>Trần lượt gọi / ngày</span>
                    <input
                      type="number"
                      min="10"
                      max="100000"
                      step="10"
                      value={reqLimitInput}
                      onChange={(e) => {
                        budgetDirtyRef.current = true
                        setReqLimitInput(e.target.value)
                      }}
                    />
                  </label>
                  <label>
                    <span>Trần token / ngày</span>
                    <input
                      type="number"
                      min="10000"
                      max="1000000000"
                      step="10000"
                      value={tokenLimitInput}
                      onChange={(e) => {
                        budgetDirtyRef.current = true
                        setTokenLimitInput(e.target.value)
                      }}
                    />
                  </label>
                  <label>
                    <span>Giữ cho Chat (%)</span>
                    <input
                      type="number"
                      min="0"
                      max="90"
                      step="5"
                      value={reservePctInput}
                      onChange={(e) => {
                        budgetDirtyRef.current = true
                        setReservePctInput(e.target.value)
                      }}
                    />
                  </label>
                  <div className="papa-row-actions">
                    <button type="submit" disabled={savingBudget}>
                      {savingBudget ? 'Đang lưu…' : 'Lưu ngân sách'}
                    </button>
                  </div>
                </form>
                {budgetNotice && (
                  <p
                    role={budgetNotice.tone === 'danger' ? 'alert' : 'status'}
                    className={`papa-alert ${budgetNotice.tone === 'danger' ? 'papa-alert-danger' : 'papa-alert-success'}`}
                  >
                    {budgetNotice.text}
                  </p>
                )}
              </details>
            </section>
          )}

          {/* Stage-1 Decision Gate */}
          {decisionGate &&
            (() => {
              const totalGateBudget =
                decisionGate.dailyBudgetPerKey * Math.max(1, decisionGate.configuredKeysCount)
              const gateRatio =
                totalGateBudget > 0 ? decisionGate.totalCallsToday / totalGateBudget : 0
              return (
                <section className="papa-card">
                  <header className="papa-card-head">
                    <div>
                      <h2 className="papa-section-title">
                        Cổng quyết định Stage-1 (Decision Gate)
                      </h2>
                      <p className="papa-card-desc">
                        Lọc nhiễu, khóa L3 và định tuyến công cụ bằng{' '}
                        <code className="papa-code">{decisionGate.model}</code> (0 output token); tự
                        động dự phòng về Stage-2 khi chưa có key hoặc chạm giới hạn.
                      </p>
                    </div>
                    <span
                      className={`papa-pill papa-pill-mono ${GATE_STATUS_META[decisionGate.status].tone}`.trim()}
                    >
                      {GATE_STATUS_META[decisionGate.status].label}
                    </span>
                  </header>

                  <div className="papa-kpi-grid papa-kpi-grid-2x2">
                    <div className="papa-kpi-tile">
                      <span className="papa-kpi-label">Lượt Gate hôm nay</span>
                      <strong className="papa-kpi-value">
                        {decisionGate.totalCallsToday.toLocaleString('en-US')}/
                        {totalGateBudget.toLocaleString('en-US')}
                      </strong>
                    </div>
                    <div className="papa-kpi-tile">
                      <span className="papa-kpi-label">Triage / Pre-Router</span>
                      <strong className="papa-kpi-value">
                        {decisionGate.triageCallsToday.toLocaleString('en-US')} /{' '}
                        {decisionGate.routerCallsToday.toLocaleString('en-US')}
                      </strong>
                    </div>
                    <div className="papa-kpi-tile">
                      <span className="papa-kpi-label">Key khả dụng</span>
                      <strong
                        className="papa-kpi-value"
                        data-tone={
                          decisionGate.status === 'ready'
                            ? 'primary'
                            : decisionGate.status === 'degraded_cooldown'
                              ? 'warn'
                              : undefined
                        }
                      >
                        {decisionGate.activeKeysCount} / {decisionGate.configuredKeysCount}
                      </strong>
                    </div>
                    <div className="papa-kpi-tile">
                      <span className="papa-kpi-label">Token vào (0 output)</span>
                      <strong className="papa-kpi-value">
                        {formatCompactTokens(decisionGate.inputTokensToday)}
                      </strong>
                    </div>
                  </div>

                  <div className="papa-progress">
                    <div className="papa-progress-head">
                      <span>
                        {decisionGate.model},{' '}
                        {decisionGate.billingTier === 'paid'
                          ? `Trả phí (~$${decisionGate.estimatedCostUsdToday.toFixed(4)})`
                          : 'Miễn phí'}
                        {decisionGate.coolingDownKeysCount > 0
                          ? `, ${decisionGate.coolingDownKeysCount} key đang hạ nhiệt`
                          : ''}
                      </span>
                      <span className="papa-pill-mono">
                        Reset lúc{' '}
                        {new Date(decisionGate.resetAtUtcIso).toLocaleTimeString('vi-VN', {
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
                        data-tone={
                          decisionGate.status === 'degraded_cooldown'
                            ? 'warn'
                            : gateRatio >= 0.9
                              ? 'danger'
                              : 'primary'
                        }
                        style={{
                          transform: `scaleX(${Math.min(1, gateRatio)})`,
                        }}
                      />
                    </div>
                  </div>
                </section>
              )
            })()}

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
              <p
                role={goalNotice.tone === 'danger' ? 'alert' : 'status'}
                className={`papa-alert ${goalNotice.tone === 'danger' ? 'papa-alert-danger' : 'papa-alert-success'}`}
              >
                {goalNotice.text}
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
                            {DOMAIN_LABEL[g.domain] ?? g.domain}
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
                                ? `Chờ đến ${timestamp.format(new Date(g.nextCheckAt))}`
                                : 'Đang canh'}
                          </span>
                        </div>
                        {g.lastReason && (
                          <span className="papa-row-sub">
                            <strong>
                              {g.lastDecision
                                ? (GOAL_DECISION_LABEL[g.lastDecision] ?? g.lastDecision)
                                : 'Chưa rõ'}
                              :
                            </strong>{' '}
                            {g.lastReason}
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
                      {DOMAIN_LABEL[entry.domain] ?? entry.domain},{' '}
                      {timestamp.format(new Date(entry.createdAt))}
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
              <p role="alert" className="papa-alert papa-alert-danger">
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
    </div>
  )
}
