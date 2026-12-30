import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import type { LanguageModel } from 'ai'
import type { Pool } from 'pg'
import { z } from 'zod'
import { resilientStream } from '../agent/harness/resilient-stream.ts'
import { maskSecret, redactSecrets, sealOwnerSecret, unsealOwnerSecret } from './crypto.ts'

export const PROVIDER_KINDS = [
  'google',
  'openai',
  'anthropic',
  'openrouter',
  'ollama',
  'openai_compatible',
] as const

export const ProviderKindSchema = z.enum(PROVIDER_KINDS)
export type ProviderKind = z.infer<typeof ProviderKindSchema>

export class ByokError extends Error {
  statusCode: number
  code: string

  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.name = 'ByokError'
    this.statusCode = statusCode
    this.code = code
  }
}

export type ProviderCatalogEntry = {
  id: ProviderKind
  label: string
  requiresKey: boolean
  defaultBaseUrl: string | null
  suggestedModels: readonly string[]
  fastModel: string
  notes: string
}

export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    id: 'google',
    label: 'Google Gemini',
    requiresKey: true,
    defaultBaseUrl: null,
    suggestedModels: [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite-preview',
      'gemini-2.5-flash',
      'gemini-2.5-pro',
    ],
    fastModel: 'gemini-3.5-flash-lite',
    notes: 'Khởi đầu nhanh, miễn phí tier rộng, hỗ trợ streaming & tool calling tốt.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    requiresKey: true,
    defaultBaseUrl: null,
    suggestedModels: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini'],
    fastModel: 'gpt-4.1-mini',
    notes: 'Dùng Responses API chính thức, tool calling ổn định.',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    requiresKey: true,
    defaultBaseUrl: null,
    suggestedModels: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
    fastModel: 'claude-haiku-4-5',
    notes: 'Chất lượng suy luận và gọi công cụ MCP đa bước cao.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    requiresKey: true,
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    suggestedModels: [
      'nvidia/nemotron-3.5-super-vl:free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      'google/gemini-2.5-flash',
      'anthropic/claude-sonnet-4.5',
      'openai/gpt-4.1-mini',
      'deepseek/deepseek-chat-v3-0324',
    ],
    fastModel: 'nvidia/nemotron-3.5-super-vl:free',
    notes:
      'Một key truy cập cả model miễn phí (:free) lẫn model trả phí (OpenAI, Claude, Gemini, DeepSeek). Đã benchmark với nemotron-3.5-super-vl:free.',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    requiresKey: false,
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    suggestedModels: ['qwen2.5:7b', 'llama3.2:8b', 'gemma3:4b'],
    fastModel: 'qwen2.5:7b',
    notes: 'Chạy 100% cục bộ, miễn phí, dữ liệu không rời máy bạn.',
  },
  {
    id: 'openai_compatible',
    label: 'OpenAI-Compatible (Custom URL)',
    requiresKey: false,
    defaultBaseUrl: null,
    suggestedModels: ['llama-3.3-70b-versatile', 'qwen3-32b'],
    fastModel: 'llama-3.1-8b-instant',
    notes: 'Kết nối Groq, LM Studio, vLLM, LiteLLM hoặc endpoint tự host.',
  },
] as const

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  '0.0.0.0',
  '::',
])

export function defaultAllowLoopback(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'production' || env.PAPA_ALLOW_LOOPBACK_ENDPOINTS === '1'
}

function parseIpv4Bytes(ip: string): number[] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const bytes: number[] = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    const num = Number(part)
    if (num < 0 || num > 255) return null
    bytes.push(num)
  }
  return bytes
}

