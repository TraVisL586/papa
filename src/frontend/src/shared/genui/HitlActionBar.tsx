import { useId, useState } from 'react'
import type { GenerativeWidget, HitlAction } from '../../../../shared/generative-ui'
import { connectGoogleCalendar } from '../http'
import { usePageRestore } from '../usePageRestore'
import { Icon } from '../ui/Icon'

type ApiAction = Extract<HitlAction, { kind: 'api' }>

function renderActionIcon(icon?: HitlAction['icon']) {
  if (!icon) return null
  if (
    icon === 'wallet' ||
    icon === 'calendar' ||
    icon === 'phone' ||
    icon === 'arrow' ||
    icon === 'check' ||
    icon === 'alert' ||
    icon === 'external' ||
    icon === 'clock'
  ) {
    return <Icon name={icon} />
  }
  return null
}

const savedCalendarWidgetPrefix = 'papa:calendar-widget-completed:'
const maxSavedCalendarWidgets = 100

type SavedCalendarWidgetState = {
  completed: true
  path?: string
}

function sanitizeSavedWidgetState(value: unknown): SavedCalendarWidgetState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as { completed?: unknown; path?: unknown }
  if (record.completed !== true) return undefined
  if (
    typeof record.path === 'string' &&
    /^\/ca-nhan\/cuoc-hen\/[A-Za-z0-9_-]+$/.test(record.path)
  ) {
    return { completed: true, path: record.path }
  }
  return { completed: true }
}

function readSavedActionMap(scope: string): Record<string, SavedCalendarWidgetState> {
  try {
    const raw = localStorage.getItem(savedCalendarWidgetPrefix + scope)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const entries: [string, SavedCalendarWidgetState][] = []
    for (const [key, item] of Object.entries(parsed)) {
      const sanitized = sanitizeSavedWidgetState(item)
      if (sanitized) entries.push([key, sanitized])
    }
    return Object.fromEntries(entries.slice(-maxSavedCalendarWidgets))
  } catch {
    return {}
  }
}

function readSavedAction(
  scope: string | null | undefined,
  actionKey: string | undefined,
): SavedCalendarWidgetState | undefined {
  if (!scope || !actionKey) return undefined
  return readSavedActionMap(scope)[actionKey]
}

function writeSavedAction(
  scope: string | null | undefined,
  actionKey: string | undefined,
  path?: string,
) {
  if (!scope || !actionKey) return
  const next = sanitizeSavedWidgetState({ completed: true, ...(path ? { path } : {}) })
  if (!next) return
  try {
    const current = readSavedActionMap(scope)
    delete current[actionKey]
    current[actionKey] = next
    const bounded = Object.fromEntries(Object.entries(current).slice(-maxSavedCalendarWidgets))
    localStorage.setItem(savedCalendarWidgetPrefix + scope, JSON.stringify(bounded))
  } catch {
    /* Completed state stays active in memory if browser storage is unavailable. */
  }
}

export function hasCompletedCalendarAction(
  widget: GenerativeWidget,
  storageScope?: string | null,
): boolean {
  if (!storageScope) return false
  const map = readSavedActionMap(storageScope)
  return widget.hitlActions.some((action) => {
    if (action.kind !== 'api' || !action.request.endpoint.startsWith('/api/appointments/calendar/'))
      return false
    const key = `${widget.id}:${action.id}:${action.request.expectedVersion ?? action.request.idempotencyKey ?? ''}`
    return Boolean(map[key])
  })
}

const codeErrorMessages: Record<string, string> = {
  'write-permission-required': 'Hãy cấp quyền chỉnh sửa Google Calendar trước khi lưu.',
  'calendar-unconfigured':
    'Máy chủ này chưa cấu hình Google Calendar. Bạn có thể lưu vào Lịch PAPA.',
  'draft-already-saved': 'Bản nháp này đã được lưu vào Lịch PAPA.',
  'appointment-unavailable': 'Cuộc hẹn này không còn khả dụng để thay đổi.',
  'event-changed': 'Cuộc hẹn vừa thay đổi. Hãy tải lại lịch rồi kiểm tra trước khi xác nhận.',
  'calendar-unavailable': 'Google Calendar đang chưa phản hồi. Bạn thử lại nhé.',
}

