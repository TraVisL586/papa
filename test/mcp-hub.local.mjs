import assert from 'node:assert/strict'
import pg from 'pg'
import { buildApp } from '../dist/backend/app.js'
import { rankMcpTools } from '../dist/backend/modules/mcp-hub/discovery.js'
import { classifyMcpToolRisk } from '../dist/backend/modules/mcp-hub/risk.js'
import { createPreparedAction } from '../dist/backend/modules/proactive/autonomy.js'

const { Pool } = pg
const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5436/papa'
const pool = new Pool({ connectionString: DATABASE_URL })
const app = buildApp({ pool })

try {
  // 1. Risk classification
  assert.deepEqual(
    {
      tier: classifyMcpToolRisk({ name: 'send_message' }).defaultTier,
      lock: classifyMcpToolRisk({ name: 'send_message' }).hardLockedL3,
    },
    { tier: 'L3', lock: true },
  )
  assert.deepEqual(
    {
      tier: classifyMcpToolRisk({ name: 'os_open_target', annotations: { destructiveHint: true } })
        .defaultTier,
      lock: classifyMcpToolRisk({ name: 'os_open_target', annotations: { destructiveHint: true } })
        .hardLockedL3,
    },
    { tier: 'L3', lock: true },
  )
  assert.equal(
    classifyMcpToolRisk({ name: 'os_get_active_window', annotations: { readOnlyHint: true } })
      .defaultTier,
    'L0',
  )

  // 2. Bilingual dynamic discovery ranking
  const sampleTools = [
    {
      id: '1',
      serverId: 's1',
      serverSlug: 'spotify',
      serverName: 'Spotify',
      toolName: 'search_tracks',
      title: 'Search Tracks',
      description: 'Search songs and playlists on Spotify',
      inputSchema: {},
      defaultTier: 'L0',
      hardLockedL3: false,
      tags: ['spotify', 'music', 'track'],
    },
    {
      id: '2',
      serverId: 's2',
      serverSlug: 'moodle',
      serverName: 'Courses UIT',
      toolName: 'get_assignments',
      title: 'Get Assignments',
      description: 'Fetch upcoming course deadlines from Moodle',
      inputSchema: {},
      defaultTier: 'L0',
      hardLockedL3: false,
      tags: ['moodle', 'assignment', 'deadline'],
    },
  ]
  const musicHits = rankMcpTools(sampleTools, 'tìm bài hát trên spotify', 2)
  assert.equal(musicHits[0]?.toolName, 'search_tracks')

  // 3. Risk acknowledgment required for Zalo local stdio template
  const unacked = await app.inject({
    method: 'POST',
    url: '/api/mcp/servers',
    payload: {
      slug: 'zalo-local-stdio',
      name: 'Zalo Local',
      presetId: 'zalo-local-stdio',
      transport: 'stdio',
      command: 'node',
      args: ['dummy.js'],
      riskAcknowledged: false,
    },
  })
  assert.equal(unacked.statusCode, 400)
  assert.equal(unacked.json().code, 'risk-ack-required')
  const cookie = unacked.headers['set-cookie']?.toString().split(';')[0]

  // 3b. PATCH must refuse clearing riskAcknowledged on high-risk preset while enabled
  const zaloAdded = await app.inject({
    method: 'POST',
    url: '/api/mcp/servers',
    headers: cookie ? { cookie } : {},
    payload: {
      slug: 'zalo-local-stdio',
      name: 'Zalo Local',
      presetId: 'zalo-local-stdio',
      transport: 'stdio',
      command: 'node',
      args: ['dummy.js'],
      enabled: true,
      riskAcknowledged: true,
    },
  })
  assert.equal(zaloAdded.statusCode, 201)
  const zaloId = zaloAdded.json().server.id
  const clearAck = await app.inject({
    method: 'PATCH',
    url: `/api/mcp/servers/${zaloId}`,
    headers: cookie ? { cookie } : {},
    payload: { riskAcknowledged: false },
  })
  assert.equal(clearAck.statusCode, 400)
  assert.equal(clearAck.json().code, 'risk-acknowledgement-required')
  await app.inject({
    method: 'DELETE',
    url: `/api/mcp/servers/${zaloId}`,
    headers: cookie ? { cookie } : {},
  })

  // 4. Reject stdio server without explicit risk acknowledgement, then reject disallowed executable
  const unackedStdio = await app.inject({
    method: 'POST',
    url: '/api/mcp/servers',
    headers: cookie ? { cookie } : {},
    payload: {
      slug: 'unacked-stdio',
      name: 'Unacked Stdio',
      transport: 'stdio',
      command: 'node',
      args: ['packages/papa-os-companion/server.mjs'],
    },
  })
  assert.equal(unackedStdio.statusCode, 400)
  assert.equal(unackedStdio.json().code, 'risk-ack-required')

  const blockedCmd = await app.inject({
    method: 'POST',
    url: '/api/mcp/servers',
    headers: cookie ? { cookie } : {},
    payload: {
      slug: 'bad-cmd',
      name: 'Bad Cmd',
      transport: 'stdio',
      command: 'cmd.exe',
      args: ['/c', 'whoami'],
      riskAcknowledged: true,
    },
  })
  assert.equal(blockedCmd.statusCode, 400)
  assert.equal(blockedCmd.json().code, 'stdio-command-blocked')

  // 5. Register real local PAPA OS Companion MCP, sync tools, and enforce L3 lock on os_open_target
  const added = await app.inject({
    method: 'POST',
    url: '/api/mcp/servers',
    headers: cookie ? { cookie } : {},
    payload: {
      slug: 'papa-os-companion',
      name: 'PAPA OS Companion',
      presetId: 'papa-os-companion',
      transport: 'stdio',
      command: 'node',
      args: ['packages/papa-os-companion/server.mjs'],
      enabled: true,
      riskAcknowledged: true,
    },
  })
  assert.equal(added.statusCode, 201)
  const serverId = added.json().server.id

  const synced = await app.inject({
    method: 'POST',
    url: `/api/mcp/servers/${serverId}/sync`,
    headers: cookie ? { cookie } : {},
  })
  assert.equal(synced.statusCode, 200)
  assert.equal(synced.json().toolCount, 8)

  // Trying to promote os_open_target to auto_with_undo MUST return 400 l3-hard-locked
  const promoAttempt = await app.inject({
    method: 'PATCH',
    url: `/api/mcp/tools/${serverId}/os_open_target/policy`,
    headers: cookie ? { cookie } : {},
    payload: { mode: 'auto_with_undo' },
  })
  assert.equal(promoAttempt.statusCode, 400)
  assert.equal(promoAttempt.json().code, 'l3-hard-locked')

  // L3 action ledger approval requires explicit confirm: true
  const {
    rows: [srvRow],
  } = await pool.query('SELECT owner_id FROM mcp_servers WHERE id = $1::uuid', [serverId])
  const l3Action = await createPreparedAction(pool, {
    ownerId: srvRow.owner_id,
    actionClass: 'mcp_l3:zalo:send_message',
    tier: 'L3',
    riskLevel: 'high',
    title: 'Test L3 MCP Send',
    summary: 'Must reject approval without confirm: true',
    forwardPayload: {
      serverId,
      toolName: 'os_open_target',
      arguments: { url: 'https://example.com' },
    },
  })
  const noConfirm = await app.inject({
    method: 'POST',
    url: `/api/actions/${l3Action.id}/approve`,
    headers: cookie ? { cookie } : {},
    payload: {},
  })
  assert.equal(noConfirm.statusCode, 400)
  assert.equal(noConfirm.json().code, 'l3-confirmation-required')

  // Cleanup
  await pool.query('DELETE FROM proactive_action_ledger WHERE id = $1::uuid', [l3Action.id])
  await app.inject({
    method: 'DELETE',
    url: `/api/mcp/servers/${serverId}`,
    headers: cookie ? { cookie } : {},
  })

  console.log('mcp-hub.local.mjs PASS')
} finally {
  await app.close()
  await pool.end()
}