function expandIpv6Groups(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '')
  const zoneIdx = ip.indexOf('%')
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx)
  if (!ip.includes(':')) return null

  const v4TailMatch = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
  let tailGroups: number[] = []
  if (v4TailMatch) {
    const v4Bytes = parseIpv4Bytes(v4TailMatch[2])
    if (!v4Bytes) return null
    tailGroups = [(v4Bytes[0] << 8) | v4Bytes[1], (v4Bytes[2] << 8) | v4Bytes[3]]
    ip = v4TailMatch[1].replace(/:$/, '')
    if (v4TailMatch[1].endsWith('::')) ip = `${v4TailMatch[1]}`
  }

  const parts = ip.split('::')
  if (parts.length > 2) return null
  const left = parts[0] ? parts[0].split(':').filter(Boolean) : []
  const right = parts.length === 2 && parts[1] ? parts[1].split(':').filter(Boolean) : []

  const parseGroup = (g: string): number | null => {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    return parseInt(g, 16)
  }

  const leftNums: number[] = []
  for (const g of left) {
    const n = parseGroup(g)
    if (n === null) return null
    leftNums.push(n)
  }
  const rightNums: number[] = []
  for (const g of right) {
    const n = parseGroup(g)
    if (n === null) return null
    rightNums.push(n)
  }

  if (parts.length === 1) {
    const all = [...leftNums, ...tailGroups]
    return all.length === 8 ? all : null
  }
  const missing = 8 - leftNums.length - rightNums.length - tailGroups.length
  if (missing < 0) return null
  return [...leftNums, ...new Array<number>(missing).fill(0), ...rightNums, ...tailGroups]
}

function expandIpv6MappedIpv4(ip: string): string | null {
  const groups = expandIpv6Groups(ip)
  if (!groups) return null
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return `${(groups[6] >> 8) & 0xff}.${groups[6] & 0xff}.${(groups[7] >> 8) & 0xff}.${groups[7] & 0xff}`
  }
  return null
}

