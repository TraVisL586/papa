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
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    fastModel: 'gemini-2.5-flash',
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
      'google/gemini-2.5-flash',
      'anthropic/claude-sonnet-4.5',
      'openai/gpt-4.1-mini',
      'deepseek/deepseek-chat-v3-0324',
    ],
    fastModel: 'google/gemini-2.5-flash',
    notes: 'Một key truy cập hàng trăm model từ nhiều nhà cung cấp.',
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

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

function isPrivateNonLoopbackIp(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (/^10\./.test(host)) return true
  if (/^192\.168\./.test(host)) return true
  if (/^169\.254\./.test(host)) return true
  const m172 = /^172\.(\d+)\./.exec(host)
  if (m172) {
    const second = Number(m172[1])
    if (second >= 16 && second <= 31) return true
  }
  return false
}

/** Validate external/local HTTP(S) URLs for BYOK custom endpoints and MCP HTTP/SSE servers. */
export function validateSafeEndpointUrl(
  rawUrl: string,
  opts: { allowLoopback?: boolean; allowHttpPublic?: boolean } = {},
): string {
  const allowLoopback = opts.allowLoopback ?? true
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new ByokError(400, 'invalid-url', 'URL endpoint không hợp lệ.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ByokError(400, 'invalid-url', 'Chỉ hỗ trợ giao thức http:// hoặc https://.')
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (BLOCKED_HOSTS.has(host) || isPrivateNonLoopbackIp(host)) {
    throw new ByokError(
      400,
      'ssrf-blocked',
      'Endpoint này thuộc dải địa chỉ nội bộ hoặc metadata bị chặn để đảm bảo an toàn.',
    )
  }
  const loopback = isLoopbackHost(host)
  if (loopback && !allowLoopback) {
    throw new ByokError(
      400,
      'loopback-blocked',
      'Không cho phép gọi loopback trong môi trường này.',
    )
  }
  if (!loopback && parsed.protocol === 'http:' && !opts.allowHttpPublic) {
    throw new ByokError(400, 'https-required', 'Endpoint bên ngoài phải dùng https://.')
  }
  return parsed.toString().replace(/\/$/, '')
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

export function buildLanguageModel(input: BuildModelInput): LanguageModel {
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
    return createOpenAI({ baseURL, apiKey }).chat(model)
  }

  if (input.provider === 'ollama') {
    const baseURL = input.baseUrl
      ? validateSafeEndpointUrl(input.baseUrl, { allowLoopback: true })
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
    const baseURL = validateSafeEndpointUrl(input.baseUrl, { allowLoopback: true })
    return createOpenAI({ baseURL, apiKey: input.apiKey?.trim() || 'local' }).chat(model)
  }

  throw new ByokError(400, 'unknown-provider', `Unknown provider: ${String(input.provider)}`)
}

export function hasEnvModelFallback(env: NodeJS.ProcessEnv = process.env): boolean {
  const provider = env.PAPA_AI_PROVIDER ?? 'gateway'
  const model = env.PAPA_AI_MODEL?.trim()
  if (!model) return false
  if (provider === 'google') return Boolean(env.GOOGLE_GENERATIVE_AI_API_KEY?.trim())
  if (provider === 'openai') return Boolean(env.OPENAI_API_KEY?.trim())
  if (provider === 'anthropic') return Boolean(env.ANTHROPIC_API_KEY?.trim())
  if (provider === 'openrouter') return Boolean(env.OPENROUTER_API_KEY?.trim())
  if (provider === 'ollama') return env.NODE_ENV !== 'production'
  if (provider === 'gateway') return Boolean(env.AI_GATEWAY_API_KEY?.trim())
  return false
}

export type ResolvedModel = {
  model: LanguageModel
  provider: string
  modelId: string
  source: 'byok' | 'env'
  fallback?: {
    model: LanguageModel
    provider: string
    modelId: string
  }
}

export async function resolveModelForOwner(
  pool: Pool | null | undefined,
  ownerId: string,
  opts: {
    capability?: 'chat' | 'fast'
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
    const primary = rows.find((r) => r.is_primary) ?? rows[0]
    if (primary) {
      const apiKey = primary.api_key_ciphertext
        ? unsealOwnerSecret(ownerId, `byok:${primary.id}`, primary.api_key_ciphertext, env)
        : null
      const modelId =
        capability === 'fast' && primary.fast_model ? primary.fast_model : primary.default_model
      const model = buildLanguageModel({
        provider: primary.provider,
        model: modelId,
        apiKey,
        baseUrl: primary.base_url,
      })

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
            model: buildLanguageModel({
              provider: fallbackRow.provider,
              model: fbModelId,
              apiKey: fbKey,
              baseUrl: fallbackRow.base_url,
            }),
            provider: fallbackRow.provider,
            modelId: fbModelId,
          }
        } catch {
          fallback = undefined
        }
      }

      return {
        model,
        provider: primary.provider,
        modelId,
        source: 'byok',
        ...(fallback ? { fallback } : {}),
      }
    }
  }

  if (opts.fallbackModelFromEnv && hasEnvModelFallback(env)) {
    return {
      model: opts.fallbackModelFromEnv(),
      provider: env.PAPA_AI_PROVIDER ?? 'gateway',
      modelId: env.PAPA_AI_MODEL?.trim() ?? 'default',
      source: 'env',
    }
  }

  throw new ByokError(
    422,
    'byok-required',
    'Chưa có API key AI nào được cấu hình. Hãy mở Kết nối → BYOK để thêm key Gemini, OpenAI, Anthropic, OpenRouter hoặc Ollama.',
  )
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
      const base =
        input.provider === 'openrouter'
          ? input.baseUrl
            ? validateSafeEndpointUrl(input.baseUrl, { allowLoopback: false })
            : 'https://openrouter.ai/api/v1'
          : input.provider === 'ollama'
            ? input.baseUrl
              ? validateSafeEndpointUrl(input.baseUrl, { allowLoopback: true })
              : 'http://127.0.0.1:11434/v1'
            : validateSafeEndpointUrl(input.baseUrl ?? '', { allowLoopback: true })

      response = await fetch(`${base}/models`, {
        headers: input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {},
        signal: combined,
      })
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
