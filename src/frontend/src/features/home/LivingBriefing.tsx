import { useCallback, useEffect, useState } from 'react'
import { navigate } from '../../app/router'
import {
  approveAction,
  batchApproveActions,
  dismissAction,
  fetchCurrentBriefing,
  snoozeAction,
  undoAction,
  updateAutonomyPolicy,
} from '../../shared/proactive/api'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import type { BriefingItem, MicroAction, ProactiveBriefing } from '../../shared/proactive/types'
import { useUndoToast } from '../../shared/proactive/UndoToast'
import { GoalsBar } from './GoalsBar'

export type BriefingMode = 'whisper' | 'inline-stream' | 'compact-bar' | 'drawer'

const TIER_LABEL: Record<BriefingItem['tier'], string> = {
  L0: 'L0 Quan sát',
  L1: 'L1 Soạn sẵn',
  L2: 'L2 Tự động',
  L3: 'L3 Xác nhận bắt buộc',
}

const DOMAIN_LABEL: Record<string, string> = {
  study: 'học tập',
  finance: 'tài chính',
  personal: 'cá nhân',
  mcp: 'MCP',
  os: 'OS',
  calendar: 'lịch',
}

const ALLOWED_ROUTE_PREFIXES = [
  '/ca-nhan',
  '/hoc-tap',
  '/chi-tieu',
  '/tai-chinh',
  '/hoat-dong-nen',
  '/ket-noi',
  '/hop-thu',
  '/tai-khoan',
]

