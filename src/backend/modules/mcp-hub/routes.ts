import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { sealOwnerSecret } from '../byok/crypto.ts'
import { ByokError, validateSafeEndpointUrl } from '../byok/providers.ts'
import {
  McpHubError,
  isLocalStdioAllowed,
  syncServerTools,
  validateStdioCommand,
  type McpServerRow,
} from './client.ts'
import { rankMcpTools, type CachedMcpTool } from './discovery.ts'
import { MCP_PRESETS, getMcpPreset } from './presets.ts'

const CreateServerSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(/^[a-z0-9][a-z0-9_-]*$/),
    name: z.string().trim().min(1).max(100),
    presetId: z.string().trim().max(60).nullable().optional(),
    transport: z.enum(['streamable_http', 'sse', 'stdio']),
    endpointUrl: z.string().trim().max(500).nullable().optional(),
    command: z.string().trim().max(120).nullable().optional(),
    args: z.array(z.string().max(400)).max(32).default([]),
    headers: z.record(z.string().max(2000)).optional(),
    env: z.record(z.string().max(2000)).optional(),
    enabled: z.boolean().default(true),
    riskAcknowledged: z.boolean().default(false),
  })
  .strict()

const UpdateServerSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    endpointUrl: z.string().trim().max(500).nullable().optional(),
    command: z.string().trim().max(120).nullable().optional(),
    args: z.array(z.string().max(400)).max(32).optional(),
    headers: z.record(z.string().max(2000)).optional(),
    env: z.record(z.string().max(2000)).optional(),
    enabled: z.boolean().optional(),
    riskAcknowledged: z.boolean().optional(),
  })
  .strict()

const UpdateToolPolicySchema = z
  .object({
    mode: z.enum(['observe', 'prepare', 'auto_with_undo', 'disabled']),
  })
  .strict()

const idParamSchema = z.object({ id: z.string().uuid() })
const toolPolicyParamSchema = z.object({
  serverId: z.string().uuid(),
  toolName: z.string().trim().min(1).max(160),
})

