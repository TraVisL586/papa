import { useState } from 'react'
import { post } from '../http'
import { useConfirmDialog } from '../proactive/ConfirmDialog'
import type {
  GenericActionConfirmWidget,
  GenericChecklistWidget,
  GenericKvCardWidget,
  GenericMediaCardWidget,
  GenericTableWidget,
  GenericTimelineWidget,
} from '../genui/types'

export function GenericKvCardWidgetView({ widget }: { widget: GenericKvCardWidget }) {
  const { metrics, subtitle, notes } = widget.data
  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      {subtitle && (
        <p className="genui-muted" style={{ margin: 0 }}>
          {subtitle}
        </p>
      )}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(132px, 1fr))',
          gap: '8px',
        }}
      >
        {metrics.map((m, idx) => {
          const color =
            m.tone === 'danger'
              ? 'var(--danger)'
              : m.tone === 'warn'
                ? 'var(--warn)'
                : m.tone === 'good'
                  ? 'var(--primary)'
                  : 'var(--ink)'
          return (
            <div
              key={`${m.label}-${idx}`}
              style={{
                border: '1px solid var(--border)',
                borderRadius: '10px',
                padding: '10px 12px',
                background: 'var(--surface)',
                display: 'grid',
                gap: '4px',
              }}
            >
              <span style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>{m.label}</span>
              <strong
                style={{
                  fontSize: '1.05rem',
                  color,
                  fontVariantNumeric: 'tabular-nums',
                  fontFamily: m.mono ? 'var(--font-mono)' : undefined,
                }}
              >
                {m.value}
              </strong>
            </div>
          )
        })}
      </div>
      {notes && <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--muted)' }}>{notes}</p>}
    </div>
  )
}