function safeInternalRoute(url: string | null | undefined): string | null {
  if (!url) return null
  const trimmed = url.trim()
  if (!/^\/(?![/\\])/.test(trimmed) || /[\\\r\n\t\0]/.test(trimmed)) return null
  const rawPath = trimmed.split(/[?#]/)[0] ?? ''
  if (rawPath.split('/').some((seg) => seg === '..' || seg === '.')) return null
  try {
    const parsed = new URL(trimmed, 'http://papa.local')
    if (parsed.origin !== 'http://papa.local') return null
    const pathname = parsed.pathname
    if (
      pathname === '/' ||
      ALLOWED_ROUTE_PREFIXES.some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      )
    ) {
      return `${pathname}${parsed.search}${parsed.hash}`
    }
    return null
  } catch {
    return null
  }
}

function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const internal = safeInternalRoute(url)
  if (internal) return internal
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

export function LivingBriefing({
  mode = 'drawer',
  onBriefingChange,
  onSelectCanvas,
  onOpenDrawer,
}: {
  mode?: BriefingMode
  onBriefingChange?: (briefing: ProactiveBriefing | null) => void
  onSelectCanvas?: (tab: 'calendar' | 'study' | 'expenses' | 'hub' | 'ops') => void
  onOpenDrawer?: () => void
}) {
  const { pushToast } = useUndoToast()
  const confirm = useConfirmDialog()
  const [briefing, setBriefing] = useState<ProactiveBriefing | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await fetchCurrentBriefing()
      setBriefing(data)
      onBriefingChange?.(data)
    } catch {
      // Keep previous briefing state on transient failure.
    } finally {
      setLoading(false)
    }
  }, [onBriefingChange])

  useEffect(() => {
    void load()
    const onRefresh = () => void load()
    window.addEventListener('papa:briefing-refresh', onRefresh)
    return () => window.removeEventListener('papa:briefing-refresh', onRefresh)
  }, [load])

  const items = (briefing?.items ?? []).slice(0, 3)
  const autoActed = briefing?.autoActed ?? []
  const promotionOffers = briefing?.promotionOffers ?? []
  const eligibleBatch = items.filter((item) => item.batchEligible && item.tier === 'L1')

  function openTarget(route: string | null | undefined) {
    const safe = safeInternalRoute(route)
    if (!safe) return
    if (onSelectCanvas) {
      if (safe.startsWith('/hoc-tap')) onSelectCanvas('study')
      else if (safe.startsWith('/chi-tieu') || safe.startsWith('/tai-chinh'))
        onSelectCanvas('expenses')
      else if (safe.startsWith('/ket-noi')) onSelectCanvas('hub')
      else if (safe.startsWith('/ca-nhan')) onSelectCanvas('calendar')
      else if (safe.startsWith('/hoat-dong-nen')) onSelectCanvas('ops')
      else navigate(safe)
      return
    }
    navigate(safe)
  }

  function discussInChat(item: BriefingItem, presetPrompt?: string) {
    const prompt =
      presetPrompt ||
      `Cùng trao đổi về đề xuất "${item.title}": ${item.summary}${
        item.epistemicGaps?.length ? ` (Chưa xác minh: ${item.epistemicGaps.join('; ')})` : ''
      }`
    window.dispatchEvent(new CustomEvent('papa:prefill-prompt', { detail: { text: prompt } }))
  }

  async function handleApprove(item: BriefingItem) {
    if (item.tier === 'L3') {
      const ok = await confirm({
        title: `Xác nhận L3: ${item.title}`,
        body: `${item.summary}\n\nHành động này chạm vào dịch vụ bên ngoài hoặc chi phí nên bị khóa cứng ở L3.`,
        confirmLabel: 'Xác nhận thực hiện',
        cancelLabel: 'Để sau',
        danger: item.riskLevel === 'high',
      })
      if (!ok) return
    }
    setBusyId(item.id)
    try {
      await approveAction(item.id, item.tier === 'L3' ? { confirm: true } : undefined)
      pushToast({
        title: `Đã duyệt: ${item.title}`,
        detail: item.tier === 'L3' ? 'Đã hoàn tất xác nhận L3.' : 'Có thể hoàn tác trong 10 giây.',
        actionId: item.tier === 'L3' ? undefined : item.id,
        tone: 'emerald',
      })
      await load()
    } catch (error) {
      pushToast({
        title: 'Chưa thể duyệt đề xuất',
        detail: (error as Error).message,
        tone: 'danger',
        durationMs: 4500,
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleSnooze(item: BriefingItem, minutes = 120) {
    setBusyId(item.id)
    try {
      const result = await snoozeAction(item.id, { minutes, reason: 'user_snoozed' })
      const until = result.waitUntilIso
        ? new Date(result.waitUntilIso).toLocaleTimeString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'Asia/Ho_Chi_Minh',
          })
        : 'sau'
      pushToast({
        title: `Đã hẹn nhắc lại lúc ${until}`,
        detail: item.title,
        tone: 'emerald',
        durationMs: 3800,
      })
      window.dispatchEvent(new Event('papa:goals-refresh'))
      await load()
    } catch (error) {
      pushToast({
        title: 'Chưa hẹn nhắc lại được',
        detail: (error as Error).message,
        tone: 'danger',
        durationMs: 4000,
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleDismiss(item: BriefingItem) {
    setBusyId(item.id)
    try {
      await dismissAction(item.id, 'user_dismissed')
      pushToast({
        title: 'Đã bỏ qua đề xuất',
        detail: item.title,
        tone: 'warn',
        durationMs: 3500,
      })
      await load()
    } catch {
      pushToast({ title: 'Chưa thể bỏ qua đề xuất', tone: 'danger', durationMs: 3500 })
    } finally {
      setBusyId(null)
    }
  }

  async function handleMicroAction(item: BriefingItem, action: MicroAction) {
    if (action.kind === 'approve') {
      await handleApprove(item)
    } else if (action.kind === 'snooze') {
      const minutes = typeof action.payload?.minutes === 'number' ? action.payload.minutes : 120
      await handleSnooze(item, minutes)
    } else if (action.kind === 'discuss') {
      const text = typeof action.payload?.prompt === 'string' ? action.payload.prompt : undefined
      discussInChat(item, text)
    } else if (action.kind === 'connect') {
      const route =
        typeof action.payload?.targetRoute === 'string' ? action.payload.targetRoute : '/ket-noi'
      openTarget(route)
    } else if (action.kind === 'dismiss') {
      await handleDismiss(item)
    }
  }

  async function handleBatchApprove() {
    if (eligibleBatch.length === 0) return
    setBatchBusy(true)
    try {
      await batchApproveActions(eligibleBatch.map((item) => item.id))
      pushToast({
        title: `Đã duyệt nhanh ${eligibleBatch.length} mục L1`,
        detail: 'Mọi mục L3 vẫn được tách riêng để xác nhận an toàn.',
        tone: 'emerald',
        durationMs: 4500,
      })
      await load()
    } catch (error) {
      pushToast({
        title: 'Không thể duyệt theo lô',
        detail: (error as Error).message,
        tone: 'danger',
        durationMs: 4500,
      })
    } finally {
      setBatchBusy(false)
    }
  }

  async function handleUndo(item: BriefingItem) {
    setBusyId(item.id)
    try {
      await undoAction(item.id)
      pushToast({
        title: 'Đã hoàn tác hành động L2',
        detail: item.title,
        tone: 'emerald',
        durationMs: 4000,
      })
      await load()
    } catch {
      pushToast({
        title: 'Không thể hoàn tác',
        detail: 'Hành động có thể đã hết hạn hoàn tác 24h.',
        tone: 'danger',
        durationMs: 4000,
      })
    } finally {
      setBusyId(null)
    }
  }

  async function acceptPromotion(actionClass: string) {
    setBusyId(actionClass)
    try {
      await updateAutonomyPolicy({ actionClass, acceptPromotion: true })
      pushToast({
        title: 'Đã nâng lên L2 Tự động kèm Hoàn tác',
        detail: 'PAPA sẽ tự xử lý và luôn giữ biên lai 24h để bạn hoàn tác bất cứ lúc nào.',
        tone: 'emerald',
        durationMs: 5000,
      })
      await load()
    } catch {
      pushToast({ title: 'Chưa nâng được mức tự chủ', tone: 'danger', durationMs: 4000 })
    } finally {
      setBusyId(null)
    }
  }

  if (loading && !briefing) {
    if (mode === 'whisper' || mode === 'compact-bar') return null
    return (
      <section className="briefing-shell" aria-label="Living Briefing">
        <div className="pulse-strip">Đang tổng hợp nhịp chủ động…</div>
      </section>
    )
  }

  if (!briefing) return null

  const { pulse } = briefing

  function renderCompactCard(item: BriefingItem) {
    const citations = item.citations ?? []
    const gaps = item.epistemicGaps ?? []
    const connector = item.connectorHint
    const hasDetails = Boolean(item.whyNow || citations.length > 0 || gaps.length > 0 || connector)
    const primaryLabel = item.tier === 'L3' ? 'Xác nhận L3' : 'Duyệt'

    return (
      <article
        key={item.id}
        className="briefing-card briefing-card-progressive"
        data-tier={item.tier}
        data-risk={item.riskLevel}
      >
        <div className="briefing-card-topline">
          <div className="briefing-card-meta">
            <span className="papa-tier-pill" data-tier={item.tier}>
              {TIER_LABEL[item.tier]}
            </span>
            {item.goalTitle && <span className="briefing-eyebrow">{item.goalTitle}</span>}
          </div>
          {item.sourceLabel && <span className="papa-card-meta">{item.sourceLabel}</span>}
        </div>

        <h3 className="briefing-card-title">{item.title}</h3>
        <p className="briefing-card-summary">{item.summary}</p>

        <div className="briefing-card-actions">
          <button
            type="button"
            className={item.tier === 'L3' ? 'papa-btn-danger papa-btn-sm' : 'papa-btn-sm'}
            disabled={busyId === item.id}
            onClick={() => void handleApprove(item)}
          >
            {primaryLabel}
          </button>
          <button
            type="button"
            className="secondary papa-btn-sm"
            disabled={busyId === item.id}
            onClick={() => void handleSnooze(item, 120)}
          >
            Hoãn 2h
          </button>
          <button
            type="button"
            className="papa-btn-ghost papa-btn-sm"
            disabled={busyId === item.id}
            onClick={() => discussInChat(item)}
          >
            Trao đổi
          </button>
          <button
            type="button"
            className="papa-btn-ghost papa-btn-sm"
            disabled={busyId === item.id}
            onClick={() => void handleDismiss(item)}
          >
            Bỏ qua
          </button>
        </div>

        {hasDetails && (
          <details className="briefing-more">
            <summary>
              Chi tiết bằng chứng
              {gaps.length > 0 ? ` (${gaps.length} chưa xác minh)` : ''}
            </summary>
            <div className="briefing-more-body">
              {item.whyNow && <p className="briefing-why-now">{item.whyNow}</p>}
              {citations.length > 0 && (
                <div className="briefing-citations" aria-label="Bằng chứng trích dẫn">
                  {citations.map((cit, idx) => {
                    const safeUrl = safeExternalUrl(cit.url)
                    if (safeUrl?.startsWith('/')) {
                      return (
                        <button
                          key={`${cit.label}-${idx}`}
                          type="button"
                          className="briefing-citation-chip"
                          title={cit.excerpt ?? cit.source}
                          onClick={() => openTarget(safeUrl)}
                        >
                          {cit.label}
                        </button>
                      )
                    }
                    if (safeUrl) {
                      return (
                        <a
                          key={`${cit.label}-${idx}`}
                          className="briefing-citation-chip"
                          href={safeUrl}
                          target="_blank"
                          rel="noreferrer"
                          title={cit.excerpt ?? cit.source}
                        >
                          {cit.label}
                        </a>
                      )
                    }
                    return (
                      <span
                        key={`${cit.label}-${idx}`}
                        className="briefing-citation-chip"
                        title={cit.excerpt ?? cit.source}
                      >
                        {cit.label}
                      </span>
                    )
                  })}
                </div>
              )}
              {gaps.length > 0 && (
                <div className="briefing-epistemic-gap" role="note">
                  <strong>Chưa xác minh:</strong>
                  <span>{gaps.join(', ')}</span>
                </div>
              )}
              {connector && (
                <div className="briefing-connector-hint">
                  <div>
                    <strong>{connector.label}</strong>
                    <small>{connector.reason} Vẫn tiếp tục được với dữ liệu đã có.</small>
                  </div>
                  <button
                    type="button"
                    className="secondary papa-btn-sm"
                    onClick={() => openTarget(connector.targetRoute || '/ket-noi')}
                  >
                    Kết nối
                  </button>
                </div>
              )}
            </div>
          </details>
        )}
      </article>
    )
  }

  /* ---------- Mode: Whisper Strip (Layout A Hero Chat) ---------- */
  if (mode === 'whisper') {
    const chips = items.slice(0, 3)
    if (chips.length === 0 && pulse.upcomingDeadlines72h === 0) return null
    return (
      <div className="whisper-strip" aria-label="Gợi ý chủ động" data-demo-briefing="true">
        <div className="whisper-chips">
          {chips.map((item) => (
            <button
              key={item.id}
              type="button"
              className="whisper-chip"
              data-tier={item.tier}
              onClick={() => {
                if (onOpenDrawer) onOpenDrawer()
                else discussInChat(item)
              }}
            >
              <span className="whisper-chip-label">{item.title}</span>
              <span className="whisper-chip-meta">
                {item.tier === 'L3' ? 'L3' : (DOMAIN_LABEL[item.domain] ?? item.domain)}
              </span>
            </button>
          ))}
          {chips.length === 0 && (
            <span className="whisper-chip-quiet">
              {pulse.upcomingDeadlines72h} deadline 72h, {pulse.activeGoals ?? 0} mục tiêu đang canh
            </span>
          )}
        </div>
        {onOpenDrawer && items.length > 0 && (
          <button type="button" className="papa-btn-ghost papa-btn-sm" onClick={onOpenDrawer}>
            Xem đề xuất ({pulse.pendingDecisions || items.length})
          </button>
        )}
      </div>
    )
  }

  /* ---------- Mode: Compact 1-Row Bar (Layout C Split) ---------- */
  if (mode === 'compact-bar') {
    return (
      <section
        className="compact-briefing-bar"
        aria-label="Tóm tắt chủ động"
        data-demo-briefing="true"
      >
        <div className="compact-briefing-row">
          <div className="compact-briefing-summary">
            <span
              className="papa-ambient-dot"
              data-state={briefing.ambientState}
              aria-hidden="true"
            />
            <strong>{pulse.pendingDecisions} cần duyệt</strong>
            <span className="papa-card-meta">{pulse.activeGoals ?? 0} mục tiêu</span>
            <span className="papa-card-meta">{pulse.upcomingDeadlines72h ?? 0} deadline 72h</span>
          </div>
          <button
            type="button"
            className="secondary papa-btn-sm"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? 'Thu gọn' : items.length > 0 ? `Mở (${items.length})` : 'Chi tiết'}
          </button>
        </div>

        {expanded && (
          <div className="compact-briefing-expand">
            {items.length === 0 ? (
              <p className="papa-empty">Chưa có đề xuất nào chờ duyệt. Mọi thứ đang yên ổn.</p>
            ) : (
              <div className="briefing-cards">{items.map(renderCompactCard)}</div>
            )}
          </div>
        )}
      </section>
    )
  }

  /* ---------- Mode: Inline Stream (Layout B Dot Stream) ---------- */
  if (mode === 'inline-stream') {
    if (items.length === 0 && autoActed.length === 0 && promotionOffers.length === 0) return null
    return (
      <section
        className="inline-briefing-stream"
        aria-label="Luồng chủ động"
        data-demo-briefing="true"
      >
        {promotionOffers.map((offer) => (
          <div
            key={offer.actionClass}
            className="briefing-promotion-chip"
            data-demo-promotion="true"
          >
            <span>
              {offer.label}: duyệt <strong>{offer.consecutiveApproved}</strong> lần liên tiếp. Tự xử
              lý kèm hoàn tác (L2) từ lần sau?
            </span>
            <button
              type="button"
              disabled={busyId === offer.actionClass}
              onClick={() => void acceptPromotion(offer.actionClass)}
            >
              Bật L2
            </button>
          </div>
        ))}
        {items.map((item) => renderCompactCard(item))}
        {autoActed.slice(0, 2).map((item) => {
          const canUndoNow = Boolean(item.canUndo && item.status === 'applied')
          return (
            <div key={item.id} className="briefing-receipt">
              <div className="briefing-receipt-head">
                <span className="briefing-receipt-status">
                  ✓ {item.receipt?.statusLabel ?? item.title}
                </span>
                {canUndoNow && (
                  <button
                    type="button"
                    className="secondary papa-btn-sm"
                    disabled={busyId === item.id}
                    onClick={() => void handleUndo(item)}
                  >
                    Hoàn tác 24h
                  </button>
                )}
              </div>
              <span className="papa-row-sub">{item.summary}</span>
            </div>
          )
        })}
      </section>
    )
  }

  /* ---------- Mode: Drawer / Full Briefing Panel ---------- */
  return (
    <section className="briefing-shell" aria-label="Living Briefing" data-demo-briefing="true">
      <div className="pulse-strip">
        <span className="papa-ambient-dot" data-state={briefing.ambientState} aria-hidden="true" />
        <span>
          <strong>{pulse.pendingDecisions}</strong> cần duyệt
        </span>
        <span>
          <strong>{pulse.activeGoals ?? 0}</strong> mục tiêu
        </span>
        <span>
          <strong>{pulse.scheduledWaits ?? 0}</strong> chờ kiểm tra
        </span>
        <span>
          <strong>{pulse.upcomingDeadlines72h ?? 0}</strong> deadline 72h
        </span>
        <span>
          <strong>{pulse.silentPreventedToday}</strong> chặn nhiễu
        </span>
      </div>

      <GoalsBar onOpenOps={onSelectCanvas ? () => onSelectCanvas('ops') : undefined} />

      <div className="briefing-head">
        <div>
          <h2>Tóm tắt chủ động</h2>
          <p className="briefing-summary">{briefing.summary}</p>
        </div>
      </div>

      {promotionOffers.map((offer) => (
        <div key={offer.actionClass} className="briefing-promotion-chip" data-demo-promotion="true">
          <span>
            {offer.label}: duyệt <strong>{offer.consecutiveApproved}</strong> lần liên tiếp. Tự xử
            lý kèm hoàn tác (L2) từ lần sau?
          </span>
          <button
            type="button"
            disabled={busyId === offer.actionClass}
            onClick={() => void acceptPromotion(offer.actionClass)}
          >
            Bật L2
          </button>
        </div>
      ))}

      {eligibleBatch.length >= 2 && (
        <div className="briefing-batch-bar">
          <span>{eligibleBatch.length} đề xuất L1 đủ điều kiện duyệt theo lô</span>
          <button type="button" disabled={batchBusy} onClick={() => void handleBatchApprove()}>
            {batchBusy ? 'Đang duyệt…' : `Duyệt nhanh (${eligibleBatch.length})`}
          </button>
        </div>
      )}

      {items.length > 0 && (
        <div className="briefing-cards">
          {items.map((item) => {
            const hasMicro = Array.isArray(item.microActions) && item.microActions.length > 0
            const pills: MicroAction[] = hasMicro
              ? item.microActions.slice(0, 3)
              : [
                  {
                    kind: 'approve',
                    label: item.tier === 'L3' ? 'Xác nhận L3' : 'Duyệt',
                  },
                  { kind: 'snooze', label: 'Hoãn 2h' },
                  { kind: 'discuss', label: 'Trao đổi' },
                ]
            const citations = item.citations ?? []
            const gaps = item.epistemicGaps ?? []
            const connector = item.connectorHint
            const hasDetails = Boolean(
              item.whyNow || citations.length > 0 || gaps.length > 0 || connector,
            )

            return (
              <article
                key={item.id}
                className="briefing-card briefing-card-progressive"
                data-tier={item.tier}
                data-risk={item.riskLevel}
              >
                <div className="briefing-card-topline">
                  <div className="briefing-card-meta">
                    <span className="papa-tier-pill" data-tier={item.tier}>
                      {TIER_LABEL[item.tier]}
                    </span>
                    <span className="papa-pill papa-domain-pill" data-domain={item.domain}>
                      {item.domain}
                    </span>
                  </div>
                  {item.goalTitle && <span className="briefing-eyebrow">{item.goalTitle}</span>}
                </div>

                <h3 className="briefing-card-title">{item.title}</h3>
                <p className="briefing-card-summary">{item.summary}</p>

                <div className="briefing-card-actions">
                  {pills.map((pill, idx) => {
                    const isPrimary = pill.kind === 'approve'
                    const isDanger = isPrimary && item.tier === 'L3'
                    return (
                      <button
                        key={`${pill.kind}-${idx}`}
                        type="button"
                        className={
                          isDanger
                            ? 'papa-btn-danger papa-btn-sm'
                            : isPrimary
                              ? 'papa-btn-sm'
                              : 'secondary papa-btn-sm'
                        }
                        disabled={busyId === item.id}
                        onClick={() => void handleMicroAction(item, pill)}
                      >
                        {pill.label}
                      </button>
                    )
                  })}
                  {!pills.some((p) => p.kind === 'dismiss') && (
                    <button
                      type="button"
                      className="papa-btn-ghost papa-btn-sm"
                      disabled={busyId === item.id}
                      onClick={() => void handleDismiss(item)}
                    >
                      Bỏ qua
                    </button>
                  )}
                </div>

                {hasDetails && (
                  <details className="briefing-more">
                    <summary>
                      Chi tiết bằng chứng
                      {gaps.length > 0 ? ` (${gaps.length} chưa xác minh)` : ''}
                    </summary>
                    <div className="briefing-more-body">
                      {item.whyNow && <p className="briefing-why-now">{item.whyNow}</p>}
                      {citations.length > 0 && (
                        <div className="briefing-citations" aria-label="Bằng chứng trích dẫn">
                          {citations.map((cit, idx) => {
                            const safeUrl = safeExternalUrl(cit.url)
                            if (safeUrl?.startsWith('/')) {
                              return (
                                <button
                                  key={`${cit.label}-${idx}`}
                                  type="button"
                                  className="briefing-citation-chip"
                                  title={cit.excerpt ?? cit.source}
                                  onClick={() => openTarget(safeUrl)}
                                >
                                  {cit.label}
                                </button>
                              )
                            }
                            if (safeUrl) {
                              return (
                                <a
                                  key={`${cit.label}-${idx}`}
                                  className="briefing-citation-chip"
                                  href={safeUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={cit.excerpt ?? cit.source}
                                >
                                  {cit.label}
                                </a>
                              )
                            }
                            return (
                              <span
                                key={`${cit.label}-${idx}`}
                                className="briefing-citation-chip"
                                title={cit.excerpt ?? cit.source}
                              >
                                {cit.label}
                              </span>
                            )
                          })}
                        </div>
                      )}
                      {gaps.length > 0 && (
                        <div className="briefing-epistemic-gap" role="note">
                          <strong>Chưa xác minh:</strong>
                          <span>{gaps.join(', ')}</span>
                        </div>
                      )}
                      {connector && (
                        <div className="briefing-connector-hint">
                          <div>
                            <strong>{connector.label}</strong>
                            <small>{connector.reason} Vẫn tiếp tục được với dữ liệu đã có.</small>
                          </div>
                          <button
                            type="button"
                            className="secondary papa-btn-sm"
                            onClick={() => openTarget(connector.targetRoute || '/ket-noi')}
                          >
                            Kết nối
                          </button>
                        </div>
                      )}
                    </div>
                  </details>
                )}
              </article>
            )
          })}
        </div>
      )}

      {autoActed.length > 0 && (
        <details className="briefing-digest" open={autoActed.length <= 2}>
          <summary>
            <span>PAPA đã xử lý ({autoActed.length})</span>
            <span className="briefing-digest-meta">Biên lai thực thi</span>
          </summary>
          <ul className="briefing-digest-list">
            {autoActed.map((item) => {
              const receipt = item.receipt
              const canUndoNow = Boolean(item.canUndo && item.status === 'applied')
              return (
                <li key={item.id} className="briefing-digest-item-stack">
                  <div className="briefing-receipt">
                    <div className="briefing-receipt-head">
                      <span className="briefing-receipt-status">
                        ✓ {receipt?.statusLabel ?? item.title}
                      </span>
                      {canUndoNow && (
                        <button
                          type="button"
                          className="secondary papa-btn-sm"
                          disabled={busyId === item.id}
                          onClick={() => void handleUndo(item)}
                        >
                          Hoàn tác 24h
                        </button>
                      )}
                    </div>
                    {receipt?.lines?.length ? (
                      <ul className="briefing-receipt-lines">
                        {receipt.lines.slice(0, 3).map((line, i) => {
                          const safeUrl = safeExternalUrl(line.url)
                          return (
                            <li key={`${line.label}-${i}`}>
                              {safeUrl ? (
                                safeUrl.startsWith('/') ? (
                                  <button
                                    type="button"
                                    className="briefing-receipt-trace"
                                    onClick={() => openTarget(safeUrl)}
                                  >
                                    {line.label}
                                  </button>
                                ) : (
                                  <a
                                    className="briefing-receipt-trace"
                                    href={safeUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                  >
                                    {line.label}
                                  </a>
                                )
                              ) : (
                                line.label
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    ) : (
                      <span className="papa-row-sub">{item.summary}</span>
                    )}
                    {receipt?.traceUrl && (
                      <button
                        type="button"
                        className="briefing-receipt-trace"
                        onClick={() => openTarget(receipt.traceUrl)}
                      >
                        Xem dấu vết
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </details>
      )}
    </section>
  )
}