function toPublicServer(row: McpServerRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    presetId: row.preset_id,
    transport: row.transport,
    endpointUrl: row.endpoint_url,
    command: row.command,
    args: Array.isArray(row.args) ? row.args : [],
    hasHeaders: Boolean(row.headers_ciphertext),
    hasEnv: Boolean(row.env_ciphertext),
    enabled: row.enabled,
    riskAcknowledged: row.risk_acknowledged,
    status: row.status,
    lastSyncedAt: row.last_synced_at ? row.last_synced_at.toISOString() : null,
    lastError: row.last_error,
    toolCount: row.tool_count,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

export async function loadOwnerCachedTools(
  pool: Pool,
  ownerId: string,
  opts: { onlyEnabledServers?: boolean } = {},
): Promise<CachedMcpTool[]> {
  const onlyEnabled = opts.onlyEnabledServers ?? true
  const { rows } = await pool.query<{
    id: string
    server_id: string
    server_slug: string
    server_name: string
    tool_name: string
    title: string | null
    description: string
    input_schema: Record<string, unknown>
    default_tier: 'L0' | 'L1' | 'L2' | 'L3'
    hard_locked_l3: boolean
    tags: string[]
    policy_mode: 'observe' | 'prepare' | 'auto_with_undo' | 'disabled' | null
  }>(
    `SELECT c.id, c.server_id, s.slug AS server_slug, s.name AS server_name,
       c.tool_name, c.title, c.description, c.input_schema, c.default_tier,
       c.hard_locked_l3, c.tags, p.mode AS policy_mode
     FROM mcp_tool_cache c
     JOIN mcp_servers s ON s.id = c.server_id
     LEFT JOIN mcp_tool_policies p
       ON p.owner_id = c.owner_id AND p.server_id = c.server_id AND p.tool_name = c.tool_name
     WHERE c.owner_id = $1 ${onlyEnabled ? 'AND s.enabled = true' : ''}
     ORDER BY s.slug ASC, c.tool_name ASC`,
    [ownerId],
  )
  return rows.map((row) => ({
    id: row.id,
    serverId: row.server_id,
    serverSlug: row.server_slug,
    serverName: row.server_name,
    toolName: row.tool_name,
    title: row.title,
    description: row.description,
    inputSchema: row.input_schema ?? {},
    defaultTier: row.default_tier,
    hardLockedL3: row.hard_locked_l3,
    tags: row.tags ?? [],
    policyMode: row.policy_mode ?? undefined,
  }))
}

function sendHubError(reply: FastifyReply, error: unknown) {
  if (error instanceof McpHubError || error instanceof ByokError) {
    return reply.code(error.statusCode).send({ code: error.code, error: error.message })
  }
  throw error
}

export function registerMcpHubModule(
  app: FastifyInstance,
  options: {
    pool: Pool | null | undefined
    resolveOwnerId: (request: FastifyRequest, reply: FastifyReply) => string
  },
) {
  const { pool, resolveOwnerId } = options

  app.get('/api/mcp/presets', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { presets: MCP_PRESETS, localStdioAllowed: isLocalStdioAllowed() }
  })

  app.get('/api/mcp/servers', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { servers: [], localStdioAllowed: isLocalStdioAllowed() }
    const ownerId = resolveOwnerId(request, reply)
    const { rows } = await pool.query<McpServerRow>(
      'SELECT * FROM mcp_servers WHERE owner_id = $1 ORDER BY created_at ASC',
      [ownerId],
    )
    return { servers: rows.map(toPublicServer), localStdioAllowed: isLocalStdioAllowed() }
  })

  app.post('/api/mcp/servers', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const parsed = CreateServerSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ code: 'invalid-server', error: 'Cấu hình MCP server không hợp lệ.' })
    }
    const input = parsed.data
    const preset = getMcpPreset(input.presetId)
    if (input.transport === 'stdio' && !input.riskAcknowledged) {
      return reply.code(400).send({
        code: 'risk-ack-required',
        error: 'Máy chủ MCP chạy lệnh cục bộ (stdio) luôn yêu cầu xác nhận rủi ro trước khi thêm.',
      })
    }
    if (preset?.requiresRiskAck && !input.riskAcknowledged) {
      return reply.code(400).send({
        code: 'risk-ack-required',
        error: `Kết nối "${preset.name}" yêu cầu xác nhận rủi ro trước khi thêm.`,
      })
    }

    let endpointUrl: string | null = null
    let command: string | null = null
    try {
      if (input.transport === 'stdio') {
        if (!input.command?.trim()) {
          throw new McpHubError(400, 'missing-command', 'Cần nhập lệnh chạy cho MCP stdio.')
        }
        command = validateStdioCommand(input.command)
      } else {
        if (!input.endpointUrl?.trim()) {
          throw new McpHubError(400, 'missing-endpoint', 'Cần nhập URL cho MCP HTTP/SSE.')
        }
        endpointUrl = validateSafeEndpointUrl(input.endpointUrl)
      }
    } catch (error) {
      return sendHubError(reply, error)
    }

    const id = randomUUID()
    const headersCipher =
      input.headers && Object.keys(input.headers).length
        ? sealOwnerSecret(ownerId, `mcp:${id}:headers`, JSON.stringify(input.headers))
        : null
    const envCipher =
      input.env && Object.keys(input.env).length
        ? sealOwnerSecret(ownerId, `mcp:${id}:env`, JSON.stringify(input.env))
        : null

    try {
      const {
        rows: [saved],
      } = await pool.query<McpServerRow>(
        `INSERT INTO mcp_servers
           (id, owner_id, slug, name, preset_id, transport, endpoint_url, command, args,
            headers_ciphertext, env_ciphertext, enabled, risk_acknowledged)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13)
         RETURNING *`,
        [
          id,
          ownerId,
          input.slug,
          input.name,
          input.presetId ?? null,
          input.transport,
          endpointUrl,
          command,
          JSON.stringify(input.args),
          headersCipher,
          envCipher,
          input.enabled,
          input.riskAcknowledged,
        ],
      )
      return reply.code(201).send({ server: toPublicServer(saved) })
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        return reply
          .code(409)
          .send({ code: 'duplicate-slug', error: 'Slug MCP server đã tồn tại trong tài khoản.' })
      }
      throw err
    }
  })

  app.patch('/api/mcp/servers/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    const body = UpdateServerSchema.safeParse(request.body)
    if (!params.success || !body.success) {
      return reply.code(400).send({ code: 'invalid-request' })
    }
    const {
      rows: [existing],
    } = await pool.query<McpServerRow>(
      'SELECT * FROM mcp_servers WHERE id = $1::uuid AND owner_id = $2',
      [params.data.id, ownerId],
    )
    if (!existing) return reply.code(404).send({ code: 'not-found' })
    const input = body.data

    let nextEndpoint = existing.endpoint_url
    let nextCommand = existing.command
    try {
      if (existing.transport === 'stdio' && input.command !== undefined) {
        nextCommand = input.command ? validateStdioCommand(input.command) : null
      } else if (existing.transport !== 'stdio' && input.endpointUrl !== undefined) {
        nextEndpoint = input.endpointUrl ? validateSafeEndpointUrl(input.endpointUrl) : null
      }
    } catch (error) {
      return sendHubError(reply, error)
    }

    const nextHeaders =
      input.headers === undefined
        ? existing.headers_ciphertext
        : Object.keys(input.headers).length
          ? sealOwnerSecret(ownerId, `mcp:${existing.id}:headers`, JSON.stringify(input.headers))
          : null
    const nextEnv =
      input.env === undefined
        ? existing.env_ciphertext
        : Object.keys(input.env).length
          ? sealOwnerSecret(ownerId, `mcp:${existing.id}:env`, JSON.stringify(input.env))
          : null

    const preset = existing.preset_id
      ? MCP_PRESETS.find((p) => p.id === existing.preset_id)
      : undefined
    const nextEnabled = input.enabled ?? existing.enabled
    const nextArgs = input.args ?? existing.args ?? []
    const commandChanged =
      nextCommand !== existing.command ||
      JSON.stringify(nextArgs) !== JSON.stringify(existing.args ?? [])
    const nextRiskAck = input.riskAcknowledged ?? existing.risk_acknowledged
    if ((existing.transport === 'stdio' || preset?.requiresRiskAck) && nextEnabled) {
      if (!nextRiskAck || (commandChanged && input.riskAcknowledged !== true)) {
        return reply.code(400).send({
          code: 'risk-acknowledgement-required',
          error:
            'Máy chủ stdio hoặc preset rủi ro cao yêu cầu xác nhận riskAcknowledged: true (và xác nhận lại nếu đổi lệnh/tham số).',
        })
      }
    }

    const {
      rows: [updated],
    } = await pool.query<McpServerRow>(
      `UPDATE mcp_servers
       SET name = $3,
           endpoint_url = $4,
           command = $5,
           args = $6::jsonb,
           headers_ciphertext = $7,
           env_ciphertext = $8,
           enabled = $9,
           risk_acknowledged = $10,
           updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2
       RETURNING *`,
      [
        existing.id,
        ownerId,
        input.name ?? existing.name,
        nextEndpoint,
        nextCommand,
        JSON.stringify(nextArgs),
        nextHeaders,
        nextEnv,
        nextEnabled,
        nextRiskAck,
      ],
    )
    return { server: toPublicServer(updated) }
  })

  app.delete('/api/mcp/servers/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })
    const { rowCount } = await pool.query(
      'DELETE FROM mcp_servers WHERE id = $1::uuid AND owner_id = $2',
      [params.data.id, ownerId],
    )
    if (!rowCount) return reply.code(404).send({ code: 'not-found' })
    return { ok: true }
  })

  app.post('/api/mcp/servers/:id/sync', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = idParamSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ code: 'invalid-id' })
    try {
      return await syncServerTools(pool, ownerId, params.data.id)
    } catch (error) {
      return sendHubError(reply, error)
    }
  })

  app.get('/api/mcp/tools', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return { tools: [] }
    const ownerId = resolveOwnerId(request, reply)
    const query = (request.query as { q?: string; limit?: string } | undefined)?.q?.trim()
    const rawLimit = Number((request.query as { limit?: string } | undefined)?.limit ?? 40)
    const limit = Number.isInteger(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 40
    const allTools = await loadOwnerCachedTools(pool, ownerId, { onlyEnabledServers: false })
    if (query) {
      return { tools: rankMcpTools(allTools, query, limit), totalCached: allTools.length }
    }
    return { tools: allTools.slice(0, limit), totalCached: allTools.length }
  })

  app.patch('/api/mcp/tools/:serverId/:toolName/policy', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'db-unavailable' })
    const ownerId = resolveOwnerId(request, reply)
    const params = toolPolicyParamSchema.safeParse(request.params)
    const body = UpdateToolPolicySchema.safeParse(request.body)
    if (!params.success || !body.success) {
      return reply.code(400).send({ code: 'invalid-request' })
    }
    const {
      rows: [cached],
    } = await pool.query<{ hard_locked_l3: boolean; default_tier: string }>(
      `SELECT hard_locked_l3, default_tier
       FROM mcp_tool_cache
       WHERE owner_id = $1 AND server_id = $2::uuid AND tool_name = $3`,
      [ownerId, params.data.serverId, params.data.toolName],
    )
    if (!cached) {
      return reply.code(404).send({ code: 'tool-not-found', error: 'Không tìm thấy công cụ MCP.' })
    }
    if (cached.hard_locked_l3 && body.data.mode === 'auto_with_undo') {
      return reply.code(400).send({
        code: 'l3-hard-locked',
        error: `Công cụ "${params.data.toolName}" bị khóa cứng L3 và không thể bật tự thực thi.`,
      })
    }

    await pool.query(
      `INSERT INTO mcp_tool_policies (owner_id, server_id, tool_name, mode, updated_at)
       VALUES ($1, $2::uuid, $3, $4, now())
       ON CONFLICT (owner_id, server_id, tool_name) DO UPDATE SET
         mode = EXCLUDED.mode, updated_at = now()`,
      [ownerId, params.data.serverId, params.data.toolName, body.data.mode],
    )
    return {
      ok: true,
      serverId: params.data.serverId,
      toolName: params.data.toolName,
      mode: body.data.mode,
    }
  })
}
