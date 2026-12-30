import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import { OsNotificationIngestSchema, type OsNotificationIngest } from '../../../shared/proactive.ts'
import { transaction } from '../../platform/transaction.mjs'
import { emitLifeSignal } from './signal-bus.ts'

// Deterministic privacy redaction patterns for OTP codes, auth tokens, and API secrets.
const JSON_SECRET_TOKEN_RE =
  /("(?:token|access_token|refresh_token|bot_token|client_secret|webhook_secret|secret|password|apikey|api_key|x-api-key|x-goog-api-key|passcode|authorization)"\s*:\s*")((?:[^"\\]|\\.){4,})(")/gi
const SECRET_TOKEN_RE =
  /(?:(?<![A-Za-z0-9])(?:sk-(?:proj-|or-v1-|ant-)?[A-Za-z0-9_-]{12,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AQ\.[A-Za-z0-9._-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|\d{8,}:[A-Za-z0-9_-]{30,})|\b(?:Bearer\s+[A-Za-z0-9._-]{12,}|(?:token|access_token|refresh_token|bot_token|client_secret|webhook_secret|secret|password|apikey|api_key|x-api-key|x-goog-api-key|passcode|authorization)\s*[:=]\s*(?!"\[REDACTED(?:_SECRET)?\]")[^\s,;]{6,}))/gi
export const OTP_CONTEXT_RE =
  /((?:otp|mã\s*xác\s*(?:nhận|thực)|mã\s*bảo\s*mật|mã\s*đăng\s*nhập|mật\s*khẩu\s*tạm|code|passcode|pin|verification\s*code|2fa)[^\d]{0,16})(\d{3}\s\d{3}|\d{4,8})\b/gi
const STANDALONE_6DIGIT_RE =
  /(?<!\d[\s.,])\b\d{6}\b(?![\s.,]?\d|\s*(?:đ|₫|vnđ|vnd)(?![\p{L}\p{N}_]))/giu

export function redactSensitiveNotificationText(input: string): {
  text: string
  redactedCount: number
} {
  let count = 0
  let out = input

  out = out.replace(/\/bot[^/\s]+/gi, () => {
    count += 1
    return '/bot[REDACTED_SECRET]'
  })

  out = out.replace(
    JSON_SECRET_TOKEN_RE,
    (_match, prefix: string, _val: string, suffix: string) => {
      count += 1
      return `${prefix}[REDACTED_SECRET]${suffix}`
    },
  )

  out = out.replace(SECRET_TOKEN_RE, () => {
    count += 1
    return '[REDACTED_SECRET]'
  })

  out = out.replace(OTP_CONTEXT_RE, (_match, prefix: string) => {
    count += 1
    return `${prefix}[REDACTED_OTP]`
  })

  out = out.replace(STANDALONE_6DIGIT_RE, () => {
    count += 1
    return '[REDACTED_OTP]'
  })

  return { text: out, redactedCount: count }
}

function buildDedupeKey(item: {
  appName: string
  groupLabel?: string | null
  title: string
  bodyPreview: string
  receivedAtIso: string
}): string {
  const minuteBucket = item.receivedAtIso.slice(0, 16)
  return createHash('sha256')
    .update(
      `${item.appName}|${item.groupLabel ?? ''}|${item.title}|${item.bodyPreview}|${minuteBucket}`,
    )
    .digest('hex')
    .slice(0, 40)
}

export async function ingestOsNotifications(
  pool: Pool,
  ownerId: string,
  rawInput: OsNotificationIngest,
  opts: {
    boss?: PgBoss | null
    evaluateGoals?: (ownerId: string, reason: string) => Promise<number>
  } = {},
): Promise<{
  inserted: number
  duplicates: number
  redactedCount: number
  signalId: string | null
  evaluatedGoals: number
}> {
  const parsed = OsNotificationIngestSchema.parse(rawInput)
  let totalRedacted = 0

  const sanitized = parsed.notifications.map((item) => {
    const appRedacted = redactSensitiveNotificationText(item.appName)
    const groupRedacted = item.groupLabel
      ? redactSensitiveNotificationText(item.groupLabel)
      : { text: null, redactedCount: 0 }
    const titleRedacted = redactSensitiveNotificationText(item.title)
    const bodyRedacted = redactSensitiveNotificationText(item.bodyPreview ?? '')
    totalRedacted +=
      appRedacted.redactedCount +
      groupRedacted.redactedCount +
      titleRedacted.redactedCount +
      bodyRedacted.redactedCount
    const receivedAtIso = item.receivedAt ?? new Date().toISOString()
    const dedupeKey =
      item.dedupeKey?.trim() ||
      buildDedupeKey({
        appName: appRedacted.text,
        groupLabel: groupRedacted.text,
        title: titleRedacted.text,
        bodyPreview: bodyRedacted.text,
        receivedAtIso,
      })

    return {
      appName: appRedacted.text,
      groupLabel: groupRedacted.text,
      title: titleRedacted.text,
      bodyPreview: bodyRedacted.text.slice(0, 600),
      receivedAtIso,
      dedupeKey,
    }
  })

  const txResult = await transaction(pool, async (client: PoolClient) => {
    let inserted = 0
    let duplicates = 0
    const insertedTitles: string[] = []
    let firstInsertedDedupeKey: string | null = null

    for (const item of sanitized) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO os_notification_events
           (owner_id, app_name, group_label, title, body_preview, received_at, dedupe_key, processed)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7, false)
         ON CONFLICT (owner_id, dedupe_key) DO NOTHING
         RETURNING id`,
        [
          ownerId,
          item.appName,
          item.groupLabel,
          item.title,
          item.bodyPreview,
          item.receivedAtIso,
          item.dedupeKey,
        ],
      )
      if (res.rowCount && res.rows[0]) {
        inserted += 1
        if (!firstInsertedDedupeKey) firstInsertedDedupeKey = item.dedupeKey
        insertedTitles.push(`${item.appName}: ${item.title}`.slice(0, 120))
      } else {
        duplicates += 1
      }
    }

    let signalId: string | null = null
    if (inserted > 0 && firstInsertedDedupeKey) {
      const { signal } = await emitLifeSignal(
        client,
        {
          ownerId,
          domain: 'os',
          signalType: 'os.notification_received',
          severity: 'attention',
          dedupeKey: `os.notif:${firstInsertedDedupeKey}:${inserted}`,
          payload: {
            count: inserted,
            apps: [...new Set(sanitized.map((s) => s.appName))],
            previews: insertedTitles.slice(0, 4),
          },
        },
        { boss: opts.boss ?? undefined, skipEnqueue: !opts.boss },
      )
      signalId = signal.id
    }

    return { inserted, duplicates, signalId }
  })

  let evaluatedGoals = 0
  if (txResult.inserted > 0 && opts.evaluateGoals) {
    evaluatedGoals = await opts.evaluateGoals(ownerId, 'os.notification_received')
  }

  return {
    inserted: txResult.inserted,
    duplicates: txResult.duplicates,
    redactedCount: totalRedacted,
    signalId: txResult.signalId,
    evaluatedGoals,
  }
}