export function GenericTableWidgetView({ widget }: { widget: GenericTableWidget }) {
  const { columns, rows, footnote } = widget.data
  return (
    <div style={{ display: 'grid', gap: '8px', overflowX: 'auto' }}>
      <table
        style={{
          width: '100%',
          borderCollapse: 'collapse',
          fontSize: '0.86rem',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                style={{
                  textAlign: col.align ?? 'left',
                  padding: '8px 10px',
                  borderBottom: '1px solid var(--border)',
                  color: 'var(--muted)',
                  fontWeight: 600,
                }}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr key={idx}>
              {columns.map((col) => (
                <td
                  key={col.key}
                  style={{
                    textAlign: col.align ?? 'left',
                    padding: '8px 10px',
                    borderBottom: '1px solid var(--border)',
                  }}
                >
                  {row[col.key] === null || row[col.key] === undefined ? '—' : String(row[col.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {footnote && <small style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>{footnote}</small>}
    </div>
  )
}

export function GenericChecklistWidgetView({ widget }: { widget: GenericChecklistWidget }) {
  const { summary, items } = widget.data
  return (
    <div style={{ display: 'grid', gap: '8px' }}>
      {summary && (
        <p className="genui-muted" style={{ margin: 0 }}>
          {summary}
        </p>
      )}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '6px' }}>
        {items.map((item) => (
          <li
            key={item.id}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '12px',
              border: '1px solid var(--border)',
              borderRadius: '10px',
              padding: '10px 12px',
              background: 'var(--surface)',
            }}
          >
            <div style={{ display: 'grid', gap: '2px', minWidth: 0 }}>
              <strong
                style={{
                  fontSize: '0.9rem',
                  textDecoration: item.checked ? 'line-through' : undefined,
                  color: item.checked ? 'var(--muted)' : 'var(--ink)',
                }}
              >
                {item.title}
              </strong>
              {item.subtitle && (
                <small style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>{item.subtitle}</small>
              )}
              {item.meta && (
                <small
                  style={{
                    color: 'var(--muted)',
                    fontSize: '0.76rem',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {item.meta}
                </small>
              )}
            </div>
            {item.badge && (
              <span
                style={{
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  padding: '3px 8px',
                  borderRadius: '999px',
                  whiteSpace: 'nowrap',
                  border: '1px solid var(--border)',
                  color:
                    item.urgency === 'urgent'
                      ? 'var(--danger)'
                      : item.urgency === 'attention'
                        ? 'var(--warn)'
                        : 'var(--primary)',
                }}
              >
                {item.badge}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function GenericTimelineWidgetView({ widget }: { widget: GenericTimelineWidget }) {
  const { rangeLabel, entries } = widget.data
  return (
    <div style={{ display: 'grid', gap: '8px' }}>
      {rangeLabel && (
        <p className="genui-muted" style={{ margin: 0 }}>
          {rangeLabel}
        </p>
      )}
      <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '8px' }}>
        {entries.map((entry) => (
          <li
            key={entry.id}
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(108px, auto) 1fr auto',
              gap: '10px',
              alignItems: 'center',
              padding: '8px 10px',
              borderLeft: '2px solid var(--primary)',
              background: 'var(--surface)',
              borderRadius: '0 8px 8px 0',
              borderTop: '1px solid var(--border)',
              borderRight: '1px solid var(--border)',
              borderBottom: '1px solid var(--border)',
            }}
          >
            <span
              style={{
                fontSize: '0.78rem',
                color: 'var(--muted)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {entry.timeLabel}
            </span>
            <div style={{ display: 'grid', gap: '2px', minWidth: 0 }}>
              <strong style={{ fontSize: '0.88rem' }}>{entry.title}</strong>
              {entry.subtitle && (
                <small style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>
                  {entry.subtitle}
                </small>
              )}
            </div>
            {entry.tag && (
              <span
                style={{
                  fontSize: '0.72rem',
                  color: 'var(--muted)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                  padding: '2px 6px',
                }}
              >
                {entry.tag}
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}

export function GenericMediaCardWidgetView({ widget }: { widget: GenericMediaCardWidget }) {
  const { kind, title, subtitle, body, copyText, externalUrl, meta } = widget.data
  const [copied, setCopied] = useState(false)

  async function copyDraft() {
    if (!copyText) return
    try {
      await navigator.clipboard.writeText(copyText)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard API may be blocked in headless contexts.
    }
  }

  return (
    <div style={{ display: 'grid', gap: '10px' }}>
      <div style={{ display: 'grid', gap: '2px' }}>
        <strong style={{ fontSize: '0.96rem' }}>
          {kind === 'draft' ? 'Bản nháp · ' : kind === 'music' ? 'Âm thanh · ' : ''}
          {title}
        </strong>
        {subtitle && <small style={{ color: 'var(--muted)' }}>{subtitle}</small>}
      </div>
      {body && (
        <pre
          style={{
            margin: 0,
            padding: '12px',
            borderRadius: '10px',
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            whiteSpace: 'pre-wrap',
            fontFamily: 'inherit',
            fontSize: '0.88rem',
            lineHeight: 1.5,
          }}
        >
          {body}
        </pre>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
        {copyText && (
          <button type="button" className="secondary" onClick={() => void copyDraft()}>
            {copied ? 'Đã sao chép' : 'Sao chép nội dung'}
          </button>
        )}
        {externalUrl && (
          <a href={externalUrl} target="_blank" rel="noreferrer" className="secondary-link">
            Mở liên kết
          </a>
        )}
        {meta && <small style={{ color: 'var(--muted)' }}>{meta}</small>}
      </div>
    </div>
  )
}

export function GenericActionConfirmWidgetView({ widget }: { widget: GenericActionConfirmWidget }) {
  const { actionId, serviceName, toolName, tier, riskReason, previewFields } = widget.data
  const confirm = useConfirmDialog()
  const [status, setStatus] = useState<'pending' | 'busy' | 'approved' | 'dismissed' | 'error'>(
    'pending',
  )
  const [errorMsg, setErrorMsg] = useState('')

  async function decide(kind: 'approve' | 'dismiss') {
    if (!actionId || status === 'busy') return
    if (kind === 'approve' && tier === 'L3') {
      const ok = await confirm({
        title: `Xác nhận L3: ${serviceName}`,
        body: `${riskReason}\n\nThao tác "${toolName}" bị khóa cứng L3 và cần xác nhận trực tiếp trước khi thực thi.`,
        confirmLabel: 'Xác nhận thực hiện',
        cancelLabel: 'Để sau',
        danger: true,
      })
      if (!ok) return
    }
    setStatus('busy')
    setErrorMsg('')
    try {
      const response = await fetch(
        `/api/actions/${encodeURIComponent(actionId)}/${kind}`,
        post(kind === 'approve' ? { confirm: true } : { reason: 'User dismissed from chat card' }),
      )
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || 'Chưa thực hiện được xác nhận.')
      }
      setStatus(kind === 'approve' ? 'approved' : 'dismissed')
      window.dispatchEvent(new CustomEvent('papa:attention-refresh'))
    } catch (err) {
      setStatus('error')
      setErrorMsg(err instanceof Error ? err.message : 'Chưa thực hiện được xác nhận.')
    }
  }

  return (
    <div style={{ display: 'grid', gap: '10px' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
        }}
      >
        <div>
          <strong style={{ fontSize: '0.94rem' }}>{serviceName}</strong>{' '}
          <code
            style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: 'var(--muted)' }}
          >
            {toolName}
          </code>
        </div>
        <span
          style={{
            fontSize: '0.72rem',
            fontWeight: 700,
            padding: '3px 8px',
            borderRadius: '999px',
            border: '1px solid currentColor',
            color: tier === 'L3' ? 'var(--danger)' : 'var(--warn)',
          }}
        >
          {tier === 'L3' ? 'Khóa L3' : 'Duyệt L1'}
        </span>
      </div>
      <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--muted)' }}>{riskReason}</p>
      {previewFields.length > 0 && (
        <dl style={{ margin: 0, display: 'grid', gap: '4px', fontSize: '0.84rem' }}>
          {previewFields.map((f, idx) => (
            <div key={idx} style={{ display: 'flex', gap: '8px', justifyContent: 'space-between' }}>
              <dt style={{ color: 'var(--muted)' }}>{f.label}</dt>
              <dd style={{ margin: 0, textAlign: 'right', wordBreak: 'break-word' }}>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {status === 'approved' && (
        <p role="status" style={{ margin: 0, color: 'var(--primary)', fontWeight: 600 }}>
          Đã xác nhận và thực thi thành công.
        </p>
      )}
      {status === 'dismissed' && (
        <p role="status" style={{ margin: 0, color: 'var(--muted)' }}>
          Đã bỏ qua đề xuất này.
        </p>
      )}
      {errorMsg && (
        <p role="alert" style={{ margin: 0, color: 'var(--danger)' }}>
          {errorMsg}
        </p>
      )}
      {actionId && (status === 'pending' || status === 'error' || status === 'busy') && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button type="button" disabled={status === 'busy'} onClick={() => void decide('approve')}>
            {status === 'busy'
              ? 'Đang xử lý…'
              : tier === 'L3'
                ? 'Xác nhận trực tiếp (L3)'
                : 'Duyệt thực hiện'}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={status === 'busy'}
            onClick={() => void decide('dismiss')}
          >
            Bỏ qua
          </button>
        </div>
      )}
    </div>
  )
}
