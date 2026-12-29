import type {
  PersonalEventDetailWidget as WidgetType,
  PersonalEventStatus,
} from '../../../../../shared/generative-ui'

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

const statusMeta: Record<PersonalEventStatus, { label: string; cls: string }> = {
  'in-person': { label: 'Trực tiếp', cls: 'genui-tag-ok' },
  online: { label: 'Trực tuyến', cls: '' },
  'missing-location': { label: 'Chưa có địa điểm', cls: '' },
  'not-travel': { label: 'Cả ngày', cls: '' },
  cancelled: { label: 'Đã hủy', cls: 'genui-tag-bad' },
}

const sourceLabels = {
  google: 'Google Calendar',
  local: 'Lịch PAPA',
  sample: 'Lịch mẫu',
} as const

function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

export function PersonalEventDetailWidget({ widget }: { widget: WidgetType }) {
  const {
    eventTitle,
    eventStatus,
    calendarSource,
    startAt,
    endAt,
    allDayDate,
    location,
    joinUrl,
    notes,
    remindEnabled,
    editable,
    noticeTitle,
    noticeBody,
  } = widget.data

  const status = statusMeta[eventStatus]
  const safeJoinUrl = safeHttpsUrl(joinUrl)
  const hitlHrefs = new Set(
    widget.hitlActions
      .filter(
        (action): action is Extract<typeof action, { kind: 'navigate' }> =>
          action.kind === 'navigate',
      )
      .map((action) => action.href),
  )
  const showInlineJoin = Boolean(
    safeJoinUrl && eventStatus !== 'cancelled' && !hitlHrefs.has(safeJoinUrl),
  )
  const whyNow = widget.proactive?.whyNow?.trim()
  const whyNowPrefix = whyNow ? whyNow.replace(/…$/, '') : ''
  const showTitle = Boolean(noticeTitle && noticeTitle !== whyNow)
  const sameBodyAsWhyNow = Boolean(
    noticeBody &&
    whyNow &&
    (noticeBody === whyNow || (whyNowPrefix.length >= 16 && noticeBody.startsWith(whyNowPrefix))),
  )
  const showBody = Boolean(noticeBody && !sameBodyAsWhyNow && noticeBody !== noticeTitle)

  return (
    <div className="genui-event-detail">
      {(showTitle || showBody) && (
        <p className="genui-schedule-summary" role="status">
          {showTitle && showBody ? (
            <>
              <strong>{noticeTitle}:</strong> {noticeBody}
            </>
          ) : showTitle ? (
            <strong>{noticeTitle}</strong>
          ) : (
            noticeBody
          )}
        </p>
      )}

      <div className="genui-ws-item">
        <div className="genui-ws-item-head">
          <strong>{eventTitle}</strong>
          <span className={`genui-tag ${status.cls}`}>{status.label}</span>
        </div>

        <dl className="genui-kv">
          <dt>Thời gian</dt>
          <dd>
            {allDayDate ? (
              `Cả ngày (${allDayDate.split('-').reverse().join('/')})`
            ) : startAt ? (
              <>
                <time dateTime={startAt}>{dateTimeFormatter.format(new Date(startAt))}</time>
                {endAt ? ` – ${timeFormatter.format(new Date(endAt))}` : ''}
              </>
            ) : (
              'Chưa rõ thời gian'
            )}
          </dd>

          <dt>Địa điểm</dt>
          <dd>{location || (eventStatus === 'online' ? 'Họp trực tuyến' : 'Chưa có địa điểm')}</dd>

          <dt>Nguồn lịch</dt>
          <dd>{sourceLabels[calendarSource]}</dd>

          {remindEnabled !== undefined && (
            <>
              <dt>Nhắc hẹn</dt>
              <dd>{remindEnabled ? 'Đang bật' : 'Đang tắt'}</dd>
            </>
          )}
        </dl>

        {showInlineJoin && safeJoinUrl && (
          <div>
            <a className="genui-case-link" href={safeJoinUrl} target="_blank" rel="noreferrer">
              Vào phòng họp ↗
            </a>
          </div>
        )}
      </div>

      {notes && (
        <details className="genui-transactions">
          <summary>Ghi chú sự kiện</summary>
          <p className="genui-event-notes">{notes}</p>
        </details>
      )}

      <div className="genui-ws-tags">
        {editable && eventStatus !== 'cancelled' && (
          <span className="genui-tag genui-tag-ok">Có thể đổi giờ hoặc hủy qua trợ lý</span>
        )}
        {calendarSource === 'sample' && <span className="genui-tag">Dữ liệu thử</span>}
      </div>
    </div>
  )
}
