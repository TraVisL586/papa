import { useEffect, useState } from 'react'
import { FinanceRepaymentCard } from '../../features/repayments/widgets/FinanceRepaymentCard'
import { FinanceSpendingBreakdown } from '../../features/wallet/widgets/FinanceSpendingBreakdown'
import { FinanceWalletOverview } from '../../features/wallet/widgets/FinanceWalletOverview'
import { FinanceBudgetBar } from '../../features/wallet/widgets/FinanceBudgetBar'
import {
  GenerativeWidgetSchema,
  type GenerativeWidget,
  type HitlAction,
} from '../../../../shared/generative-ui'
import { WorkshopEventSuggestionsWidget } from '../../features/workshop/widgets/WorkshopEventSuggestionsWidget'
import { WorkshopRegistrationResultWidget } from '../../features/workshop/widgets/WorkshopRegistrationResultWidget'
import { WorkshopScheduleChangeWidget } from '../../features/workshop/widgets/WorkshopScheduleChangeWidget'
import { WorkshopTicketConfirmWidget } from '../../features/workshop/widgets/WorkshopTicketConfirmWidget'
import { PersonalCalendarDiffWidget } from '../../features/appointments/widgets/PersonalCalendarDiffWidget'
import { PersonalEventDetailWidget } from '../../features/appointments/widgets/PersonalEventDetailWidget'
import { PersonalRideProgressWidget } from '../../features/appointments/widgets/PersonalRideProgressWidget'
import { PersonalScheduleOverviewWidget } from '../../features/appointments/widgets/PersonalScheduleOverviewWidget'
import { ShoppingCartPlannerWidget } from '../../features/shopping/widgets/ShoppingCartPlannerWidget'
import { ShoppingProductSuggestionsWidget } from '../../features/shopping/widgets/ShoppingProductSuggestionsWidget'
import { HitlActionBar, hasCompletedCalendarAction } from './HitlActionBar'
import { WidgetEnvelope } from './WidgetEnvelope'
import './genui.css'

function getWorkshopApiNote(
  widget: GenerativeWidget,
  action: Extract<HitlAction, { kind: 'api' }>,
) {
  if (
    widget.type === 'workshop.ticket_confirm' &&
    action.request.endpoint === '/api/workshop/registrations'
  ) {
    return 'Khi bạn đăng ký, tên và email bạn nhập sẽ được gửi tới Pretix.'
  }
  if (
    widget.type === 'workshop.registration_result' &&
    action.request.endpoint === '/api/payments/checkout'
  ) {
    return 'Stripe mở trang thanh toán thử cho đơn này. Bạn sẽ không bị trừ tiền thật.'
  }
}

export type WidgetHandlers = {
  onSendPrompt?: (prompt: string, focusId?: string) => void
  onPrefillPrompt?: (prompt: string, focusId?: string) => void
  onRefreshThread?: () => void
}

type WidgetBodyRenderer = (widget: GenerativeWidget) => React.ReactNode

const customRenderers = new Map<GenerativeWidget['type'], WidgetBodyRenderer>([
  [
    'shopping.cart_planner',
    (w) => (w.type === 'shopping.cart_planner' ? <ShoppingCartPlannerWidget widget={w} /> : null),
  ],
  [
    'shopping.product_suggestions',
    (w) =>
      w.type === 'shopping.product_suggestions' ? (
        <ShoppingProductSuggestionsWidget widget={w} />
      ) : null,
  ],
  [
    'workshop.event_suggestions',
    (w) => (
      <WorkshopEventSuggestionsWidget
        widget={w as Extract<GenerativeWidget, { type: 'workshop.event_suggestions' }>}
      />
    ),
  ],
  [
    'workshop.ticket_confirm',
    (w) => (
      <WorkshopTicketConfirmWidget
        widget={w as Extract<GenerativeWidget, { type: 'workshop.ticket_confirm' }>}
      />
    ),
  ],
  [
    'workshop.registration_result',
    (w) => (
      <WorkshopRegistrationResultWidget
        widget={w as Extract<GenerativeWidget, { type: 'workshop.registration_result' }>}
      />
    ),
  ],
  [
    'workshop.schedule_change',
    (w) => (
      <WorkshopScheduleChangeWidget
        widget={w as Extract<GenerativeWidget, { type: 'workshop.schedule_change' }>}
      />
    ),
  ],
  [
    'finance.repayment_card',
    (w) => (w.type === 'finance.repayment_card' ? <FinanceRepaymentCard widget={w} /> : null),
  ],
  [
    'finance.spending_breakdown',
    (w) =>
      w.type === 'finance.spending_breakdown' ? <FinanceSpendingBreakdown widget={w} /> : null,
  ],
  [
    'finance.wallet_overview',
    (w) => (w.type === 'finance.wallet_overview' ? <FinanceWalletOverview widget={w} /> : null),
  ],
  [
    'finance.budget_bar',
    (w) => (w.type === 'finance.budget_bar' ? <FinanceBudgetBar widget={w} /> : null),
  ],
  [
    'personal.calendar_diff',
    (w) => (w.type === 'personal.calendar_diff' ? <PersonalCalendarDiffWidget widget={w} /> : null),
  ],
  [
    'personal.schedule_overview',
    (w) =>
      w.type === 'personal.schedule_overview' ? (
        <PersonalScheduleOverviewWidget widget={w} />
      ) : null,
  ],
  [
    'personal.event_detail',
    (w) => (w.type === 'personal.event_detail' ? <PersonalEventDetailWidget widget={w} /> : null),
  ],
  [
    'personal.ride_progress',
    (w) => (w.type === 'personal.ride_progress' ? <PersonalRideProgressWidget widget={w} /> : null),
  ],
])

