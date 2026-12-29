import { Fragment, useRef, useState, type FormEvent } from 'react'
import { connectGoogleCalendar, post } from '../../shared/http'
import { usePageRestore } from '../../shared/usePageRestore'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import type { PersonalCalendarDiffWidget } from '../../../../shared/generative-ui'
import type { CalendarCapabilities } from './calendar-capabilities'

export type CalendarConflict = {
  status: 'overlap' | 'tight_transfer'
  urgency: 'urgent' | 'attention'
  reason: string
  appointment?: {
    id?: string
    title?: string
    startAt?: string
    endAt?: string
    location?: string
  }
}

export type CalendarDraft = {
  title?: string
  location?: string
  start?: string
  end?: string
  online?: boolean
  conflict?: CalendarConflict
}

export type CalendarTarget = {
  caseId: string
  etag: string
  title: string
  location: string
  startAt: string
  endAt: string
  source?: 'google' | 'practice'
  status?: string
  online?: boolean
}

export type CalendarSave = { source: 'google' | 'practice'; path?: string }

export type CalendarEditProposal = {
  caseId: string
  etag: string
  operation: 'update' | 'cancel'
  draft: CalendarDraft
  source?: 'google' | 'practice'
  conflict?: CalendarConflict
}

type ExtendedCapabilities = CalendarCapabilities & {
  localCalendar?: boolean
  trial?: boolean
}

const localTime = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'Asia/Ho_Chi_Minh',
})
const asInput = (value?: string) =>
  value ? localTime.format(new Date(value)).replace(' ', 'T') : undefined
const localDate = (value: string) => {
  if (!value) return new Date(NaN)
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? new Date(value) : new Date(value + '+07:00')
}
const summaryTime = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
})

const snapshotLabels = {
  title: 'Tên sự kiện',
  startAt: 'Bắt đầu',
  endAt: 'Kết thúc',
  location: 'Địa điểm',
  online: 'Hình thức',
} as const
const snapshotValue = (
  field: keyof typeof snapshotLabels,
  snap: NonNullable<PersonalCalendarDiffWidget['data']['before']>,
) => {
  if (field === 'startAt' || field === 'endAt') return summaryTime.format(new Date(snap[field]))
  if (field === 'online') return snap.online ? 'Họp trực tuyến' : 'Trực tiếp'
  return (
    snap[field].trim() ||
    (field === 'location' && snap.online ? 'Họp trực tuyến' : 'Chưa có địa điểm')
  )
}

function CalendarConflictBanner({
  conflict,
  whyNow,
  urgency,
}: {
  conflict?: CalendarConflict
  whyNow?: string
  urgency?: 'calm' | 'attention' | 'urgent'
}) {
  if (conflict) {
    const startMs = conflict.appointment?.startAt ? Date.parse(conflict.appointment.startAt) : NaN
    return (
      <div className="calendar-conflict-banner" data-urgency={conflict.urgency} role="status">
        <strong>
          {conflict.status === 'overlap' ? 'Cảnh báo trùng lịch' : 'Lưu ý sát giờ di chuyển'}
        </strong>
        <p>{conflict.reason}</p>
        {conflict.appointment?.title && (
          <p>
            Liên quan: <strong>{conflict.appointment.title}</strong>
            {Number.isFinite(startMs) ? ` · ${summaryTime.format(new Date(startMs))}` : ''}
            {conflict.appointment.location ? ` · ${conflict.appointment.location}` : ''}
          </p>
        )}
      </div>
    )
  }
  if (!whyNow) return null
  return (
    <div
      className="calendar-conflict-banner"
      data-urgency={urgency === 'urgent' ? 'urgent' : 'attention'}
      role="status"
    >
      <p>{whyNow}</p>
    </div>
  )
}

function CalendarDiffSummary({ widget }: { widget: PersonalCalendarDiffWidget }) {
  const { before, after, changedFields } = widget.data
  if (!before) return null
  const fields = after ? changedFields : (['title', 'startAt', 'endAt', 'location'] as const)
  return (
    <>
      <SourceLabel source={widget.source} detail={widget.sourceDetail} />
      <dl className="calendar-draft-facts">
        {after && !changedFields.includes('title') && (
          <>
            <dt>Tên sự kiện</dt>
            <dd>{before.title}</dd>
          </>
        )}
        {fields.map((field) => (
          <Fragment key={field}>
            <dt>{snapshotLabels[field]}</dt>
            <dd>
              {after ? (
                <>
                  <span>Trước · {snapshotValue(field, before)}</span>
                  <br />
                  <strong>Sau · {snapshotValue(field, after)}</strong>
                </>
              ) : (
                snapshotValue(field, before)
              )}
            </dd>
          </Fragment>
        ))}
      </dl>
    </>
  )
}