function isLoopbackIpOrHost(rawHost: string): boolean {
  const host = rawHost
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (host === 'localhost' || host === '::1') return true
  const groups = expandIpv6Groups(host)
  if (groups && groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true
  const mapped = expandIpv6MappedIpv4(host)
  const ipv4 = parseIpv4Bytes(mapped ?? host)
  return Boolean(ipv4 && ipv4[0] === 127)
}

export function isBlockedIpAddress(rawIp: string, allowLoopback: boolean): boolean {
  const host = rawIp.toLowerCase().replace(/^\[|\]$/g, '')
  const mapped = expandIpv6MappedIpv4(host)
  const candidate = mapped ?? host
  const family = isIP(candidate)

  if (family === 4) {
    const b = parseIpv4Bytes(candidate)
    if (!b) return true
    const [a, c] = b
    if (a === 0) return true // 0.0.0.0/8
    if (a === 10) return true // 10.0.0.0/8
    if (a === 100 && c >= 64 && c <= 127) return true // 100.64.0.0/10 CGNAT
    if (a === 127) return !allowLoopback // 127.0.0.0/8 loopback
    if (a === 169 && c === 254) return true // 169.254.0.0/16 link-local / metadata
    if (a === 172 && c >= 16 && c <= 31) return true // 172.16.0.0/12
    if (a === 192 && c === 0 && b[2] === 0) return true // 192.0.0.0/24
    if (a === 192 && c === 168) return true // 192.168.0.0/16
    if (a === 198 && (c === 18 || c === 19)) return true // 198.18.0.0/15
    if (a >= 224) return true // multicast / reserved
    return false
  }

  if (family === 6) {
    const groups = expandIpv6Groups(host)
    if (!groups) return true
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
    const firstSixZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0
    if (firstSixZero && g6 === 0 && g7 === 0) return true // ::
    if (firstSixZero && g6 === 0 && g7 === 1) return !allowLoopback // ::1
    if (firstSixZero) return true // IPv4-compatible IPv6 (::a.b.c.d / ::xxxx:xxxx)
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true // NAT64 64:ff9b::/96
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true // Local-use NAT64 64:ff9b:1::/48
    if (g0 === 0x2002) return true // 6to4 2002::/16
    if (g0 === 0x2001 && g1 === 0x0000) return true // Teredo 2001:0000::/32
    if ((g0 & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
    if ((g0 & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
    if ((g0 & 0xff00) === 0xff00) return true // ff00::/8 multicast
    return false
  }

  return true
}

/** Validate external/local HTTP(S) URLs for BYOK custom endpoints, MCP servers, and ICS feeds. */
export function validateSafeEndpointUrl(
  rawUrl: string,
  opts: { allowLoopback?: boolean; allowHttpPublic?: boolean } = {},
): string {
  const allowLoopback = opts.allowLoopback ?? defaultAllowLoopback()
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new ByokError(400, 'invalid-url', 'URL endpoint không hợp lệ.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ByokError(400, 'invalid-url', 'Chỉ hỗ trợ giao thức http:// hoặc https://.')
  }
  if (parsed.username || parsed.password) {
    throw new ByokError(
      400,
      'url-credentials-blocked',
      'URL endpoint không được chứa thông tin đăng nhập nhúng.',
    )
  }
  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const host = rawHost.replace(/\.+$/, '')
  if (rawHost !== host) {
    throw new ByokError(
      400,
      'ssrf-blocked',
      'Tên miền có dấu chấm ở cuối bị chặn để đảm bảo an toàn.',
    )
  }
  if (!host || BLOCKED_HOSTS.has(host) || host.endsWith('.internal') || host.endsWith('.local')) {
    if (!(host.endsWith('.local') && allowLoopback)) {
      throw new ByokError(
        400,
        'ssrf-blocked',
        'Endpoint này thuộc dải địa chỉ nội bộ hoặc metadata bị chặn để đảm bảo an toàn.',
      )
    }
  }
  const loopback = isLoopbackIpOrHost(host)
  if (loopback && !allowLoopback) {
    throw new ByokError(
      400,
      'loopback-blocked',
      'Không cho phép gọi loopback trong môi trường này.',
    )
  }
  if (isIP(host) && isBlockedIpAddress(host, allowLoopback)) {
    throw new ByokError(
      400,
      'ssrf-blocked',
      'Endpoint này thuộc dải địa chỉ nội bộ hoặc metadata bị chặn để đảm bảo an toàn.',
    )
  }
  if (!loopback && parsed.protocol === 'http:' && !opts.allowHttpPublic) {
    throw new ByokError(400, 'https-required', 'Endpoint bên ngoài phải dùng https://.')
  }
  return parsed.toString().replace(/\/$/, '')
}

export async function assertSafeResolvedHost(
  urlStr: string,
  opts: { allowLoopback?: boolean } = {},
): Promise<void> {
  const allowLoopback = opts.allowLoopback ?? defaultAllowLoopback()
  const parsed = new URL(urlStr)
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (host === 'localhost') {
    if (!allowLoopback) {
      throw new ByokError(400, 'loopback-blocked', 'Không cho phép gọi loopback.')
    }
    return
  }
  if (isIP(host)) {
    if (isBlockedIpAddress(host, allowLoopback)) {
      throw new ByokError(400, 'ssrf-blocked', 'Địa chỉ IP nội bộ hoặc metadata bị chặn.')
    }
    return
  }
  const records = await dnsLookup(host, { all: true })
  if (!records.length) {
    throw new ByokError(400, 'dns-lookup-failed', 'Không phân giải được tên miền endpoint.')
  }
  for (const record of records) {
    if (isBlockedIpAddress(record.address, allowLoopback)) {
      throw new ByokError(
        400,
        'ssrf-blocked',
        'Tên miền trỏ về địa chỉ nội bộ hoặc metadata bị chặn.',
      )
    }
  }
}

const SAFE_CROSS_ORIGIN_REDIRECT_HEADERS = new Set([
  'accept',
  'accept-language',
  'content-type',
  'user-agent',
  'cache-control',
  'if-none-match',
  'if-modified-since',
])

export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: {
    allowLoopback?: boolean
    allowHttpPublic?: boolean
    maxRedirects?: number
    sameOriginRedirectsOnly?: boolean
  } = {},
): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? 3
  let currentUrl = validateSafeEndpointUrl(rawUrl, opts)
  let currentInit: RequestInit = init
  let currentOrigin = new URL(currentUrl).origin
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertSafeResolvedHost(currentUrl, opts)
    const response = await fetch(currentUrl, { ...currentInit, redirect: 'manual' })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || hop === maxRedirects) {
        throw new ByokError(400, 'redirect-blocked', 'Quá nhiều chuyển hướng hoặc thiếu Location.')
      }
      const nextUrl = validateSafeEndpointUrl(new URL(location, currentUrl).toString(), opts)
      const nextOrigin = new URL(nextUrl).origin
      if (nextOrigin !== currentOrigin) {
        if (opts.sameOriginRedirectsOnly) {
          throw new ByokError(
            400,
            'cross-origin-redirect-blocked',
            'Chuyển hướng sang miền khác bị chặn để bảo vệ thông tin xác thực.',
          )
        }
        if (currentInit.headers) {
          const incoming = new Headers(currentInit.headers)
          const sanitizedHeaders = new Headers()
          incoming.forEach((value, key) => {
            if (SAFE_CROSS_ORIGIN_REDIRECT_HEADERS.has(key.toLowerCase())) {
              sanitizedHeaders.set(key, value)
            }
          })
          currentInit = { ...currentInit, headers: sanitizedHeaders }
        }
      }
      currentUrl = nextUrl
      currentOrigin = nextOrigin
      continue
    }
    return response
  }
  throw new ByokError(400, 'redirect-blocked', 'Chuyển hướng bị chặn.')
}

