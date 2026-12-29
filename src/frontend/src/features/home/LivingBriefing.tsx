import { useCallback, useEffect, useState } from 'react'
import { navigate } from '../../app/router'
import {
  approveAction,
  batchApproveActions,
  dismissAction,
  fetchCurrentBriefing,
  undoAction,
  updateAutonomyPolicy,
} from '../../shared/proactive/api'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import type { BriefingItem, ProactiveBriefing } from '../../shared/proactive/types'
import { useUndoToast } from '../../shared/proactive/UndoToast'

const TIER_LABEL: Record<BriefingItem['tier'], string> = {
  L0: 'L0 Quan sát',
  L1: 'L1 Soạn sẵn',
  L2: 'L2 Tự động',
  L3: 'L3 Xác nhận bắt buộc',
}

export function LivingBriefing({
  onBriefingChange,
  onSelectCanvas,
}: {
  onBriefingChange?: (briefing: ProactiveBriefing | null) => void
  onSelectCanvas?: (tab: 'calendar' | 'study' | 'expenses' | 'hub' | 'ops') => void
}) {
  const { pushToast } = useUndoToast()
  const confirm = useConfirmDialog()
  const [briefing, setBriefing] = useState<ProactiveBriefing | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)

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

  function openTarget(route: string | null | undefined) {
    if (!route) return
    if (onSelectCanvas) {
      if (route.startsWith('/hoc-tap')) onSelectCanvas('study')
      else if (route.startsWith('/chi-tieu') || route.startsWith('/tai-chinh'))
        onSelectCanvas('expenses')
      else if (route.startsWith('/ket-noi')) onSelectCanvas('hub')
      else if (route.startsWith('/ca-nhan')) onSelectCanvas('calendar')
      else if (route.startsWith('/hoat-dong-nen')) onSelectCanvas('ops')
      else navigate(route)
      return
    }
    navigate(route)
  }

  if (loading && !briefing) {
    return (
      <section className="briefing-shell" aria-label="Living Briefing">
        <div className="pulse-strip">Đang tổng hợp nhịp chủ động…</div>
      </section>
    )
  }

  if (!briefing) return null

  const { pulse } = briefing

  return (
    <section className="briefing-shell" aria-label="Living Briefing" data-demo-briefing="true">
      <div className="pulse-strip">
        <span className="papa-ambient-dot" data-state={briefing.ambientState} aria-hidden="true" />
        <span>
          <strong>{pulse.pendingDecisions}</strong> cần 1 chạm
        </span>
        <span>·</span>
        <span>
          <strong>{pulse.autoActedToday}</strong> đã tự xử lý
        </span>
        <span>·</span>
        <span>
          <strong>{pulse.eventsToday}</strong> lịch hôm nay
        </span>
        {pulse.safeUntilDate && (
          <>
            <span>·</span>
            <span>
              Ví an toàn đến <strong>{pulse.safeUntilDate}</strong>
            </span>
          </>
        )}
      </div>

      <div className="briefing-head">
        <div>
          <h2>Tóm tắt chủ động</h2>
          <p className="briefing-summary">{briefing.summary}</p>
        </div>
      </div>

      {promotionOffers.map((offer) => (
        <div key={offer.actionClass} className="briefing-promotion-chip" data-demo-promotion="true">
          <span>
            {offer.label}: duyệt <strong>{offer.consecutiveApproved}</strong> lần liên tiếp — Tự xử
            lý kèm Hoàn tác (L2) từ lần sau?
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
          {items.map((item) => (
            <article
              key={item.id}
              className="briefing-card"
              data-tier={item.tier}
              data-risk={item.riskLevel}
            >
              <div className="briefing-card-meta">
                <span className="papa-tier-pill" data-tier={item.tier}>
                  {TIER_LABEL[item.tier]}
                </span>
                {item.sourceLabel && (
                  <span className="source-label">
                    <strong>{item.sourceLabel}</strong>
                  </span>
                )}
              </div>
              <h3>{item.title}</h3>
              <p>{item.summary}</p>
              {item.whyNow && <p style={{ fontStyle: 'italic' }}>{item.whyNow}</p>}
              <div className="briefing-card-actions">
                <button
                  type="button"
                  className={item.tier === 'L3' ? 'papa-btn-danger' : undefined}
                  disabled={busyId === item.id}
                  onClick={() => void handleApprove(item)}
                >
                  {item.tier === 'L3' ? 'Xác nhận L3' : 'Duyệt 1 chạm'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busyId === item.id}
                  onClick={() => void handleDismiss(item)}
                >
                  Bỏ qua
                </button>
                {item.targetRoute && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => openTarget(item.targetRoute)}
                  >
                    Mở Canvas →
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {autoActed.length > 0 && (
        <details className="briefing-digest" open={autoActed.length <= 2}>
          <summary>
            <span>PAPA đã tự xử lý ({autoActed.length})</span>
            <span className="font-mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
              Biên lai hoàn tác 24h
            </span>
          </summary>
          <ul className="briefing-digest-list">
            {autoActed.map((item) => (
              <li key={item.id} className="briefing-digest-item">
                <div style={{ minWidth: 0 }}>
                  <strong style={{ display: 'block' }}>{item.title}</strong>
                  <span style={{ color: 'var(--ink-muted)' }}>{item.summary}</span>
                </div>
                {item.canUndo && item.status === 'applied' && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busyId === item.id}
                    style={{ fontSize: '0.75rem', flexShrink: 0 }}
                    onClick={() => void handleUndo(item)}
                  >
                    Hoàn tác
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