function ApiActionButton({
  action,
  widgetId,
  note,
  storageScope,
  onActionCompleted,
  onReplaceWidget,
  onPatchWidget,
  onRefreshThread,
}: {
  action: ApiAction
  widgetId: string
  note?: string
  storageScope?: string | null
  onActionCompleted?: (widgetId: string) => void
  onReplaceWidget?: (widgetId: string, nextWidget: GenerativeWidget) => void
  onPatchWidget?: (widgetId: string, patch: Partial<GenerativeWidget>) => void
  onRefreshThread?: () => void
}) {
  const noteId = useId()
  const fields = action.request.inputFields ?? []
  const isCalendarAction = action.request.endpoint.startsWith('/api/appointments/calendar/')
  const isAppointmentCaseAction = action.request.endpoint.startsWith('/api/appointments/cases/')
  const persistenceKey = isCalendarAction
    ? `${widgetId}:${action.id}:${action.request.expectedVersion ?? action.request.idempotencyKey ?? ''}`
    : undefined
  const persisted = readSavedAction(storageScope, persistenceKey)
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const f of fields) {
      init[f.name] = f.defaultValue != null ? String(f.defaultValue) : ''
    }
    return init
  })
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [completed, setCompleted] = useState(false)
  const [savedPath, setSavedPath] = useState<string>()
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>()
  usePageRestore(() => {
    setBusy(false)
    setConfirming(false)
  })

  const isCompleted = completed || Boolean(persisted)
  const effectiveSavedPath = savedPath ?? persisted?.path

  async function submit() {
    for (const f of fields) {
      const val = (values[f.name] ?? '').trim()
      if (f.required && !val) {
        setFeedback({ text: `Bạn vui lòng nhập ${f.label.toLowerCase()}.`, error: true })
        return
      }
    }

    setBusy(true)
    setFeedback(undefined)
    try {
      const mergedBody: Record<string, unknown> = { ...action.request.body }
      for (const f of fields) {
        const raw = (values[f.name] ?? '').trim()
        mergedBody[f.name] = f.inputType === 'number' && raw !== '' ? Number(raw) : raw
      }
      if (action.request.idempotencyKey && !('idempotencyKey' in mergedBody)) {
        mergedBody.idempotencyKey = action.request.idempotencyKey
      }
      if (action.request.versionField && action.request.expectedVersion !== undefined) {
        mergedBody[action.request.versionField] = action.request.expectedVersion
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (action.request.idempotencyKey) {
        headers['Idempotency-Key'] = action.request.idempotencyKey
      }

      const response = await fetch(action.request.endpoint, {
        method: action.request.method,
        headers,
        body: JSON.stringify(mergedBody),
      })

      const data = await response.json().catch(() => ({}))
      if (response.status === 409) {
        setConfirming(false)
        const mapped = typeof data?.code === 'string' ? codeErrorMessages[data.code] : undefined
        setFeedback({
          text:
            mapped ??
            (typeof data?.error === 'string'
              ? data.error
              : 'Dữ liệu vừa được cập nhật mới. Mình đang tải lại trạng thái mới nhất…'),
          error: true,
        })
        if (data?.code === 'draft-already-saved') {
          const nextPath =
            typeof data?.path === 'string' &&
            /^\/ca-nhan\/cuoc-hen\/[A-Za-z0-9_-]+$/.test(data.path)
              ? data.path
              : undefined
          setCompleted(true)
          onActionCompleted?.(widgetId)
          if (nextPath) setSavedPath(nextPath)
          if (isCalendarAction) writeSavedAction(storageScope, persistenceKey, nextPath)
        }
        onRefreshThread?.()
        return
      }

      if (!response.ok) {
        setConfirming(false)
        const mapped = typeof data?.code === 'string' ? codeErrorMessages[data.code] : undefined
        setFeedback({
          text:
            mapped ??
            (typeof data?.error === 'string'
              ? data.error
              : 'Thao tác chưa hoàn tất. Bạn thử lại nhé.'),
          error: true,
        })
        return
      }

      setConfirming(false)
      if (isCalendarAction) {
        const nextPath =
          typeof data?.path === 'string' && /^\/ca-nhan\/cuoc-hen\/[A-Za-z0-9_-]+$/.test(data.path)
            ? data.path
            : undefined
        setCompleted(true)
        onActionCompleted?.(widgetId)
        if (nextPath) setSavedPath(nextPath)
        writeSavedAction(storageScope, persistenceKey, nextPath)
        window.dispatchEvent(
          new CustomEvent('papa-demo-calendar-mutated', {
            detail: {
              endpoint: action.request.endpoint,
              action: mergedBody.action,
              path: nextPath,
            },
          }),
        )
      }
      if (isAppointmentCaseAction) {
        window.dispatchEvent(new Event('papa-attention-refresh'))
        if (typeof data?.decision?.action === 'string') {
          window.dispatchEvent(
            new CustomEvent('papa-demo-appointment-action', {
              detail: {
                decisionAction: data.decision.action,
                callStatus: typeof data.callStatus === 'string' ? data.callStatus : null,
                via: 'card',
              },
            }),
          )
        }
      }
      if (action.onSuccess.kind === 'redirect_external') {
        const url =
          typeof data?.checkoutUrl === 'string'
            ? data.checkoutUrl
            : typeof data?.url === 'string'
              ? data.url
              : ''
        if (url) {
          try {
            const parsed = new URL(url)
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
              window.location.assign(parsed.toString())
              return
            }
          } catch {
            // Fall through to safe error feedback.
          }
          setFeedback({
            text: 'Đường dẫn thanh toán không hợp lệ. Vui lòng thử lại.',
            error: true,
          })
          return
        }
        setFeedback({
          text: 'Chưa nhận được đường dẫn thanh toán từ máy chủ. Bạn thử lại nhé.',
          error: true,
        })
        return
      }
      if (action.onSuccess.kind === 'navigate') {
        const target =
          typeof data?.path === 'string' && data.path.startsWith('/')
            ? data.path
            : action.onSuccess.targetPath
        if (target) {
          window.dispatchEvent(new CustomEvent('papa:navigate', { detail: target }))
          return
        }
      }
      const replacement =
        data?.widget ?? (Array.isArray(data?.widgets) ? data.widgets[0] : undefined)
      if (action.onSuccess.kind === 'replace_widget' && replacement) {
        onReplaceWidget?.(widgetId, replacement as GenerativeWidget)
      } else if (action.onSuccess.kind === 'patch_widget' && data?.patch) {
        onPatchWidget?.(widgetId, data.patch as Partial<GenerativeWidget>)
      } else if (action.onSuccess.kind === 'refresh_thread') {
        onRefreshThread?.()
      }

      setFeedback({
        text: action.onSuccess.successMessage || 'Đã thực hiện xong.',
        error: false,
      })
    } catch {
      setConfirming(false)
      setFeedback({ text: 'Chưa kết nối được máy chủ. Bạn thử lại sau nhé.', error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={fields.length ? 'genui-api-action-wrap is-full' : 'genui-api-action-wrap'}>
      {fields.length > 0 && (
        <div className="genui-input-grid">
          {fields.map((field) => (
            <label key={field.name} className="genui-field">
              <span>{field.label}</span>
              <input
                type={field.inputType}
                required={field.required}
                maxLength={field.maxLength}
                aria-describedby={note ? noteId : undefined}
                placeholder={field.placeholder}
                value={values[field.name] ?? ''}
                disabled={action.disabled || busy}
                onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
              />
            </label>
          ))}
        </div>
      )}

      {note && (
        <p className="genui-muted" id={noteId}>
          {note}
        </p>
      )}
      {confirming && action.confirmPrompt ? (
        <div className="genui-confirm-box" role="region" aria-label={action.confirmPrompt.title}>
          <strong>{action.confirmPrompt.title}</strong>
          <p>{action.confirmPrompt.body}</p>
          <div className="genui-action-row">
            <button
              type="button"
              className="genui-btn genui-btn-primary"
              disabled={busy}
              aria-describedby={note ? noteId : undefined}
              onClick={() => void submit()}
            >
              {busy ? 'Đang xử lý…' : action.confirmPrompt.confirmLabel}
            </button>
            <button
              type="button"
              className="genui-btn genui-btn-secondary"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              {action.confirmPrompt.cancelLabel ?? 'Để sau'}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          data-action-id={action.id}
          className={`genui-btn genui-btn-${action.variant}`}
          disabled={action.disabled || busy || isCompleted}
          aria-describedby={note ? noteId : undefined}
          onClick={() => {
            if (action.confirmPrompt) setConfirming(true)
            else void submit()
          }}
        >
          {renderActionIcon(action.icon)}
          <span>{busy ? 'Đang xử lý…' : isCompleted ? 'Đã xác nhận' : action.label}</span>
        </button>
      )}

      {(feedback || isCompleted) && (
        <p
          className={`genui-feedback ${feedback?.error ? 'genui-feedback-err' : 'genui-feedback-ok'}`}
          role={feedback?.error ? 'alert' : 'status'}
        >
          {feedback?.text ?? (action.onSuccess.successMessage || 'Đã thực hiện xong.')}
          {effectiveSavedPath &&
            !feedback?.error &&
            !(isCalendarAction && action.request.body?.action === 'cancel') && (
              <>
                {' '}
                <a className="genui-case-link" href={`${effectiveSavedPath}?trong-chat=1`}>
                  Mở cuộc hẹn
                </a>
              </>
            )}
        </p>
      )}
    </div>
  )
}

export function HitlActionBar({
  widgetId,
  actions,
  storageScope,
  getApiNote,
  onActionCompleted,
  onReplaceWidget,
  onPatchWidget,
  onSendPrompt,
  onPrefillPrompt,
  onRefreshThread,
}: {
  widgetId: string
  actions: HitlAction[]
  storageScope?: string | null
  getApiNote?: (action: ApiAction) => string | undefined
  onActionCompleted?: (widgetId: string) => void
  onReplaceWidget?: (widgetId: string, nextWidget: GenerativeWidget) => void
  onPatchWidget?: (widgetId: string, patch: Partial<GenerativeWidget>) => void
  onSendPrompt?: (prompt: string, focusId?: string) => void
  onPrefillPrompt?: (prompt: string, focusId?: string) => void
  onRefreshThread?: () => void
}) {
  const [oauthBusy, setOauthBusy] = useState(false)
  const [oauthError, setOauthError] = useState('')
  usePageRestore(() => {
    setOauthBusy(false)
  })

  if (!actions || actions.length === 0) return null

  const guardedReasons = actions
    .filter((action) => action.disabled && action.disabledReason)
    .map((action) => ({ id: action.id, reason: action.disabledReason! }))

  async function triggerOAuth(write: boolean) {
    setOauthError('')
    setOauthBusy(true)
    try {
      await connectGoogleCalendar(write)
    } catch {
      setOauthError('Mình chưa mở được trang cấp quyền Google. Bạn thử lại nhé.')
      setOauthBusy(false)
    }
  }

  return (
    <div className="genui-hitl">
      <div className="genui-action-row">
        {actions.map((action) => {
          if (action.kind === 'api') {
            return (
              <ApiActionButton
                key={`${action.id}:${action.request.expectedVersion ?? ''}`}
                action={action}
                widgetId={widgetId}
                storageScope={storageScope}
                note={!action.disabled ? getApiNote?.(action) : undefined}
                onActionCompleted={onActionCompleted}
                onReplaceWidget={onReplaceWidget}
                onPatchWidget={onPatchWidget}
                onRefreshThread={onRefreshThread}
              />
            )
          }

          if (action.kind === 'navigate') {
            if (action.disabled) {
              return (
                <button
                  key={action.id}
                  type="button"
                  className={`genui-btn genui-btn-${action.variant}`}
                  disabled
                >
                  {renderActionIcon(action.icon)}
                  <span>{action.label}</span>
                </button>
              )
            }
            return (
              <a
                key={action.id}
                className={`genui-btn genui-btn-${action.variant}`}
                href={action.href}
                target={action.external ? '_blank' : undefined}
                rel={action.external ? 'noreferrer' : undefined}
              >
                {renderActionIcon(action.icon)}
                <span>{action.label}</span>
              </a>
            )
          }

          if (action.kind === 'chat_prompt') {
            return (
              <button
                key={action.id}
                type="button"
                data-action-id={action.id}
                className={`genui-btn genui-btn-${action.variant}`}
                disabled={action.disabled}
                onClick={() => {
                  if (action.mode === 'send') onSendPrompt?.(action.prompt, action.focusId)
                  else onPrefillPrompt?.(action.prompt, action.focusId)
                }}
              >
                {renderActionIcon(action.icon)}
                <span>{action.label}</span>
              </button>
            )
          }

          return (
            <button
              key={action.id}
              type="button"
              className={`genui-btn genui-btn-${action.variant}`}
              disabled={action.disabled || oauthBusy}
              onClick={() => void triggerOAuth(action.write)}
            >
              {renderActionIcon(action.icon)}
              <span>{oauthBusy ? 'Đang mở Google…' : action.label}</span>
            </button>
          )
        })}
      </div>

      {guardedReasons.length > 0 && (
        <div className="genui-guard-list">
          {guardedReasons.map((item) => (
            <p key={item.id} className="genui-guard-reason" role="note">
              {item.reason}
            </p>
          ))}
        </div>
      )}

      {oauthError && (
        <p className="genui-feedback genui-feedback-err" role="alert">
          {oauthError}
        </p>
      )}
    </div>
  )
}