export const CreateByokProviderSchema = z
  .object({
    provider: ProviderKindSchema,
    label: z.string().trim().min(1).max(80),
    baseUrl: z.string().trim().max(400).nullable().optional(),
    apiKey: z.string().trim().max(500).nullable().optional(),
    defaultModel: z.string().trim().min(1).max(120),
    fastModel: z.string().trim().max(120).nullable().optional(),
    isPrimary: z.boolean().optional(),
    isFallback: z.boolean().optional(),
  })
  .strict()

export const UpdateByokProviderSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    baseUrl: z.string().trim().max(400).nullable().optional(),
    apiKey: z.string().trim().max(500).nullable().optional(),
    defaultModel: z.string().trim().min(1).max(120).optional(),
    fastModel: z.string().trim().max(120).nullable().optional(),
    isPrimary: z.boolean().optional(),
    isFallback: z.boolean().optional(),
  })
  .strict()

export type ByokProviderRow = {
  id: string
  owner_id: string
  provider: ProviderKind
  label: string
  base_url: string | null
  api_key_ciphertext: string | null
  key_hint: string | null
  default_model: string
  fast_model: string | null
  is_primary: boolean
  is_fallback: boolean
  last_verified_at: Date | null
  last_latency_ms: number | null
  last_error: string | null
  created_at: Date
  updated_at: Date
}

