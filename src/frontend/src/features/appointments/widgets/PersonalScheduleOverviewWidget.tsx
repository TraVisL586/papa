import type {
  PersonalEventStatus,
  PersonalScheduleOverviewWidget as WidgetType,
} from '../../../../../shared/generative-ui'

const VIETNAM_TZ = 'Asia/Ho_Chi_Minh'

const dayFormatter = new Intl.DateTimeFormat('vi-VN', {
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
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

const sourceNames: Record<'google' | 'practice' | 'sample', string> = {
  google: 'Google Calendar',
  practice: 'Lịch PAPA',
  sample: 'Lịch mẫu',
}

function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

function formatEventTime(startAt: string | null, endAt: string | null, allDayDate?: string | null) {
  if (allDayDate) return `Cả ngày · ${allDayDate.split('-').reverse().join('/')}`
  if (!startAt) return 'Chưa rõ giờ'
  const startDate = new Date(startAt)
  const day = dayFormatter.format(startDate)
  const start = timeFormatter.format(startDate)
  if (!endAt) return `${day} · ${start}`
  return `${day} · ${start} – ${timeFormatter.format(new Date(endAt))}`
}

export function PersonalScheduleOverviewWidget({ widget }: { widget: WidgetType }) {
  const { rangeLabel, freeSummary, events } = widget.data

  return (
    <div className="genui-schedule">
      {freeSummary && <p className="genui-schedule-summary">{freeSummary}</p>}

      {events.length === 0 ? (
        !freeSummary && (
          <div className="genui-ws-item">
            <p className="genui-muted">
              Trong <strong>{rangeLabel.toLowerCase()}</strong> hiện chưa có sự kiện nào trên lịch.
            </p>
          </div>
        )
      ) : (
        <ul className="genui-ws-list">
          {events.map((evt) => {
            const status = statusMeta[evt.status]
            const safeJoinUrl = safeHttpsUrl(evt.joinUrl)
            const timeText = formatEventTime(evt.startAt, evt.endAt, evt.allDayDate)
            return (
              <li key={evt.id} className="genui-ws-item">
                <div className="genui-ws-item-head">
                  {evt.casePath ? (
                    <a className="genui-schedule-link" href={`${evt.casePath}?trong-chat=1`}>
                      <strong>{evt.title}</strong>
                    </a>
                  ) : (
                    <strong>{evt.title}</strong>
                  )}
                  <span className="genui-schedule-time">
                    {evt.startAt ? <time dateTime={evt.startAt}>{timeText}</time> : timeText}
                  </span>
                </div>

                {evt.location && <small className="genui-muted">{evt.location}</small>}

                <div className="genui-ws-tags">
                  <span className={`genui-tag ${status.cls}`}>{status.label}</span>
                  <span className="genui-tag">{sourceNames[evt.source]}</span>
                  {evt.editable && <span className="genui-tag genui-tag-ok">Có thể chỉnh sửa</span>}
                  {safeJoinUrl && evt.status !== 'cancelled' && (
                    <a
                      className="genui-case-link genui-schedule-inline-link"
                      href={safeJoinUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Vào phòng họp ↗
                    </a>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
