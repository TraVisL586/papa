import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { connectGoogleCalendar, post } from '../../shared/http'
import { usePageRestore } from '../../shared/usePageRestore'
import { Icon } from '../../shared/ui/Icon'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import { formatWorkshopDateTime, formatWorkshopSlot, formatWorkshopVnd } from './widgets/format'
import './workshop.css'

const attendeeDisclosure = 'Tên và email bạn nhập sẽ được gửi tới Pretix để tạo đơn đăng ký.'

type WorkshopItem = {
  id: number
  name: string
  amountVnd: number
  available: boolean
  availableNumber: number | null
  availabilityReason: string | null
}

type WorkshopEvent = {
  slug: string
  name: string
  location: string | null
  startsAt: string | null
  endsAt: string | null
  announcement?: string | null
  currency: 'VND'
  testmode: true
  source: 'sandbox'
  defaultPriceVnd: number | null
  available: boolean
  availableNumber: number | null
  registrable: boolean
  items: WorkshopItem[]
}

type WalletSummary = {
  balanceVnd: number | null
  balanceRecordedAt: string | null
  bills7dVnd?: number
  availableVnd?: number | null
  unknownBills?: boolean
  currency: string
  source: 'simulated'
} | null

type EventsResponse = {
  available: boolean
  source: 'sandbox'
  cachedAt: string
  fromCache: boolean
  events: WorkshopEvent[]
  wallet: WalletSummary
}

type ConflictAlert = {
  id: string
  registrationId: string
  appointmentId: string
  appointmentVersion: number
  appointmentTitle: string
  appointmentStartAt: string | null
  appointmentEndAt: string | null
  conflictKind: 'overlap' | 'tight_transfer'
  reason: string
  resolvedAt: string | null
  createdAt: string
}

type WorkshopRegistration = {
  id: string
  path: string
  eventSlug: string
  eventName: string
  eventLocation: string | null
  startsAt: string | null
  endsAt: string | null
  itemId: number | null
  itemName: string | null
  amountVnd: number
  currency: 'VND'
  pretixOrderCode: string | null
  pretixStatus: string | null
  status: 'pending' | 'confirmed' | 'expired' | 'cancelled'
  paymentId?: string | null
  paidAt?: string | null
  cancelledAt?: string | null
  calendarSyncedAt?: string | null
  reconcileState?: 'synced' | 'needs_reconcile'
  reconcileNote?: string | null
  lastReconciledAt?: string | null
  foundOnPretix?: boolean
  attendeeName: string | null
  attendeeEmail: string | null
  createdAt: string
  updatedAt: string
  source: 'sandbox'
  wallet?: WalletSummary
  eventAnnouncement?: string | null
  conflicts?: ConflictAlert[]
  alternativeEvents?: WorkshopEvent[]
  lateMessageDraft?: string | null
}

type WorkshopWatch = {
  id: string
  path: string
  eventSlug: string
  eventName: string
  eventLocation: string | null
  startsAt: string | null
  endsAt: string | null
  amountVnd: number | null
  state: 'suggested' | 'interested' | 'dismissed' | 'registered'
  lastReason: string | null
  uj1NotifiedAt: string | null
  uj2NotifiedAt: string | null
  lastAvailableNumber: number | null
  event?: WorkshopEvent | null
  calendarCheck?: {
    status: string
    reason?: string | null
    rainProbability?: number | null
  }
  wallet?: WalletSummary
}

type EventFilter = 'all' | 'open' | 'affordable' | 'free'

const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })

function formatAmount(amountVnd: number | null) {
  return formatWorkshopVnd(amountVnd, 'Chưa có vé mở')
}

function formatQuota(available: boolean, availableNumber: number | null, reason?: string | null) {
  if (!available) {
    if (reason === 'no_quota') return 'Chưa gắn hạn mức chỗ'
    return 'Hết chỗ'
  }
  if (availableNumber === null) return 'Còn chỗ (không giới hạn)'
  if (availableNumber <= 2) return `Chỉ còn ${availableNumber} chỗ`
  return `Còn ${availableNumber} chỗ`
}

function registrationStatusMeta(
  status: WorkshopRegistration['status'],
  reconcileState?: WorkshopRegistration['reconcileState'],
  pretixOrderCode?: string | null,
): { label: string; pillCls: string } {
  if (reconcileState === 'needs_reconcile' && !pretixOrderCode) {
    return { label: 'Đang chờ đối chiếu với Pretix', pillCls: 'is-warn' }
  }
  switch (status) {
    case 'confirmed':
      return { label: 'Đã xác nhận đăng ký', pillCls: 'is-ok' }
    case 'cancelled':
      return { label: 'Đã hủy', pillCls: 'is-bad' }
    case 'expired':
      return { label: 'Đã hết hạn', pillCls: 'is-bad' }
    default:
      return { label: 'Đã giữ chỗ · Chờ thanh toán', pillCls: 'is-warn' }
  }
}

function budgetComparison(
  amountVnd: number,
  wallet: WalletSummary,
): { text: string; tone: 'ok' | 'bad' | 'neutral' } | null {
  if (!wallet || wallet.balanceVnd === null) return null
  if (amountVnd === 0) return { text: 'Sự kiện miễn phí, không ảnh hưởng ví.', tone: 'ok' }
  const available =
    wallet.availableVnd !== undefined && wallet.availableVnd !== null
      ? wallet.availableVnd
      : wallet.balanceVnd
  const billsText = wallet.bills7dVnd
    ? ` (sau trừ ${vnd.format(wallet.bills7dVnd)} hóa đơn 7 ngày)`
    : ''
  if (amountVnd <= available) {
    return { text: `Phù hợp ví khả dụng ${vnd.format(available)}${billsText}.`, tone: 'ok' }
  }
  return {
    text: `Vượt ví khả dụng ${vnd.format(available)}${billsText} thêm ${vnd.format(amountVnd - available)}.`,
    tone: 'bad',
  }
}

function createIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `ws-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

export function workshopIdFromPath(pathname: string): string | null {
  const match = /^\/workshop\/([^/]+)\/?$/.exec(pathname)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function WorkshopListPage() {
  const nameInputId = useId()
  const emailInputId = useId()
  const attendeeNoteId = useId()
  const searchInputId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const submitLock = useRef(false)
  const idempotencyRef = useRef<{ target: string; key: string } | null>(null)

  const requestedSlug = new URLSearchParams(window.location.search).get('event') ?? ''
  const autoOpenedRequestedRef = useRef(false)

  const [eventsData, setEventsData] = useState<EventsResponse | null>(null)
  const [eventsError, setEventsError] = useState<{ message: string; unconfigured: boolean } | null>(
    null,
  )
  const [loadingEvents, setLoadingEvents] = useState(true)

  const [registrations, setRegistrations] = useState<WorkshopRegistration[]>([])
  const [registrationsNote, setRegistrationsNote] = useState('')
  const [watches, setWatches] = useState<WorkshopWatch[]>([])

  const [watchBusySlug, setWatchBusySlug] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [eventFilter, setEventFilter] = useState<EventFilter>('all')

  const [selectedSlug, setSelectedSlug] = useState('')
  const [registerModalOpen, setRegisterModalOpen] = useState(false)
  const [selectedItemId, setSelectedItemId] = useState<number | undefined>(undefined)
  const [attendeeName, setAttendeeName] = useState('')
  const [attendeeEmail, setAttendeeEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [reconcilePath, setReconcilePath] = useState('')
  usePageRestore(() => {
    submitLock.current = false
    setSubmitting(false)
  })

  const loadData = useCallback(
    async (forceRefresh = false, signal?: AbortSignal) => {
      setLoadingEvents(true)
      setEventsError(null)
      try {
        const [eventsRes, regRes, watchRes] = await Promise.all([
          fetch(forceRefresh ? '/api/workshop/events?refresh=1' : '/api/workshop/events', {
            signal,
          }),
          fetch('/api/workshop/registrations', { signal }).catch(() => null),
          fetch('/api/workshop/watches', { signal }).catch(() => null),
        ])

        if (!signal?.aborted && regRes) {
          if (regRes.ok) {
            const regPayload = await regRes.json().catch(() => ({ items: [] }))
            setRegistrations(Array.isArray(regPayload.items) ? regPayload.items : [])
            setRegistrationsNote('')
          } else {
            const regErr = await regRes.json().catch(() => ({}))
            setRegistrationsNote(regErr.error || 'Chưa đọc được lịch sử đăng ký của phiên này.')
          }
        }

        if (!signal?.aborted && watchRes?.ok) {
          const watchPayload = await watchRes.json().catch(() => ({ items: [] }))
          setWatches(Array.isArray(watchPayload.items) ? watchPayload.items : [])
        }

        if (!eventsRes.ok) {
          const errPayload = await eventsRes.json().catch(() => ({}))
          const unconfigured =
            eventsRes.status === 503 && errPayload.code === 'PRETIX_NOT_CONFIGURED'
          setEventsData(null)
          setEventsError({
            message: errPayload.error || 'Chưa tải được danh sách sự kiện.',
            unconfigured,
          })
          return
        }

        const payload = (await eventsRes.json()) as EventsResponse
        if (signal?.aborted) return
        setEventsData(payload)

        setSelectedSlug((currentSlug) => {
          if (requestedSlug && payload.events.some((event) => event.slug === requestedSlug)) {
            return requestedSlug
          }
          const stillExists = payload.events.find((event) => event.slug === currentSlug)
          if (stillExists) return currentSlug
          return ''
        })

        if (requestedSlug && !autoOpenedRequestedRef.current) {
          const target = payload.events.find((event) => event.slug === requestedSlug)
          if (target?.registrable) {
            autoOpenedRequestedRef.current = true
            setRegisterModalOpen(true)
          }
        }
      } catch {
        if (!signal?.aborted) {
          setEventsError({
            message: 'Không kết nối được máy chủ để tra danh sách sự kiện. Bạn thử tải lại nhé.',
            unconfigured: false,
          })
        }
      } finally {
        if (!signal?.aborted) setLoadingEvents(false)
      }
    },
    [requestedSlug],
  )

  useEffect(() => {
    const controller = new AbortController()
    void loadData(false, controller.signal)
    const onWorkshopRefresh = () => {
      void loadData(true, controller.signal)
    }
    window.addEventListener('papa:workshop-refresh', onWorkshopRefresh)
    return () => {
      window.removeEventListener('papa:workshop-refresh', onWorkshopRefresh)
      controller.abort()
    }
  }, [loadData])

  const selectedEvent = eventsData?.events.find((event) => event.slug === selectedSlug) ?? null

  useEffect(() => {
    if (!selectedEvent) {
      setSelectedItemId(undefined)
      return
    }
    const matching = selectedEvent.items.find(
      (item) => item.id === selectedItemId && item.available,
    )
    if (matching) return
    const firstAvailable =
      selectedEvent.items.find((item) => item.available) ?? selectedEvent.items[0]
    setSelectedItemId(firstAvailable?.id)
  }, [selectedEvent, selectedItemId])

  const selectedItem =
    selectedEvent?.items.find((item) => item.id === selectedItemId) ??
    selectedEvent?.items[0] ??
    null

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (registerModalOpen && selectedEvent) {
      if (!dialog.open) dialog.showModal()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [registerModalOpen, selectedEvent])

  function chooseEvent(slug: string) {
    setSelectedSlug(slug)
    setSubmitError('')
    setReconcilePath('')
    const chosen = eventsData?.events.find((event) => event.slug === slug)
    const firstItem = chosen?.items.find((item) => item.available) ?? chosen?.items[0]
    setSelectedItemId(firstItem?.id)
    setRegisterModalOpen(true)
  }

  function closeRegisterModal() {
    if (submitting) return
    setRegisterModalOpen(false)
  }

  async function toggleWatch(eventSlug: string, state: 'interested' | 'dismissed') {
    setWatchBusySlug(eventSlug)
    setSubmitError('')
    try {
      const res = await fetch('/api/workshop/watches', post({ eventSlug, state }))
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.error || 'Chưa cập nhật được trạng thái theo dõi sự kiện.')
      }
      await loadData(false)
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Chưa cập nhật được trạng thái theo dõi sự kiện.',
      )
    } finally {
      setWatchBusySlug('')
    }
  }

  async function submitRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedEvent || !selectedItem || !selectedItem.available || submitLock.current) return

    const trimmedName = attendeeName.trim()
    const trimmedEmail = attendeeEmail.trim()
    if (!trimmedName || !trimmedEmail) {
      setSubmitError('Bạn nhập đầy đủ họ tên và email nhận vé trước khi đăng ký nhé.')
      return
    }

    const target = `${selectedEvent.slug}:${selectedItem.id}`
    if (!idempotencyRef.current || idempotencyRef.current.target !== target) {
      idempotencyRef.current = { target, key: createIdempotencyKey() }
    }

    submitLock.current = true
    setSubmitting(true)
    setSubmitError('')
    setReconcilePath('')

    try {
      const response = await fetch(
        '/api/workshop/registrations',
        post({
          eventSlug: selectedEvent.slug,
          itemId: selectedItem.id,
          attendeeName: trimmedName,
          attendeeEmail: trimmedEmail,
          idempotencyKey: idempotencyRef.current.key,
        }),
      )
      const data = await response.json().catch(() => ({}))
      if (!response.ok || typeof data.path !== 'string') {
        if (response.status === 409 && data.code === 'IDEMPOTENCY_CONFLICT') {
          idempotencyRef.current = null
        }
        if (typeof data.path === 'string' && data.path) {
          setReconcilePath(data.path)
        }
        throw new Error(
          data.error || 'Mình chưa tạo được đơn đăng ký trên Pretix. Bạn có thể thử lại.',
        )
      }
      window.dispatchEvent(new CustomEvent('papa:navigate', { detail: data.path }))
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : 'Mình chưa tạo được đơn đăng ký trên Pretix.',
      )
    } finally {
      submitLock.current = false
      setSubmitting(false)
    }
  }

  const wallet = eventsData?.wallet ?? null
  const availableWallet = wallet
    ? wallet.availableVnd !== undefined && wallet.availableVnd !== null
      ? wallet.availableVnd
      : wallet.balanceVnd
    : null
  const budgetNote = selectedItem ? budgetComparison(selectedItem.amountVnd, wallet) : null
  const watchBySlug = useMemo(() => new Map(watches.map((w) => [w.eventSlug, w])), [watches])

  const filteredEvents = useMemo(() => {
    const all = eventsData?.events ?? []
    const q = searchQuery.trim().toLowerCase()
    return all.filter((item) => {
      if (eventFilter === 'open' && !item.registrable) return false
      if (eventFilter === 'free' && item.defaultPriceVnd !== 0) return false
      if (eventFilter === 'affordable') {
        if (item.defaultPriceVnd === null) return false
        if (
          item.defaultPriceVnd > 0 &&
          (availableWallet === null || item.defaultPriceVnd > availableWallet)
        )
          return false
      }
      if (q) {
        const hay =
          `${item.name} ${item.slug} ${item.location ?? ''} ${item.announcement ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [eventsData?.events, searchQuery, eventFilter, availableWallet])

  return (
    <main className="narrow workshop-page">
      <a className="case-back" href="/">
        ← Về Trợ lý
      </a>
      <div className="workshop-header">
        <div>
          <h1>Sự kiện</h1>
          <p>
            <SourceLabel source="sandbox" detail="Pretix" />
          </p>
        </div>
        <div className="workshop-header-actions">
          <a className="secondary-link" href="/ca-nhan#tuy-chon">
            Sở thích sự kiện
          </a>
          <button
            type="button"
            className="secondary"
            disabled={loadingEvents || submitting}
            onClick={() => void loadData(true)}
          >
            {loadingEvents ? 'Đang tải…' : 'Làm mới danh sách'}
          </button>
        </div>
      </div>

      <section className="panel" aria-labelledby="workshop-events-title">
        <div className="workshop-section-head">
          <h2 id="workshop-events-title">Sự kiện đang mở</h2>
          {eventsData && (
            <small>
              {filteredEvents.length}/{eventsData.events.length} sự kiện · Cập nhật{' '}
              {formatWorkshopDateTime(eventsData.cachedAt)}
            </small>
          )}
        </div>
        <p className="workshop-note">
          Danh sách các workshop và sự kiện đang mở đăng ký bằng tiền tệ <strong>VND</strong>, tự
          động đối chiếu với lịch cá nhân và ví của bạn.
        </p>

        {wallet && (
          <div className="workshop-wallet-summary">
            <div className="workshop-wallet-summary-head">
              <SourceLabel source="simulated" detail="Ví theo phiên" />
              <a className="secondary-link" href="/tai-chinh">
                Mở ví & hóa đơn →
              </a>
            </div>
            <dl className="workshop-wallet-grid">
              <div>
                <dt>Số dư ví hiện tại</dt>
                <dd>
                  {wallet.balanceVnd === null ? 'Chưa đặt số dư' : vnd.format(wallet.balanceVnd)}
                </dd>
              </div>
              {wallet.bills7dVnd !== undefined && (
                <div>
                  <dt>Hóa đơn 7 ngày tới</dt>
                  <dd>{vnd.format(wallet.bills7dVnd)}</dd>
                </div>
              )}
              <div>
                <dt>Khả dụng dự kiến</dt>
                <dd className="is-highlight">
                  {availableWallet === null ? 'Chưa xác định' : vnd.format(availableWallet)}
                </dd>
              </div>
            </dl>
          </div>
        )}

        {loadingEvents && !eventsData && (
          <p className="workshop-note" role="status">
            Đang tải danh sách sự kiện từ Pretix…
          </p>
        )}

        {eventsError && (
          <div role="alert" className="workshop-note">
            <p>{eventsError.message}</p>
            {eventsError.unconfigured ? (
              <small>
                Hệ thống sự kiện trên máy chủ chưa hoàn tất cấu hình kết nối. Vui lòng thử lại sau.
              </small>
            ) : (
              <button type="button" className="secondary" onClick={() => void loadData(true)}>
                Thử lại
              </button>
            )}
          </div>
        )}

        {eventsData && !eventsData.events.length && (
          <p className="empty workshop-note">
            Hiện chưa có sự kiện nào đang mở (tiền tệ VND) trong danh mục.
          </p>
        )}

        {eventsData && eventsData.events.length > 0 && (
          <>
            <div className="workshop-toolbar">
              <div className="workshop-search-box">
                <Icon name="search" />
                <label htmlFor={searchInputId} className="sr-only">
                  Tìm sự kiện theo tên hoặc địa điểm
                </label>
                <input
                  id={searchInputId}
                  type="search"
                  placeholder="Tìm tên sự kiện, địa điểm…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <div className="workshop-filter-pills" role="group" aria-label="Lọc sự kiện">
                {(
                  [
                    ['all', 'Tất cả'],
                    ['open', 'Còn chỗ'],
                    ['affordable', 'Vừa ví'],
                    ['free', 'Miễn phí'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="workshop-filter-pill"
                    aria-pressed={eventFilter === key}
                    onClick={() => setEventFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredEvents.length === 0 ? (
              <p className="empty workshop-note">Không có sự kiện nào khớp bộ lọc hiện tại.</p>
            ) : (
              <ul className="workshop-list">
                {filteredEvents.map((item) => {
                  const isSelected = item.slug === selectedSlug
                  const note =
                    item.defaultPriceVnd !== null
                      ? budgetComparison(item.defaultPriceVnd, wallet)
                      : null
                  const watch = watchBySlug.get(item.slug)
                  const isInterested = watch?.state === 'interested'
                  const isSuggested = watch?.state === 'suggested'
                  const isScarce =
                    item.registrable && item.availableNumber !== null && item.availableNumber <= 2
                  const quotaText = formatQuota(
                    item.available,
                    item.availableNumber,
                    item.items[0]?.availabilityReason,
                  )
                  const quotaPillCls = !item.registrable ? 'is-bad' : isScarce ? 'is-warn' : 'is-ok'

                  return (
                    <li key={item.slug} className="workshop-card" data-selected={isSelected}>
                      <div className="workshop-card-top">
                        <div className="workshop-card-title-group">
                          <h3>{item.name}</h3>
                          <div className="workshop-card-badges">
                            <span className={`workshop-pill ${quotaPillCls}`}>{quotaText}</span>
                            <span className="workshop-code">{item.slug}</span>
                            {isInterested && (
                              <span className="workshop-pill is-rose">Đang theo dõi</span>
                            )}
                            {isSuggested && (
                              <span className="workshop-pill is-rose">Gợi ý phù hợp</span>
                            )}
                          </div>
                        </div>
                        <span className="workshop-price">{formatAmount(item.defaultPriceVnd)}</span>
                      </div>

                      <div className="workshop-meta-rows">
                        <div className="workshop-meta-row">
                          <Icon name="calendar" />
                          <span>
                            {formatWorkshopSlot(
                              item.startsAt,
                              item.endsAt,
                              'Chưa ấn định thời gian',
                            )}
                          </span>
                        </div>
                        {item.location && (
                          <div className="workshop-meta-row">
                            <Icon name="pin" />
                            <span>{item.location}</span>
                          </div>
                        )}
                      </div>

                      {item.announcement && (
                        <div className="workshop-announcement">
                          <Icon name="info" />
                          <span>{item.announcement}</span>
                        </div>
                      )}

                      {item.items.length > 1 && (
                        <div className="workshop-tiers-preview" aria-label="Các hạng vé">
                          {item.items.map((tier) => (
                            <span
                              key={tier.id}
                              className={`workshop-tier-chip ${tier.available ? '' : 'is-sold-out'}`}
                            >
                              <span>{tier.name}</span>
                              <strong>{formatAmount(tier.amountVnd)}</strong>
                            </span>
                          ))}
                        </div>
                      )}

                      {note && (
                        <div className="workshop-meta-row">
                          <Icon name="wallet" />
                          <small
                            className={
                              note.tone === 'bad' ? 'workshop-form-error' : 'workshop-note'
                            }
                          >
                            {note.text}
                          </small>
                        </div>
                      )}

                      <div className="actions">
                        <button
                          type="button"
                          className={isSelected && registerModalOpen ? '' : 'secondary'}
                          disabled={!item.registrable || submitting}
                          onClick={() => chooseEvent(item.slug)}
                        >
                          {item.registrable ? 'Đăng ký sự kiện' : 'Hiện đã hết chỗ'}
                        </button>
                        {item.registrable && watch?.state !== 'registered' && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={watchBusySlug === item.slug}
                            onClick={() =>
                              void toggleWatch(item.slug, isInterested ? 'dismissed' : 'interested')
                            }
                          >
                            {isInterested
                              ? 'Đang theo dõi (bấm để bỏ qua)'
                              : 'Quan tâm (nhắc khi ≤ 2 chỗ)'}
                          </button>
                        )}
                        {watch && (isInterested || isSuggested) && (
                          <a className="secondary-link" href={watch.path}>
                            Mở hồ sơ theo dõi →
                          </a>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </section>

      <dialog
        ref={dialogRef}
        className="workshop-register-dialog"
        aria-labelledby="workshop-register-title"
        onCancel={(event) => {
          if (submitting) {
            event.preventDefault()
            return
          }
          setRegisterModalOpen(false)
        }}
        onClose={() => setRegisterModalOpen(false)}
        onClick={(event) => {
          if (event.target === dialogRef.current) closeRegisterModal()
        }}
      >
        {selectedEvent && (
          <div className="workshop-dialog-inner">
            <header className="workshop-dialog-head">
              <div>
                <h2 id="workshop-register-title">Đăng ký thử · {selectedEvent.name}</h2>
                <p className="workshop-note">
                  Mình sẽ tạo đơn giữ chỗ trên Pretix và lưu hồ sơ riêng cho phiên trình duyệt này.
                </p>
              </div>
              <button
                type="button"
                className="secondary workshop-dialog-close"
                aria-label="Đóng hộp thoại đăng ký"
                disabled={submitting}
                onClick={closeRegisterModal}
              >
                ✕
              </button>
            </header>

            <div className="workshop-selected-banner">
              <div className="workshop-meta-rows">
                <div className="workshop-meta-row">
                  <Icon name="calendar" />
                  <span>
                    {formatWorkshopSlot(
                      selectedEvent.startsAt,
                      selectedEvent.endsAt,
                      'Chưa ấn định thời gian',
                    )}
                  </span>
                </div>
                {selectedEvent.location && (
                  <div className="workshop-meta-row">
                    <Icon name="pin" />
                    <span>{selectedEvent.location}</span>
                  </div>
                )}
              </div>
            </div>

            <form className="workshop-form" onSubmit={submitRegistration} aria-busy={submitting}>
              {selectedEvent.items.length > 1 && (
                <div className="workshop-tier-picker">
                  <span className="workshop-tier-picker-label">Chọn hạng vé</span>
                  <div className="workshop-tier-options" role="radiogroup" aria-label="Hạng vé">
                    {selectedEvent.items.map((ticket) => {
                      const active = ticket.id === selectedItem?.id
                      return (
                        <button
                          key={ticket.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className="workshop-tier-option"
                          disabled={!ticket.available || submitting}
                          onClick={() => setSelectedItemId(ticket.id)}
                        >
                          <div className="workshop-tier-option-info">
                            <strong>{ticket.name}</strong>
                            <small>
                              {formatQuota(
                                ticket.available,
                                ticket.availableNumber,
                                ticket.availabilityReason,
                              )}
                            </small>
                          </div>
                          <span className="workshop-price">{formatAmount(ticket.amountVnd)}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {selectedItem && (
                <div className="total">
                  <span>{selectedItem.name}</span>
                  <strong>{formatAmount(selectedItem.amountVnd)}</strong>
                </div>
              )}

              {budgetNote && (
                <p className={budgetNote.tone === 'bad' ? 'workshop-form-error' : 'workshop-note'}>
                  {budgetNote.text}
                </p>
              )}

              <label htmlFor={nameInputId}>
                Họ và tên tham dự
                <input
                  id={nameInputId}
                  type="text"
                  required
                  maxLength={120}
                  placeholder="Nguyễn Minh Anh"
                  value={attendeeName}
                  readOnly={submitting}
                  onChange={(event) => setAttendeeName(event.target.value)}
                />
              </label>

              <label htmlFor={emailInputId}>
                Email nhận vé
                <input
                  id={emailInputId}
                  type="email"
                  required
                  maxLength={160}
                  placeholder="ban@example.org"
                  value={attendeeEmail}
                  readOnly={submitting}
                  onChange={(event) => setAttendeeEmail(event.target.value)}
                />
              </label>

              {submitError && (
                <div className="workshop-form-error" role="alert">
                  <p>{submitError}</p>
                  {reconcilePath && (
                    <a className="secondary-link" href={reconcilePath}>
                      Mở hồ sơ để đối chiếu đơn →
                    </a>
                  )}
                </div>
              )}

              <p className="workshop-note" id={attendeeNoteId}>
                {attendeeDisclosure}
              </p>
              <div className="actions workshop-dialog-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={submitting}
                  onClick={closeRegisterModal}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting || !selectedItem?.available}
                  aria-describedby={attendeeNoteId}
                >
                  {submitting ? 'Đang gửi đăng ký…' : 'Xác nhận đăng ký'}
                </button>
              </div>
            </form>
          </div>
        )}
      </dialog>

      <section className="panel" aria-labelledby="workshop-history-title">
        <div className="workshop-section-head">
          <h2 id="workshop-history-title">Đơn đã đăng ký trong phiên này</h2>
          {registrations.length > 0 && <small>{registrations.length} hồ sơ</small>}
        </div>
        {registrationsNote && (
          <p role="status" className="workshop-note">
            {registrationsNote}
          </p>
        )}
        {!registrationsNote && !registrations.length && (
          <p className="empty workshop-note">Bạn chưa có đăng ký sự kiện nào trong phiên này.</p>
        )}
        {registrations.length > 0 && (
          <ul className="workshop-registrations">
            {registrations.map((item) => {
              const st = registrationStatusMeta(
                item.status,
                item.reconcileState,
                item.pretixOrderCode,
              )
              return (
                <li key={item.id}>
                  <div className="workshop-registrations-info">
                    <div className="workshop-card-badges">
                      <span className={`workshop-pill ${st.pillCls}`}>{st.label}</span>
                      <span className="workshop-code">
                        {item.pretixOrderCode ?? 'Chờ đối chiếu'}
                      </span>
                      {item.calendarSyncedAt && (
                        <span className="workshop-pill is-ok">Đã ghi lịch</span>
                      )}
                    </div>
                    <strong>{item.eventName}</strong>
                    <small>
                      {item.startsAt
                        ? formatWorkshopSlot(item.startsAt, item.endsAt)
                        : 'Chưa rõ lịch'}
                      {item.eventLocation ? ` · ${item.eventLocation}` : ''}
                      {item.itemName ? ` · ${item.itemName}` : ''}
                    </small>
                  </div>
                  <div className="workshop-registrations-aside">
                    <span className="workshop-price">{formatAmount(item.amountVnd)}</span>
                    <a className="secondary-link" href={item.path}>
                      Mở hồ sơ →
                    </a>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </main>
  )
}

export function WorkshopRegistrationPage({ id }: { id: string }) {
  const nameInputId = useId()
  const emailInputId = useId()
  const attendeeNoteId = useId()
  const checkoutNoteId = useId()
  const calendarNoteId = useId()
  const [registration, setRegistration] = useState<WorkshopRegistration | null>(null)
  const [watch, setWatch] = useState<WorkshopWatch | null>(null)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [actionNote, setActionNote] = useState('')
  usePageRestore(() => {
    setActionBusy(false)
  })
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [needsWritePermission, setNeedsWritePermission] = useState(false)
  const [attendeeName, setAttendeeName] = useState('')
  const [attendeeEmail, setAttendeeEmail] = useState('')
  const [copiedDraft, setCopiedDraft] = useState(false)

  const loadDetail = useCallback(
    async (signal?: AbortSignal) => {
      setError('')
      setNotFound(false)
      const regResponse = await fetch(`/api/workshop/registrations/${encodeURIComponent(id)}`, {
        signal,
      })
      if (regResponse.ok) {
        const data = (await regResponse.json()) as WorkshopRegistration
        if (!signal?.aborted) {
          setRegistration(data)
          setWatch(null)
        }
        return
      }
      if (regResponse.status === 404) {
        const watchResponse = await fetch(`/api/workshop/watches/${encodeURIComponent(id)}`, {
          signal,
        })
        if (watchResponse.ok) {
          const watchData = (await watchResponse.json()) as WorkshopWatch
          if (!signal?.aborted) {
            setWatch(watchData)
            setRegistration(null)
          }
          return
        }
        if (!signal?.aborted) {
          setNotFound(true)
          setError('Hồ sơ sự kiện này không có hoặc không thuộc phiên trình duyệt hiện tại.')
        }
        return
      }
      const errPayload = await regResponse.json().catch(() => ({}))
      throw new Error(errPayload.error || 'Chưa tải được hồ sơ đăng ký sự kiện.')
    },
    [id],
  )

  useEffect(() => {
    const controller = new AbortController()
    setRegistration(null)
    setWatch(null)
    setConfirmCancel(false)
    loadDetail(controller.signal).catch((err) => {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Chưa tải được hồ sơ sự kiện.')
      }
    })
    return () => controller.abort()
  }, [loadDetail])

  async function reconcileNow() {
    if (actionBusy) return
    setActionBusy(true)
    setActionError('')
    setActionNote('')
    try {
      const response = await fetch(
        `/api/workshop/registrations/${encodeURIComponent(id)}/reconcile`,
        post({}),
      )
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.error || 'Chưa đối chiếu được trạng thái mới nhất từ Pretix.')
      }
      setRegistration(data as WorkshopRegistration)
      setActionNote('Đã đối chiếu lại dữ liệu mới nhất từ Pretix.')
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Chưa đối chiếu được trạng thái mới nhất từ Pretix.',
      )
    } finally {
      setActionBusy(false)
    }
  }

  async function startStripeCheckout() {
    if (!registration || actionBusy) return
    setActionBusy(true)
    setActionError('')
    let redirecting = false
    try {
      const response = await fetch(
        '/api/payments/checkout',
        post({ mode: 'workshop', registrationId: registration.id }),
      )
      const data = await response.json().catch(() => ({}))
      if (!response.ok || typeof data.checkoutUrl !== 'string') {
        throw new Error(data.error || 'Chưa tạo được phiên thanh toán Stripe cho sự kiện.')
      }
      redirecting = true
      window.location.assign(data.checkoutUrl)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Chưa tạo được phiên thanh toán Stripe.')
    } finally {
      if (!redirecting) setActionBusy(false)
    }
  }

  async function syncToGoogleCalendar() {
    if (!registration || !registration.startsAt || actionBusy) return
    setActionBusy(true)
    setActionError('')
    setActionNote('')
    setNeedsWritePermission(false)
    try {
      const startMs = Date.parse(registration.startsAt)
      const endIso =
        registration.endsAt && Date.parse(registration.endsAt) > startMs
          ? registration.endsAt
          : new Date(startMs + 2 * 60 * 60 * 1000).toISOString()

      const calRes = await fetch(
        '/api/appointments/calendar/change',
        post({
          action: 'create',
          requestId: registration.id,
          confirm: true,
          title: registration.eventName,
          startAt: registration.startsAt,
          endAt: endIso,
          location: registration.eventLocation ?? '',
        }),
      )
      if (calRes.status === 403) {
        const errBody = await calRes.json().catch(() => ({}))
        if (errBody.code === 'write-permission-required') {
          setNeedsWritePermission(true)
          throw new Error('Bạn cần cấp quyền ghi Google Calendar trước khi thêm lịch sự kiện.')
        }
      }
      if (!calRes.ok) {
        throw new Error(
          'Chưa ghi được sự kiện vào Google Calendar. Hãy kiểm tra kết nối ở mục Cá nhân.',
        )
      }
      const syncedRes = await fetch(
        `/api/workshop/registrations/${encodeURIComponent(registration.id)}/calendar-synced`,
        post({}),
      )
      if (syncedRes.ok) {
        setRegistration((await syncedRes.json()) as WorkshopRegistration)
      }
      setActionNote('Đã ghi sự kiện vào Google Calendar để theo dõi lịch nhắc.')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Chưa ghi được lịch vào Google Calendar.')
    } finally {
      setActionBusy(false)
    }
  }

  async function cancelRegistration() {
    if (!registration || actionBusy) return
    setActionBusy(true)
    setActionError('')
    setActionNote('')
    try {
      const res = await fetch(
        `/api/workshop/registrations/${encodeURIComponent(registration.id)}/cancel`,
        post({}),
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || 'Chưa hủy được giữ chỗ sự kiện.')
      }
      setRegistration(data as WorkshopRegistration)
      setConfirmCancel(false)
      setActionNote('PAPA đã đánh dấu hồ sơ đăng ký này là đã hủy.')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Chưa hủy được giữ chỗ sự kiện.')
    } finally {
      setActionBusy(false)
    }
  }

  async function registerFromWatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!watch || actionBusy) return
    setActionBusy(true)
    setActionError('')
    try {
      const itemId = watch.event?.items?.find((i) => i.available)?.id
      const res = await fetch(
        '/api/workshop/registrations',
        post({
          eventSlug: watch.eventSlug,
          ...(itemId !== undefined ? { itemId } : {}),
          attendeeName: attendeeName.trim(),
          attendeeEmail: attendeeEmail.trim(),
          idempotencyKey: `watch-${watch.id}`,
        }),
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok || typeof data.path !== 'string') {
        throw new Error(data.error || 'Chưa tạo được đơn đăng ký từ gợi ý này.')
      }
      window.dispatchEvent(new CustomEvent('papa:navigate', { detail: data.path }))
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Chưa tạo được đơn đăng ký.')
    } finally {
      setActionBusy(false)
    }
  }

  async function dismissWatch() {
    if (!watch || actionBusy) return
    setActionBusy(true)
    setActionError('')
    try {
      const res = await fetch(
        '/api/workshop/watches',
        post({ eventSlug: watch.eventSlug, state: 'dismissed' }),
      )
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.error || 'Chưa thể bỏ qua gợi ý này lúc này.')
      }
      setWatch((await res.json()) as WorkshopWatch)
      setActionNote('Đã bỏ qua gợi ý này. Hệ thống sẽ không nhắc lại sự kiện này nữa.')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Chưa thể bỏ qua gợi ý này lúc này.')
    } finally {
      setActionBusy(false)
    }
  }

  const budgetNote = registration
    ? budgetComparison(registration.amountVnd, registration.wallet ?? null)
    : null
  const watchAmount = watch ? (watch.event?.defaultPriceVnd ?? watch.amountVnd ?? null) : null
  const watchBudgetNote =
    watch && watchAmount !== null ? budgetComparison(watchAmount, watch.wallet ?? null) : null
  const needsReconcile = registration?.reconcileState === 'needs_reconcile'
  const canPayWithStripe = Boolean(
    registration &&
    registration.status === 'pending' &&
    registration.reconcileState === 'synced' &&
    registration.pretixOrderCode &&
    registration.amountVnd > 0,
  )
  const canSyncCalendar = Boolean(
    registration &&
    registration.status !== 'cancelled' &&
    registration.status !== 'expired' &&
    registration.pretixOrderCode &&
    registration.startsAt,
  )
  const regStatusMeta = registration
    ? registrationStatusMeta(
        registration.status,
        registration.reconcileState,
        registration.pretixOrderCode,
      )
    : null

  return (
    <main className="narrow workshop-page">
      <a className="case-back" href="/workshop">
        ← Về danh sách Sự kiện
      </a>
      <h1>{watch ? 'Cơ hội Sự kiện gợi ý' : 'Hồ sơ đăng ký Sự kiện'}</h1>
      <p>
        <SourceLabel source="sandbox" detail="Pretix" />
      </p>

      {error && (
        <section className="panel" role="alert">
          <h2>{notFound ? 'Không mở được hồ sơ trong phiên này' : 'Chưa tải được hồ sơ'}</h2>
          <p>{error}</p>
          <div className="payment-links">
            <a href="/workshop">Về danh sách Sự kiện</a>
            <a href="/hop-thu">Về Hộp thư</a>
            <a href="/">Về Trợ lý</a>
          </div>
        </section>
      )}

      {!error && !registration && !watch && <p role="status">Đang tải hồ sơ sự kiện…</p>}

      {watch && (
        <section className="panel" aria-live="polite" data-workshop-suggestion-detail>
          <div className="workshop-detail-hero">
            <div className="workshop-card-title-group">
              <div className="workshop-card-badges">
                <span className="workshop-pill is-rose">
                  {watch.state === 'dismissed'
                    ? 'Đã bỏ qua'
                    : watch.state === 'interested'
                      ? 'Đang theo dõi'
                      : 'Gợi ý phù hợp'}
                </span>
                <span className="workshop-code">{watch.eventSlug}</span>
              </div>
              <h2>{watch.eventName}</h2>
            </div>
            <div className="workshop-detail-hero-price">
              <small>Học phí dự kiến</small>
              <strong>{formatAmount(watchAmount)}</strong>
            </div>
          </div>

          <div className="workshop-announcement">
            <Icon name="sparkles" />
            <span>
              {watch.lastReason ||
                'Trợ lý gợi ý sự kiện này dựa trên sở thích, lịch rảnh và ví của bạn.'}
            </span>
          </div>

          {watch.event?.announcement && (
            <div className="workshop-wallet-note">
              <Icon name="info" />
              <div>
                <SourceLabel source="sandbox" detail="Thông báo ban tổ chức" />
                <span>{watch.event.announcement}</span>
              </div>
            </div>
          )}

          <dl className="workshop-detail-grid">
            <div>
              <dt>Thời gian</dt>
              <dd>
                {formatWorkshopSlot(
                  watch.event?.startsAt ?? watch.startsAt,
                  watch.event?.endsAt ?? watch.endsAt,
                  'Chưa ấn định thời gian',
                )}
              </dd>
            </div>
            {(watch.event?.location ?? watch.eventLocation) && (
              <div>
                <dt>Địa điểm</dt>
                <dd>{watch.event?.location ?? watch.eventLocation}</dd>
              </div>
            )}
            <div>
              <dt>Tình trạng vé</dt>
              <dd>
                {watch.event
                  ? formatQuota(watch.event.available, watch.event.availableNumber)
                  : `Trạng thái: ${watch.state}`}
              </dd>
            </div>
            {watch.calendarCheck && (
              <div>
                <dt>Kiểm tra lịch & di chuyển</dt>
                <dd>
                  {watch.calendarCheck.reason || 'Lịch đang rảnh, chưa phát hiện trùng giờ.'}
                  {typeof watch.calendarCheck.rainProbability === 'number' &&
                  watch.calendarCheck.rainProbability >= 40
                    ? ` · Dự báo mưa ${watch.calendarCheck.rainProbability}%`
                    : ''}
                </dd>
              </div>
            )}
          </dl>

          {watchBudgetNote && (
            <div className="workshop-wallet-note">
              <Icon name="wallet" />
              <div>
                <SourceLabel source="simulated" detail="Đối chiếu ví" />
                <span className={watchBudgetNote.tone === 'bad' ? 'workshop-form-error' : ''}>
                  {watchBudgetNote.text}
                </span>
              </div>
            </div>
          )}

          {actionError && (
            <p className="workshop-form-error" role="alert">
              {actionError}
            </p>
          )}
          {actionNote && (
            <p className="workshop-feedback-ok" role="status">
              {actionNote}
            </p>
          )}

          {watch.state !== 'dismissed' && (watch.event?.registrable ?? true) && (
            <form className="workshop-form" onSubmit={registerFromWatch}>
              <label htmlFor={nameInputId}>
                Họ và tên tham dự
                <input
                  id={nameInputId}
                  type="text"
                  required
                  maxLength={120}
                  placeholder="Nguyễn Minh Anh"
                  value={attendeeName}
                  onChange={(e) => setAttendeeName(e.target.value)}
                />
              </label>
              <label htmlFor={emailInputId}>
                Email nhận vé
                <input
                  id={emailInputId}
                  type="email"
                  required
                  maxLength={160}
                  placeholder="ban@example.org"
                  value={attendeeEmail}
                  onChange={(e) => setAttendeeEmail(e.target.value)}
                />
              </label>
              <p className="workshop-note" id={attendeeNoteId}>
                {attendeeDisclosure}
              </p>
              <div className="actions">
                <button type="submit" disabled={actionBusy} aria-describedby={attendeeNoteId}>
                  {actionBusy ? 'Đang tạo đơn…' : 'Chốt đăng ký ngay'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={actionBusy}
                  onClick={() => void dismissWatch()}
                >
                  Bỏ qua gợi ý này
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {registration && regStatusMeta && (
        <section className="panel" aria-live="polite">
          <div className="workshop-detail-hero">
            <div className="workshop-card-title-group">
              <div className="workshop-card-badges">
                <span className={`workshop-pill ${regStatusMeta.pillCls}`}>
                  {regStatusMeta.label}
                </span>
                <span className="workshop-code">
                  {registration.pretixOrderCode ?? 'Chờ đối chiếu'}
                </span>
                {registration.calendarSyncedAt && (
                  <span className="workshop-pill is-ok">Đã ghi Google Calendar</span>
                )}
              </div>
              <h2>{registration.eventName}</h2>
            </div>
            <div className="workshop-detail-hero-price">
              <small>Học phí tham khảo</small>
              <strong>{formatAmount(registration.amountVnd)}</strong>
            </div>
          </div>

          <p className="workshop-note">
            {needsReconcile && !registration.pretixOrderCode
              ? registration.reconcileNote ||
                'Lệnh đăng ký có thể đã gửi sang Pretix nhưng app chưa nhận được phản hồi. Hãy đối chiếu lại trước khi tạo đơn mới.'
              : 'Hồ sơ này thuộc phiên trình duyệt hiện tại. Đơn đã được ghi nhận trên Pretix.'}
          </p>
          {needsReconcile && registration.pretixOrderCode && registration.reconcileNote && (
            <p className="workshop-note">{registration.reconcileNote}</p>
          )}
          {registration.eventAnnouncement && (
            <div className="workshop-wallet-note">
              <Icon name="info" />
              <div>
                <SourceLabel source="sandbox" detail="Thông báo ban tổ chức" />
                <span>{registration.eventAnnouncement}</span>
              </div>
            </div>
          )}
          {actionError && (
            <p className="workshop-form-error" role="alert">
              {actionError}
            </p>
          )}
          {actionNote && (
            <p className="workshop-feedback-ok" role="status">
              {actionNote}
            </p>
          )}

          {registration.conflicts && registration.conflicts.length > 0 && (
            <div className="workshop-conflict-box" role="alert">
              <div className="workshop-conflict-head">
                <strong>Cảnh báo xung đột lịch cá nhân</strong>
                <span className="workshop-pill is-bad">
                  {registration.conflicts.length} lịch cần chú ý
                </span>
              </div>

              {registration.conflicts.map((conflict) => (
                <div key={conflict.id} className="workshop-conflict-item">
                  <div className="workshop-card-badges">
                    <span
                      className={`workshop-pill ${conflict.conflictKind === 'overlap' ? 'is-bad' : 'is-warn'}`}
                    >
                      {conflict.conflictKind === 'overlap'
                        ? 'Trùng giờ trực tiếp'
                        : 'Sát giờ di chuyển'}
                    </span>
                    <strong>{conflict.appointmentTitle}</strong>
                  </div>
                  {conflict.appointmentStartAt && (
                    <small>
                      {formatWorkshopSlot(conflict.appointmentStartAt, conflict.appointmentEndAt)}
                    </small>
                  )}
                  <p className="workshop-note">{conflict.reason}</p>
                  <a
                    className="secondary-link"
                    href={`/ca-nhan/cuoc-hen/${encodeURIComponent(conflict.appointmentId)}`}
                  >
                    Xem cuộc hẹn liên quan →
                  </a>
                </div>
              ))}

              {registration.alternativeEvents && registration.alternativeEvents.length > 0 && (
                <div className="workshop-alt-grid">
                  <small>Đổi sang suất khác không trùng lịch:</small>
                  {registration.alternativeEvents.map((alt) => (
                    <div key={alt.slug} className="workshop-alt-card">
                      <div>
                        <strong>{alt.name}</strong>
                        <small>
                          {formatWorkshopSlot(alt.startsAt, alt.endsAt)}
                          {alt.location ? ` · ${alt.location}` : ''}
                          {` · ${formatAmount(alt.defaultPriceVnd)}`}
                        </small>
                      </div>
                      <a
                        className="secondary-link"
                        href={`/workshop?event=${encodeURIComponent(alt.slug)}`}
                      >
                        Chọn suất này →
                      </a>
                    </div>
                  ))}
                </div>
              )}

              {registration.lateMessageDraft && (
                <div className="workshop-draft-box">
                  <small>Bản nháp tin báo bận họp (bạn xem lại và tự gửi):</small>
                  <p>{registration.lateMessageDraft}</p>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const text = registration.lateMessageDraft ?? ''
                      if (!navigator.clipboard?.writeText) {
                        setActionError(
                          'Trình duyệt không hỗ trợ sao chép tự động, bạn có thể bôi đen và copy trực tiếp.',
                        )
                        return
                      }
                      void navigator.clipboard.writeText(text).then(
                        () => setCopiedDraft(true),
                        () =>
                          setActionError(
                            'Không sao chép được tự động, bạn hãy bôi đen và copy trực tiếp.',
                          ),
                      )
                    }}
                  >
                    <Icon name="copy" />{' '}
                    {copiedDraft ? 'Đã sao chép tin nháp' : 'Sao chép tin báo bận'}
                  </button>
                </div>
              )}
            </div>
          )}

          <dl className="workshop-detail-grid">
            <div>
              <dt>Sự kiện</dt>
              <dd>{registration.eventName}</dd>
            </div>
            <div>
              <dt>Mã đơn Pretix</dt>
              <dd>
                <span className="workshop-code">
                  {registration.pretixOrderCode ?? 'Chờ đối chiếu'}
                </span>
              </dd>
            </div>
            <div>
              <dt>Trạng thái đơn</dt>
              <dd className={`workshop-status-${registration.status}`}>{regStatusMeta.label}</dd>
            </div>
            <div>
              <dt>Thời gian</dt>
              <dd>
                {formatWorkshopSlot(
                  registration.startsAt,
                  registration.endsAt,
                  'Chưa ấn định thời gian',
                )}
              </dd>
            </div>
            {registration.eventLocation && (
              <div>
                <dt>Địa điểm</dt>
                <dd>{registration.eventLocation}</dd>
              </div>
            )}
            {registration.itemName && (
              <div>
                <dt>Hạng vé</dt>
                <dd>{registration.itemName}</dd>
              </div>
            )}
            {registration.attendeeName && (
              <div>
                <dt>Người tham dự</dt>
                <dd>{registration.attendeeName}</dd>
              </div>
            )}
            {registration.attendeeEmail && (
              <div>
                <dt>Email nhận vé</dt>
                <dd>{registration.attendeeEmail}</dd>
              </div>
            )}
            <div>
              <dt>Google Calendar</dt>
              <dd>
                {registration.calendarSyncedAt
                  ? `Đã ghi lịch lúc ${formatWorkshopDateTime(registration.calendarSyncedAt)}`
                  : 'Chưa ghi vào lịch'}
              </dd>
            </div>
            {registration.paidAt && (
              <div>
                <dt>Thời điểm thanh toán</dt>
                <dd>{formatWorkshopDateTime(registration.paidAt)}</dd>
              </div>
            )}
            {registration.cancelledAt && (
              <div>
                <dt>Thời điểm hủy</dt>
                <dd>{formatWorkshopDateTime(registration.cancelledAt)}</dd>
              </div>
            )}
            {registration.lastReconciledAt && (
              <div>
                <dt>Đối chiếu gần nhất</dt>
                <dd>{formatWorkshopDateTime(registration.lastReconciledAt)}</dd>
              </div>
            )}
            <div>
              <dt>Thời điểm đăng ký</dt>
              <dd>{formatWorkshopDateTime(registration.createdAt)}</dd>
            </div>
          </dl>

          {budgetNote && (
            <div className="workshop-wallet-note">
              <Icon name="wallet" />
              <div>
                <SourceLabel source="simulated" detail="Đối chiếu ví" />
                <span className={budgetNote.tone === 'bad' ? 'workshop-form-error' : ''}>
                  {budgetNote.text}
                </span>
              </div>
            </div>
          )}

          {canPayWithStripe && (
            <p className="workshop-note" id={checkoutNoteId}>
              Stripe mở trang thanh toán thử cho đơn này. Bạn sẽ không bị trừ tiền thật.
            </p>
          )}
          {canSyncCalendar && !registration.calendarSyncedAt && (
            <p className="workshop-note" id={calendarNoteId}>
              Thao tác ghi lịch sẽ thêm sự kiện vào Google Calendar của bạn khi có quyền ghi.
            </p>
          )}
          <div className="actions">
            {canPayWithStripe && (
              <button
                type="button"
                disabled={actionBusy}
                aria-describedby={checkoutNoteId}
                onClick={() => void startStripeCheckout()}
              >
                {actionBusy
                  ? 'Đang chuyển sang Stripe…'
                  : `Thanh toán ${formatAmount(registration.amountVnd)}`}
              </button>
            )}
            {canSyncCalendar && !registration.calendarSyncedAt && (
              <button
                type="button"
                className={canPayWithStripe ? 'secondary' : ''}
                disabled={actionBusy}
                aria-describedby={calendarNoteId}
                onClick={() => void syncToGoogleCalendar()}
              >
                {actionBusy ? 'Đang ghi lịch…' : 'Ghi vào Google Calendar'}
              </button>
            )}
            {needsWritePermission && (
              <button
                type="button"
                className="secondary"
                disabled={actionBusy}
                onClick={() => void connectGoogleCalendar(true)}
              >
                Cấp quyền ghi Google Calendar
              </button>
            )}
            {(needsReconcile || registration.status === 'pending') && (
              <button
                type="button"
                className="secondary"
                disabled={actionBusy}
                onClick={() => void reconcileNow()}
              >
                {actionBusy ? 'Đang đối chiếu…' : 'Đối chiếu lại từ Pretix'}
              </button>
            )}
            {registration.status !== 'cancelled' && !confirmCancel && (
              <button
                type="button"
                className="secondary"
                disabled={actionBusy}
                onClick={() => setConfirmCancel(true)}
              >
                Hủy đơn đăng ký
              </button>
            )}
          </div>

          {confirmCancel && registration.status !== 'cancelled' && (
            <div
              className="workshop-cancel-confirm"
              role="region"
              aria-label="Xác nhận hủy đơn sự kiện"
            >
              <strong>Xác nhận hủy đơn sự kiện?</strong>
              <p>PAPA sẽ đánh dấu hồ sơ đăng ký này là đã hủy.</p>
              <div className="actions">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void cancelRegistration()}
                >
                  {actionBusy ? 'Đang hủy…' : 'Xác nhận hủy đơn'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={actionBusy}
                  onClick={() => setConfirmCancel(false)}
                >
                  Giữ lại
                </button>
              </div>
            </div>
          )}

          <div className="payment-links">
            <a href="/workshop">Đăng ký thêm sự kiện</a>
            <a href="/tai-chinh">Mở ví</a>
            <a href="/ca-nhan">Xem lịch Cá nhân</a>
            <a href="/hop-thu">Về Hộp thư</a>
          </div>
        </section>
      )}
    </main>
  )
}
