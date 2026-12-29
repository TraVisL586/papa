import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import { z } from 'zod'
import { post } from '../../shared/http'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import { HistorySummary, shortDate, type HistoryAnalysis } from './HistorySummary'
import { FinanceSummary, type CashflowForecast } from './FinanceSummary'
import { FinanceUpdates } from './FinanceUpdates'
import { CashflowWatch } from './CashflowWatch'
import { TransactionEditor } from './TransactionEditor'
import { datetime, vnd, monthlyFlow, monthKey, type WalletEntry, vietnamLocalTime } from './ledger'
import { columns, cells } from './studio-sheet'
import './finance.css'
import './studio.css'

type Bill = { amountVnd: number | null; dueDate: string | null; paid: boolean }
type SourceDocument = {
  id: string
  advanceId: string
  label: string
  kind: 'rental' | 'invoice' | 'group'
  confirmedByUser?: boolean
  participants?: { id: string; label: string; expectedVnd: number }[]
  amountVnd: number
  returnedAt?: string | null
  dueAt?: string | null
  refundable?: boolean | null
  deductedAsFee?: boolean
  eligible?: boolean | null
  statementId?: string | null
  submissionStatus?: string
}
const documentPreview = z
  .object({
    id: z.string().min(1),
    advanceId: z.string().min(1),
    label: z.string().min(1),
    kind: z.enum(['rental', 'invoice', 'group']),
    amountVnd: z.number().int().safe().positive(),
    returnedAt: z.string().datetime({ offset: true }).nullable().optional(),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    refundable: z.boolean().nullable().optional(),
    deductedAsFee: z.boolean().optional(),
    eligible: z.boolean().nullable().optional(),
    statementId: z.string().nullable().optional(),
    submissionStatus: z.string().optional(),
  })
  .passthrough()
type Draft = {
  revision: number
  anchorDate: string | null
  scenarioId: string | null
  openingBalanceVnd: number | null
  entries: WalletEntry[]
  documents?: SourceDocument[]
  bills: Record<'electricity' | 'water', Bill>
  decisions: Record<string, 'confirmed' | 'dismissed'>
}
type Studio = Draft & {
  setupRequired?: boolean
  monitoringEnabled?: boolean | null
  available: boolean
  balanceVnd: number | null
  external: WalletEntry[]
  analysis: HistoryAnalysis
  historyReview?: { status: string; revision: number; message?: string } | null
  protectedIds?: string[]
  scenarios: { id: string; label: string; description: string }[]
}
const payload = (view: Draft): Draft => ({
  revision: view.revision,
  anchorDate: view.anchorDate,
  scenarioId: view.scenarioId,
  openingBalanceVnd: view.openingBalanceVnd,
  entries: view.entries,
  documents: view.documents ?? [],
  bills: view.bills,
  decisions: view.decisions,
})
const net = (entries: WalletEntry[]) =>
  entries
    .filter((row) => row.status !== 'pending')
    .reduce((sum, row) => sum + BigInt(Number.isSafeInteger(row.amountVnd) ? row.amountVnd : 0), 0n)
const closing = (draft: Draft) =>
  draft.openingBalanceVnd === null || !Number.isSafeInteger(draft.openingBalanceVnd)
    ? null
    : Number(BigInt(draft.openingBalanceVnd) + net(draft.entries))
const today = () => vietnamLocalTime().slice(0, 10)
const ledgerFilters = [
  ['all', 'Tất cả'],
  ['income', 'Thu'],
  ['expense', 'Chi'],
  ['pending', 'Chờ ghi sổ'],
] as const

