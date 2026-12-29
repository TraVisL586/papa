import { navigate } from '../../app/router'
import { useEffect, useRef, useState } from 'react'
import { post } from '../../shared/http'
import { WidgetRegistry } from '../../shared/genui/WidgetRegistry'
import type { GenerativeWidget } from '../../../../shared/generative-ui'
import { CalendarChange } from './CalendarChange'
import { calendarDisconnectedKey } from './calendar-capabilities'

const endpoint = '/api/appointments'

export type AppointmentAction = 'self' | 'ride' | 'acknowledge' | 'other' | 'cancel'

export type Appointment = {
  id: string
  path: string
  version: number
  remindEnabled: boolean
  remindedAt: string | null
  urgentAt: string | null
  voiceAvailable: boolean
  callStatus: 'answered' | 'declined' | 'missed' | null
  callStatusAt: string | null
  ringUntil: string | null
  choiceExpiresAt: string | null
  departureNoticeAt?: string | null
  noticeTitle?: string | null
  noticeBody?: string | null
  noticeAt?: string | null
  widgets?: GenerativeWidget[]
  plan: {
    kind: 'travel' | 'online' | 'missing-points' | 'route-unavailable'
    choices: AppointmentAction[]
    etaMinutes?: number
    bufferMinutes?: number
    distanceMeters?: number
    rainProbability?: number | null
    directionsUrl?: string
    leaveAt?: string
    timeSource?: string
    weatherSource?: string
    urgency?: { callLeadMinutes: number; additionalOption: string }
    ride?: { label: string; pickupMinutes: number }
  } | null
  decision: {
    action: AppointmentAction
    detail: string
    decidedAt: string
    rideStatus?: string
    by?: 'agent'
    reason?: string
    basis?: 'model' | 'fallback'
    via?: 'card' | 'voice'
  } | null
  event: {
    title: string
    status: string
    source: 'google' | 'sample'
    startAt: string | null
    endAt?: string | null
    location: string
    etag?: string
    organizedHere?: boolean
    practice?: boolean
    preparation: { notes: string; joinUrl: string | null } | null
  }
}

export function useAppointmentAttention(sessionReady: boolean, trialId: string | null) {
  const [items, setItems] = useState<Appointment[]>([])
  const [loaded, setLoaded] = useState(false)
  const revision = useRef(0)

  useEffect(() => {
    if (!sessionReady) return
    const controller = new AbortController()
    const query = trialId ? '?' + new URLSearchParams({ trialId }) : ''
    let loading = false
    let timer: number | undefined

    const schedule = (delayMs: number) => {
      window.clearTimeout(timer)
      if (!controller.signal.aborted && !document.hidden) {
        timer = window.setTimeout(
          () => {
            void load()
          },
          Math.max(2_000, Math.min(60_000, delayMs)),
        )
      }
    }

    async function load() {
      if (document.hidden || loading) return
      loading = true
      const snapshot = revision.current
      let nextDelay = 60_000
      try {
        const response = await fetch(`${endpoint}/attention${query}`, { signal: controller.signal })
        if (response.ok) {
          const data: { items: Appointment[]; nextCheckMs?: number } = await response.json()
          if (typeof data.nextCheckMs === 'number' && Number.isFinite(data.nextCheckMs)) {
            nextDelay = data.nextCheckMs
          } else if (
            data.items.some(
              (item) => item.urgentAt && item.remindEnabled && !item.callStatus && !item.decision,
            )
          ) {
            nextDelay = 2_000
          }
          if (!controller.signal.aborted && snapshot === revision.current) {
            setItems(data.items)
            setLoaded(true)
          }
        }
      } catch {
        /* Inbox retains reminder updates when polling fails. */
      } finally {
        loading = false
        schedule(nextDelay)
      }
    }

    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'papa-push') onWake()
    }
    const onWake = () => {
      window.clearTimeout(timer)
      void load()
    }

    void load()
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('pageshow', onWake)
    window.addEventListener('focus', onWake)
    window.addEventListener('papa-attention-refresh', onWake)
    navigator.serviceWorker?.addEventListener('message', onSwMessage)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('pageshow', onWake)
      window.removeEventListener('focus', onWake)
      window.removeEventListener('papa-attention-refresh', onWake)
      navigator.serviceWorker?.removeEventListener('message', onSwMessage)
    }
  }, [sessionReady, trialId])

  function update(item: Appointment) {
    revision.current++
    setItems((previous) => {
      if (!previous.some((current) => current.id === item.id)) return [item, ...previous]
      return previous.map((current) => (current.id === item.id ? { ...current, ...item } : current))
    })
  }

  return { items, loaded, update }
}

export async function updateAppointment(item: Appointment, kind: string, data: object) {
  const response = await fetch(
    `${endpoint}/cases/${item.id}/${kind}`,
    post({ ...data, version: item.version }),
  )
  if (!response.ok && response.status !== 409) throw new Error('Appointment update unavailable')
  if (response.status === 409) {
    try {
      const body = (await response.json()) as Appointment | undefined
      if (body && typeof body.id === 'string' && typeof body.version === 'number') {
        return { item: body, conflict: true }
      }
    } catch {
      /* Fall back to reading the latest appointment state. */
    }
    const latest = await fetch(endpoint + '/cases/' + encodeURIComponent(item.id))
    if (!latest.ok) throw new Error('Appointment unavailable')
    return { item: (await latest.json()) as Appointment, conflict: true }
  }
  return { item: (await response.json()) as Appointment, conflict: false }
}