export type PublicByokProvider = {
  id: string
  provider: ProviderKind
  label: string
  baseUrl: string | null
  hasApiKey: boolean
  keyHint: string | null
  defaultModel: string
  fastModel: string | null
  isPrimary: boolean
  isFallback: boolean
  lastVerifiedAt: string | null
  lastLatencyMs: number | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export function toPublicProvider(row: ByokProviderRow): PublicByokProvider {
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    baseUrl: row.base_url,
    hasApiKey: Boolean(row.api_key_ciphertext),
    keyHint: row.key_hint,
    defaultModel: row.default_model,
    fastModel: row.fast_model,
    isPrimary: row.is_primary,
    isFallback: row.is_fallback,
    lastVerifiedAt: row.last_verified_at ? row.last_verified_at.toISOString() : null,
    lastLatencyMs: row.last_latency_ms,
    lastError: row.last_error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

export type BuildModelInput = {
  provider: ProviderKind
  model: string
  apiKey?: string | null
  baseUrl?: string | null
}

export function createOpenRouterFreeNoReasoningFetch(
  baseFetch: typeof fetch,
  opts: { reasoningEnabled?: boolean } = {},
): typeof fetch {
  const reasoningEnabled = opts.reasoningEnabled === true
  return async (input, init) => {
    if (
      init &&
      (!init.method || init.method.toUpperCase() === 'POST') &&
      typeof init.body === 'string'
    ) {
      try {
        const parsed = JSON.parse(init.body) as Record<string, unknown>
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsed.reasoning = { enabled: reasoningEnabled }
          return baseFetch(input, { ...init, body: JSON.stringify(parsed) })
        }
      } catch {
        // Leave non-JSON bodies untouched.
      }
    }
    return baseFetch(input, init)
  }
}

export function buildLanguageModel(
  input: BuildModelInput,
  opts: { reasoningEnabled?: boolean } = {},
): LanguageModel {
  const model = input.model.trim()
  if (!model) throw new ByokError(400, 'missing-model', 'Model ID is required')

  if (input.provider === 'google') {
    const apiKey = input.apiKey?.trim()
    if (!apiKey) throw new ByokError(422, 'missing-api-key', 'Google API key is required')
    return resilientStream(createGoogleGenerativeAI({ apiKey })(model), 10_000, () =>
      console.info(JSON.stringify({ event: 'google_stream_fallback', model })),
    )
  }

  if (input.provider === 'openai') {
    const apiKey = input.apiKey?.trim()
    if (!apiKey) throw new ByokError(422, 'missing-api-key', 'OpenAI API key is required')
    return createOpenAI({ apiKey }).responses(model)
  }

  if (input.provider === 'anthropic') {
    const apiKey = input.apiKey?.trim()
    if (!apiKey) throw new ByokError(422, 'missing-api-key', 'Anthropic API key is required')
    return createAnthropic({ apiKey })(model)
  }

  if (input.provider === 'openrouter') {
    const apiKey = input.apiKey?.trim()
    if (!apiKey) throw new ByokError(422, 'missing-api-key', 'OpenRouter API key is required')
    const baseURL = input.baseUrl
      ? validateSafeEndpointUrl(input.baseUrl, { allowLoopback: false })
      : 'https://openrouter.ai/api/v1'
    const openRouterFetch = model.endsWith(':free')
      ? createOpenRouterFreeNoReasoningFetch(fetch, { reasoningEnabled: opts.reasoningEnabled })
      : undefined
    return createOpenAI({
      baseURL,
      apiKey,
      ...(openRouterFetch ? { fetch: openRouterFetch } : {}),
    }).chat(model)
  }

  if (input.provider === 'ollama') {
    const baseURL = input.baseUrl
      ? validateSafeEndpointUrl(input.baseUrl, { allowLoopback: defaultAllowLoopback() })
      : 'http://127.0.0.1:11434/v1'
    return createOpenAI({ baseURL, apiKey: input.apiKey?.trim() || 'ollama' }).chat(model)
  }

  if (input.provider === 'openai_compatible') {
    if (!input.baseUrl?.trim()) {
      throw new ByokError(
        400,
        'missing-base-url',
        'Base URL is required for openai_compatible provider',
      )
    }
    const baseURL = validateSafeEndpointUrl(input.baseUrl, {
      allowLoopback: defaultAllowLoopback(),
    })
    return createOpenAI({ baseURL, apiKey: input.apiKey?.trim() || 'local' }).chat(model)
  }

  throw new ByokError(400, 'unknown-provider', `Unknown provider: ${String(input.provider)}`)
}

export const DEFAULT_OPENROUTER_FREE_MODEL = 'nvidia/nemotron-3.5-super-vl:free'

export function resolveEnvFallbackMeta(
  env: NodeJS.ProcessEnv = process.env,
): { provider: ProviderKind | 'gateway'; modelId: string } | null {
  const explicitProvider = env.PAPA_AI_PROVIDER?.trim()
  const explicitModel = env.PAPA_AI_MODEL?.trim()
  if (explicitModel) {
    const provider = (explicitProvider || 'gateway') as ProviderKind | 'gateway'
    if (provider === 'google' && env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()) {
      return { provider, modelId: explicitModel }
    }
    if (provider === 'openai' && env.OPENAI_API_KEY?.trim()) {
      return { provider, modelId: explicitModel }
    }
    if (provider === 'anthropic' && env.ANTHROPIC_API_KEY?.trim()) {
      return { provider, modelId: explicitModel }
    }
    if (provider === 'openrouter' && env.OPENROUTER_API_KEY?.trim()) {
      return { provider, modelId: explicitModel }
    }
    if (provider === 'ollama' && env.NODE_ENV !== 'production') {
      return { provider, modelId: explicitModel }
    }
    if (provider === 'gateway' && env.AI_GATEWAY_API_KEY?.trim()) {
      return { provider, modelId: explicitModel }
    }
    return null
  }
  if (!explicitProvider && env.OPENROUTER_API_KEY?.trim()) {
    return { provider: 'openrouter', modelId: DEFAULT_OPENROUTER_FREE_MODEL }
  }
  if (explicitProvider === 'openrouter' && env.OPENROUTER_API_KEY?.trim()) {
    return { provider: 'openrouter', modelId: DEFAULT_OPENROUTER_FREE_MODEL }
  }
  return null
}

export function hasEnvModelFallback(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveEnvFallbackMeta(env) !== null
}

export type ResolvedModel = {
  model: LanguageModel
  provider: string
  modelId: string
  source: 'byok' | 'env'
  secretValues?: string[]
  fallback?: {
    model: LanguageModel
    provider: string
    modelId: string
    secretValues?: string[]
  }
}

export async function resolveModelForOwner(
  pool: Pool | null | undefined,
  ownerId: string,
  opts: {
    capability?: 'chat' | 'fast'
    reasoningEnabled?: boolean
    env?: NodeJS.ProcessEnv
    fallbackModelFromEnv?: () => LanguageModel
  } = {},
): Promise<ResolvedModel> {
  const env = opts.env ?? process.env
  const capability = opts.capability ?? 'chat'

  if (pool) {
    const { rows } = await pool.query<ByokProviderRow>(
      `SELECT id, owner_id, provider, label, base_url, api_key_ciphertext, key_hint,
         default_model, fast_model, is_primary, is_fallback, last_verified_at,
         last_latency_ms, last_error, created_at, updated_at
       FROM owner_ai_providers
       WHERE owner_id = $1
       ORDER BY is_primary DESC, is_fallback DESC, updated_at DESC
       LIMIT 4`,
      [ownerId],
    )
    const candidates = [
      ...(rows.find((r) => r.is_primary) ? [rows.find((r) => r.is_primary)!] : []),
      ...rows.filter((r) => !r.is_primary),
    ]
    let resolvedPrimary: {
      row: ByokProviderRow
      model: LanguageModel
      modelId: string
      apiKey: string | null
    } | null = null
    for (const candidate of candidates) {
      try {
        const apiKey = candidate.api_key_ciphertext
          ? unsealOwnerSecret(ownerId, `byok:${candidate.id}`, candidate.api_key_ciphertext, env)
          : null
        const modelId =
          capability === 'fast' && candidate.fast_model
            ? candidate.fast_model
            : candidate.default_model
        const model = buildLanguageModel(
          {
            provider: candidate.provider,
            model: modelId,
            apiKey,
            baseUrl: candidate.base_url,
          },
          { reasoningEnabled: opts.reasoningEnabled },
        )
        resolvedPrimary = { row: candidate, model, modelId, apiKey }
        break
      } catch {
        continue
      }
    }
    if (resolvedPrimary) {
      const primary = resolvedPrimary.row
      const fallbackRow =
        rows.find((r) => r.id !== primary.id && r.is_fallback) ??
        rows.find((r) => r.id !== primary.id)
      let fallback: ResolvedModel['fallback']
      if (fallbackRow) {
        try {
          const fbKey = fallbackRow.api_key_ciphertext
            ? unsealOwnerSecret(
                ownerId,
                `byok:${fallbackRow.id}`,
                fallbackRow.api_key_ciphertext,
                env,
              )
            : null
          const fbModelId =
            capability === 'fast' && fallbackRow.fast_model
              ? fallbackRow.fast_model
              : fallbackRow.default_model
          fallback = {
            model: buildLanguageModel(
              {
                provider: fallbackRow.provider,
                model: fbModelId,
                apiKey: fbKey,
                baseUrl: fallbackRow.base_url,
              },
              { reasoningEnabled: opts.reasoningEnabled },
            ),
            provider: fallbackRow.provider,
            modelId: fbModelId,
            secretValues: fbKey ? [fbKey] : [],
          }
        } catch {
          fallback = undefined
        }
      }

      return {
        model: resolvedPrimary.model,
        provider: primary.provider,
        modelId: resolvedPrimary.modelId,
        source: 'byok',
        secretValues: resolvedPrimary.apiKey ? [resolvedPrimary.apiKey] : [],
        ...(fallback ? { fallback } : {}),
      }
    }
  }

  if (opts.fallbackModelFromEnv && hasEnvModelFallback(env)) {
    const meta = resolveEnvFallbackMeta(env)
    return {
      model: opts.fallbackModelFromEnv(),
      provider: meta?.provider ?? env.PAPA_AI_PROVIDER ?? 'gateway',
      modelId: meta?.modelId ?? env.PAPA_AI_MODEL?.trim() ?? 'default',
      source: 'env',
    }
  }

  throw new ByokError(
    422,
    'byok-required',
    'Chưa có API key AI nào được cấu hình. Hãy mở Kết nối → BYOK để thêm key Gemini, OpenAI, Anthropic, OpenRouter hoặc Ollama.',
  )
}

export async function listOwnerAllApiKeys(
  pool: Pool | null | undefined,
  ownerId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  if (!pool) return []
  try {
    const { rows } = await pool.query<{ id: string; api_key_ciphertext: string }>(
      `SELECT id, api_key_ciphertext
       FROM owner_ai_providers
       WHERE owner_id = $1 AND api_key_ciphertext IS NOT NULL
       ORDER BY is_primary DESC, is_fallback DESC, updated_at DESC
       LIMIT 10`,
      [ownerId],
    )
    const keys: string[] = []
    for (const row of rows) {
      try {
        const key = unsealOwnerSecret(ownerId, `byok:${row.id}`, row.api_key_ciphertext, env).trim()
        if (key && !keys.includes(key)) keys.push(key)
      } catch {
        // Ignore entries that fail to unseal under the active encryption key.
      }
    }
    return keys
  } catch (err) {
    const pgCode = (err as { code?: string })?.code
    if (pgCode === '42P01') return []
    throw err
  }
}

export async function listOwnerGoogleApiKeys(
  pool: Pool | null | undefined,
  ownerId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  if (!pool) return []
  try {
    const { rows } = await pool.query<{ id: string; api_key_ciphertext: string }>(
      `SELECT id, api_key_ciphertext
       FROM owner_ai_providers
       WHERE owner_id = $1 AND provider = 'google' AND api_key_ciphertext IS NOT NULL
       ORDER BY is_primary DESC, is_fallback DESC, updated_at DESC
       LIMIT 5`,
      [ownerId],
    )
    const keys: string[] = []
    for (const row of rows) {
      try {
        const key = unsealOwnerSecret(ownerId, `byok:${row.id}`, row.api_key_ciphertext, env).trim()
        if (key && !keys.includes(key)) keys.push(key)
      } catch {
        // Ignore entries that fail to unseal under the active encryption key.
      }
    }
    return keys
  } catch (err) {
    const pgCode = (err as { code?: string })?.code
    if (pgCode === '42P01') return []
    throw err
  }
}

export function prepareSecretForStorage(
  ownerId: string,
  providerId: string,
  rawKey: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { ciphertext: string | null; keyHint: string | null } {
  const trimmed = rawKey?.trim()
  if (!trimmed) return { ciphertext: null, keyHint: null }
  return {
    ciphertext: sealOwnerSecret(ownerId, `byok:${providerId}`, trimmed, env),
    keyHint: maskSecret(trimmed),
  }
}

export async function verifyProviderConnection(
  input: {
    provider: ProviderKind
    model: string
    apiKey: string | null
    baseUrl: string | null
  },
  signal?: AbortSignal,
): Promise<{ ok: boolean; latencyMs: number; model: string; errorCode?: string; error?: string }> {
  const startedAt = performance.now()
  const timeout = AbortSignal.timeout(8_000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout

  try {
    let response: Response
    if (input.provider === 'google') {
      if (!input.apiKey) {
        return {
          ok: false,
          latencyMs: 0,
          model: input.model,
          errorCode: 'missing-api-key',
          error: 'Thiếu API key Google Gemini.',
        }
      }
      response = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        headers: { 'x-goog-api-key': input.apiKey },
        signal: combined,
      })
    } else if (input.provider === 'anthropic') {
      if (!input.apiKey) {
        return {
          ok: false,
          latencyMs: 0,
          model: input.model,
          errorCode: 'missing-api-key',
          error: 'Thiếu API key Anthropic.',
        }
      }
      response = await fetch('https://api.anthropic.com/v1/models', {
        headers: {
          'x-api-key': input.apiKey,
          'anthropic-version': '2023-06-01',
        },
        signal: combined,
      })
    } else if (input.provider === 'openai') {
      if (!input.apiKey) {
        return {
          ok: false,
          latencyMs: 0,
          model: input.model,
          errorCode: 'missing-api-key',
          error: 'Thiếu API key OpenAI.',
        }
      }
      response = await fetch('https://api.openai.com/v1/models', {
        headers: { authorization: `Bearer ${input.apiKey}` },
        signal: combined,
      })
    } else {
      const allowLoopback =
        input.provider === 'ollama' || input.provider === 'openai_compatible'
          ? defaultAllowLoopback()
          : false
      const base =
        input.provider === 'openrouter'
          ? input.baseUrl
            ? validateSafeEndpointUrl(input.baseUrl, { allowLoopback: false })
            : 'https://openrouter.ai/api/v1'
          : input.provider === 'ollama'
            ? input.baseUrl
              ? validateSafeEndpointUrl(input.baseUrl, { allowLoopback })
              : 'http://127.0.0.1:11434/v1'
            : validateSafeEndpointUrl(input.baseUrl ?? '', { allowLoopback })

      response = await safeFetch(
        `${base}/models`,
        {
          headers: input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {},
          signal: combined,
        },
        { allowLoopback },
      )
    }

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt))
    await response.body?.cancel()

    if (!response.ok) {
      return {
        ok: false,
        latencyMs,
        model: input.model,
        errorCode: `http-${response.status}`,
        error: `Nhà cung cấp trả mã HTTP ${response.status}. Kiểm tra lại API key hoặc URL.`,
      }
    }
    return { ok: true, latencyMs, model: input.model }
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt))
    const rawMsg = err instanceof Error ? err.message : 'Network error'
    return {
      ok: false,
      latencyMs,
      model: input.model,
      errorCode: 'connection-failed',
      error: redactSecrets(rawMsg, [input.apiKey]).slice(0, 200),
    }
  }
}
