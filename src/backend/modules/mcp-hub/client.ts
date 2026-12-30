import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import path from 'node:path'
import type { Pool } from 'pg'
import { redactSecrets, unsealOwnerSecret } from '../byok/crypto.ts'
import {
  ByokError,
  assertSafeResolvedHost,
  defaultAllowLoopback,
  safeFetch,
  validateSafeEndpointUrl,
} from '../byok/providers.ts'
import type { McpTransport } from './presets.ts'
import { classifyMcpToolRisk, extractToolTags } from './risk.ts'

export const ALLOWED_STDIO_COMMANDS = new Set([
  'node',
  'npx',
  'npx.cmd',
  'uvx',
  'python',
  'python3',
  'docker',
  'deno',
  'bun',
])

export class McpHubError extends Error {
  statusCode: number
  code: string

  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.name = 'McpHubError'
    this.statusCode = statusCode
    this.code = code
  }
}

export function isLocalStdioAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.PAPA_ALLOW_LOCAL_STDIO_MCP === '0') return false
  if (env.PAPA_ALLOW_LOCAL_STDIO_MCP === '1') return true
  return env.NODE_ENV !== 'production'
}

export function validateStdioCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!isLocalStdioAllowed(env)) {
    throw new McpHubError(
      403,
      'stdio-disabled',
      'Local stdio MCP servers are disabled in this deployment (set PAPA_ALLOW_LOCAL_STDIO_MCP=1 on trusted self-hosted installs).',
    )
  }
  const trimmed = command.trim()
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes(':') ||
    !/^[a-z0-9._-]+$/i.test(trimmed)
  ) {
    throw new McpHubError(
      400,
      'stdio-command-path-blocked',
      'Command must be a bare runtime name (e.g., "node", "npx", "uvx") without directory separators or drive prefixes.',
    )
  }
  const base = path.basename(trimmed).toLowerCase()
  if (!ALLOWED_STDIO_COMMANDS.has(base)) {
    throw new McpHubError(
      400,
      'stdio-command-blocked',
      `Command "${command}" is not in the allowed local MCP runtime list (${[...ALLOWED_STDIO_COMMANDS].join(', ')}).`,
    )
  }
  return trimmed
}

export type McpServerRow = {
  id: string
  owner_id: string
  slug: string
  name: string
  preset_id: string | null
  transport: McpTransport
  endpoint_url: string | null
  command: string | null
  args: string[]
  headers_ciphertext: string | null
  env_ciphertext: string | null
  enabled: boolean
  risk_acknowledged: boolean
  status: 'disconnected' | 'connected' | 'error'
  last_synced_at: Date | null
  last_error: string | null
  tool_count: number
  created_at: Date
  updated_at: Date
}

function parseSecretRecord(
  ownerId: string,
  scope: string,
  ciphertext: string | null,
): Record<string, string> {
  if (!ciphertext) return {}
  const raw = unsealOwnerSecret(ownerId, scope, ciphertext)
  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
}

const BLOCKED_STDIO_ENV_KEYS = new Set([
  'path',
  'pathext',
  'node_options',
  'node_path',
  'node_extra_ca_certs',
  'ld_preload',
  'ld_library_path',
  'dyld_insert_libraries',
  'dyld_library_path',
  'pythonpath',
  'pythonhome',
  'pythonstartup',
  'perl5opt',
  'rubyopt',
  'bash_env',
  'ssl_cert_file',
  'home',
  'userprofile',
  'comspec',
  'systemroot',
  'appdata',
  'localappdata',
])

function safeStdioEnv(extra: Record<string, string>): Record<string, string> {
  const inherited: Record<string, string> = {}
  const keepKeys = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'COMSPEC',
    'NODE_ENV',
  ]
  for (const key of keepKeys) {
    if (process.env[key]) inherited[key] = process.env[key]!
  }
  const filteredExtra: Record<string, string> = {}
  for (const [key, value] of Object.entries(extra)) {
    if (!BLOCKED_STDIO_ENV_KEYS.has(key.toLowerCase())) {
      filteredExtra[key] = value
    }
  }
  return { ...inherited, ...filteredExtra }
}

async function openMcpClient(server: McpServerRow): Promise<{
  client: Client
  secretValues: string[]
  close: () => Promise<void>
}> {
  const headers = parseSecretRecord(
    server.owner_id,
    `mcp:${server.id}:headers`,
    server.headers_ciphertext,
  )
  const extraEnv = parseSecretRecord(server.owner_id, `mcp:${server.id}:env`, server.env_ciphertext)
  const secretValues = [...Object.values(headers), ...Object.values(extraEnv)]

  const client = new Client({ name: 'papa-v2-hub', version: '2.0.0' })

  if (server.transport === 'stdio') {
    const command = validateStdioCommand(server.command ?? '')
    const args = Array.isArray(server.args) ? server.args.map(String) : []
    const transport = new StdioClientTransport({
      command,
      args,
      env: safeStdioEnv(extraEnv),
      stderr: 'ignore',
    })
    await client.connect(transport)
    return {
      client,
      secretValues,
      close: async () => {
        await client.close().catch(() => {})
      },
    }
  }

  let endpoint: string
  try {
    endpoint = validateSafeEndpointUrl(server.endpoint_url ?? '')
    await assertSafeResolvedHost(endpoint)
  } catch (err) {
    if (err instanceof ByokError) {
      throw new McpHubError(err.statusCode, err.code, err.message)
    }
    throw err
  }
  const url = new URL(endpoint)
  const requestInit = Object.keys(headers).length ? { headers } : undefined
  const allowLoopback = defaultAllowLoopback()
  const safeTransportFetch = (input: string | URL, init?: RequestInit) =>
    safeFetch(input instanceof URL ? input.toString() : String(input), init, {
      allowLoopback,
      maxRedirects: 3,
      sameOriginRedirectsOnly: true,
    })

  if (server.transport === 'sse') {
    const transport = new SSEClientTransport(url, {
      ...(requestInit ? { requestInit } : {}),
      fetch: safeTransportFetch,
      redirectPolicy: 'same-origin',
    })
    await client.connect(transport)
  } else {
    const transport = new StreamableHTTPClientTransport(url, {
      ...(requestInit ? { requestInit } : {}),
      fetch: safeTransportFetch,
      redirectPolicy: 'same-origin',
    })
    await client.connect(transport)
  }

  return {
    client,
    secretValues,
    close: async () => {
      await client.close().catch(() => {})
    },
  }
}

