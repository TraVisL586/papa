import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/** Parse and validate a 32-byte base64url AES-256-GCM key used to seal OAuth refresh tokens. */
export function parseTokenKey(rawKey?: string): Buffer | null {
  const trimmed = rawKey?.trim()
  if (!trimmed) return null
  const key = Buffer.from(trimmed, 'base64url')
  if (!/^[A-Za-z0-9_+/-]{43}=?$/.test(trimmed) || key.length !== 32) return null
  return key
}

/** Seal an OAuth refresh token bound to its owner identifier as AAD. */
export function sealToken(key: Buffer, plaintext: string, aad: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad))
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}

/** Unseal an AES-256-GCM encrypted OAuth refresh token using the owner identifier as AAD. */
export function unsealToken(key: Buffer, stored: string, aad: string): string {
  const bytes = Buffer.from(stored, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
}
