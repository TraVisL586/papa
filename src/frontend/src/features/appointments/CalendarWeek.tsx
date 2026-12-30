import { useState } from 'react'
import { SourceLabel } from '../../shared/ui/SourceLabel'

function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

const zone = 'Asia/Ho_Chi_Minh'
const dayKey = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: zone,
})
const dayLabel = new Intl.DateTimeFormat('vi-VN', { weekday: 'short', timeZone: zone })
const longDate = new Intl.DateTimeFormat('vi-VN', {
  weekday: 'long',
  day: 'numeric',
  month: 'numeric',
  timeZone: zone,
})
const monthLabel = new Intl.DateTimeFormat('vi-VN', {
  month: 'long',
  year: 'numeric',
  timeZone: zone,
})
const time = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: zone,
})

const labels = {
  'in-person': 'Gặp trực tiếp',
  online: 'Họp online',
  cancelled: 'Đã hủy',
  'not-travel': 'Sự kiện cả ngày',
  'missing-location': 'Chưa có địa điểm',
}

export type CalendarEvent = {
  id: string
  title: string
  status: keyof typeof labels
  location: string
  startAt: string | null
  endAt: string | null
  allDayDate: string | null
  preparation: { notes: string; joinUrl: string | null } | null
  casePath?: string
}

export function CalendarWeek({
  events,
  source,
  unavailable,
}: {
  events: CalendarEvent[]
  source: 'google' | 'sample'
  unavailable: boolean
}) {
  const today = dayKey.format(Date.now())
  const days = Array.from(
    { length: 7 },
    (_, i) => new Date(Date.parse(today + 'T12:00:00+07:00') + i * 86_400_000),
  )
  const [selected, setSelected] = useState<string>()
  const byDay = days.map((date) => {
    const key = dayKey.format(date)
    const entries = events.filter((event) => {
      if (event.allDayDate) return event.allDayDate === key
      if (!event.startAt) return false
      const start = dayKey.format(new Date(event.startAt))
      const end = event.endAt ? dayKey.format(Date.parse(event.endAt) - 1) : start
      return start <= key && end >= key
    })
    return { key, date, entries }
  })
  const active =
    byDay.find((day) => day.key === selected) ?? byDay.find((day) => day.entries.length) ?? byDay[0]

  return (
    <section className="panel calendar-week" aria-labelledby="calendar-events-title">
      <header className="calendar-week-head">
        <div>
          <h2 id="calendar-events-title">Lịch 7 ngày tới</h2>
          <p>{monthLabel.format(active.date)}</p>
        </div>
        <SourceLabel
          source={source === 'google' ? 'live' : 'simulated'}
          detail={source === 'google' ? 'Google Calendar' : 'Lịch PAPA'}
        />
      </header>
      {unavailable ? (
        <p role="status">
          Google Calendar đang không phản hồi. Bạn có thể tải lại hoặc mở lịch mẫu.
        </p>
      ) : (
        <>
          <div className="calendar-days" aria-label="Chọn ngày trong lịch">
            {byDay.map(({ key, date, entries }) => (
              <button
                key={key}
                className="secondary"
                type="button"
                aria-pressed={key === active.key}
                aria-current={key === today ? 'date' : undefined}
                aria-label={
                  longDate.format(date) + (entries.length ? ', ' + entries.length + ' sự kiện' : '')
                }
                onClick={() => setSelected(key)}
              >
                <span>{dayLabel.format(date)}</span>
                <strong>{Number(key.slice(-2))}</strong>
                <i aria-hidden="true" className={entries.length ? 'calendar-day-dot' : undefined} />
              </button>
            ))}
          </div>
          <h3>{longDate.format(active.date)}</h3>
          {!active.entries.length ? (
            <p className="calendar-empty">Không có sự kiện trong ngày này.</p>
          ) : (
            <ul className="calendar-agenda">
              {active.entries.map((event) => (
                <li key={event.id} data-state={event.status}>
                  <div className="calendar-hour">
                    {event.allDayDate
                      ? 'Cả ngày'
                      : event.startAt && (
                          <time dateTime={event.startAt}>
                            {time.format(new Date(event.startAt))}
                          </time>
                        )}
                    {!event.allDayDate && event.endAt && (
                      <time dateTime={event.endAt}>{time.format(new Date(event.endAt))}</time>
                    )}
                  </div>
                  <div className="calendar-event">
                    {event.casePath ? (
                      <a href={event.casePath} data-calendar-case={source}>
                        <strong>{event.title}</strong>
                      </a>
                    ) : (
                      <strong>{event.title}</strong>
                    )}
                    <small>
                      {event.status === 'in-person' && event.location
                        ? event.location
                        : labels[event.status]}
                    </small>
                    {event.status !== 'cancelled' &&
                      (() => {
                        const safeJoin = safeHttpsUrl(event.preparation?.joinUrl)
                        return safeJoin ? (
                          <a href={safeJoin} target="_blank" rel="noopener noreferrer">
                            Vào phòng họp
                          </a>
                        ) : null
                      })()}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