export function CalendarChange({
  target,
  proposal,
  widget,
  onSaved,
  draft = proposal?.draft,
  turnId,
  capabilities,
  preferredSource,
  inChat = false,
}: {
  draft?: CalendarDraft
  proposal?: CalendarEditProposal
  turnId?: string
  inChat?: boolean
  widget?: PersonalCalendarDiffWidget
  capabilities?: ExtendedCapabilities | null
  preferredSource?: 'google' | 'practice'
  target?: CalendarTarget
  onSaved: (outcome: 'created' | 'updated' | 'cancelled', saved: CalendarSave) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(() =>
    inChat && new URLSearchParams(location.search).get('calendar') === 'write-denied'
      ? 'Bạn chưa cấp quyền chỉnh sửa Google Calendar.'
      : '',
  )
  const [needsGrant, setNeedsGrant] = useState(false)
  const [cancel, setCancel] = useState(false)
  const requestId = useRef(turnId)
  const sending = useRef(false)
  const [connecting, setConnecting] = useState(false)
  usePageRestore(() => {
    sending.current = false
    setConnecting(false)
  })

  const eventTarget = proposal ?? target
  const identity = eventTarget && { caseId: eventTarget.caseId, etag: eventTarget.etag }
  const targetSource = proposal?.source ?? target?.source
  const isPracticeTarget = targetSource === 'practice'
  const summaryStart = localDate(draft?.start ?? '')
  const summaryEnd = localDate(draft?.end ?? '')
  const action = proposal?.operation ?? (target ? (cancel ? 'cancel' : 'update') : 'create')
  const complete =
    action === 'cancel' || (Boolean(draft?.title?.trim()) && summaryEnd > summaryStart)

  const canLocalCalendar = Boolean(capabilities?.practice || capabilities?.localCalendar)
  const googleWrite = capabilities?.google === 'write' && !needsGrant
  const usePractice = identity
    ? isPracticeTarget
    : inChat
      ? !googleWrite && canLocalCalendar
      : preferredSource === 'practice' ||
        (!googleWrite &&
          (canLocalCalendar || (capabilities === undefined && preferredSource !== 'google')))
  const canSubmitInChat = isPracticeTarget
    ? capabilities !== null
    : identity
      ? googleWrite
      : googleWrite || usePractice
  const showGoogleGrant =
    !isPracticeTarget &&
    (needsGrant || capabilities?.google === 'connect' || capabilities?.google === 'read')
  const conflict = proposal?.conflict ?? draft?.conflict

  async function grantWrite() {
    setConnecting(true)
    setError('')
    try {
      await connectGoogleCalendar(true, inChat ? location.pathname + location.search : '/ca-nhan')
    } catch {
      setError('Mình chưa mở được trang cấp quyền của Google.')
      setConnecting(false)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || (inChat && !canSubmitInChat)) return
    const data = new FormData(event.currentTarget)
    const title = inChat ? draft?.title : String(data.get('title') ?? '')
    const start = inChat ? summaryStart : localDate(String(data.get('start')))
    const end = inChat ? summaryEnd : localDate(String(data.get('end')))
    if (action !== 'cancel' && (!(end > start) || !title?.trim())) {
      setError('Nhập tên sự kiện và chọn giờ kết thúc sau giờ bắt đầu.')
      return
    }
    const submittedLocation = inChat ? (draft?.location ?? '') : String(data.get('location') ?? '')
    const fields =
      action === 'cancel'
        ? {}
        : {
            title,
            location: submittedLocation,
            startAt: start.toISOString(),
            endAt: end.toISOString(),
          }
    const trimmedLocation = submittedLocation.trim()
    const originalLocation = (target?.location ?? '').trim()
    const isMeetingLink =
      /^https?:\/\/(?:meet\.google\.com|[\w.-]*zoom\.us|teams\.microsoft\.com|teams\.live\.com)\//i.test(
        trimmedLocation,
      )
    const targetIsOnline = Boolean(draft?.online || target?.online || target?.status === 'online')
    const preserveOnline = Boolean(
      usePractice &&
      action !== 'cancel' &&
      (inChat
        ? draft?.online ||
          (targetIsOnline &&
            (!trimmedLocation || trimmedLocation === originalLocation || isMeetingLink))
        : targetIsOnline
          ? !trimmedLocation || trimmedLocation === originalLocation || isMeetingLink
          : isMeetingLink),
    )
    sending.current = true
    setBusy(true)
    setError('')
    setNeedsGrant(false)
    try {
      const response = await fetch(
        '/api/appointments/calendar/' + (usePractice ? 'practice' : 'change'),
        post({
          action,
          confirm: true,
          ...fields,
          ...(preserveOnline ? { online: true } : {}),
          ...(identity ?? { requestId: (requestId.current ??= crypto.randomUUID()) }),
        }),
      )
      if (response.ok) {
        const body = (await response.json().catch(() => ({}))) as { path?: string }
        const saved: CalendarSave = usePractice
          ? { source: 'practice', ...(body.path ? { path: body.path } : {}) }
          : { source: 'google' }
        if (action === 'create') {
          window.dispatchEvent(
            new CustomEvent('papa-demo-calendar-event-saved', {
              detail: { startAt: start.toISOString(), endAt: end.toISOString() },
            }),
          )
        }
        onSaved(
          action === 'create' ? 'created' : action === 'update' ? 'updated' : 'cancelled',
          saved,
        )
        return
      }
      const problem = (await response.json().catch(() => ({}))) as { code?: string }
      if (problem.code === 'write-permission-required') {
        setNeedsGrant(true)
        setError('Hãy cấp quyền chỉnh sửa Google Calendar để tiếp tục.')
      } else if (problem.code === 'calendar-unconfigured') {
        setError('Máy chủ này chưa có Google Calendar. Bạn có thể lưu vào Lịch PAPA.')
      } else if (problem.code === 'draft-already-saved') {
        setError('Bản nháp này đã được lưu vào Lịch PAPA.')
      } else if (problem.code === 'appointment-unavailable') {
        setError('Cuộc hẹn này không còn khả dụng để thay đổi.')
      } else if (
        problem.code === 'event-changed' ||
        response.status === 404 ||
        response.status === 409
      ) {
        setError('Cuộc hẹn vừa thay đổi. Hãy tải lại lịch rồi kiểm tra trước khi xác nhận.')
      } else {
        setError(
          usePractice
            ? 'Chưa lưu được vào Lịch PAPA. Bạn có thể thử lại.'
            : 'Google Calendar đang chưa phản hồi. Bạn có thể thử xác nhận lại.',
        )
      }
    } catch {
      setError('Kết nối bị gián đoạn. Bạn có thể thử xác nhận lại.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const inChatSubmitLabel = busy
    ? 'Đang gửi…'
    : action === 'cancel'
      ? usePractice
        ? 'Xác nhận hủy trên Lịch PAPA'
        : 'Xác nhận hủy trên Google Calendar'
      : action === 'update'
        ? usePractice
          ? 'Xác nhận đổi trên Lịch PAPA'
          : 'Xác nhận đổi trên Google Calendar'
        : usePractice
          ? 'Lưu vào Lịch PAPA'
          : 'Xác nhận lưu vào Google Calendar'

  const formSubmitLabel = busy
    ? 'Đang gửi…'
    : cancel
      ? usePractice
        ? 'Xác nhận hủy trên Lịch PAPA'
        : 'Xác nhận hủy cuộc hẹn'
      : usePractice
        ? target
          ? 'Xác nhận đổi trên Lịch PAPA'
          : 'Lưu vào Lịch PAPA'
        : 'Xác nhận lưu vào Google Calendar'

  const grantButtonLabel = connecting
    ? 'Đang mở Google…'
    : capabilities?.google === 'connect' && !needsGrant
      ? 'Kết nối Google Calendar'
      : 'Cấp quyền chỉnh sửa Google Calendar'

  if (inChat)
    return (
      <form className="calendar-change-form" onSubmit={save}>
        <CalendarConflictBanner
          conflict={conflict}
          whyNow={widget?.proactive?.whyNow}
          urgency={widget?.proactive?.urgency}
        />
        {widget?.data.before ? (
          <CalendarDiffSummary widget={widget} />
        ) : (
          draft && (
            <>
              {(isPracticeTarget || proposal) && (
                <SourceLabel
                  source="live"
                  detail={isPracticeTarget ? 'Lịch PAPA' : 'Google Calendar'}
                />
              )}
              <dl className="calendar-draft-facts">
                {draft.title && (
                  <>
                    <dt>Tên sự kiện</dt>
                    <dd>{draft.title}</dd>
                  </>
                )}
                {Number.isFinite(+summaryStart) && (
                  <>
                    <dt>Bắt đầu</dt>
                    <dd>{summaryTime.format(summaryStart)}</dd>
                  </>
                )}
                {summaryEnd > summaryStart && (
                  <>
                    <dt>Kết thúc</dt>
                    <dd>{summaryTime.format(summaryEnd)}</dd>
                  </>
                )}
                {draft.location && (
                  <>
                    <dt>Địa điểm</dt>
                    <dd>{draft.location}</dd>
                  </>
                )}
                {draft.online && (
                  <>
                    <dt>Hình thức</dt>
                    <dd>Trực tuyến</dd>
                  </>
                )}
              </dl>
            </>
          )
        )}
        {complete && capabilities === undefined && !isPracticeTarget && (
          <p role="status">Đang kiểm tra nguồn lịch…</p>
        )}
        {complete && capabilities === null && !isPracticeTarget && (
          <p role="alert">Chưa kiểm tra được nguồn lịch. Bạn có thể tải lại trang để thử lại.</p>
        )}
        {complete && !identity && usePractice && (
          <p className="source-note">
            {showGoogleGrant
              ? 'Lưu ngay vào Lịch PAPA có sẵn, hoặc kết nối Google Calendar để đồng bộ.'
              : 'Lưu trực tiếp vào Lịch PAPA và hỗ trợ nhắc hẹn chủ động.'}
          </p>
        )}
        {complete &&
          capabilities?.google === 'unavailable' &&
          !usePractice &&
          !isPracticeTarget && <p role="status">Chưa có nguồn lịch để lưu cuộc hẹn.</p>}
        {proposal && !isPracticeTarget && googleWrite && (
          <p className="source-note">Google Calendar có thể báo thay đổi cho người tham gia.</p>
        )}
        {complete && (canSubmitInChat || showGoogleGrant) && (
          <div className="calendar-draft-actions">
            {canSubmitInChat && (
              <button type="submit" disabled={busy}>
                {inChatSubmitLabel}
              </button>
            )}
            {showGoogleGrant && (
              <button
                type="button"
                className={canSubmitInChat ? 'secondary' : undefined}
                disabled={connecting}
                onClick={() => void grantWrite()}
              >
                {grantButtonLabel}
              </button>
            )}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    )

  return (
    <form className="calendar-change-form" onSubmit={save}>
      <CalendarConflictBanner
        conflict={conflict}
        whyNow={widget?.proactive?.whyNow}
        urgency={widget?.proactive?.urgency}
      />
      <fieldset disabled={busy}>
        {target && (
          <label className="calendar-change-check">
            <input
              type="checkbox"
              checked={cancel}
              onChange={(event) => setCancel(event.target.checked)}
            />{' '}
            {usePractice
              ? 'Hủy cuộc hẹn này trên Lịch PAPA'
              : 'Hủy cuộc hẹn này trên Google Calendar'}
          </label>
        )}
        {!cancel && (
          <>
            <label>
              Tên sự kiện
              <input
                name="title"
                required
                maxLength={300}
                defaultValue={draft?.title ?? target?.title}
              />
            </label>
            <label>
              Bắt đầu (giờ Việt Nam)
              <input
                type="datetime-local"
                step="1"
                name="start"
                required
                defaultValue={draft?.start ?? asInput(target?.startAt)}
              />
            </label>
            <label>
              Kết thúc (giờ Việt Nam)
              <input
                type="datetime-local"
                step="1"
                name="end"
                required
                defaultValue={draft?.end ?? asInput(target?.endAt)}
              />
            </label>
            <label>
              Địa điểm
              <input
                name="location"
                maxLength={1000}
                defaultValue={draft?.location ?? target?.location}
              />
            </label>
          </>
        )}
        {target && !usePractice && (
          <p>
            <small>Google Calendar có thể báo thay đổi cho người tham gia.</small>
          </p>
        )}
        <div className="calendar-draft-actions">
          <button type="submit">{formSubmitLabel}</button>
          {!target && usePractice && showGoogleGrant && (
            <button
              type="button"
              className="secondary"
              disabled={connecting}
              onClick={() => void grantWrite()}
            >
              {grantButtonLabel}
            </button>
          )}
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {needsGrant && !usePractice && (
        <button
          type="button"
          className="secondary"
          disabled={connecting}
          onClick={() => void grantWrite()}
        >
          {connecting ? 'Đang mở Google…' : 'Cấp quyền chỉnh sửa Google Calendar'}
        </button>
      )}
    </form>
  )
}
