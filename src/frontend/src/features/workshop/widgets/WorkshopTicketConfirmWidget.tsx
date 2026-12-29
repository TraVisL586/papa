import type { WorkshopTicketConfirmWidget as WidgetType } from '../../../../../shared/generative-ui'
import { Icon } from '../../../shared/ui/Icon'
import { formatWorkshopSlot, formatWorkshopVnd } from './format'

const calendarFitMeta: Record<string, { label: string; cls: string }> = {
  free: { label: 'Lịch rảnh', cls: 'genui-tag-ok' },
  tight: { label: 'Sát giờ di chuyển', cls: 'genui-tag-warn' },
  conflict: { label: 'Có trùng lịch', cls: 'genui-tag-bad' },
  unknown: { label: 'Chưa đối chiếu lịch', cls: '' },
}

export function WorkshopTicketConfirmWidget({ widget }: { widget: WidgetType }) {
  const {
    eventSlug,
    eventName,
    eventLocation,
    startsAt,
    endsAt,
    selectedItem,
    availableItems,
    attendeePrefill,
    stripeRequired,
    calendarWriteEligible,
    announcement,
    calendarFit,
  } = widget.data

  const isScarce =
    selectedItem.available &&
    selectedItem.availableNumber !== null &&
    selectedItem.availableNumber <= 2
  const calMeta = calendarFit
    ? (calendarFitMeta[calendarFit.status] ?? calendarFitMeta.unknown)
    : null

  return (
    <div className="genui-ws-stack">
      <div className="genui-ws-ticket-hero">
        <div className="genui-ws-ticket-hero-main">
          <div className="genui-ws-section-label">
            <Icon name="ticket" />
            <span>Phiếu xác nhận đăng ký</span>
          </div>
          <h4 className="genui-ws-event-title">{eventName}</h4>
          <div>
            <span className="genui-ws-code">{eventSlug}</span>
          </div>
        </div>
        <div className="genui-ws-ticket-hero-aside">
          <span className="genui-ws-price">{formatWorkshopVnd(selectedItem.amountVnd)}</span>
          <small className="genui-muted">{selectedItem.itemName}</small>
        </div>
      </div>

      <div className="genui-ws-meta-rows">
        <div className="genui-ws-meta-row">
          <Icon name="calendar" />
          <span>{formatWorkshopSlot(startsAt, endsAt, 'Chưa rõ thời gian')}</span>
        </div>
        {eventLocation && (
          <div className="genui-ws-meta-row">
            <Icon name="pin" />
            <span>{eventLocation}</span>
          </div>
        )}
        {attendeePrefill.name && (
          <div className="genui-ws-meta-row">
            <Icon name="person" />
            <span>Điền sẵn người tham dự: {attendeePrefill.name}</span>
          </div>
        )}
      </div>

      {announcement && (
        <div className="genui-ws-notice">
          <Icon name="info" />
          <span>{announcement}</span>
        </div>
      )}

      {calendarFit?.reason && calendarFit.status !== 'free' && (
        <div
          className={`genui-ws-conflict-box ${calendarFit.status === 'tight' ? 'is-tight' : ''}`}
        >
          <strong className="genui-ws-section-label">
            <Icon name="alert" />
            <span>Lưu ý lịch cá nhân</span>
          </strong>
          <p className="genui-ws-fit-line">{calendarFit.reason}</p>
        </div>
      )}

      {availableItems && availableItems.length > 1 && (
        <div className="genui-ws-stack">
          <p className="genui-ws-section-label">
            <Icon name="tag" />
            <span>Các hạng vé ({availableItems.length})</span>
          </p>
          <ul className="genui-ws-tiers">
            {availableItems.map((tier) => {
              const active = tier.itemId === selectedItem.itemId
              return (
                <li key={tier.itemId} className={`genui-ws-tier ${active ? 'is-selected' : ''}`}>
                  <div className="genui-ws-tier-meta">
                    <strong>{tier.itemName}</strong>
                    {active && <span className="genui-tag genui-tag-ok">Đang chọn</span>}
                    {!tier.available && <span className="genui-tag genui-tag-bad">Hết chỗ</span>}
                  </div>
                  <div className="genui-ws-tier-meta">
                    {tier.available && tier.availableNumber !== null && (
                      <small className="genui-muted">Còn {tier.availableNumber}</small>
                    )}
                    <span className="genui-ws-price">{formatWorkshopVnd(tier.amountVnd)}</span>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <div className="genui-ws-tags">
        <span
          className={`genui-tag ${!selectedItem.available ? 'genui-tag-bad' : isScarce ? 'genui-tag-warn' : 'genui-tag-ok'}`}
        >
          {selectedItem.available
            ? selectedItem.availableNumber !== null
              ? `Còn ${selectedItem.availableNumber} chỗ`
              : 'Đang mở đăng ký'
            : 'Hết chỗ'}
        </span>
        <span className="genui-tag">
          {stripeRequired ? 'Thanh toán trực tuyến qua Stripe' : 'Miễn phí · Xác nhận ngay'}
        </span>
        {calMeta && <span className={`genui-tag ${calMeta.cls}`}>{calMeta.label}</span>}
        <span className={`genui-tag ${calendarWriteEligible ? 'genui-tag-ok' : ''}`}>
          {calendarWriteEligible ? 'Sẵn sàng ghi Google Calendar' : 'Chưa bật quyền ghi lịch'}
        </span>
      </div>
    </div>
  )
}
