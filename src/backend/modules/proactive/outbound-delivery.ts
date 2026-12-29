import { createHmac, randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import {
  CreateOutboundChannelSchema,
  UpdateOutboundChannelSchema,
  type BriefingCitation,
  type CreateOutboundChannel,
  type OutboundChannel,
  type SignalSeverity,
  type UpdateOutboundChannel,
} from '../../../shared/proactive.ts'
import { maskSecret, redactSecrets, sealOwnerSecret, unsealOwnerSecret } from '../byok/crypto.ts'
import { ByokError, safeFetch, validateSafeEndpointUrl } from '../byok/providers.ts'
import { notifyOwnerEvent, type DbQueryable } from './signal-bus.ts'

const SEVERITY_RANK: Record<SignalSeverity, number> = {
  calm: 0,
  attention: 1,
  urgent: 2,
}

type OutboundChannelRow = {
  id: string
  owner_id: string
  kind: 'telegram' | 'webhook'
  label: string
  target_id: string | null
  endpoint_url: string | null
  secret_ciphertext: string | null
  secret_hint: string | null
  enabled: boolean
  min_severity: SignalSeverity
  last_sent_at: Date | null
  last_error: string | null
  created_at: Date
  updated_at: Date
}

function toPublicChannel(row: OutboundChannelRow): OutboundChannel {
  return {
    id: row.id,
    ownerId: row.owner_id,
    kind: row.kind,
    label: row.label,
    targetId: row.target_id,
    endpointUrl: row.endpoint_url,
    hasSecret: Boolean(row.secret_ciphertext),
    secretHint: row.secret_hint,
    enabled: row.enabled,
    minSeverity: row.min_severity,
    lastSentAt: row.last_sent_at ? row.last_sent_at.toISOString() : null,
    lastError: row.last_error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

function validateWebhookUrlStrict(rawUrl: string): string {
  // Always disallow loopback and plain HTTP for outbound webhook channels.
  return validateSafeEndpointUrl(rawUrl, { allowLoopback: false, allowHttpPublic: false })
}

export async function listOutboundChannels(
  db: DbQueryable,
  ownerId: string,
): Promise<OutboundChannel[]> {
  const { rows } = await db.query<OutboundChannelRow>(
    `SELECT id, owner_id, kind, label, target_id, endpoint_url,
       (secret_ciphertext IS NOT NULL)::text AS secret_ciphertext,
       secret_hint, enabled, min_severity, last_sent_at, last_error, created_at, updated_at
     FROM outbound_channels
     WHERE owner_id = $1
     ORDER BY created_at DESC`,
    [ownerId],
  )
  return rows.map((row) =>
    toPublicChannel({
      ...row,
      secret_ciphertext: row.secret_ciphertext === 'true' ? 'present' : null,
    }),
  )
}

export async function createOutboundChannel(
  pool: Pool,
  ownerId: string,
  rawInput: CreateOutboundChannel,
): Promise<OutboundChannel> {
  const input = CreateOutboundChannelSchema.parse(rawInput)
  let endpointUrl: string | null = null
  const targetId: string | null = input.targetId?.trim() || null

  if (input.kind === 'webhook') {
    if (!input.endpointUrl?.trim()) {
      throw new ByokError(400, 'missing-endpoint-url', 'Webhook bắt buộc có HTTPS endpoint URL.')
    }
    endpointUrl = validateWebhookUrlStrict(input.endpointUrl)
  } else if (input.kind === 'telegram') {
    if (!targetId) {
      throw new ByokError(400, 'missing-target-id', 'Telegram bắt buộc có Chat ID (targetId).')
    }
    if (!input.secret?.trim()) {
      throw new ByokError(400, 'missing-secret', 'Telegram bắt buộc có Bot Token (secret).')
    }
    endpointUrl = null
  }

  const id = randomUUID()
  const rawSecret = input.secret?.trim() || null
  const secretCiphertext = rawSecret ? sealOwnerSecret(ownerId, `outbound:${id}`, rawSecret) : null
  const secretHint = maskSecret(rawSecret)

  const {
    rows: [created],
  } = await pool.query<OutboundChannelRow>(
    `INSERT INTO outbound_channels
       (id, owner_id, kind, label, target_id, endpoint_url, secret_ciphertext, secret_hint, enabled, min_severity)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, owner_id, kind, label, target_id, endpoint_url,
       (secret_ciphertext IS NOT NULL)::text AS secret_ciphertext,
       secret_hint, enabled, min_severity, last_sent_at, last_error, created_at, updated_at`,
    [
      id,
      ownerId,
      input.kind,
      input.label,
      targetId,
      endpointUrl,
      secretCiphertext,
      secretHint,
      input.enabled,
      input.minSeverity,
    ],
  )
  return toPublicChannel({
    ...created,
    secret_ciphertext: created.secret_ciphertext === 'true' ? 'present' : null,
  })
}

export async function updateOutboundChannel(
  pool: Pool,
  ownerId: string,
  channelId: string,
  rawInput: UpdateOutboundChannel,
): Promise<OutboundChannel | null> {
  const input = UpdateOutboundChannelSchema.parse(rawInput)
  const {
    rows: [existing],
  } = await pool.query<OutboundChannelRow>(
    'SELECT * FROM outbound_channels WHERE id = $1::uuid AND owner_id = $2',
    [channelId, ownerId],
  )
  if (!existing) return null

  let nextEndpointUrl = existing.endpoint_url
  if (input.endpointUrl !== undefined) {
    if (existing.kind === 'webhook') {
      if (!input.endpointUrl?.trim()) {
        throw new ByokError(400, 'missing-endpoint-url', 'Webhook bắt buộc có HTTPS endpoint URL.')
      }
      nextEndpointUrl = validateWebhookUrlStrict(input.endpointUrl)
    } else {
      nextEndpointUrl = null
    }
  }

  let nextCiphertext = existing.secret_ciphertext
  let nextHint = existing.secret_hint
  if (input.secret !== undefined) {
    const trimmed = input.secret?.trim() || null
    if (existing.kind === 'telegram' && !trimmed) {
      throw new ByokError(400, 'missing-secret', 'Telegram bắt buộc có Bot Token.')
    }
    nextCiphertext = trimmed ? sealOwnerSecret(ownerId, `outbound:${channelId}`, trimmed) : null
    nextHint = maskSecret(trimmed)
  }

  const nextTargetId =
    input.targetId !== undefined ? input.targetId?.trim() || null : existing.target_id
  if (existing.kind === 'telegram' && !nextTargetId) {
    throw new ByokError(400, 'missing-target-id', 'Telegram bắt buộc có Chat ID.')
  }

  const {
    rows: [updated],
  } = await pool.query<OutboundChannelRow>(
    `UPDATE outbound_channels
     SET label = $3,
         target_id = $4,
         endpoint_url = $5,
         secret_ciphertext = $6,
         secret_hint = $7,
         enabled = $8,
         min_severity = $9,
         updated_at = now()
     WHERE id = $1::uuid AND owner_id = $2
     RETURNING id, owner_id, kind, label, target_id, endpoint_url,
       (secret_ciphertext IS NOT NULL)::text AS secret_ciphertext,
       secret_hint, enabled, min_severity, last_sent_at, last_error, created_at, updated_at`,
    [
      channelId,
      ownerId,
      input.label ?? existing.label,
      nextTargetId,
      nextEndpointUrl,
      nextCiphertext,
      nextHint,
      input.enabled ?? existing.enabled,
      input.minSeverity ?? existing.min_severity,
    ],
  )
  return toPublicChannel({
    ...updated,
    secret_ciphertext: updated.secret_ciphertext === 'true' ? 'present' : null,
  })
}

export async function deleteOutboundChannel(
  pool: Pool,
  ownerId: string,
  channelId: string,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    'DELETE FROM outbound_channels WHERE id = $1::uuid AND owner_id = $2',
    [channelId, ownerId],
  )
  return Boolean(rowCount)
}

export type OutboundAlertPayload = {
  title: string
  summary: string
  severity: SignalSeverity
  whenLabel?: string | null
  location?: string | null
  checklist?: string[]
  citations?: BriefingCitation[]
  epistemicGaps?: string[]
  deepLink?: string | null
}

/** Muse-style action-complete Vietnamese message: time, place, checklist & link in 1 message. */
export function formatOutboundMessage(alert: OutboundAlertPayload): string {
  const icon = alert.severity === 'urgent' ? '🚨' : alert.severity === 'attention' ? '🔔' : '💡'
  const lines: string[] = [`${icon} ${alert.title}`, '', alert.summary]
  if (alert.whenLabel) lines.push(`🕒 Thời gian: ${alert.whenLabel}`)
  if (alert.location) lines.push(`📍 Địa điểm: ${alert.location}`)
  if (alert.checklist && alert.checklist.length > 0) {
    lines.push('📋 Việc cần làm:')
    for (const step of alert.checklist.slice(0, 4)) {
      lines.push(`• ${step}`)
    }
  }
  if (alert.citations && alert.citations.length > 0) {
    lines.push(
      `🔎 Nguồn: ${alert.citations
        .map((c) => c.label)
        .slice(0, 2)
        .join(' · ')}`,
    )
  }
  if (alert.epistemicGaps && alert.epistemicGaps.length > 0) {
    lines.push(`⚠ Chưa xác minh: ${alert.epistemicGaps[0]}`)
  }
  if (alert.deepLink) {
    lines.push(`👉 Mở PAPA: ${alert.deepLink}`)
  }
  return lines.join('\n')
}

async function deliverToSingleChannel(
  pool: Pool,
  ownerId: string,
  row: OutboundChannelRow,
  alert: OutboundAlertPayload,
): Promise<{ ok: boolean; statusCode?: number; error?: string; channel: OutboundChannel }> {
  const formattedText = formatOutboundMessage(alert)
  let secret: string | null = null
  try {
    secret = row.secret_ciphertext
      ? unsealOwnerSecret(ownerId, `outbound:${row.id}`, row.secret_ciphertext)
      : null
  } catch {
    const errMsg = 'Không giải mã được khóa kênh gửi (kiểm tra PAPA_ENCRYPTION_KEY).'
    const {
      rows: [saved],
    } = await pool.query<OutboundChannelRow>(
      `UPDATE outbound_channels SET last_error = $3, updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING id, owner_id, kind, label, target_id, endpoint_url,
         (secret_ciphertext IS NOT NULL)::text AS secret_ciphertext,
         secret_hint, enabled, min_severity, last_sent_at, last_error, created_at, updated_at`,
      [row.id, ownerId, errMsg],
    )
    return {
      ok: false,
      error: errMsg,
      channel: toPublicChannel({
        ...saved,
        secret_ciphertext: saved.secret_ciphertext === 'true' ? 'present' : null,
      }),
    }
  }

  try {
    let response: Response
    if (row.kind === 'telegram') {
      if (!secret || !row.target_id) {
        throw new Error('Thiếu Bot Token hoặc Chat ID cho Telegram.')
      }
      response = await safeFetch(
        `https://api.telegram.org/bot${encodeURIComponent(secret)}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: row.target_id,
            text: formattedText,
            disable_web_page_preview: true,
          }),
          signal: AbortSignal.timeout(8_000),
        },
        { allowLoopback: false, allowHttpPublic: false, maxRedirects: 0 },
      )
    } else {
      if (!row.endpoint_url) {
        throw new Error('Thiếu HTTPS endpoint URL cho Webhook.')
      }
      const safeUrl = validateWebhookUrlStrict(row.endpoint_url)
      const payloadBody = JSON.stringify({
        source: 'papa-v3',
        severity: alert.severity,
        title: alert.title,
        summary: alert.summary,
        formattedText,
        deepLink: alert.deepLink ?? '/',
        citations: alert.citations ?? [],
        epistemicGaps: alert.epistemicGaps ?? [],
        sentAt: new Date().toISOString(),
      })
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (secret) {
        const sig = createHmac('sha256', secret).update(payloadBody).digest('hex')
        headers['X-PAPA-Signature-256'] = `sha256=${sig}`
      }
      response = await safeFetch(
        safeUrl,
        {
          method: 'POST',
          headers,
          body: payloadBody,
          signal: AbortSignal.timeout(8_000),
        },
        { allowLoopback: false, allowHttpPublic: false, maxRedirects: 0 },
      )
    }

    const statusCode = response.status
    await response.body?.cancel()

    if (!response.ok) {
      const errMsg = `Kênh nhận trả mã HTTP ${statusCode}.`
      const {
        rows: [saved],
      } = await pool.query<OutboundChannelRow>(
        `UPDATE outbound_channels SET last_error = $3, updated_at = now()
         WHERE id = $1::uuid AND owner_id = $2
         RETURNING id, owner_id, kind, label, target_id, endpoint_url,
           (secret_ciphertext IS NOT NULL)::text AS secret_ciphertext,
           secret_hint, enabled, min_severity, last_sent_at, last_error, created_at, updated_at`,
        [row.id, ownerId, errMsg],
      )
      return {
        ok: false,
        statusCode,
        error: errMsg,
        channel: toPublicChannel({
          ...saved,
          secret_ciphertext: saved.secret_ciphertext === 'true' ? 'present' : null,
        }),
      }
    }

    const {
      rows: [saved],
    } = await pool.query<OutboundChannelRow>(
      `UPDATE outbound_channels SET last_sent_at = now(), last_error = NULL, updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING id, owner_id, kind, label, target_id, endpoint_url,
         (secret_ciphertext IS NOT NULL)::text AS secret_ciphertext,
         secret_hint, enabled, min_severity, last_sent_at, last_error, created_at, updated_at`,
      [row.id, ownerId],
    )
    await notifyOwnerEvent(pool, ownerId, 'outbound', {
      title: `Đã gửi tới ${row.label}`,
      severity: alert.severity,
      payload: { channelId: row.id, kind: row.kind, statusCode },
    }).catch(() => {})

    return {
      ok: true,
      statusCode,
      channel: toPublicChannel({
        ...saved,
        secret_ciphertext: saved.secret_ciphertext === 'true' ? 'present' : null,
      }),
    }
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Outbound delivery failed'
    const encodedSecret = secret ? encodeURIComponent(secret) : null
    const safeMsg = redactSecrets(raw, [secret, encodedSecret]).slice(0, 200)
    const {
      rows: [saved],
    } = await pool.query<OutboundChannelRow>(
      `UPDATE outbound_channels SET last_error = $3, updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING id, owner_id, kind, label, target_id, endpoint_url,
         (secret_ciphertext IS NOT NULL)::text AS secret_ciphertext,
         secret_hint, enabled, min_severity, last_sent_at, last_error, created_at, updated_at`,
      [row.id, ownerId, safeMsg],
    )
    return {
      ok: false,
      error: safeMsg,
      channel: toPublicChannel({
        ...saved,
        secret_ciphertext: saved.secret_ciphertext === 'true' ? 'present' : null,
      }),
    }
  }
}

export async function testOutboundChannel(
  pool: Pool,
  ownerId: string,
  channelId: string,
): Promise<{ ok: boolean; statusCode?: number; error?: string; channel: OutboundChannel } | null> {
  const {
    rows: [row],
  } = await pool.query<OutboundChannelRow>(
    'SELECT * FROM outbound_channels WHERE id = $1::uuid AND owner_id = $2',
    [channelId, ownerId],
  )
  if (!row) return null
  return deliverToSingleChannel(pool, ownerId, row, {
    title: 'Kiểm tra kết nối PAPA v3 Outbound Push',
    summary: `Kênh "${row.label}" đã kết nối thành công. Các cảnh báo đạt ngưỡng ${row.min_severity} sẽ gửi trọn ngữ cảnh tới đây.`,
    severity: row.min_severity,
    whenLabel: new Intl.DateTimeFormat('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      timeZone: 'Asia/Ho_Chi_Minh',
    }).format(new Date()),
    checklist: ['Kiểm tra Bản tin sống trên PAPA', 'Xác nhận ngưỡng độ ưu tiên kênh'],
    deepLink: '/ket-noi',
  })
}

export async function dispatchOutboundAlerts(
  pool: Pool,
  ownerId: string,
  alert: OutboundAlertPayload,
): Promise<{ attempted: number; sent: number }> {
  const { rows } = await pool.query<OutboundChannelRow>(
    'SELECT * FROM outbound_channels WHERE owner_id = $1 AND enabled = true',
    [ownerId],
  )
  const alertRank = SEVERITY_RANK[alert.severity]
  const eligible = rows.filter((r) => alertRank >= SEVERITY_RANK[r.min_severity])
  let sent = 0
  for (const row of eligible) {
    const res = await deliverToSingleChannel(pool, ownerId, row, alert)
    if (res.ok) sent += 1
  }
  return { attempted: eligible.length, sent }
}
