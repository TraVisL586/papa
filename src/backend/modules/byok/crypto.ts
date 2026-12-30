import { createHash } from 'node:crypto'
import { parseTokenKey, sealToken, unsealToken } from '../../platform/auth/token-seal.ts'

let cachedDevKey: Buffer | null = null

export function resolveEncryptionKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const fromPapa = parseTokenKey(env.PAPA_ENCRYPTION_KEY)
  if (fromPapa) return fromPapa

  const fromCalendar = parseTokenKey(env.GOOGLE_CALENDAR_TOKEN_KEY)
  if (fromCalendar) return fromCalendar

  if (env.NODE_ENV === 'production') {
    throw new Error(
      'PAPA_ENCRYPTION_KEY (32-byte base64url) is required in production to seal BYOK and MCP secrets.',
    )
  }

  if (!cachedDevKey) {
    const seed = env.SESSION_SECRET?.trim() || 'papa-local-dev-key-do-not-use-in-prod'
    cachedDevKey = createHash('sha256').update(`papa:v2:aes256:${seed}`).digest()
  }
  return cachedDevKey
}

export function sealOwnerSecret(
  ownerId: string,
  scope: string,
  plaintext: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const key = resolveEncryptionKey(env)
  return sealToken(key, plaintext, `${ownerId}:${scope}`)
}

export function unsealOwnerSecret(
  ownerId: string,
  scope: string,
  ciphertext: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const key = resolveEncryptionKey(env)
  return unsealToken(key, ciphertext, `${ownerId}:${scope}`)
}

export function maskSecret(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length <= 4) return '••••'
  return `••••${trimmed.slice(-4)}`
}

const JSON_SECRET_PATTERN =
  /("(?:token|access_token|refresh_token|bot_token|client_secret|webhook_secret|secret|password|apikey|api_key|x-api-key|x-goog-api-key|passcode|authorization)"\s*:\s*")((?:[^"\\]|\\.){4,})(")/gi

const SECRET_PATTERN =
  /(?:(?<![A-Za-z0-9])(?:sk-(?:proj-|or-v1-|ant-)?[A-Za-z0-9_-]{12,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AQ\.[A-Za-z0-9._-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|\d{8,}:[A-Za-z0-9_-]{30,})|\b(?:Bearer\s+[A-Za-z0-9._-]{12,}|(?:token|access_token|refresh_token|bot_token|client_secret|webhook_secret|secret|password|apikey|api_key|x-api-key|x-goog-api-key|passcode|authorization)\s*[:=]\s*(?!"\[REDACTED(?:_SECRET)?\]")[^\s,;]{6,}))/gi

export function redactSecrets(
  text: string,
  secrets: readonly (string | null | undefined)[],
): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.trim().length >= 6) {
      const trimmed = secret.trim()
      out = out.split(trimmed).join('[REDACTED]')
      const encoded = encodeURIComponent(trimmed)
      if (encoded !== trimmed) {
        out = out.split(encoded).join('[REDACTED]')
      }
    }
  }
  return out
    .replace(/\/bot[^/\s]+/gi, '/bot[REDACTED]')
    .replace(JSON_SECRET_PATTERN, '$1[REDACTED]$3')
    .replace(SECRET_PATTERN, '[REDACTED]')
}