export function FinanceStudio({
  transactionId,
  watchId,
  initialEditing = false,
}: {
  transactionId?: string
  watchId?: string
  initialEditing?: boolean
}) {
  const [stage, setStage] = useState<'loading' | 'welcome' | 'editing' | 'active'>('loading')
  const [replacement, setReplacement] = useState(false)
  const [follow, setFollow] = useState(true)
  const [source, setSource] = useState<Studio>()
  const [draft, setDraft] = useState<Draft>()
  const [scenario, setScenario] = useState('all-finance-ucs')
  const [anchor, setAnchor] = useState(today)
  const confirm = useConfirmDialog()
  const [tab, setTab] = useState<'transactions' | 'schedules' | 'evidence'>('transactions')
  const [editing, setEditing] = useState<WalletEntry>()
  const [filter, setFilter] = useState('')
  const [direction, setDirection] = useState<(typeof ledgerFilters)[number][0]>('all')
  const [page, setPage] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [demoAvailable, setUatAvailable] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [issues, setIssues] = useState<{ path: (string | number)[]; message: string }[]>([])
  const [conflict, setConflict] = useState<Studio>()
  const attempt = useRef<{ key: string; id: string }>(undefined)
  const inFlight = useRef(false)
  const openedTransaction = useRef<string | undefined>(undefined)
  const forecastDetails = useRef<HTMLDetailsElement>(null)
  const [watchedForecast, setWatchedForecast] = useState<CashflowForecast | null>()
  const hasMatchingWatch = watchedForecast !== undefined
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/demo/status', { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) setUatAvailable(response.ok)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])
  const openForecast = useCallback(() => {
    const details = forecastDetails.current
    if (!details) return
    details.open = true
    details.scrollIntoView({ block: 'start' })
  }, [])
  useEffect(() => {
    if (stage !== 'active') return
    if (watchId ? hasMatchingWatch : location.hash === '#finance-analysis') openForecast()
  }, [stage, watchId, hasMatchingWatch, openForecast])
  async function read(signal?: AbortSignal) {
    const response = await fetch('/api/finance/studio', { signal, cache: 'no-store' })
    if (!response.ok) throw new Error('Chưa mở được dữ liệu thử.')
    return response.json() as Promise<Studio>
  }
  useEffect(() => {
    let stopped = false
    void read()
      .then((view) => {
        if (stopped) return
        setSource(view)
        setDraft(payload(view))
        setAnchor(view.anchorDate ?? today())
        setScenario(view.scenarioId ?? 'all-finance-ucs')
        setStage(
          initialEditing && view.available
            ? 'editing'
            : !view.available ||
                (!view.setupRequired &&
                  (view.scenarioId ||
                    view.entries.length ||
                    view.external.length ||
                    view.balanceVnd !== null))
              ? 'active'
              : 'welcome',
        )
        setFollow(view.monitoringEnabled ?? true)
      })
      .catch((problem) => {
        if (!stopped) setError(problem.message)
      })
    return () => {
      stopped = true
    }
  }, [initialEditing])
  useEffect(() => {
    if (stage !== 'active') return
    const controller = new AbortController()
    let refreshing = false
    async function refresh() {
      if (inFlight.current || refreshing) return
      refreshing = true
      try {
        const view = await read(controller.signal)
        if (view && !controller.signal.aborted) {
          setSource((current) => (!current || view.revision >= current.revision ? view : current))
        }
      } catch {
        // Keep the last view when a background refresh fails.
      } finally {
        refreshing = false
      }
    }
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) void refresh()
    }
    const onWalletRefresh = () => {
      void refresh()
    }
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', restored)
    window.addEventListener('papa:wallet-refresh', onWalletRefresh)
    return () => {
      controller.abort()
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', restored)
      window.removeEventListener('papa:wallet-refresh', onWalletRefresh)
    }
  }, [stage])
  useEffect(() => {
    if (!transactionId) {
      openedTransaction.current = undefined
      return
    }
    if (!source || stage === 'editing' || openedTransaction.current === transactionId) return
    const entry = source.external.find((row) => row.id === transactionId)
    if (!entry) return
    openedTransaction.current = transactionId
    setEditing(entry)
  }, [source, stage, transactionId])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  function change(next: Draft) {
    setDraft(next)
    setDirty(true)
    setFeedback('')
    setIssues([])
    setError('')
  }
  async function commit(next: Draft, activation = false) {
    const command = {
        ...payload(next),
        ...(activation ? { replace: replacement, monitoringEnabled: follow } : {}),
      },
      key = JSON.stringify(command)
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() }
    const response = await fetch(
      '/api/finance/studio',
      post({ ...command, requestId: attempt.current.id }),
    )
    const data = await response.json()
    if (!response.ok) {
      if (data.latest) setConflict(data.latest)
      if (data.protectedIds)
        setSource((current) =>
          current
            ? {
                ...current,
                protectedIds: [
                  ...new Set([...(current.protectedIds ?? []), ...(data.protectedIds as string[])]),
                ],
              }
            : current,
        )
      setIssues(data.issues ?? [])
      throw new Error(data.error || 'Chưa lưu được thay đổi.')
    }
    setSource(data)
    setDraft(payload(data))
    setDirty(false)
    setConflict(undefined)
    setIssues([])
    return data as Studio
  }
  async function loadScenario() {
    if (!source || inFlight.current) return
    if (
      dirty &&
      !(await confirm({
        title: 'Nạp kịch bản mới?',
        body: 'Nạp kịch bản sẽ thay bản nháp chưa lưu. Ví đang dùng vẫn được giữ.',
        confirmLabel: 'Nạp kịch bản',
      }))
    )
      return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const response = await fetch(
        '/api/finance/studio/scenarios/' + scenario + '?anchorDate=' + anchor,
      )
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Chưa nạp được kịch bản.')
      // New identities keep old archived evidence separate even when reusing the same scenario.
      const generation = crypto.randomUUID()
      const ids = new Map<string, string>()
      for (const row of data.entries as WalletEntry[]) {
        ids.set(row.id, 'studio:' + generation + ':' + ids.size)
        if (row.reference) ids.set(row.reference, 'trial:' + generation + ':' + ids.size)
      }
      const remap = (value: unknown): unknown =>
        typeof value === 'string'
          ? (ids.get(value) ?? value)
          : Array.isArray(value)
            ? value.map(remap)
            : value && typeof value === 'object'
              ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remap(item)]))
              : value
      setDraft({ ...(remap(data) as Draft), revision: source.revision })
      setReplacement(true)
      setDirty(true)
      setPage(0)
      setFilter('')
      setFeedback('Đã nạp bản nháp. Bạn có thể chỉnh trước khi kích hoạt.')
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Chưa nạp được kịch bản.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  async function cancelSetup() {
    if (
      dirty &&
      !(await confirm({
        title: 'Bỏ các chỉnh sửa?',
        body: 'Các chỉnh sửa chưa lưu trong bản nháp sẽ bị bỏ.',
        confirmLabel: 'Bỏ chỉnh sửa',
        danger: true,
      }))
    )
      return
    if (!source) return
    setDraft(payload(source))
    setDirty(false)
    setReplacement(false)
    setError('')
    setFeedback('')
    setIssues([])
    setConflict(undefined)
    setStage(
      !source.setupRequired &&
        (source.scenarioId ||
          source.entries.length ||
          source.external.length ||
          source.balanceVnd !== null)
        ? 'active'
        : 'welcome',
    )
  }
  async function activate() {
    if (!draft || !source || inFlight.current) return
    const hasWallet = Boolean(
      source.scenarioId ||
      source.entries.length ||
      source.external.length ||
      source.balanceVnd !== null,
    )
    if (
      replacement &&
      hasWallet &&
      !(await confirm({
        title: 'Thay ví thử?',
        body: 'Thay ví thử bằng bản nháp này? Hồ sơ đối soát thử cũ sẽ dừng nhắc và giữ trong lịch sử. Giao dịch từ thanh toán hoặc luồng khác vẫn được giữ.',
        confirmLabel: 'Thay ví thử',
      }))
    )
      return
    inFlight.current = true
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await commit(draft, true)
      setStage('active')
      setReplacement(false)
      setPage(0)
      setFilter('')
      setFeedback(
        follow ? 'Đã kích hoạt ví và bật theo dõi.' : 'Đã kích hoạt ví. Theo dõi đang tắt.',
      )
      window.dispatchEvent(new Event('papa-demo-wallet-activated'))
    } catch (problem) {
      setError(
        problem instanceof Error
          ? problem.message
          : 'Chưa kích hoạt được. Ví hiện tại vẫn được giữ.',
      )
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  async function prepareUatData() {
    if (busy) return
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      const response = await fetch('/api/demo/scenarios/proactive-triage', post({}))
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Chưa chuẩn bị được dữ liệu thử.')
      const view = await read()
      setSource(view)
      setDraft(payload(view))
      setFeedback('Đã chuẩn bị ví, hóa đơn, khoản ứng và tồn kho thử cho tài khoản này.')
      window.dispatchEvent(new CustomEvent('papa-demo-prepared', { detail: result }))
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Chưa chuẩn bị được dữ liệu thử.')
    } finally {
      setBusy(false)
    }
  }
  const resetAttempt = useRef<string | undefined>(undefined)
  async function resetWallet() {
    if (!source || inFlight.current) return
    if (
      !(await confirm({
        title: 'Reset ví thử?',
        body: 'Theo dõi sẽ tắt, lịch sử thử được lưu lại và hồ sơ cũ dừng nhắc. Giao dịch thanh toán từ luồng khác không bị xóa.',
        confirmLabel: 'Reset ví',
        danger: true,
      }))
    )
      return
    inFlight.current = true
    setBusy(true)
    setError('')
    resetAttempt.current ??= crypto.randomUUID()
    try {
      const response = await fetch(
        '/api/finance/studio/reset',
        post({ revision: source.revision, requestId: resetAttempt.current }),
      )
      const next = await response.json()
      if (!response.ok) {
        if (next.latest) setConflict(next.latest)
        throw new Error(next.error || 'Chưa reset được ví.')
      }
      setSource(next)
      setDraft(payload(next))
      setStage('welcome')
      setDirty(false)
      setReplacement(false)
      setEditing(undefined)
      setConflict(undefined)
      setIssues([])
      setFeedback('')
      setFollow(true)
      setPage(0)
      setFilter('')
      setDirection('all')
      setScenario('all-finance-ucs')
      setAnchor(today())
      resetAttempt.current = undefined
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Chưa reset được ví.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  async function save(next: Draft): Promise<string | undefined> {
    if (stage === 'editing') {
      change(next)
      return undefined
    }
    return 'Chỉ chỉnh bản nháp trước khi kích hoạt ví.'
  }
  const setup = stage === 'editing'
  const active = stage === 'active'
  const ledger = setup
    ? (draft?.entries ?? [])
    : [...(source?.entries ?? []), ...(source?.external ?? [])]
  const filtered = ledger.filter(
    (row) =>
      (direction === 'all' ||
        (direction === 'pending'
          ? row.status === 'pending'
          : direction === 'income'
            ? row.amountVnd > 0
            : row.amountVnd < 0)) &&
      [row.label, row.memo, row.reference].some((value) =>
        value?.toLocaleLowerCase('vi').includes(filter.toLocaleLowerCase('vi')),
      ),
  )
  const ordered = [...filtered].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
  const shown = ordered.slice(page * 10, page * 10 + 10)
  const balance = draft ? closing(draft) : null
  const month = monthKey.format(new Date((source?.anchorDate ?? today()) + 'T12:00:00+07:00'))
  const flow = monthlyFlow([...(source?.entries ?? []), ...(source?.external ?? [])], month)
  return (
    <main className="finance finance-studio">
      <header className="finance-header">
        <div>
          <h1>{setup ? 'Thiết lập ví thử' : 'Tài chính'}</h1>
          <SourceLabel source="simulated" />
        </div>
        {active && source?.available && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void resetWallet()}
          >
            Reset ví thử
          </button>
        )}
        {setup && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void cancelSetup()}
          >
            Hủy chỉnh sửa
          </button>
        )}
      </header>
      {stage === 'welcome' && (
        <section className="panel finance-welcome">
          <h2>Bạn chưa thiết lập ví giao dịch thử</h2>
          <p>
            Chọn một kịch bản và chỉnh lịch sử theo ý bạn. Khi kích hoạt, ví sẽ dùng dữ liệu đó để
            phân tích và theo dõi.
          </p>
          <button type="button" onClick={() => setStage('editing')}>
            Bắt đầu
          </button>
        </section>
      )}
      {!draft && !error && <p role="status">Đang mở bàn thử…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          {issues.length > 0 && (
            <ul>
              {issues.slice(0, 8).map((issue, index) => (
                <li key={index}>
                  {issue.path[0] === 'entries'
                    ? `Dòng ${Number(issue.path[1]) + 1}, ${issue.path[2]}`
                    : issue.path.join('.')}
                  : {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {conflict && (
        <aside className="panel">
          <p>Ví hiện tại ở bản {conflict.revision}. Bản nháp của bạn chưa bị ghi đè.</p>
          <button
            type="button"
            onClick={() =>
              void confirm({
                title: 'Tải lại dữ liệu nguồn?',
                body: 'Bỏ bản nháp hiện tại để tải dữ liệu mới nhất?',
                confirmLabel: 'Tải lại nguồn',
                danger: true,
              }).then((ok) => {
                if (ok) {
                  setSource(conflict)
                  setDraft(payload(conflict))
                  setAnchor(conflict.anchorDate ?? today())
                  setScenario(conflict.scenarioId ?? 'all-finance-ucs')
                  setConflict(undefined)
                  setDirty(false)
                  setError('')
                  setIssues([])
                  setPage(0)
                }
              })
            }
          >
            Tải lại nguồn
          </button>
        </aside>
      )}
      {draft && source && (setup || active) && (
        <>
          {setup && (
            <section className="panel studio-controls">
              <label>
                Tình huống
                <select
                  aria-label="Tình huống"
                  value={scenario}
                  disabled={busy}
                  onChange={(event) => setScenario(event.target.value)}
                >
                  {source.scenarios.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Ngày dữ liệu
                <input
                  aria-label="Ngày dữ liệu"
                  type="date"
                  value={anchor}
                  disabled={busy}
                  onChange={(event) => setAnchor(event.target.value)}
                />
              </label>
              <button
                type="button"
                disabled={busy || !anchor || Boolean(conflict)}
                onClick={() => void loadScenario()}
              >
                {busy ? 'Đang xử lý…' : 'Nạp bản nháp'}
              </button>
              <p className="studio-activation-help">
                Nạp kịch bản để xem và chỉnh trước. Ví đang dùng chỉ thay đổi sau khi bạn kích hoạt.
              </p>
              <details className="studio-sample-note">
                <summary>Mẫu này kiểm gì?</summary>
                <p>{source.scenarios.find((item) => item.id === scenario)?.description}</p>
              </details>
            </section>
          )}
          <section className="panel studio-active" aria-label="Trạng thái ví thử">
            <div>
              <span className="studio-balance-label">
                {setup ? 'Số dư sau lịch sử trong bản nháp' : 'Số dư ví thử'}
              </span>
              <strong>
                {setup
                  ? balance === null
                    ? 'Chưa có số dư'
                    : vnd.format(balance)
                  : source.balanceVnd === null
                    ? 'Chưa có số dư'
                    : vnd.format(source.balanceVnd)}
              </strong>
            </div>
            <div>
              <p>
                {(setup ? draft.entries.length : source.entries.length) + source.external.length}{' '}
                giao dịch · {(setup ? draft.documents : source.documents)?.length ?? 0} chứng từ
              </p>
              <span>
                {setup
                  ? 'Bản nháp: ' +
                    (source.scenarios.find((item) => item.id === draft.scenarioId)?.label ??
                      'Dữ liệu tùy chỉnh')
                  : source.scenarioId
                    ? 'Khởi tạo từ: ' +
                      (source.scenarios.find((item) => item.id === source.scenarioId)?.label ??
                        'Dữ liệu tùy chỉnh')
                    : 'Dữ liệu tùy chỉnh'}
                {(setup ? draft.anchorDate : source.anchorDate) &&
                  ' · ' + shortDate((setup ? draft.anchorDate : source.anchorDate)!)}
              </span>
            </div>
          </section>
          {active && (
            <section className="panel finance-active-overview" aria-label="Tổng quan ví đang dùng">
              {demoAvailable && (
                <button
                  type="button"
                  className="secondary finance-demo-prepare"
                  disabled={busy}
                  onClick={() => void prepareUatData()}
                >
                  {busy ? 'Đang chuẩn bị…' : 'Chuẩn bị dữ liệu Demo'}
                </button>
              )}
              <dl>
                <div>
                  <dt>Tiền thu · {month}</dt>
                  <dd className="finance-income">+{vnd.format(flow.income)}</dd>
                </div>
                <div>
                  <dt>Tiền chi · {month}</dt>
                  <dd className="finance-expense">−{vnd.format(flow.expense)}</dd>
                </div>
              </dl>
              <CashflowWatch
                watchId={watchId}
                walletRevision={source.revision}
                onEnabledChange={setFollow}
                onWatchForecast={setWatchedForecast}
              />
              {source.analysis.estimatedForecast?.status === 'short' && (
                <p className="finance-expense">
                  Nếu các khoản lặp tiếp tục, ví có thể thiếu{' '}
                  {vnd.format(source.analysis.estimatedForecast.shortfallVnd ?? 0)}.{' '}
                  <a href="#finance-analysis" onClick={openForecast}>
                    Xem căn cứ
                  </a>
                </p>
              )}
            </section>
          )}
          {active && <FinanceUpdates revision={source.revision} />}
          <section
            className="panel studio-workspace"
            aria-label={setup ? 'Bản nháp dữ liệu' : 'Lịch sử giao dịch'}
          >
            <div className="finance-section-head">
              <div>
                <h2>
                  Lịch sử giao dịch <span className="studio-count">{ledger.length}</span>
                </h2>
                {setup && (
                  <span className="studio-badge" role="status">
                    Bản nháp · Chưa kích hoạt
                  </span>
                )}
              </div>
            </div>
            {feedback && <p role="status">{feedback}</p>}
            {dirty && !setup && (
              <p className="studio-muted">Lưu thay đổi ví trước khi chỉnh sửa từng giao dịch.</p>
            )}
            <>
              <div className="finance-section-head">
                <label className="studio-search">
                  <span>Tìm giao dịch</span>
                  <input
                    value={filter}
                    onChange={(event) => {
                      setFilter(event.target.value)
                      setPage(0)
                    }}
                  />
                </label>
                {setup && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || draft.entries.length >= 1000}
                    onClick={() =>
                      setEditing({
                        id: 'studio:manual:' + crypto.randomUUID(),
                        label: '',
                        amountVnd: -10000,
                        occurredAt: (draft.anchorDate ?? today()) + 'T08:00:00+07:00',
                        status: 'posted',
                        memo: null,
                        reference: null,
                        senderId: null,
                      })
                    }
                  >
                    Thêm giao dịch
                  </button>
                )}
              </div>
              {!setup && (
                <div className="finance-filters" role="group" aria-label="Lọc thu chi">
                  {ledgerFilters.map(([value, label]) => (
                    <button
                      type="button"
                      key={value}
                      aria-pressed={direction === value}
                      onClick={() => {
                        setDirection(value)
                        setPage(0)
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {active && shown.length > 0 && (
                <>
                  <div className="finance-ledger-columns" aria-hidden="true">
                    <span>Đối tác / nội dung</span>
                    <span>Số tiền · VND</span>
                  </div>
                  <ul className="finance-wallet-list">
                    {shown.map((row) => {
                      const incoming = row.amountVnd > 0
                      const pending = row.status === 'pending'
                      const signedAmount =
                        (incoming ? '+' : '−') + vnd.format(Math.abs(row.amountVnd))
                      return (
                        <li key={row.id}>
                          <button
                            type="button"
                            aria-label={`Xem giao dịch ${row.label}, ${signedAmount}, ${pending ? 'chờ ghi sổ' : 'đã ghi sổ'}`}
                            onClick={() => setEditing(row)}
                          >
                            <span
                              className={
                                'finance-entry-direction ' + (incoming ? 'is-income' : 'is-expense')
                              }
                              aria-hidden="true"
                            >
                              {incoming ? '↓' : '↑'}
                            </span>
                            <span className="finance-wallet-party">
                              <strong>{row.label}</strong>
                              <small className="finance-entry-date">
                                <time dateTime={row.occurredAt}>
                                  {datetime.format(new Date(row.occurredAt))}
                                </time>
                                <span className={'finance-status' + (pending ? ' is-pending' : '')}>
                                  {pending ? 'Chờ ghi sổ' : 'Đã ghi sổ'}
                                </span>
                              </small>
                              {row.id.startsWith('stripe:') && <SourceLabel source="sandbox" />}
                              {row.memo && <small className="finance-entry-memo">{row.memo}</small>}
                            </span>
                            <strong className={incoming ? 'finance-income' : 'finance-expense'}>
                              {signedAmount}
                            </strong>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
              {setup && shown.length > 0 && (
                <div
                  className="studio-table-wrap"
                  tabIndex={0}
                  aria-label="Bảng giao dịch cuộn ngang"
                >
                  <table className="studio-table studio-read-table">
                    <caption>Giao dịch · VND</caption>
                    <thead>
                      <tr>
                        {columns.slice(0, 5).map((column) => (
                          <th key={column} scope="col">
                            {column}
                          </th>
                        ))}
                        <th scope="col">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((row) => (
                        <tr key={row.id}>
                          <td className="studio-col-date">{shortDate(cells(row)[0])}</td>
                          <td className="studio-col-title">
                            <span>{row.label}</span>
                            <small className="studio-row-date">{shortDate(cells(row)[0])}</small>
                            {row.status === 'pending' && (
                              <small className="studio-pending">Chờ ghi sổ</small>
                            )}
                          </td>
                          <td
                            className={row.amountVnd > 0 ? 'finance-income' : 'studio-empty-amount'}
                          >
                            {row.amountVnd > 0 ? vnd.format(row.amountVnd) : '—'}
                          </td>
                          <td
                            className={
                              row.amountVnd < 0 ? 'finance-expense' : 'studio-empty-amount'
                            }
                          >
                            {row.amountVnd < 0 ? vnd.format(-row.amountVnd) : '—'}
                          </td>
                          <td className={row.memo ? 'studio-col-memo' : 'studio-col-memo is-empty'}>
                            {row.memo || '—'}
                          </td>
                          <td className="studio-col-action">
                            <button
                              type="button"
                              className="secondary"
                              disabled={busy || (!setup && dirty)}
                              aria-label={'Chi tiết giao dịch ' + row.label}
                              onClick={() => setEditing(row)}
                            >
                              {!replacement && source.protectedIds?.includes(row.id)
                                ? 'Xem'
                                : 'Sửa'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {!shown.length && (
                <p>
                  {active
                    ? 'Chưa có giao dịch trong bộ lọc này.'
                    : 'Chưa có lịch sử. Chọn kịch bản để nạp bản nháp.'}
                </p>
              )}
              <div className="studio-pagination">
                <button
                  type="button"
                  className="secondary"
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  Trang trước
                </button>
                <span>
                  {ordered.length ? page * 10 + 1 : 0}–{Math.min(page * 10 + 10, ordered.length)} /{' '}
                  {ordered.length}
                </span>
                <button
                  type="button"
                  className="secondary"
                  disabled={(page + 1) * 10 >= ordered.length}
                  onClick={() => setPage(page + 1)}
                >
                  Trang sau
                </button>
              </div>
              {setup && (
                <details className="studio-data-options">
                  <summary>Số dư & hóa đơn</summary>
                  <div className="studio-balances">
                    <label>
                      Số dư sau lịch sử
                      <input
                        aria-label="Số dư sau lịch sử"
                        type="number"
                        step="1"
                        disabled={busy}
                        value={balance ?? ''}
                        onChange={(event) => {
                          const n = Number(event.target.value)
                          if (event.target.value === '')
                            change({ ...draft, openingBalanceVnd: null })
                          else if (Number.isSafeInteger(n))
                            change({
                              ...draft,
                              openingBalanceVnd: Number(BigInt(n) - net(draft.entries)),
                            })
                        }}
                      />
                    </label>
                    <span className="studio-muted">VND · chưa gồm tiền chờ ghi sổ</span>
                  </div>
                  <label>
                    Ngày kiểm tra ví
                    <input
                      type="date"
                      value={draft.anchorDate ?? ''}
                      disabled={busy}
                      onChange={(event) =>
                        change({ ...draft, anchorDate: event.target.value || null })
                      }
                    />
                  </label>
                  <details>
                    <summary>Hóa đơn đã biết</summary>
                    {(['electricity', 'water'] as const).map((id) => (
                      <div key={id} className="studio-bill">
                        <strong>{id === 'electricity' ? 'Tiền điện' : 'Tiền nước'}</strong>
                        <label>
                          Số tiền
                          <input
                            type="number"
                            value={draft.bills[id].amountVnd ?? ''}
                            disabled={busy}
                            onChange={(event) =>
                              change({
                                ...draft,
                                bills: {
                                  ...draft.bills,
                                  [id]: {
                                    ...draft.bills[id],
                                    amountVnd:
                                      event.target.value === '' ? null : Number(event.target.value),
                                  },
                                },
                              })
                            }
                          />
                        </label>
                        <label>
                          Đến hạn
                          <input
                            type="date"
                            value={draft.bills[id].dueDate ?? ''}
                            disabled={busy}
                            onChange={(event) =>
                              change({
                                ...draft,
                                bills: {
                                  ...draft.bills,
                                  [id]: { ...draft.bills[id], dueDate: event.target.value || null },
                                },
                              })
                            }
                          />
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={draft.bills[id].paid}
                            disabled={busy}
                            onChange={(event) =>
                              change({
                                ...draft,
                                bills: {
                                  ...draft.bills,
                                  [id]: { ...draft.bills[id], paid: event.target.checked },
                                },
                              })
                            }
                          />
                          Đã trả
                        </label>
                      </div>
                    ))}
                  </details>
                </details>
              )}
            </>
          </section>
          {setup && (
            <section className="panel finance-activation" aria-label="Kích hoạt ví thử">
              <h2>
                {replacement && source.scenarioId
                  ? 'Thay ví bằng bản nháp này'
                  : 'Sẵn sàng kích hoạt'}
              </h2>
              <p>
                {draft.entries.length} giao dịch · Số dư{' '}
                {balance === null ? 'chưa biết' : vnd.format(balance)}. Chỉ dùng trong phiên này.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={follow}
                  disabled={busy}
                  onChange={(event) => setFollow(event.target.checked)}
                />
                Theo dõi ví và nhắc khi có việc cần chú ý
              </label>
              <p className="studio-muted">
                Agent rà lịch sử sau khi kích hoạt, chỉ nhắc khi có đủ căn cứ.
              </p>
              <button
                type="button"
                disabled={busy || Boolean(conflict) || (!draft.entries.length && balance === null)}
                onClick={() => void activate()}
              >
                {busy ? 'Đang kích hoạt…' : follow ? 'Kích hoạt ví và theo dõi' : 'Kích hoạt ví'}
              </button>
            </section>
          )}
          {active && (
            <details
              ref={forecastDetails}
              id="finance-analysis"
              className="panel studio-disclosure"
              onToggle={(event) => {
                if (event.currentTarget.open && tab === 'transactions') setTab('schedules')
              }}
            >
              <summary>Dự báo và khoản định kỳ</summary>
              {watchId && hasMatchingWatch ? (
                watchedForecast ? (
                  <FinanceSummary forecast={watchedForecast} />
                ) : (
                  <p>Chưa có kết quả cho lượt theo dõi này.</p>
                )
              ) : (
                <HistorySummary analysis={source.analysis} />
              )}
              {dirty && <p className="studio-muted">Kết quả theo dữ liệu đã lưu.</p>}
              {source.historyReview?.status === 'unavailable' && (
                <p role="status">{source.historyReview.message}</p>
              )}
              <div className="studio-tabs" role="group" aria-label="Nội dung bàn thử">
                {(['schedules', 'evidence'] as const).map((value, index) => (
                  <button
                    key={value}
                    type="button"
                    className="secondary"
                    aria-pressed={tab === value}
                    onClick={() => setTab(value)}
                  >
                    {['Khoản định kỳ', 'Bằng chứng'][index]}
                  </button>
                ))}
              </div>
              {tab === 'schedules' && (
                <div className="studio-schedules">
                  <p>
                    Các khoản được nhận diện từ lịch sử. Đây là dự báo, không phải giao dịch đã phát
                    sinh.
                  </p>
                  {source.analysis.candidates.map((item) => (
                    <article className="panel" key={item.key}>
                      <header>
                        <h3>{item.counterparty}</h3>
                        <span className="studio-badge">
                          {draft.decisions[item.key] === 'dismissed'
                            ? 'Đã bỏ theo dõi'
                            : draft.decisions[item.key] === 'confirmed'
                              ? 'Đã xác nhận'
                              : 'Chưa xác nhận · Ước tính'}
                        </span>
                      </header>
                      <p>
                        {vnd.format(item.amountVnd)} ·{' '}
                        {item.frequency === 'monthly'
                          ? 'Hằng tháng'
                          : item.frequency === 'weekly'
                            ? 'Hằng tuần'
                            : 'Hai tuần một lần'}{' '}
                        · Dự kiến {shortDate(item.nextDate)}
                      </p>
                      <p>
                        {item.explanation}
                        {!item.active &&
                          ' Kỳ dự kiến đã qua nhưng chưa có khoản mới; chưa tự đoán kỳ tiếp.'}
                      </p>
                    </article>
                  ))}
                  {!source.analysis.candidates.length && <p>Chưa có chu kỳ đủ căn cứ.</p>}
                </div>
              )}
              {tab === 'evidence' && (
                <section>
                  <h3>Giao dịch làm căn cứ</h3>
                  <p>
                    Đây là dữ kiện gốc được dùng để nhận diện; không phải câu trả lời dựng sẵn cho
                    kịch bản.
                  </p>
                  {source.analysis.candidates.map((item) => (
                    <details key={item.key}>
                      <summary>
                        {item.counterparty} · {item.evidenceIds.length} giao dịch
                      </summary>
                      <ul>
                        {item.evidenceIds.map((id) => {
                          const row = [...source.entries, ...source.external].find(
                            (entry) => entry.id === id,
                          )
                          return (
                            <li key={id}>
                              {row
                                ? `${shortDate(cells(row)[0])} · ${row.label} · ${vnd.format(row.amountVnd)} · ${row.memo ?? ''}`
                                : id}
                            </li>
                          )
                        })}
                      </ul>
                    </details>
                  ))}
                </section>
              )}
            </details>
          )}
          {setup && !!source.external.length && (
            <details className="panel">
              <summary>{source.external.length} giao dịch từ luồng khác · Chỉ đọc</summary>
              <p>Giữ riêng giao dịch Stripe và đối soát, không sửa qua bảng thử này.</p>
              <ul>
                {source.external.slice(0, 30).map((row) => (
                  <li key={row.id}>
                    {row.label} · {vnd.format(row.amountVnd)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {active && (
            <details className="panel">
              <summary>Hóa đơn đã biết</summary>
              <ul>
                {Object.entries(source.bills).map(([id, bill]) => (
                  <li key={id}>
                    <strong>{id === 'electricity' ? 'Tiền điện' : 'Tiền nước'}</strong> ·{' '}
                    {bill.amountVnd === null ? 'Chưa xác minh số tiền' : vnd.format(bill.amountVnd)}{' '}
                    ·{' '}
                    {bill.paid
                      ? 'Đã trả'
                      : bill.dueDate
                        ? 'Hạn ' + shortDate(bill.dueDate)
                        : 'Chưa có hạn'}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {(draft?.documents?.length ?? 0) > 0 && (
            <details className="panel studio-documents">
              <summary>
                Chứng từ <span className="studio-count">{draft.documents?.length}</span>
              </summary>
              <div role="region" aria-label="Chứng từ mô phỏng">
                {draft?.documents?.map((doc) => (
                  <details className="studio-document" key={doc.id}>
                    <summary>
                      {doc.label}
                      <span>{vnd.format(doc.amountVnd)}</span>
                    </summary>
                    {doc.kind === 'group' && (
                      <>
                        <p>
                          {doc.confirmedByUser
                            ? 'Phần chia đã được bạn xác nhận'
                            : 'Phần chia từ dữ liệu mẫu · chưa được bạn xác nhận, không dùng để kết luận người nợ'}
                        </p>
                        <ul>
                          {doc.participants?.map((person) => (
                            <li key={person.id}>
                              {person.label} · {vnd.format(person.expectedVnd)}
                            </li>
                          ))}
                        </ul>
                        {setup && (
                          <label className="check-label">
                            <input
                              type="checkbox"
                              checked={doc.confirmedByUser === true}
                              onChange={(event) =>
                                change({
                                  ...draft,
                                  documents: draft.documents?.map((item) =>
                                    item.id === doc.id
                                      ? { ...item, confirmedByUser: event.target.checked }
                                      : item,
                                  ),
                                })
                              }
                            />
                            Tôi xác nhận danh sách và phần chia này
                          </label>
                        )}
                      </>
                    )}
                    {doc.kind === 'rental' && (
                      <p>
                        {doc.deductedAsFee
                          ? 'Cọc được trừ vào phí thuê, không yêu cầu hoàn.'
                          : 'Có được hoàn: ' +
                            (doc.refundable === true
                              ? 'Có'
                              : doc.refundable === false
                                ? 'Không'
                                : 'Chưa rõ')}
                        {' · Trả đồ: ' +
                          (doc.returnedAt
                            ? shortDate(doc.returnedAt.slice(0, 10))
                            : 'Chưa xác nhận')}
                        {' · Hạn hoàn: ' +
                          (doc.dueAt ? shortDate(doc.dueAt.slice(0, 10)) : 'Chưa rõ')}
                      </p>
                    )}
                    {doc.kind === 'invoice' && (
                      <p>
                        {'Quyền đề nghị hoàn: ' +
                          (doc.eligible === true ? 'Đã xác nhận' : 'Chưa xác nhận')}
                        {' · Bản kê: ' + (doc.statementId ?? 'Chưa có')}
                        {' · Trạng thái: ' +
                          {
                            not_submitted: 'Chưa nộp',
                            submitted: 'Đã nộp',
                            reimbursed: 'Đã hoàn ứng',
                            unknown: 'Chưa xác minh',
                          }[doc.submissionStatus ?? 'unknown']}
                      </p>
                    )}
                    {setup && (
                      <details>
                        <summary>Xem / chỉnh dữ kiện chứng từ</summary>
                        <textarea
                          aria-label={'Chứng từ ' + doc.id}
                          key={JSON.stringify(doc)}
                          defaultValue={JSON.stringify(doc, null, 2)}
                          rows={12}
                          onBlur={(event) => {
                            try {
                              const next = documentPreview.parse(JSON.parse(event.target.value))
                              change({
                                ...draft!,
                                documents: draft!.documents!.map((row) =>
                                  row.id === doc.id ? next : row,
                                ),
                              })
                            } catch {
                              setError(
                                'Chứng từ cần là đối tượng JSON đúng cấu trúc, tên, số tiền và ngày giờ hợp lệ. Bản cũ vẫn được giữ; sửa lại trước khi áp dụng.',
                              )
                            }
                          }}
                        />
                      </details>
                    )}
                  </details>
                ))}
              </div>
            </details>
          )}
        </>
      )}
      {editing && draft && source && (
        <TransactionEditor
          key={editing.id}
          entry={editing}
          draftOnly={setup}
          viewOnly={!setup}
          busy={busy}
          readOnly={
            !setup || (!replacement && (source.protectedIds?.includes(editing.id) ?? false))
          }
          onClose={() => setEditing(undefined)}
          onSave={(entry) =>
            save({
              ...draft,
              entries: draft.entries.some((row) => row.id === entry.id)
                ? draft.entries.map((row) => (row.id === entry.id ? entry : row))
                : [entry, ...draft.entries],
            })
          }
          onRemove={
            setup && draft.entries.some((row) => row.id === editing.id)
              ? () =>
                  save({
                    ...draft,
                    entries: draft.entries.filter((row) => row.id !== editing.id),
                    documents: draft.documents?.filter((doc) => doc.advanceId !== editing.id),
                  })
              : undefined
          }
        />
      )}
    </main>
  )
}
