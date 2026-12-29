import {
  PersonalCalendarDiffWidgetSchema,
  type PersonalCalendarDiffWidget,
} from '../../../shared/generative-ui.ts'
import {
  buildCalendarDiffWidget,
  proposeCalendarEventDraft,
} from '../agent/tools/propose-calendar-event.mjs'

type Snapshot = NonNullable<PersonalCalendarDiffWidget['data']['before']>
type CalendarDraft = {
  title: string
  start: string
  end: string
  location?: string
  online?: boolean
}
type CalendarTargetEvent = Omit<Snapshot, 'location'> & { id?: string; location?: string | null }

function toDiffArgs({
  caseId,
  version,
  etag,
  event,
  operation,
  draft,
  canWrite,
  usePractice,
  externalEvents,
}: {
  caseId: string
  version: number
  etag: string
  event: CalendarTargetEvent
  operation: 'update' | 'cancel'
  draft?: CalendarDraft
  canWrite: boolean
  usePractice?: boolean
  externalEvents?: unknown[]
}) {
  const practice = Boolean(usePractice)
  const resolvedOnline =
    typeof draft?.online === 'boolean'
      ? draft.online
      : ((event as { status?: string; online?: boolean }).online ??
        (event as { status?: string }).status === 'online')
  return {
    id: `personal:calendar:${caseId}`,
    operation,
    caseId,
    version,
    etag,
    canWriteCalendar: canWrite,
    usePractice: practice,
    online: Boolean(resolvedOnline),
    event,
    draft,
    externalEvents,
    title: operation === 'cancel' ? 'Bản nháp hủy lịch' : 'Bản nháp đổi lịch',
    confirmActionId: 'confirm-calendar-change',
    onSuccess: {
      kind: 'refresh_thread' as const,
      successMessage:
        operation === 'cancel'
          ? practice
            ? 'Đã hủy sự kiện trên Lịch PAPA.'
            : 'Đã hủy sự kiện trên Google Calendar.'
          : practice
            ? 'Đã cập nhật sự kiện trên Lịch PAPA.'
            : 'Đã cập nhật sự kiện trên Google Calendar.',
    },
  }
}

export function calendarDiffWidget(params: {
  caseId: string
  version: number
  etag: string
  event: CalendarTargetEvent
  operation: 'update' | 'cancel'
  draft?: CalendarDraft
  canWrite: boolean
  usePractice?: boolean
}): PersonalCalendarDiffWidget | undefined {
  const widget = PersonalCalendarDiffWidgetSchema.safeParse(
    buildCalendarDiffWidget(toDiffArgs(params)),
  )
  if (widget.success) return widget.data
}

export async function proposeCreateCalendarDiffWidget(params: {
  id?: string
  requestId?: string
  draft: CalendarDraft
  canWrite: boolean
  usePractice?: boolean
  calendarSource?: 'google' | 'sample'
  online?: boolean
  pool?: unknown
  recipient?: string | null
  externalEvents?: unknown[]
}): Promise<PersonalCalendarDiffWidget | undefined> {
  const practice = Boolean(params.usePractice)
  const raw = await proposeCalendarEventDraft({
    ...(params.id ? { id: params.id } : {}),
    ...(params.requestId ? { requestId: params.requestId } : {}),
    operation: 'create',
    canWriteCalendar: params.canWrite,
    usePractice: practice,
    online: Boolean(params.online ?? params.draft.online),
    draft: params.draft,
    externalEvents: params.externalEvents,
    pool: params.pool ?? null,
    recipient: params.recipient ?? null,
    calendarSource: params.calendarSource ?? (practice ? 'sample' : 'google'),
    eventLabel: 'cuộc hẹn mới',
    confirmActionId: 'cal-confirm-write',
    onSuccess: {
      kind: 'refresh_thread',
      successMessage: practice
        ? 'Đã lưu sự kiện vào Lịch PAPA.'
        : 'Đã ghi sự kiện vào Google Calendar.',
    },
  })
  const widget = PersonalCalendarDiffWidgetSchema.safeParse(raw)
  if (widget.success) return widget.data
}

export async function proposeCalendarDiffWidget(params: {
  caseId: string
  version: number
  etag: string
  event: CalendarTargetEvent
  operation: 'update' | 'cancel'
  draft?: CalendarDraft
  canWrite: boolean
  usePractice?: boolean
  calendarSource?: 'google' | 'sample'
  pool?: unknown
  recipient?: string | null
  externalEvents?: unknown[]
}): Promise<PersonalCalendarDiffWidget | undefined> {
  const raw = await proposeCalendarEventDraft({
    ...toDiffArgs(params),
    pool: params.pool ?? null,
    recipient: params.recipient ?? null,
    calendarSource: params.calendarSource ?? (params.usePractice ? 'sample' : 'google'),
    eventLabel: 'cuộc hẹn này',
  })
  const widget = PersonalCalendarDiffWidgetSchema.safeParse(raw)
  if (widget.success) return widget.data
}
