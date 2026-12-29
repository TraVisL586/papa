import { useEffect, useState } from 'react'
import { PersonalCalendarDiffWidget } from '../../features/appointments/widgets/PersonalCalendarDiffWidget'
import { PersonalEventDetailWidget } from '../../features/appointments/widgets/PersonalEventDetailWidget'
import { PersonalScheduleOverviewWidget } from '../../features/appointments/widgets/PersonalScheduleOverviewWidget'
import { GenerativeWidgetSchema, type GenerativeWidget } from '../../../../shared/generative-ui'
import {
  GenericActionConfirmWidgetView,
  GenericChecklistWidgetView,
  GenericKvCardWidgetView,
  GenericMediaCardWidgetView,
  GenericTableWidgetView,
  GenericTimelineWidgetView,
} from './GenericWidgets'
import { HitlActionBar, hasCompletedCalendarAction } from './HitlActionBar'
import { WidgetEnvelope } from './WidgetEnvelope'
import './genui.css'

export type WidgetHandlers = {
  onSendPrompt?: (prompt: string, focusId?: string) => void
  onPrefillPrompt?: (prompt: string, focusId?: string) => void
  onRefreshThread?: () => void
}

type WidgetBodyRenderer = (widget: GenerativeWidget) => React.ReactNode

const customRenderers = new Map<GenerativeWidget['type'], WidgetBodyRenderer>([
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
    'generic.kv_card',
    (w) => (w.type === 'generic.kv_card' ? <GenericKvCardWidgetView widget={w} /> : null),
  ],
  [
    'generic.table',
    (w) => (w.type === 'generic.table' ? <GenericTableWidgetView widget={w} /> : null),
  ],
  [
    'generic.checklist',
    (w) => (w.type === 'generic.checklist' ? <GenericChecklistWidgetView widget={w} /> : null),
  ],
  [
    'generic.timeline',
    (w) => (w.type === 'generic.timeline' ? <GenericTimelineWidgetView widget={w} /> : null),
  ],
  [
    'generic.media_card',
    (w) => (w.type === 'generic.media_card' ? <GenericMediaCardWidgetView widget={w} /> : null),
  ],
  [
    'generic.action_confirm',
    (w) =>
      w.type === 'generic.action_confirm' ? <GenericActionConfirmWidgetView widget={w} /> : null,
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