export function registerWidgetRenderer(
  type: GenerativeWidget['type'],
  renderer: WidgetBodyRenderer,
) {
  customRenderers.set(type, renderer)
}

export function WidgetRegistry({
  widgets,
  readOnly = false,
  hideCaseRef = false,
  storageScope,
  supersededWidgetIds,
  onSendPrompt,
  onPrefillPrompt,
  onRefreshThread,
}: {
  widgets?: GenerativeWidget[]
  readOnly?: boolean
  hideCaseRef?: boolean
  storageScope?: string | null
  supersededWidgetIds?: Set<string>
} & WidgetHandlers) {
  const [items, setItems] = useState<GenerativeWidget[]>(() => widgets ?? [])
  const [completedWidgetIds, setCompletedWidgetIds] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    setItems(widgets ?? [])
  }, [widgets])

  if (!items.length) return null

  function handleActionCompleted(widgetId: string) {
    setCompletedWidgetIds((prev) => (prev.has(widgetId) ? prev : new Set(prev).add(widgetId)))
  }

  function handleReplace(widgetId: string, nextWidget: GenerativeWidget) {
    setItems((prev) => prev.map((w) => (w.id === widgetId ? nextWidget : w)))
  }

  function handlePatch(widgetId: string, patch: Partial<GenerativeWidget>) {
    setItems((prev) =>
      prev.map((w) =>
        w.id === widgetId
          ? ({
              ...w,
              ...patch,
              data:
                patch.data && typeof patch.data === 'object'
                  ? { ...w.data, ...patch.data }
                  : w.data,
            } as GenerativeWidget)
          : w,
      ),
    )
  }

  return (
    <div className="genui-stack">
      {items.map((raw, index) => {
        const result = GenerativeWidgetSchema.safeParse(raw)
        if (!result.success) return <p key={'invalid-' + index}>Chưa hiển thị được thẻ này.</p>
        const widget = result.data
        const renderCustom = customRenderers.get(widget.type)
        const isCompletedCalendarWidget =
          completedWidgetIds.has(widget.id) || hasCompletedCalendarAction(widget, storageScope)
        const superseded =
          Boolean(supersededWidgetIds?.has(widget.id)) && !isCompletedCalendarWidget
        return (
          <WidgetEnvelope key={widget.id} widget={widget} hideCaseRef={hideCaseRef}>
            {renderCustom ? (
              renderCustom(widget)
            ) : (
              <p className="genui-muted">Dữ liệu hiển thị đang cập nhật.</p>
            )}
            {superseded ? (
              <p className="genui-muted">Đã có bản nháp mới ở tin nhắn sau.</p>
            ) : (
              !readOnly && (
                <HitlActionBar
                  widgetId={widget.id}
                  actions={widget.hitlActions}
                  storageScope={storageScope}
                  getApiNote={(action) => getWorkshopApiNote(widget, action)}
                  onActionCompleted={handleActionCompleted}
                  onReplaceWidget={handleReplace}
                  onPatchWidget={handlePatch}
                  onSendPrompt={onSendPrompt}
                  onPrefillPrompt={onPrefillPrompt}
                  onRefreshThread={onRefreshThread}
                />
              )
            )}
          </WidgetEnvelope>
        )
      })}
    </div>
  )
}