export async function syncServerTools(pool: Pool, ownerId: string, serverId: string) {
  const {
    rows: [server],
  } = await pool.query<McpServerRow>(
    'SELECT * FROM mcp_servers WHERE id = $1::uuid AND owner_id = $2',
    [serverId, ownerId],
  )
  if (!server) throw new McpHubError(404, 'not-found', 'Không tìm thấy MCP server.')

  let session: Awaited<ReturnType<typeof openMcpClient>> | null = null
  try {
    session = await openMcpClient(server)
    const listed = await session.client.listTools()
    const tools = listed.tools ?? []

    await pool.query('DELETE FROM mcp_tool_cache WHERE server_id = $1::uuid AND owner_id = $2', [
      serverId,
      ownerId,
    ])

    for (const tool of tools) {
      const description =
        typeof tool.description === 'string' ? tool.description.slice(0, 1200) : ''
      const annotations = (tool.annotations ?? {}) as {
        readOnlyHint?: boolean
        destructiveHint?: boolean
        openWorldHint?: boolean
      }
      const risk = classifyMcpToolRisk({ name: tool.name, description, annotations })
      const tags = extractToolTags(tool.name, description, server.slug)
      const inputSchema =
        tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : {}
      const title =
        typeof (tool as { title?: unknown }).title === 'string'
          ? (tool as { title: string }).title.slice(0, 120)
          : null

      await pool.query(
        `INSERT INTO mcp_tool_cache
           (owner_id, server_id, tool_name, title, description, input_schema, default_tier, hard_locked_l3, tags, synced_at)
         VALUES ($1, $2::uuid, $3, $4, $5, $6::jsonb, $7, $8, $9::text[], now())
         ON CONFLICT (server_id, tool_name) DO UPDATE SET
           title = EXCLUDED.title,
           description = EXCLUDED.description,
           input_schema = EXCLUDED.input_schema,
           default_tier = EXCLUDED.default_tier,
           hard_locked_l3 = EXCLUDED.hard_locked_l3,
           tags = EXCLUDED.tags,
           synced_at = now()`,
        [
          ownerId,
          serverId,
          tool.name,
          title,
          description,
          JSON.stringify(inputSchema),
          risk.defaultTier,
          risk.hardLockedL3,
          tags,
        ],
      )
    }

    await pool.query(
      `UPDATE mcp_servers
       SET status = 'connected', tool_count = $3, last_synced_at = now(), last_error = NULL, updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2`,
      [serverId, ownerId, tools.length],
    )

    return { ok: true, toolCount: tools.length, tools: tools.map((t) => t.name) }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'MCP sync failed'
    const safeMsg = redactSecrets(rawMsg, session?.secretValues ?? []).slice(0, 300)
    await pool.query(
      `UPDATE mcp_servers
       SET status = 'error', last_error = $3, updated_at = now()
       WHERE id = $1::uuid AND owner_id = $2`,
      [serverId, ownerId, safeMsg],
    )
    if (err instanceof McpHubError) throw err
    throw new McpHubError(502, 'mcp-sync-failed', safeMsg)
  } finally {
    await session?.close()
  }
}

export async function executeMcpTool(
  pool: Pool,
  ownerId: string,
  serverId: string,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ content: unknown; isError: boolean }> {
  const {
    rows: [server],
  } = await pool.query<McpServerRow>(
    'SELECT * FROM mcp_servers WHERE id = $1::uuid AND owner_id = $2 AND enabled = true',
    [serverId, ownerId],
  )
  if (!server) {
    throw new McpHubError(404, 'mcp-server-unavailable', 'MCP server không tồn tại hoặc đang tắt.')
  }

  let session: Awaited<ReturnType<typeof openMcpClient>>
  try {
    session = await openMcpClient(server)
  } catch (err) {
    if (err instanceof McpHubError) throw err
    if (err instanceof ByokError) {
      throw new McpHubError(err.statusCode, err.code, err.message)
    }
    const safeMsg = redactSecrets(
      err instanceof Error ? err.message : 'MCP connection failed',
      [],
    ).slice(0, 300)
    throw new McpHubError(502, 'mcp-call-failed', safeMsg)
  }

  const effectiveSignal = signal ?? AbortSignal.timeout(20_000)
  try {
    const callPromise = session.client.callTool({ name: toolName, arguments: args })
    const result = await Promise.race([
      callPromise,
      new Promise<never>((_, reject) => {
        if (effectiveSignal.aborted) {
          return reject(effectiveSignal.reason ?? new Error('MCP call aborted'))
        }
        effectiveSignal.addEventListener('abort', () => reject(new Error('MCP call aborted')), {
          once: true,
        })
      }),
    ])

    return {
      content: result.content,
      isError: Boolean(result.isError),
    }
  } catch (err) {
    const safeMsg = redactSecrets(
      err instanceof Error ? err.message : 'MCP execution failed',
      session.secretValues,
    ).slice(0, 300)
    throw new McpHubError(502, 'mcp-call-failed', safeMsg)
  } finally {
    await session.close()
  }
}