export function AppointmentDetailPage({ id }: { id: string }) {
  const [item, setItem] = useState<Appointment>()
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [calendarEditOpen, setCalendarEditOpen] = useState(() =>
    new URLSearchParams(window.location.search).has('sua-lich'),
  )
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(`${endpoint}/cases/${encodeURIComponent(id)}`, {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (response.status === 404) {
          setItem(undefined)
          setStatus('Cuộc hẹn không còn mở được trong phiên này.')
          return
        }
        if (!response.ok) throw new Error()
        const next: Appointment = await response.json()
        if (!controller.signal.aborted) {
          setItem(next)
          setStatus('')
        }
      } catch {
        if (!controller.signal.aborted) setStatus('Mình chưa tải được thông tin cuộc hẹn.')
      }
    }
    void load()
    const onStorage = (event: StorageEvent) => {
      if (event.key === calendarDisconnectedKey) void load()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      controller.abort()
      window.removeEventListener('storage', onStorage)
    }
  }, [id, refreshTick])

  async function toggleReminder(enabled: boolean) {
    if (!item || busy) return
    setBusy(true)
    setStatus('')
    try {
      const response = await fetch(
        `${endpoint}/cases/${item.id}/reminder`,
        post({ version: item.version, enabled }),
      )
      if (response.status === 409) {
        setRefreshTick((tick) => tick + 1)
        setStatus('Thông tin cuộc hẹn vừa cập nhật. Đang tải lại bản mới nhất.')
        return
      }
      if (!response.ok) throw new Error()
      const updated: Appointment = await response.json()
      setItem(updated)
      setStatus(enabled ? 'Đã bật nhắc cho cuộc hẹn này.' : 'Đã tắt nhắc cho cuộc hẹn này.')
    } catch {
      setStatus('Mình chưa lưu được cài đặt nhắc hẹn. Bạn thử lại nhé.')
    } finally {
      setBusy(false)
    }
  }

  async function refreshAfterEdit(
    outcome: 'created' | 'updated' | 'cancelled',
    isPractice: boolean,
  ) {
    const label = isPractice ? 'Lịch PAPA' : 'Google Calendar'
    setStatus(
      outcome === 'cancelled' ? `Đã hủy sự kiện trên ${label}.` : `Đã lưu thay đổi trên ${label}.`,
    )
    setCalendarEditOpen(false)
    try {
      if (!isPractice) await fetch(`${endpoint}/calendar`)
    } finally {
      setRefreshTick((tick) => tick + 1)
    }
  }

  const isPracticeEvent = item?.event.practice === true && item.event.organizedHere === true
  const isGoogleEditable = item?.event.source === 'google' && item.event.organizedHere === true
  const canEditCalendar = Boolean(
    item &&
    (isPracticeEvent || isGoogleEditable) &&
    item.event.status !== 'cancelled' &&
    item.event.etag &&
    item.event.startAt &&
    item.event.endAt,
  )
  const upcoming = Boolean(
    item?.event.startAt &&
    Date.parse(item.event.startAt) > Date.now() &&
    item.event.status !== 'cancelled',
  )

  return (
    <section
      className="appointment-thread-case"
      aria-label={item?.event.title ?? 'Chi tiết cuộc hẹn'}
    >
      {status && <p role="status">{status}</p>}
      {!item && !status && <p role="status">Đang mở cuộc hẹn…</p>}
      {item && (
        <>
          <WidgetRegistry
            widgets={item.widgets}
            hideCaseRef
            onSendPrompt={(prompt, focusId) => {
              const query = new URLSearchParams({
                conversation: crypto.randomUUID(),
                send: prompt,
                ...(focusId ? { focusId } : {}),
              })
              navigate('/?' + query.toString())
            }}
            onPrefillPrompt={(prompt, focusId) => {
              const query = new URLSearchParams({
                conversation: crypto.randomUUID(),
                prefill: prompt,
                ...(focusId ? { focusId } : {}),
              })
              navigate('/?' + query.toString())
            }}
            onRefreshThread={() => setRefreshTick((tick) => tick + 1)}
          />

          {upcoming && (
            <section
              className="panel appointment-settings"
              aria-labelledby={`appointment-remind-${item.id}`}
            >
              <h2 id={`appointment-remind-${item.id}`}>Nhắc cuộc hẹn</h2>
              <label className="check-label personal-reminder-toggle">
                <input
                  type="checkbox"
                  checked={item.remindEnabled}
                  disabled={busy}
                  onChange={(event) => void toggleReminder(event.target.checked)}
                />
                <span>Bật nhắc cho cuộc hẹn này</span>
              </label>
            </section>
          )}

          {canEditCalendar && (
            <section
              className="panel appointment-settings"
              aria-labelledby={`appointment-edit-${item.id}`}
            >
              <div className="appointment-settings-head">
                <h2 id={`appointment-edit-${item.id}`}>
                  {isPracticeEvent
                    ? 'Sửa hoặc hủy trên Lịch PAPA'
                    : 'Sửa hoặc hủy trên Google Calendar'}
                </h2>
                <button
                  type="button"
                  className="secondary"
                  aria-expanded={calendarEditOpen}
                  onClick={() => setCalendarEditOpen((value) => !value)}
                >
                  {calendarEditOpen ? 'Đóng' : 'Sửa hoặc hủy lịch'}
                </button>
              </div>
              {calendarEditOpen && (
                <div className="appointment-settings-body">
                  <CalendarChange
                    key={item.event.etag}
                    target={{
                      caseId: item.id,
                      etag: item.event.etag!,
                      title: item.event.title,
                      location: item.event.location,
                      startAt: item.event.startAt!,
                      endAt: item.event.endAt!,
                      source: isPracticeEvent ? 'practice' : 'google',
                    }}
                    onSaved={(outcome) => void refreshAfterEdit(outcome, isPracticeEvent)}
                  />
                </div>
              )}
            </section>
          )}
        </>
      )}
    </section>
  )
}
