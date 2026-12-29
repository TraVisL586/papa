import type { WorkshopRegistrationResultWidget as WidgetType } from '../../../../../shared/generative-ui'
import { Icon } from '../../../shared/ui/Icon'
import { formatWorkshopDateTime, formatWorkshopSlot, formatWorkshopVnd } from './format'

const statusMap: Record<string, { label: string; cls: string }> = {
  confirmed: { label: 'Đã xác nhận', cls: 'genui-tag-ok' },
  paid: { label: 'Đã thanh toán', cls: 'genui-tag-ok' },
  registered: { label: 'Đã đăng ký', cls: 'genui-tag-ok' },
  pending_payment: { label: 'Chờ thanh toán', cls: 'genui-tag-warn' },
  pending: { label: 'Chờ thanh toán', cls: 'genui-tag-warn' },
  reserved: { label: 'Đã giữ chỗ', cls: 'genui-tag-warn' },
  cancelled: { label: 'Đã hủy', cls: 'genui-tag-bad' },
  canceled: { label: 'Đã hủy', cls: 'genui-tag-bad' },
  expired: { label: 'Hết hạn', cls: 'genui-tag-bad' },
}

const pretixStatusLabel: Record<string, string> = {
  p: 'Đã xác nhận thanh toán',
  n: 'Đang giữ chỗ · Chờ thanh toán',
  e: 'Đã hết hạn',
  c: 'Đã hủy',
}

export function WorkshopRegistrationResultWidget({ widget }: { widget: WidgetType }) {
  const {
    eventSlug,
    eventName,
    eventLocation,
    startsAt,
    endsAt,
    itemName,
    amountVnd,
    pretixOrderCode,
    pretixStatus,
    status,
    attendeeName,
    attendeeEmail,
    calendarSynced,
    createdAt,
  } = widget.data

  const st = statusMap[status] ?? { label: status, cls: '' }
  const pretixText = pretixStatus ? (pretixStatusLabel[pretixStatus] ?? st.label) : null

  return (
    <div className="genui-ws-stack">
      <div className="genui-ws-ticket-hero">
        <div className="genui-ws-ticket-hero-main">
          <div className="genui-ws-tags">
            <span className={`genui-tag ${st.cls}`}>{st.label}</span>
            {pretixOrderCode && <span className="genui-ws-code">{pretixOrderCode}</span>}
          </div>
          <h4 className="genui-ws-event-title">{eventName}</h4>
          <small className="genui-muted">Mã sự kiện: {eventSlug}</small>
        </div>
        <div className="genui-ws-ticket-hero-aside">
          <span className="genui-ws-price">{formatWorkshopVnd(amountVnd)}</span>
          {itemName && <small className="genui-muted">{itemName}</small>}
        </div>
      </div>

      <div className="genui-ws-meta-rows">
        {startsAt && (
          <div className="genui-ws-meta-row">
            <Icon name="calendar" />
            <span>{formatWorkshopSlot(startsAt, endsAt)}</span>
          </div>
        )}
        {eventLocation && (
          <div className="genui-ws-meta-row">
            <Icon name="pin" />
            <span>{eventLocation}</span>
          </div>
        )}
      </div>

      <dl className="genui-ws-receipt-grid">
        {itemName && (
          <div>
            <dt>Hạng vé</dt>
            <dd>{itemName}</dd>
          </div>
        )}
        {attendeeName && (
          <div>
            <dt>Người tham dự</dt>
            <dd>{attendeeName}</dd>
          </div>
        )}
        {attendeeEmail && (
          <div>
            <dt>Email nhận vé</dt>
            <dd>{attendeeEmail}</dd>
          </div>
        )}
        {pretixText && (
          <div>
            <dt>Trạng thái đơn</dt>
            <dd>{pretixText}</dd>
          </div>
        )}
        <div>
          <dt>Thời điểm đăng ký</dt>
          <dd>{formatWorkshopDateTime(createdAt)}</dd>
        </div>
      </dl>

      <div className="genui-ws-tags">
        <span className={`genui-tag ${calendarSynced ? 'genui-tag-ok' : ''}`}>
          {calendarSynced ? 'Đã ghi Google Calendar' : 'Chưa ghi vào lịch'}
        </span>
      </div>
    </div>
  )
}
