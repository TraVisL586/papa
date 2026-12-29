import { useEffect, useState } from 'react'
import type { PersonalRideProgressWidget as WidgetType } from '../../../../../shared/generative-ui'
import { simulatedRideProgress } from '../../../../../shared/simulated-ride'
import { Icon } from '../../../shared/ui/Icon'

const timeFormatter = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
})

function safeHttpsUrl(url: string | null): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

export function PersonalRideProgressWidget({ widget }: { widget: WidgetType }) {
  const {
    eventTitle,
    rideStatus,
    decidedAt,
    pickupMinutes,
    originLabel,
    destinationLabel,
    directionsUrl,
    steps,
    trialDisclaimer,
  } = widget.data

  const isCancelled = rideStatus === 'cancelled'
  const [clock, setClock] = useState(() => ({
    now: Date.now(),
    visible: typeof document !== 'undefined' ? !document.hidden : true,
  }))

  useEffect(() => {
    if (isCancelled || typeof document === 'undefined' || typeof window === 'undefined') return
    const refresh = () => setClock({ now: Date.now(), visible: !document.hidden })
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) refresh()
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', restore)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', restore)
    }
  }, [decidedAt, pickupMinutes, isCancelled])

  const progress = simulatedRideProgress(decidedAt, pickupMinutes, clock.now)

  useEffect(() => {
    if (isCancelled || !clock.visible || progress.nextAt == null || typeof window === 'undefined')
      return
    const timer = window.setTimeout(
      () => setClock({ now: Date.now(), visible: !document.hidden }),
      Math.max(20, progress.nextAt - Date.now() + 20),
    )
    return () => window.clearTimeout(timer)
  }, [clock.visible, progress.nextAt, isCancelled])

  const staticCurrentIndex = steps.findIndex((step) => step.state === 'current')
  const statusBaseIndex =
    rideStatus === 'arrived'
      ? 2
      : rideStatus === 'driver-arriving'
        ? 1
        : staticCurrentIndex >= 0
          ? staticCurrentIndex
          : 0
  const activeIndex = isCancelled
    ? statusBaseIndex
    : Math.min(steps.length - 1, Math.max(statusBaseIndex, progress.index))
  const currentStep = steps[activeIndex] ?? steps[0]

  const existingHrefs = new Set(
    widget.hitlActions
      .filter(
        (action): action is Extract<typeof action, { kind: 'navigate' }> =>
          action.kind === 'navigate',
      )
      .map((action) => action.href),
  )
  const safeDirections = safeHttpsUrl(directionsUrl)
  const showDirectionsLink = safeDirections && !existingHrefs.has(safeDirections)

  const etaHeadline = isCancelled
    ? 'Đã hủy chuyến xe'
    : activeIndex === steps.length - 1
      ? 'Xe đã đến điểm đón'
      : progress.etaMinutes != null
        ? `Đón bạn sau ~${progress.etaMinutes} phút`
        : 'Đang cập nhật trạng thái'

  const trackWidth = isCancelled
    ? '0%'
    : activeIndex === 0
      ? '18%'
      : activeIndex === 1
        ? '60%'
        : '100%'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="genui-ws-item" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="genui-ws-item-head" role="status">
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Icon name="car" />
            <span>{isCancelled ? 'Chuyến xe đã hủy' : currentStep.label}</span>
          </strong>
          <span
            className={`genui-tag ${isCancelled ? 'genui-tag-bad' : activeIndex === steps.length - 1 ? 'genui-tag-ok' : 'genui-tag-warn'}`}
          >
            {etaHeadline}
          </span>
        </div>

        <div
          aria-hidden="true"
          style={{
            height: 6,
            borderRadius: 999,
            background: 'var(--ds-divider)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              height: '100%',
              width: trackWidth,
              borderRadius: 999,
              background: isCancelled
                ? 'var(--danger)'
                : activeIndex === steps.length - 1
                  ? 'var(--success)'
                  : 'var(--warn)',
              transition: 'width 240ms ease',
            }}
          />
        </div>

        <ol
          className="genui-ws-tags"
          aria-label="Tiến trình chuyến xe"
          style={{
            listStyle: 'none',
            padding: 0,
            margin: 0,
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          {steps.map((step, index) => {
            const state = isCancelled
              ? step.state
              : index < activeIndex
                ? 'done'
                : index === activeIndex
                  ? 'current'
                  : 'upcoming'
            const cls = isCancelled
              ? ''
              : state === 'done'
                ? 'genui-tag-ok'
                : state === 'current'
                  ? 'genui-tag-warn'
                  : ''
            return (
              <li
                key={step.key}
                className={`genui-tag ${cls}`}
                aria-current={!isCancelled && state === 'current' ? 'step' : undefined}
              >
                {state === 'done' ? `✓ ${index + 1}. ${step.label}` : `${index + 1}. ${step.label}`}
              </li>
            )
          })}
        </ol>

        <dl className="genui-kv">
          <dt>Cuộc hẹn</dt>
          <dd>{eventTitle}</dd>
          <dt>Điểm đón</dt>
          <dd>{originLabel}</dd>
          <dt>Điểm đến</dt>
          <dd>{destinationLabel}</dd>
          <dt>Xác nhận lúc</dt>
          <dd>
            <time dateTime={decidedAt}>{timeFormatter.format(new Date(decidedAt))}</time>
          </dd>
        </dl>
      </div>

      {trialDisclaimer && <p className="genui-card-subtitle">{trialDisclaimer}</p>}

      {showDirectionsLink && (
        <a className="genui-case-link" href={safeDirections} target="_blank" rel="noreferrer">
          Xem tuyến ↗
        </a>
      )}
    </div>
  )
}
