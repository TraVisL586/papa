import type { WorkshopScheduleChangeWidget as WidgetType } from '../../../../../shared/generative-ui'
import { Icon } from '../../../shared/ui/Icon'
import { formatWorkshopSlot } from './format'

const altIcon = {
  reschedule_calendar: 'calendar',
  keep_calendar_skip_workshop: 'clock',
  view_workshop: 'ticket',
} as const

export function WorkshopScheduleChangeWidget({ widget }: { widget: WidgetType }) {
  const {
    eventName,
    pretixOrderCode,
    location,
    previousSchedule,
    newSchedule,
    changeSummary,
    calendarConflict,
    suggestedAlternatives,
  } = widget.data

  const scheduleShifted =
    previousSchedule.startsAt !== newSchedule.startsAt ||
    previousSchedule.endsAt !== newSchedule.endsAt

  const conflicting = calendarConflict.conflictingEvent
  const isTight = calendarConflict.severity === 'tight_buffer'

  return (
    <div className="genui-ws-stack">
      <section className="genui-ws-event-card" aria-label="Thay đổi và xung đột lịch">
        <div className="genui-ws-event-head">
          <h4 className="genui-ws-event-title">{eventName}</h4>
          {pretixOrderCode && <span className="genui-ws-code">{pretixOrderCode}</span>}
        </div>

        <p className="genui-ws-fit-line">{changeSummary}</p>

        {scheduleShifted ? (
          <div className="genui-ws-schedule-diff">
            <div className="genui-ws-schedule-row is-old">
              <span>Lịch cũ:</span>
              <s>{formatWorkshopSlot(previousSchedule.startsAt, previousSchedule.endsAt)}</s>
            </div>
            <div className="genui-ws-schedule-row">
              <strong>Lịch mới:</strong>
              <strong>{formatWorkshopSlot(newSchedule.startsAt, newSchedule.endsAt)}</strong>
            </div>
          </div>
        ) : (
          <div className="genui-ws-meta-rows">
            <div className="genui-ws-meta-row">
              <Icon name="calendar" />
              <span>{formatWorkshopSlot(newSchedule.startsAt, newSchedule.endsAt)}</span>
            </div>
          </div>
        )}

        {location && (
          <div className="genui-ws-meta-rows">
            <div className="genui-ws-meta-row">
              <Icon name="pin" />
              <span>{location}</span>
            </div>
          </div>
        )}

        {calendarConflict.hasConflict && conflicting && (
          <div className={`genui-ws-conflict-box ${isTight ? 'is-tight' : ''}`}>
            <div className="genui-ws-event-head">
              <span className="genui-ws-section-label">
                <Icon name="alert" />
                <span>{isTight ? 'Sát giờ di chuyển' : 'Trùng lịch cá nhân'}</span>
              </span>
              {calendarConflict.overlapMinutes !== null && calendarConflict.overlapMinutes > 0 && (
                <span className="genui-tag genui-tag-bad">
                  Trùng {calendarConflict.overlapMinutes} phút
                </span>
              )}
            </div>

            <strong>{conflicting.title}</strong>

            <div className="genui-ws-meta-rows">
              <div className="genui-ws-meta-row">
                <Icon name="clock" />
                <span>{formatWorkshopSlot(conflicting.startsAt, conflicting.endsAt)}</span>
              </div>
              {conflicting.location && (
                <div className="genui-ws-meta-row">
                  <Icon name="pin" />
                  <span>{conflicting.location}</span>
                </div>
              )}
            </div>

            <div className="genui-ws-tags">
              <span className="genui-tag">
                {conflicting.source === 'live' ? 'Google Calendar' : 'Lịch PAPA'}
              </span>
            </div>
          </div>
        )}
      </section>

      {suggestedAlternatives && suggestedAlternatives.length > 0 && (
        <section className="genui-ws-stack" aria-label="Gợi ý phương án xử lý">
          <p className="genui-ws-section-label">
            <Icon name="sparkles" />
            <span>Gợi ý phương án</span>
          </p>
          <ul className="genui-ws-alt-list">
            {suggestedAlternatives.map((alt, idx) => (
              <li key={`${alt.kind}:${idx}`} className="genui-ws-alt-item">
                <span className="genui-ws-alt-icon" aria-hidden="true">
                  <Icon name={altIcon[alt.kind] ?? 'arrow'} />
                </span>
                <div className="genui-ws-alt-body">
                  <strong>{alt.label}</strong>
                  <small className="genui-muted">{alt.detail}</small>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
