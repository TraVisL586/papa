import { useEffect, useRef, useState } from 'react'
import {
  fetchAutonomyPolicies,
  fetchSilentLog,
  updateAutonomyPolicy,
} from '../shared/proactive/api'
import {
  ACTION_CLASS_CATALOG,
  DEFAULT_QUIET_HOURS,
  isHardLockedActionClass,
  type AutonomyMode,
  type AutonomyPolicy,
  type QuietHours,
  type SignalSeverity,
  type SilentLogEntry,
} from '../shared/proactive/types'
import { useUndoToast } from '../shared/proactive/UndoToast'
import { Icon } from '../shared/ui/Icon'

const DECISION_LABELS: Record<string, string> = {
  notified: 'Đã gửi ngay',
  silent: 'Giữ im lặng',
  deferred_quiet_hours: 'Hoãn giờ yên lặng',
  deferred_meeting: 'Hoãn vì đang họp',
  capped_daily_budget: 'Chạm giới hạn ngày',
  cooldown_briefing_only: 'Chỉ gộp vào Briefing',
}

const STATE_TEXT: Record<SignalSeverity, string> = {
  calm: 'Ổn định',
  attention: 'Cần lưu ý',
  urgent: 'Khẩn',
}

export function AmbientSignalButton({
  ambientState,
  pendingCount,
  connected,
  open,
  onToggleOpen,
  onClose,
}: {
  ambientState: SignalSeverity
  pendingCount: number
  connected: boolean
  open: boolean
  onToggleOpen: () => void
  onClose: () => void
}) {
  const { pushToast } = useUndoToast()
  const [tab, setTab] = useState<'autonomy' | 'silent'>('autonomy')
  const [policies, setPolicies] = useState<AutonomyPolicy[]>([])
  const [quietHours, setQuietHours] = useState<QuietHours>(DEFAULT_QUIET_HOURS)
  const [dailyPushCap, setDailyPushCap] = useState(5)
  const [silentEntries, setSilentEntries] = useState<SilentLogEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const prevOpenRef = useRef(false)
  const restoreFocusRef = useRef(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    Promise.all([
      fetchAutonomyPolicies().catch(() => ({
        policies: [],
        quietHours: undefined,
        dailyPushCap: undefined,
      })),
      fetchSilentLog(20).catch(() => []),
    ])
      .then(([autonomy, silent]) => {
        if (cancelled) return
        setPolicies(autonomy.policies)
        if (autonomy.quietHours) setQuietHours(autonomy.quietHours)
        if (typeof autonomy.dailyPushCap === 'number') setDailyPushCap(autonomy.dailyPushCap)
        setSilentEntries(silent)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    const wasOpen = prevOpenRef.current
    prevOpenRef.current = open
    if (!open && wasOpen && restoreFocusRef.current) {
      restoreFocusRef.current = false
      window.setTimeout(() => triggerRef.current?.focus(), 0)
    }
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector('dialog[open]')
      ) {
        return
      }
      restoreFocusRef.current = true
      onClose()
    }
    const onPointerDown = (event: PointerEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        restoreFocusRef.current = false
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, onClose])

  const policyMap = new Map(policies.map((p) => [p.actionClass, p]))
  const merged = ACTION_CLASS_CATALOG.map((def) => {
    const existing = policyMap.get(def.actionClass)
    return {
      actionClass: def.actionClass,
      label: existing?.label ?? def.label,
      mode: existing?.mode ?? def.defaultMode,
      hardLocked:
        def.hardLocked || existing?.hardLocked === true || isHardLockedActionClass(def.actionClass),
    }
  })

  async function saveMode(actionClass: string, label: string, mode: AutonomyMode) {
    setSaving(true)
    try {
      await updateAutonomyPolicy({ actionClass, mode })
      setPolicies((prev) =>
        prev.some((p) => p.actionClass === actionClass)
          ? prev.map((p) => (p.actionClass === actionClass ? { ...p, mode } : p))
          : [
              ...prev,
              {
                ownerId: '',
                actionClass,
                label,
                mode,
                hardLocked: false,
                constraints: {},
                quietHours,
                dailyPushCap,
                consecutiveApproved: 0,
                consecutiveReverted: 0,
                promotionOfferedAt: null,
                updatedAt: new Date().toISOString(),
              },
            ],
      )
      pushToast({
        title: 'Đã cập nhật quyền tự chủ',
        detail: `${label} → ${mode === 'auto_with_undo' ? 'L2 Tự động' : mode === 'prepare' ? 'L1 Soạn sẵn' : 'L0 Quan sát'}`,
        tone: 'emerald',
        durationMs: 3500,
      })
    } catch {
      pushToast({
        title: 'Không thể cập nhật quyền tự chủ',
        detail: 'Hành động L3 bị khóa cứng và luôn cần xác nhận trực tiếp.',
        tone: 'warn',
        durationMs: 4500,
      })
    } finally {
      setSaving(false)
    }
  }

  async function saveAttentionSettings() {
    setSaving(true)
    try {
      await updateAutonomyPolicy({
        actionClass: '__default__',
        quietHours,
        dailyPushCap,
      })
      pushToast({
        title: 'Đã lưu ngân sách chú ý',
        detail: `Giờ yên lặng ${quietHours.start}–${quietHours.end} · tối đa ${dailyPushCap}/ngày`,
        tone: 'emerald',
        durationMs: 3500,
      })
    } catch {
      pushToast({
        title: 'Chưa lưu được cấu hình',
        tone: 'danger',
        durationMs: 4000,
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div ref={containerRef} className="ambient-menu">
      <button
        ref={triggerRef}
        type="button"
        className="ambient-trigger"
        aria-expanded={open}
        aria-label={`Trạng thái chủ động: ${STATE_TEXT[ambientState]}${pendingCount ? `, ${pendingCount} mục cần duyệt` : ''}`}
        onClick={onToggleOpen}
      >
        <span className="papa-ambient-dot" data-state={ambientState} aria-hidden="true" />
        <span className="ambient-trigger-text">
          {pendingCount > 0 ? `${pendingCount} cần duyệt` : STATE_TEXT[ambientState]}
        </span>
      </button>

      {open && (
        <div
          className="ambient-popover"
          role="dialog"
          aria-label="Bảng điều khiển chủ động & im lặng"
        >
          <div className="ambient-popover-head">
            <div>
              <h2>Tín hiệu &amp; Tự chủ</h2>
              <p>
                {connected ? 'Đang nghe SSE trực tiếp' : 'Đang đồng bộ nền'} ·{' '}
                {STATE_TEXT[ambientState]}
              </p>
            </div>
            <button
              type="button"
              className="papa-undo-dismiss"
              aria-label="Đóng"
              onClick={() => {
                restoreFocusRef.current = true
                onClose()
              }}
            >
              ×
            </button>
          </div>

          <div className="ambient-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'autonomy'}
              onClick={() => setTab('autonomy')}
            >
              Quyền tự chủ (L0–L3)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'silent'}
              onClick={() => setTab('silent')}
            >
              Tại sao im lặng? ({silentEntries.length})
            </button>
          </div>

          {loading ? (
            <p className="empty">Đang tải dữ liệu…</p>
          ) : tab === 'autonomy' ? (
            <>
              <div className="autonomy-row">
                <div className="autonomy-row-head">
                  <strong>Giờ yên lặng &amp; Giới hạn thông báo</strong>
                  <label className="check-label ambient-check-label">
                    <input
                      type="checkbox"
                      checked={quietHours.enabled}
                      onChange={(e) =>
                        setQuietHours((prev) => ({ ...prev, enabled: e.target.checked }))
                      }
                    />
                    <span>Bật</span>
                  </label>
                </div>
                <div className="quiet-hours-grid">
                  <label>
                    <span>Bắt đầu</span>
                    <input
                      type="time"
                      value={quietHours.start}
                      onChange={(e) =>
                        setQuietHours((prev) => ({ ...prev, start: e.target.value }))
                      }
                    />
                  </label>
                  <label>
                    <span>Kết thúc</span>
                    <input
                      type="time"
                      value={quietHours.end}
                      onChange={(e) => setQuietHours((prev) => ({ ...prev, end: e.target.value }))}
                    />
                  </label>
                  <label>
                    <span>Tối đa/ngày</span>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      value={dailyPushCap}
                      onChange={(e) =>
                        setDailyPushCap(Math.max(0, Math.min(50, Number(e.target.value) || 0)))
                      }
                    />
                  </label>
                </div>
                <button
                  type="button"
                  className="secondary"
                  disabled={saving}
                  style={{ fontSize: '0.78rem' }}
                  onClick={() => void saveAttentionSettings()}
                >
                  Lưu giới hạn chú ý
                </button>
              </div>

              <ul className="autonomy-list">
                {merged.map((policy) => (
                  <li key={policy.actionClass} className="autonomy-row">
                    <div className="autonomy-row-head">
                      <strong>{policy.label}</strong>
                      {policy.hardLocked ? (
                        <span className="autonomy-lock-badge">
                          <Icon name="lock" /> L3 Khóa cứng
                        </span>
                      ) : (
                        <select
                          className="autonomy-tier-select"
                          aria-label={`Mức tự chủ cho ${policy.actionClass}`}
                          disabled={saving}
                          value={policy.mode}
                          onChange={(e) =>
                            void saveMode(
                              policy.actionClass,
                              policy.label,
                              e.target.value as AutonomyMode,
                            )
                          }
                        >
                          <option value="observe">L0 · Quan sát</option>
                          <option value="prepare">L1 · Soạn sẵn</option>
                          <option value="auto_with_undo">L2 · Tự động + Hoàn tác</option>
                        </select>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <ul className="silent-log-list">
              {silentEntries.length === 0 ? (
                <li className="empty">
                  Chưa có quyết định im lặng/hoãn thông báo nào được ghi nhận.
                </li>
              ) : (
                silentEntries.map((entry) => (
                  <li key={entry.id} className="silent-log-item" data-decision={entry.decision}>
                    <div className="silent-log-head">
                      <strong>{entry.title || entry.signalType}</strong>
                      <span className="papa-tier-pill">
                        {DECISION_LABELS[entry.decision] ?? entry.decision}
                      </span>
                    </div>
                    <span>{entry.reason}</span>
                    <small className="font-mono">
                      {entry.domain} · {new Date(entry.createdAt).toLocaleString('vi-VN')}
                    </small>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
