import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { unsealOwnerSecret } from './crypto.ts'
import {
  ByokError,
  CreateByokProviderSchema,
  PROVIDER_CATALOG,
  UpdateByokProviderSchema,
  defaultAllowLoopback,
  prepareSecretForStorage,
  resolveEnvFallbackMeta,
  toPublicProvider,
  validateSafeEndpointUrl,
  verifyProviderConnection,
  type ByokProviderRow,
} from './providers.ts'

const idParamSchema = z.object({ id: z.string().uuid() })

function sendByokError(reply: FastifyReply, error: unknown) {
  if (error instanceof ByokError) {
    return reply.code(error.statusCode).send({ code: error.code, error: error.message })
  }
  throw error
}

export function registerByokModule(
  app: FastifyInstance,
  options: {
    pool: Pool | null | undefined
    resolveOwnerId: (request: FastifyRequest, reply: FastifyReply) => string
  },
) {
  const { pool, resolveOwnerId } = options

  app.get('/api/byok/providers', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const fallbackMeta = resolveEnvFallbackMeta()
    if (!pool) {
      return {
        providers: [],
        catalog: PROVIDER_CATALOG,
        serverFallbackAvailable: fallbackMeta !== null,
        serverFallbackProvider: fallbackMeta?.provider ?? null,
        serverFallbackModel: fallbackMeta?.modelId ?? null,
      }
    }
    const { rows } = await pool.query<ByokProviderRow>(
      `SELECT id, owner_id, provider, label, base_url, api_key_ciphertext, key_hint,
         default_model, fast_model, is_primary, is_fallback, last_verified_at,
         last_latency_ms, last_error, created_at, updated_at
       FROM owner_ai_providers
       WHERE owner_id = $1
       ORDER BY is_primary DESC, is_fallback DESC, created_at ASC`,
      [ownerId],
    )
    return {
      providers: rows.map(toPublicProvider),
      catalog: PROVIDER_CATALOG,
      serverFallbackAvailable: fallbackMeta !== null,
      serverFallbackProvider: fallbackMeta?.provider ?? null,
      serverFallbackModel: fallbackMeta?.modelId ?? null,
    }
  })

  app.post('/api/byok/providers', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const parsed = CreateByokProviderSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-provider', error: 'Thông tin nhà cung cấp AI không hợp lệ.' })
    }
    const input = parsed.data
    const meta = PROVIDER_CATALOG.find((c) => c.id === input.provider)
    if (meta?.requiresKey && !input.apiKey?.trim()) {
      return reply
        .code(400)
        .send({ code: 'api-key-required', error: `${meta.label} yêu cầu nhập API key.` })
    }

    let safeBaseUrl: string | null = null
    try {
      if (input.baseUrl?.trim()) {
        safeBaseUrl = validateSafeEndpointUrl(input.baseUrl, {
          allowLoopback:
            (input.provider === 'ollama' || input.provider === 'openai_compatible') &&
            defaultAllowLoopback(),
        })
      } else if (input.provider === 'openai_compatible') {
        throw new ByokError(
          400,
          'base-url-required',
          'Vui lòng nhập Base URL cho nhà cung cấp OpenAI-Compatible.',
        )
      }
    } catch (error) {
      return sendByokError(reply, error)
    }

    const id = randomUUID()
    const { ciphertext, keyHint } = prepareSecretForStorage(ownerId, id, input.apiKey)

    const saved = await transaction(pool, async (client: PoolClient) => {
      const {
        rows: [countRow],
      } = await client.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM owner_ai_providers WHERE owner_id = $1',
        [ownerId],
      )
      const isPrimary = input.isPrimary === true || (countRow?.total ?? 0) === 0
      const isFallback = !isPrimary && input.isFallback === true

      if (isPrimary) {
        await client.query(
          'UPDATE owner_ai_providers SET is_primary = false, updated_at = now() WHERE owner_id = $1 AND is_primary',
          [ownerId],
        )
      }
      if (isFallback) {
        await client.query(
          'UPDATE owner_ai_providers SET is_fallback = false, updated_at = now() WHERE owner_id = $1 AND is_fallback',
          [ownerId],
        )
      }

      const {
        rows: [row],
      } = await client.query<ByokProviderRow>(
        `INSERT INTO owner_ai_providers
           (id, owner_id, provider, label, base_url, api_key_ciphertext, key_hint,
            default_model, fast_model, is_primary, is_fallback)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, owner_id, provider, label, base_url, api_key_ciphertext, key_hint,
           default_model, fast_model, is_primary, is_fallback, last_verified_at,
           last_latency_ms, last_error, created_at, updated_at`,
        [
          id,
          ownerId,
          input.provider,
          input.label,
          safeBaseUrl,
          ciphertext,
          keyHint,
          input.defaultModel,
          input.fastModel?.trim() || null,
          isPrimary,
          isFallback,
        ],
      )
      return row
    })

    return reply.code(201).send({ provider: toPublicProvider(saved) })
  })

  app.patch('/api/byok/providers/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    const body = UpdateByokProviderSchema.safeParse(request.body)
    if (!params.success || !body.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-request', error: 'Dữ liệu cập nhật không hợp lệ.' })
    }
    const id = params.data.id
    const input = body.data

    try {
      const updated = await transaction(pool, async (client: PoolClient) => {
        const {
          rows: [existing],
        } = await client.query<ByokProviderRow>(
          `SELECT id, owner_id, provider, label, base_url, api_key_ciphertext, key_hint,
             default_model, fast_model, is_primary, is_fallback, last_verified_at,
             last_latency_ms, last_error, created_at, updated_at
           FROM owner_ai_providers
           WHERE id = $1::uuid AND owner_id = $2
           FOR UPDATE`,
          [id, ownerId],
        )
        if (!existing) throw new ByokError(404, 'not-found', 'Không tìm thấy cấu hình provider.')

        const nextBaseUrl =
          input.baseUrl === undefined
            ? existing.base_url
            : input.baseUrl?.trim()
              ? validateSafeEndpointUrl(input.baseUrl, {
                  allowLoopback:
                    (existing.provider === 'ollama' || existing.provider === 'openai_compatible') &&
                    (process.env.NODE_ENV !== 'production' ||
                      process.env.PAPA_ALLOW_LOOPBACK_ENDPOINTS === '1'),
                })
              : null

        const nextSecret =
          input.apiKey === undefined
            ? { ciphertext: existing.api_key_ciphertext, keyHint: existing.key_hint }
            : prepareSecretForStorage(ownerId, id, input.apiKey)
        const meta = PROVIDER_CATALOG.find((entry) => entry.id === existing.provider)
        if (meta?.requiresKey && !nextSecret.ciphertext) {
          throw new ByokError(
            400,
            'missing-api-key',
            `Provider ${meta.label} yêu cầu API key, không thể để trống.`,
          )
        }

        const nextPrimary = input.isPrimary ?? existing.is_primary
        const nextFallback = nextPrimary ? false : (input.isFallback ?? existing.is_fallback)

        if (nextPrimary && !existing.is_primary) {
          await client.query(
            'UPDATE owner_ai_providers SET is_primary = false, updated_at = now() WHERE owner_id = $1 AND is_primary',
            [ownerId],
          )
        }
        if (nextFallback && !existing.is_fallback) {
          await client.query(
            'UPDATE owner_ai_providers SET is_fallback = false, updated_at = now() WHERE owner_id = $1 AND is_fallback',
            [ownerId],
          )
        }

        const {
          rows: [row],
        } = await client.query<ByokProviderRow>(
          `UPDATE owner_ai_providers
           SET label = $3,
               base_url = $4,
               api_key_ciphertext = $5,
               key_hint = $6,
               default_model = $7,
               fast_model = $8,
               is_primary = $9,
               is_fallback = $10,
               updated_at = now()
           WHERE id = $1::uuid AND owner_id = $2
           RETURNING id, owner_id, provider, label, base_url, api_key_ciphertext, key_hint,
             default_model, fast_model, is_primary, is_fallback, last_verified_at,
             last_latency_ms, last_error, created_at, updated_at`,
          [
            id,
            ownerId,
            input.label ?? existing.label,
            nextBaseUrl,
            nextSecret.ciphertext,
            nextSecret.keyHint,
            input.defaultModel ?? existing.default_model,
            input.fastModel === undefined ? existing.fast_model : input.fastModel?.trim() || null,
            nextPrimary,
            nextFallback,
          ],
        )
        return row
      })
      return { provider: toPublicProvider(updated) }
    } catch (error) {
      return sendByokError(reply, error)
    }
  })

  app.delete('/api/byok/providers/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) {
      return reply.code(400).send({ code: 'invalid-id' })
    }
    const { rowCount } = await pool.query(
      'DELETE FROM owner_ai_providers WHERE id = $1::uuid AND owner_id = $2',
      [params.data.id, ownerId],
    )
    if (!rowCount) return reply.code(404).send({ code: 'not-found' })
    return { ok: true }
  })

  app.post('/api/byok/providers/:id/verify', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })

    const {
      rows: [row],
    } = await pool.query<ByokProviderRow>(
      `SELECT id, owner_id, provider, label, base_url, api_key_ciphertext, key_hint,
         default_model, fast_model, is_primary, is_fallback, last_verified_at,
         last_latency_ms, last_error, created_at, updated_at
       FROM owner_ai_providers
       WHERE id = $1::uuid AND owner_id = $2`,
      [params.data.id, ownerId],
    )
    if (!row) return reply.code(404).send({ code: 'not-found' })

    let apiKey: string | null = null
    if (row.api_key_ciphertext) {
      try {
        apiKey = unsealOwnerSecret(ownerId, `byok:${row.id}`, row.api_key_ciphertext)
      } catch {
        return reply.code(422).send({
          code: 'secret-unseal-failed',
          error: 'Không giải mã được API key (khóa mã hóa đã đổi). Vui lòng nhập lại key.',
        })
      }
    }
    const result = await verifyProviderConnection({
      provider: row.provider,
      model: row.default_model,
      apiKey,
      baseUrl: row.base_url,
    })

    await pool.query(
      `UPDATE owner_ai_providers
       SET last_verified_at = now(),
           last_latency_ms = $3,
           last_error = $4,
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2`,
      [
        row.id,
        ownerId,
        result.latencyMs,
        result.ok ? null : (result.error ?? result.errorCode ?? 'verify-failed'),
      ],
    )

    return result
  })
}
