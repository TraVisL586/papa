import type { ReactNode } from 'react'
import type { GenerativeWidget, Urgency } from '../../../../shared/generative-ui'
import { SourceLabel } from '../ui/SourceLabel'

const urgencyLabel: Record<Urgency, string> = {
  calm: 'Cập nhật',
  attention: 'Cần lưu ý',
  urgent: 'Khẩn',
}

function inferTier(widget: GenerativeWidget): 'L0' | 'L1' | 'L2' | 'L3' {
  const hasHighRisk = widget.hitlActions.some(
    (action) =>
      action.kind === 'api' &&
      (action.request.endpoint.includes('stripe') ||
        action.request.endpoint.includes('checkout') ||
        action.request.endpoint.includes('pretix') ||
        action.request.endpoint.includes('/api/workshop/registrations') ||
        action.request.endpoint.includes('calendar/')),
  )
  if (hasHighRisk) return 'L3'
  if (widget.hitlActions.length > 0) return 'L1'
  return 'L0'
}

const tierLabel = {
  L0: 'L0 Quan sát',
  L1: 'L1 Soạn sẵn',
  L2: 'L2 Tự động',
  L3: 'L3 Xác nhận bắt buộc',
} as const

export function WidgetEnvelope({
  widget,
  hideCaseRef = false,
  children,
}: {
  widget: GenerativeWidget
  hideCaseRef?: boolean
  children: ReactNode
}) {
  const urgency: Urgency = widget.proactive?.urgency ?? 'calm'
  const tier = inferTier(widget)

  return (
    <article
      className={`genui-card genui-urgency-${urgency} genui-domain-${widget.domain}`}
      data-widget-id={widget.id}
      data-widget-type={widget.type}
      data-tier={tier}
    >
      <header className="genui-card-head">
        <div className="genui-card-meta">
          <SourceLabel source={widget.source} detail={widget.sourceDetail} />
          <div className="genui-card-meta-right">
            <span className="papa-tier-pill" data-tier={tier}>
              {tierLabel[tier]}
            </span>
            {widget.proactive && (
              <span className={`genui-urgency-badge genui-urgency-badge-${urgency}`}>
                {urgencyLabel[urgency]}
              </span>
            )}
            {widget.caseRef && !hideCaseRef && (
              <a className="genui-case-link" href={widget.caseRef.path}>
                Mở hồ sơ →
              </a>
            )}
          </div>
        </div>

        <div className="genui-card-title-row">
          <h3 className="genui-card-title">{widget.title}</h3>
        </div>
        {widget.subtitle && widget.subtitle !== widget.proactive?.whyNow && (
          <p className="genui-card-subtitle">{widget.subtitle}</p>
        )}
        {widget.proactive?.whyNow && <p className="genui-why-now">{widget.proactive.whyNow}</p>}
      </header>

      <div className="genui-card-body">{children}</div>
    </article>
  )
}
