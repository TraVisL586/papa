import type { WorkshopEventSuggestionsWidget as WidgetType } from '../../../../../shared/generative-ui'
import { Icon } from '../../../shared/ui/Icon'
import { formatWorkshopSlot, formatWorkshopVnd } from './format'

const calendarBadge: Record<string, { text: string; cls: string }> = {
  free: { text: 'Lịch rảnh', cls: 'genui-tag-ok' },
  tight: { text: 'Lịch sát giờ', cls: 'genui-tag-warn' },
  conflict: { text: 'Trùng lịch', cls: 'genui-tag-bad' },
  unknown: { text: 'Chưa nối lịch', cls: '' },
}

const walletBadge: Record<string, { text: string; cls: string }> = {
  enough: { text: 'Đủ ví', cls: 'genui-tag-ok' },
  tight: { text: 'Sát ví', cls: 'genui-tag-warn' },
  short: { text: 'Thiếu ví', cls: 'genui-tag-bad' },
  unknown: { text: 'Chưa rõ ví', cls: '' },
}

export function WorkshopEventSuggestionsWidget({ widget }: { widget: WidgetType }) {
  const { events } = widget.data

  if (events.length === 0) {
    return <p className="genui-muted">Không có sự kiện nào khớp điều kiện đang mở.</p>
  }

  return (
    <ul className="genui-ws-list">
      {events.map((evt) => {
        const cal = calendarBadge[evt.calendarFit.status] ?? calendarBadge.unknown
        const wal = walletBadge[evt.walletFit] ?? walletBadge.unknown
        const isSoldOut = !evt.available || !evt.registrable
        const isScarce = !isSoldOut && evt.availableNumber !== null && evt.availableNumber <= 2
        const cardCls = [
          'genui-ws-event-card',
          isScarce ? 'is-scarce' : '',
          isSoldOut ? 'is-sold-out' : '',
        ]
          .filter(Boolean)
          .join(' ')

        const freeText = evt.calendarFit.freeWindowText?.trim()
        const calNote =
          freeText && freeText !== 'Không trùng lịch cá nhân'
            ? freeText
            : evt.calendarFit.status === 'conflict' && evt.calendarFit.conflictTitle
              ? `Trùng giờ với "${evt.calendarFit.conflictTitle}"`
              : null

        return (
          <li key={evt.slug} className={cardCls}>
            <div className="genui-ws-event-head">
              <h4 className="genui-ws-event-title">{evt.name}</h4>
              <span className="genui-ws-price">{formatWorkshopVnd(evt.defaultPriceVnd)}</span>
            </div>

            <div className="genui-ws-meta-rows">
              <div className="genui-ws-meta-row">
                <Icon name="calendar" />
                <span>{formatWorkshopSlot(evt.startsAt, evt.endsAt)}</span>
              </div>
              {evt.location && (
                <div className="genui-ws-meta-row">
                  <Icon name="pin" />
                  <span>{evt.location}</span>
                </div>
              )}
            </div>

            {evt.announcement && (
              <div className="genui-ws-notice">
                <Icon name="info" />
                <span>{evt.announcement}</span>
              </div>
            )}

            {calNote && (
              <p
                className={`genui-ws-fit-line ${evt.calendarFit.status === 'conflict' ? 'is-bad' : evt.calendarFit.status === 'tight' ? 'is-warn' : ''}`}
              >
                {calNote}
              </p>
            )}

            <div className="genui-ws-event-foot">
              <div className="genui-ws-tags">
                {isSoldOut ? (
                  <span className="genui-tag genui-tag-bad">Hết chỗ</span>
                ) : isScarce ? (
                  <span className="genui-tag genui-tag-warn">
                    Chỉ còn {evt.availableNumber} chỗ
                  </span>
                ) : (
                  <span className="genui-tag">
                    {evt.availableNumber !== null ? `Còn ${evt.availableNumber} chỗ` : 'Đang mở'}
                  </span>
                )}
                <span className={`genui-tag ${cal.cls}`}>{cal.text}</span>
                <span className={`genui-tag ${wal.cls}`}>{wal.text}</span>
                {evt.calendarFit.rainProbability != null &&
                  evt.calendarFit.rainProbability >= 40 && (
                    <span className="genui-tag genui-tag-warn">
                      Mưa {evt.calendarFit.rainProbability}%
                    </span>
                  )}
                {evt.matchedPreferences?.map((pref) => (
                  <span key={pref} className="genui-tag">
                    Hợp gu · {pref}
                  </span>
                ))}
              </div>

              {evt.registrable && (
                <a
                  className="genui-ws-inline-link"
                  href={`/workshop?event=${encodeURIComponent(evt.slug)}`}
                >
                  <span>Xem & đăng ký</span>
                  <Icon name="arrow" />
                </a>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
