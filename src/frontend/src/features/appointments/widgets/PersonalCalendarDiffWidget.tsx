import { Fragment } from 'react'
import type { PersonalCalendarDiffWidget as WidgetType } from '../../../../../shared/generative-ui'

const VIETNAM_TZ = 'Asia/Ho_Chi_Minh'

const dateTimeFormatter = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: VIETNAM_TZ,
})

const timeFormatter = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: VIETNAM_TZ,
})

const fieldLabels = {
  title: 'Tên sự kiện',
  startAt: 'Bắt đầu',
  endAt: 'Kết thúc',
  location: 'Địa điểm',
  online: 'Hình thức',
} as const

type DiffField = keyof typeof fieldLabels

function formatSlot(startAt: string, endAt: string) {
  return `${dateTimeFormatter.format(new Date(startAt))} – ${timeFormatter.format(new Date(endAt))}`
}

function formatFieldValue(field: DiffField, snap: NonNullable<WidgetType['data']['before']>) {
  if (field === 'startAt' || field === 'endAt') {
    return dateTimeFormatter.format(new Date(snap[field]))
  }
  if (field === 'online') {
    return snap.online ? 'Họp trực tuyến' : 'Trực tiếp'
  }
  const value = snap[field].trim()
  if (value) return value
  return field === 'location' && snap.online ? 'Họp trực tuyến' : 'Chưa có địa điểm'
}

export function PersonalCalendarDiffWidget({ widget }: { widget: WidgetType }) {
  const { operation, before, after, changedFields, canWriteCalendar, notifyAttendeesWarning } =
    widget.data
  const isLocalCalendar = widget.source === 'simulated' || widget.sourceDetail === 'Lịch PAPA'
  const calendarLabel =
    widget.sourceDetail?.trim() || (isLocalCalendar ? 'Lịch PAPA' : 'Google Calendar')
  const visibleFields: DiffField[] = after
    ? changedFields.length
      ? changedFields
      : ['title', 'startAt', 'endAt', 'location']
    : ['title', 'startAt', 'endAt', 'location']

  return (
    <div className="genui-cal-diff">
      <div className="genui-ws-item">
        {operation === 'cancel' && before ? (
          <>
            <div className="genui-ws-item-head">
              <strong>{before.title}</strong>
              <span className="genui-tag genui-tag-bad">Đề xuất hủy</span>
            </div>
            <p className="genui-muted">
              <time dateTime={before.startAt}>{formatSlot(before.startAt, before.endAt)}</time>
              {before.location ? ` · ${before.location}` : ''}
            </p>
            <p className="genui-cal-diff-note">Hủy cuộc hẹn này khỏi {calendarLabel}.</p>
          </>
        ) : operation === 'update' && before && after ? (
          <>
            <div className="genui-ws-item-head">
              <strong>{after.title}</strong>
              <span className="genui-tag genui-tag-warn">Đề xuất đổi lịch</span>
            </div>
            <dl className="genui-cal-diff-rows">
              {visibleFields.map((field) => (
                <Fragment key={field}>
                  <dt>{fieldLabels[field]}</dt>
                  <dd>
                    <span className="genui-cal-before">
                      Trước · {formatFieldValue(field, before)}
                    </span>
                    <span className="genui-cal-after">Sau · {formatFieldValue(field, after)}</span>
                  </dd>
                </Fragment>
              ))}
            </dl>
          </>
        ) : after ? (
          <>
            <div className="genui-ws-item-head">
              <strong>{after.title}</strong>
              <span className="genui-tag">Bản nháp mới</span>
            </div>
            <dl className="genui-kv">
              <dt>Thời gian</dt>
              <dd>
                <time dateTime={after.startAt}>{formatSlot(after.startAt, after.endAt)}</time>
              </dd>
              <dt>{after.online ? 'Hình thức' : 'Địa điểm'}</dt>
              <dd>
                {after.location.trim() || (after.online ? 'Họp trực tuyến' : 'Chưa có địa điểm')}
              </dd>
            </dl>
          </>
        ) : (
          <p className="genui-muted">Chưa có đủ dữ kiện để hiển thị thay đổi lịch.</p>
        )}
      </div>

      <div className="genui-ws-tags">
        <span
          className={`genui-tag ${isLocalCalendar || canWriteCalendar ? 'genui-tag-ok' : 'genui-tag-warn'}`}
        >
          {isLocalCalendar
            ? `Lưu trực tiếp trên ${calendarLabel}`
            : canWriteCalendar
              ? 'Đã có quyền ghi Google Calendar'
              : 'Chưa có quyền ghi Google Calendar'}
        </span>
        {notifyAttendeesWarning && (
          <span className="genui-tag genui-tag-warn">Có thể gửi thông báo tới khách mời</span>
        )}
      </div>
    </div>
  )
}
