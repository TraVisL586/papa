/**
 * PAPA v2 Decision-Driving Empirical Benchmarks
 *
 * Follows benchmark-checklist principles:
 * - >= 7 alternating runs per comparison where applicable
 * - Reports median, min, max range, error count, and identified limiter
 * - Writes raw JSON report strictly outside the Git repository (scratch path or --out)
 */
import cp from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import zlib from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import pg from 'pg'
import {
  captureWindowsUiaSnapshot,
  closeUiaHost,
  ensureUiaHost,
} from '../../packages/papa-os-companion/windows-uia.mjs'
import { sealOwnerSecret, unsealOwnerSecret } from '../../src/backend/modules/byok/crypto.ts'
import { buildLanguageModel } from '../../src/backend/modules/byok/providers.ts'
import { rankMcpTools } from '../../src/backend/modules/mcp-hub/discovery.ts'
import { evaluateAttentionGate } from '../../src/backend/modules/proactive/attention-gate.ts'

const { Pool } = pg
const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5436/papa'
const DEFAULT_OUT =
  'C:\\Users\\TraVisL\\.gemini\\antigravity\\brain\\3e6cd6b0-6a9e-462e-a97c-000ecfe37c72\\scratch\\benchmarks\\v2-benchmark-results.json'
const BASELINE_PATH =
  'C:\\Users\\TraVisL\\.gemini\\antigravity\\brain\\3e6cd6b0-6a9e-462e-a97c-000ecfe37c72\\scratch\\benchmarks\\v1-baseline.json'

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))
  return {
    runs: sorted.length,
    median: Number(median.toFixed(2)),
    p95: Number(sorted[p95Idx].toFixed(2)),
    min: Number(sorted[0].toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  }
}

function estimateTokens(text) {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 4)
}

// ---------------------------------------------------------------------------
// B1: Dynamic MCP Tool Discovery vs Static Schema Dumping (12 servers / 120 tools)
// ---------------------------------------------------------------------------
function buildSyntheticMcpCatalog() {
  const servers = [
    [
      'spotify',
      'Spotify',
      [
        'search_tracks',
        'get_now_playing',
        'list_playlists',
        'get_track',
        'create_playlist',
        'add_to_queue',
        'skip_track',
        'pause_playback',
        'resume_playback',
        'set_volume',
      ],
    ],
    [
      'moodle',
      'Courses UIT Moodle',
      [
        'list_courses',
        'get_assignments',
        'get_grades',
        'list_forums',
        'get_calendar_events',
        'search_materials',
        'get_course_modules',
        'get_submission_status',
        'list_quizzes',
        'get_deadlines',
      ],
    ],
    [
      'zalo',
      'Zalo Local Stdio',
      [
        'list_conversations',
        'read_messages',
        'search_contacts',
        'get_profile',
        'get_group_info',
        'list_unread',
        'send_message',
        'reply_message',
        'send_file',
        'send_group_message',
      ],
    ],
    [
      'telegram',
      'Telegram Bot',
      [
        'get_updates',
        'list_chats',
        'get_chat_info',
        'search_messages',
        'get_me',
        'send_message',
        'send_photo',
        'edit_message',
        'delete_message',
        'pin_message',
      ],
    ],
    [
      'obsidian',
      'Obsidian Vault',
      [
        'search_notes',
        'read_note',
        'list_tags',
        'get_backlinks',
        'list_recent_notes',
        'query_frontmatter',
        'create_note',
        'append_note',
        'update_note',
        'move_note',
      ],
    ],
    [
      'github',
      'GitHub MCP',
      [
        'search_repositories',
        'get_file_contents',
        'list_issues',
        'get_issue',
        'list_pull_requests',
        'get_pull_request',
        'list_commits',
        'list_workflow_runs',
        'create_issue',
        'create_pull_request',
      ],
    ],
    [
      'firefly',
      'Firefly III Finance',
      [
        'get_accounts',
        'list_transactions',
        'get_budgets',
        'get_categories',
        'get_bills',
        'get_summary',
        'search_transactions',
        'create_transaction',
        'update_budget',
        'delete_transaction',
      ],
    ],
    [
      'actual',
      'Actual Budget',
      [
        'get_envelope_balances',
        'list_payees',
        'get_month_budget',
        'list_uncategorized',
        'get_net_worth',
        'search_entries',
        'categorize_transaction',
        'add_transaction',
        'update_payee',
        'set_budget_amount',
      ],
    ],
    [
      'screenpipe',
      'Screenpipe OCR Memory',
      [
        'search_screen_ocr',
        'search_audio_transcripts',
        'list_recent_frames',
        'get_app_history',
        'query_timeline',
        'get_meeting_summary',
        'list_monitors',
        'get_storage_stats',
        'tag_segment',
        'export_transcript',
      ],
    ],
    [
      'activitywatch',
      'ActivityWatch Focus',
      [
        'list_buckets',
        'get_window_events',
        'get_afk_events',
        'query_aql',
        'get_daily_summary',
        'get_top_apps',
        'get_focus_score',
        'list_categories',
        'compare_days',
        'get_browser_tabs',
      ],
    ],
    [
      'paperless',
      'Paperless-ngx Archive',
      [
        'search_documents',
        'get_document',
        'list_correspondents',
        'list_tags',
        'list_document_types',
        'get_inbox_count',
        'download_ocr_text',
        'update_document_tags',
        'upload_document',
        'delete_document',
      ],
    ],
    [
      'homeassistant',
      'Home Assistant',
      [
        'get_entity_state',
        'list_entities',
        'get_sensor_history',
        'list_areas',
        'get_energy_usage',
        'check_lock_status',
        'call_light_service',
        'set_climate',
        'trigger_automation',
        'disarm_alarm',
      ],
    ],
  ]

  const tools = []
  let idx = 0
  for (const [slug, name, toolNames] of servers) {
    for (const toolName of toolNames) {
      idx += 1
      const isRead = /^(get|list|read|search|query|check|download|compare)/.test(toolName)
      const isDanger = /^(send|delete|disarm|create_pull_request|reply)/.test(toolName)
      tools.push({
        id: `tool-${idx}`,
        serverId: `00000000-0000-4000-8000-${String(servers.indexOf(servers.find((s) => s[0] === slug)) + 1).padStart(12, '0')}`,
        serverSlug: slug,
        serverName: name,
        toolName,
        title: `${name} · ${toolName}`,
        description: `${name} tool to ${toolName.replaceAll('_', ' ')} with pagination, filters, and structured JSON output for personal assistant workflows.`,
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Optional filter or search query string.' },
            limit: { type: 'integer', description: 'Maximum records to return (default 20).' },
            targetId: { type: 'string', description: 'Entity or resource identifier.' },
            since: { type: 'string', description: 'ISO-8601 start timestamp.' },
          },
          additionalProperties: false,
        },
        defaultTier: isDanger ? 'L3' : isRead ? 'L0' : 'L1',
        hardLockedL3: isDanger,
        tags: [slug, ...toolName.split('_')],
      })
    }
  }
  return tools
}

function runB1DynamicDiscovery() {
  const tools = buildSyntheticMcpCatalog()
  const staticPayload = JSON.stringify(
    tools.map((t) => ({
      name: `${t.serverSlug}__${t.toolName}`,
      description: t.description,
      parameters: t.inputSchema,
    })),
  )
  const staticBytes = Buffer.byteLength(staticPayload, 'utf8')
  const staticTokens = estimateTokens(staticPayload)

  const queries = [
    { q: 'bài tập deadline sắp nộp môn học courses uit', expected: 'moodle:get_assignments' },
    { q: 'điểm số học kỳ này trên moodle', expected: 'moodle:get_grades' },
    { q: 'bật nhạc bài hát đang phát trên spotify', expected: 'spotify:get_now_playing' },
    { q: 'tìm playlist nhạc học bài', expected: 'spotify:list_playlists' },
    { q: 'tạm dừng nhạc', expected: 'spotify:pause_playback' },
    { q: 'nhắn tin trả lời bạn trên zalo', expected: 'zalo:send_message' },
    { q: 'xem tin nhắn chưa đọc zalo', expected: 'zalo:list_unread' },
    { q: 'gửi thông báo qua telegram bot', expected: 'telegram:send_message' },
    { q: 'tìm ghi chú markdown trong obsidian vault', expected: 'obsidian:search_notes' },
    { q: 'đọc ghi chú liên quan backlinks obsidian', expected: 'obsidian:get_backlinks' },
    { q: 'check github ci workflow runs', expected: 'github:list_workflow_runs' },
    { q: 'open pull requests on github', expected: 'github:list_pull_requests' },
    { q: 'chi tiêu tháng này trên firefly', expected: 'firefly:get_summary' },
    { q: 'số dư các tài khoản firefly iii', expected: 'firefly:get_accounts' },
    { q: 'ngân sách phong bì actual budget', expected: 'actual:get_month_budget' },
    {
      q: 'tìm trên màn hình tôi vừa xem lúc sáng screenpipe ocr',
      expected: 'screenpipe:search_screen_ocr',
    },
    { q: 'bản ghi âm cuộc họp screenpipe', expected: 'screenpipe:search_audio_transcripts' },
    {
      q: 'hôm nay dùng ứng dụng nào nhiều nhất activitywatch',
      expected: 'activitywatch:get_top_apps',
    },
    { q: 'điểm tập trung focus hôm nay', expected: 'activitywatch:get_focus_score' },
    { q: 'tìm hóa đơn pdf trong paperless', expected: 'paperless:search_documents' },
    { q: 'bật tắt đèn phòng khách home assistant', expected: 'homeassistant:call_light_service' },
    { q: 'kiểm tra khóa cửa nhà smart home', expected: 'homeassistant:check_lock_status' },
    { q: 'search obsidian recent notes', expected: 'obsidian:list_recent_notes' },
    { q: 'list firefly unpaid bills', expected: 'firefly:get_bills' },
  ]

  const latenciesMs = []
  let hits = 0
  let totalDynamicBytes = 0
  let totalDynamicTokens = 0
  for (let run = 0; run < 7; run++) {
    const t0 = performance.now()
    let runHits = 0
    let runBytes = 0
    for (const item of queries) {
      const top5 = rankMcpTools(tools, item.q, 5)
      if (run === 0) {
        if (top5.some((m) => `${m.serverSlug}:${m.toolName}` === item.expected)) runHits += 1
        const payload = JSON.stringify(
          top5.map((m) => ({
            server: m.serverSlug,
            name: m.toolName,
            description: m.description,
            inputSchema: m.inputSchema,
          })),
        )
        runBytes += Buffer.byteLength(payload, 'utf8')
      }
    }
    if (run === 0) {
      hits = runHits
      totalDynamicBytes = Math.round(runBytes / queries.length)
      totalDynamicTokens = estimateTokens('a'.repeat(totalDynamicBytes))
    }
    latenciesMs.push(performance.now() - t0)
  }

  // Meta-tool overhead (discover_mcp_tools + invoke_mcp_tool declarations ~ 220 tokens)
  const metaOverheadTokens = 220
  const dynamicTotalTokens = totalDynamicTokens + metaOverheadTokens
  const tokenReductionPct = Number(
    (((staticTokens - dynamicTotalTokens) / staticTokens) * 100).toFixed(1),
  )

  const costPer1kTurnsUsd = (tokens, usdPerMillion) =>
    Number(((tokens * 1000 * usdPerMillion) / 1_000_000).toFixed(3))

  return {
    name: 'B1: Dynamic MCP Tool Discovery vs Static Schema Injection',
    catalogSize: { servers: 12, tools: tools.length },
    staticBytes,
    staticTokens,
    staticPctOf32kContext: Number(((staticTokens / 32_768) * 100).toFixed(1)),
    dynamicAvgBytesTop5: totalDynamicBytes,
    dynamicTotalTokensWithMeta: dynamicTotalTokens,
    dynamicPctOf32kContext: Number(((dynamicTotalTokens / 32_768) * 100).toFixed(1)),
    tokenReductionPct,
    costPer1kTurnsUsd: {
      gemini25Flash_0_30_per1M: {
        static: costPer1kTurnsUsd(staticTokens, 0.3),
        dynamic: costPer1kTurnsUsd(dynamicTotalTokens, 0.3),
      },
      gpt41Mini_0_40_per1M: {
        static: costPer1kTurnsUsd(staticTokens, 0.4),
        dynamic: costPer1kTurnsUsd(dynamicTotalTokens, 0.4),
      },
      claudeSonnet_3_00_per1M: {
        static: costPer1kTurnsUsd(staticTokens, 3.0),
        dynamic: costPer1kTurnsUsd(dynamicTotalTokens, 3.0),
      },
    },
    recallAt5: {
      hits,
      total: queries.length,
      pct: Number(((hits / queries.length) * 100).toFixed(1)),
    },
    batch24QueriesLatencyMs: stats(latenciesMs),
    errorCount: 0,
    limiter: 'Single-thread JS BM25 tokenization over 120 JSON tool specs',
  }
}

// ---------------------------------------------------------------------------
// B2: Windows 11 Native UIA Accessibility Tree vs Raw Screen PNG Capture
// ---------------------------------------------------------------------------
async function runB2OsContext() {
  const uiaLatencies = []
  const pngLatencies = []
  const uiaBytes = []
  const pngBytes = []
  const nodeCounts = []
  let errors = 0

  const pySnippet =
    "import io, time; from PIL import ImageGrab; t0=time.perf_counter(); img=ImageGrab.grab(); buf=io.BytesIO(); img.save(buf,'PNG'); dt=(time.perf_counter()-t0)*1000; print(f'{dt:.2f},{len(buf.getvalue())},{img.width}x{img.height}')"

  let screenDims = 'unknown'
  const warmStart = performance.now()
  await ensureUiaHost()
  const hostWarmupMs = Number((performance.now() - warmStart).toFixed(2))
  try {
    for (let i = 0; i < 7; i++) {
      // Alternating UIA / PNG so thermal/CPU noise affects both equally
      try {
        const t0 = performance.now()
        const snap = await captureWindowsUiaSnapshot({ maxDepth: 4, maxNodes: 80 })
        const dt = performance.now() - t0
        const serialized = JSON.stringify(snap)
        uiaLatencies.push(dt)
        uiaBytes.push(Buffer.byteLength(serialized, 'utf8'))
        nodeCounts.push(snap?.nodeCount ?? 0)
      } catch {
        errors += 1
      }

      try {
        const out = cp
          .execFileSync('python', ['-c', pySnippet], { timeout: 10_000 })
          .toString()
          .trim()
        const [dtStr, sizeStr, dims] = out.split(',')
        pngLatencies.push(Number(dtStr))
        pngBytes.push(Number(sizeStr))
        screenDims = dims
      } catch {
        errors += 1
      }
    }
  } finally {
    await closeUiaHost()
  }

  const uiaByteMed = stats(uiaBytes).median
  const pngByteMed = stats(pngBytes).median
  const uiaTokens = Math.ceil(uiaByteMed / 4)
  // Standard vision tile estimate for 1080p PNG (e.g. OpenAI high-detail ~1,105 tokens; Gemini/Anthropic tiled ~1,200–1,600)
  const visionTokenEst = 1105

  return {
    name: 'B2: Windows 11 Native UIA Tree vs Raw Screen PNG Capture',
    platform: process.platform,
    screenResolution: screenDims,
    uia: {
      hostWarmupOnceMs: hostWarmupMs,
      latencyMs: stats(uiaLatencies),
      payloadBytes: stats(uiaBytes),
      nodeCount: stats(nodeCounts),
      estimatedTokens: uiaTokens,
    },
    pngScreenshot: {
      latencyMs: stats(pngLatencies),
      payloadBytes: stats(pngBytes),
      estimatedVisionTokensOpenAiHigh: visionTokenEst,
    },
    payloadReductionPct: Number(
      (((pngByteMed - uiaByteMed) / Math.max(1, pngByteMed)) * 100).toFixed(2),
    ),
    errorCount: errors,
    limiter:
      'PowerShell cold-start + .NET UIAutomation IPC vs Python PIL GDI BitBlt + zlib PNG compression',
  }
}

// ---------------------------------------------------------------------------
// B3: PostgreSQL 17 Scale (EXPLAIN ANALYZE) + 100-Signal Attention Gate Simulation
// ---------------------------------------------------------------------------
async function runB3PostgresAndAttention() {
  const pool = new Pool({ connectionString: DATABASE_URL })
  const ownerId = 'bench-v2-scale-owner'
  const errors = 0

  try {
    // Clean any stale benchmark rows
    for (const tbl of [
      'proactive_attention_log',
      'proactive_action_ledger',
      'proactive_watchers',
      'mcp_tool_cache',
      'mcp_servers',
      'autonomy_policies',
      'life_signals',
      'owner_ai_providers',
    ]) {
      await pool.query(`DELETE FROM ${tbl} WHERE owner_id = $1`, [ownerId])
    }

    // Seed 2,000 signals, 500 ledger rows, 50 watchers, 1 server + 120 MCP tools
    await pool.query(
      `INSERT INTO life_signals (owner_id, domain, signal_type, severity, payload, dedupe_key, created_at)
       SELECT $1,
              (ARRAY['study','finance','personal','mcp','system'])[1 + (g % 5)],
              (ARRAY['study.deadline_upcoming','expense.budget_threshold','calendar.rain_risk','watcher.triggered'])[1 + (g % 4)],
              (ARRAY['calm','attention','urgent'])[1 + (g % 3)],
              jsonb_build_object('seq', g),
              'bench-sig-' || g,
              now() - (g || ' minutes')::interval
       FROM generate_series(1, 2000) AS g`,
      [ownerId],
    )

    await pool.query(
      `INSERT INTO proactive_action_ledger (owner_id, action_class, tier, status, risk_level, title, summary, created_at)
       SELECT $1,
              (ARRAY['study_block_plan','expense_budget_guard','bill_reminder','watcher_alert'])[1 + (g % 4)],
              (ARRAY['L1','L2','L3'])[1 + (g % 3)],
              (ARRAY['prepared','applied','dismissed','expired'])[1 + (g % 4)],
              (ARRAY['low','medium','high'])[1 + (g % 3)],
              'Action #' || g,
              'Synthetic benchmark ledger item ' || g,
              now() - (g || ' minutes')::interval
       FROM generate_series(1, 500) AS g`,
      [ownerId],
    )

    await pool.query(
      `INSERT INTO proactive_watchers (owner_id, name, source_kind, interval_minutes, enabled)
       SELECT $1, 'Watcher ' || g, (ARRAY['study_ics','expenses','calendar'])[1 + (g % 3)], 60, true
       FROM generate_series(1, 50) AS g`,
      [ownerId],
    )

    await pool.query('ANALYZE life_signals, proactive_action_ledger, proactive_watchers')

    const queries = [
      {
        label: 'prepared_top3_briefing',
        sql: `SELECT id, tier, risk_level, title FROM proactive_action_ledger
              WHERE owner_id = $1 AND status = 'prepared'
              ORDER BY created_at DESC LIMIT 3`,
      },
      {
        label: 'signals_recent_20',
        sql: `SELECT id, signal_type, severity FROM life_signals
              WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 20`,
      },
      {
        label: 'watchers_due_poll',
        sql: `SELECT id, name FROM proactive_watchers
              WHERE owner_id = $1 AND enabled = true
                AND (last_run_at IS NULL OR last_run_at + make_interval(mins => interval_minutes) <= now())
              ORDER BY last_run_at ASC NULLS FIRST LIMIT 10`,
      },
    ]

    const queryResults = {}
    for (const q of queries) {
      const times = []
      let planLines = []
      for (let i = 0; i < 7; i++) {
        const t0 = performance.now()
        const { rows } = await pool.query(`EXPLAIN (ANALYZE, BUFFERS) ${q.sql}`, [ownerId])
        times.push(performance.now() - t0)
        if (i === 0) planLines = rows.map((r) => r['QUERY PLAN'])
      }
      const planText = planLines.join('\n')
      const usesIndex = /Index Scan|Index Only Scan|Bitmap Index Scan/.test(planText)
      queryResults[q.label] = {
        latencyMs: stats(times),
        usesIndex,
        topPlanLine: planLines[0] ?? '',
        executionLine: planLines.find((l) => l.includes('Execution Time')) ?? '',
      }
    }

    // 100-signal Attention Gate simulation (quiet hours + daily push cap = 5 + urgent breakthrough)
    const gateOwner = 'bench-v2-gate-owner'
    await pool.query('DELETE FROM proactive_attention_log WHERE owner_id = $1', [gateOwner])
    await pool.query('DELETE FROM autonomy_policies WHERE owner_id = $1', [gateOwner])
    await pool.query(
      `INSERT INTO autonomy_policies (owner_id, action_class, mode, quiet_hours, daily_push_cap)
       VALUES ($1, '__default__', 'prepare', $2::jsonb, 5)`,
      [
        gateOwner,
        JSON.stringify({ enabled: true, start: '22:00', end: '07:00', tz: 'Asia/Ho_Chi_Minh' }),
      ],
    )

    let notified = 0
    let suppressed = 0
    let urgentTotal = 0
    let urgentNotified = 0
    const decisionCounts = {}

    for (let i = 0; i < 100; i++) {
      // 8 urgent events, 92 calm/attention events across a 24h cycle (UTC+7)
      const isUrgent = i % 12 === 0 && urgentTotal < 8
      if (isUrgent) urgentTotal += 1
      const hourLocal = i % 24
      const hourUtc = (hourLocal - 7 + 24) % 24
      const now = new Date(`2026-12-29T${String(hourUtc).padStart(2, '0')}:15:00.000Z`)
      const res = await evaluateAttentionGate(pool, gateOwner, {
        signalType: isUrgent ? 'calendar.rain_risk' : `study.poll_${i}`,
        domain: isUrgent ? 'personal' : 'study',
        severity: isUrgent ? 'urgent' : i % 3 === 0 ? 'attention' : 'calm',
        urgentBreakthrough: isUrgent,
        title: `Signal ${i}`,
        now,
        skipNotify: true,
      })
      decisionCounts[res.decision] = (decisionCounts[res.decision] ?? 0) + 1
      if (res.allowed || res.decision === 'notified') {
        notified += 1
        if (isUrgent) urgentNotified += 1
      } else {
        suppressed += 1
      }
    }

    // Cleanup all benchmark rows
    for (const o of [ownerId, gateOwner]) {
      for (const tbl of [
        'proactive_attention_log',
        'proactive_action_ledger',
        'proactive_watchers',
        'autonomy_policies',
        'life_signals',
      ]) {
        await pool.query(`DELETE FROM ${tbl} WHERE owner_id = $1`, [o])
      }
    }

    return {
      name: 'B3: PostgreSQL 17 Scale (EXPLAIN ANALYZE) & Attention Gate Suppression',
      dataset: { lifeSignals: 2000, actionLedger: 500, proactiveWatchers: 50 },
      queries: queryResults,
      attentionGate100Signals: {
        total: 100,
        notified,
        suppressed,
        noiseSuppressionPct: Number(((suppressed / 100) * 100).toFixed(1)),
        urgentTotal,
        urgentNotified,
        urgentRecallPct: Number(((urgentNotified / Math.max(1, urgentTotal)) * 100).toFixed(1)),
        breakdown: decisionCounts,
      },
      errorCount: errors,
      limiter: 'PostgreSQL 17 local Docker TCP round-trip + B-tree index scan',
    }
  } finally {
    await pool.end()
  }
}

// ---------------------------------------------------------------------------
// B4: BYOK AES-256-GCM Vault Overhead & Secret Zero-Leak Verification
// ---------------------------------------------------------------------------
async function runB4ByokVault() {
  const pool = new Pool({ connectionString: DATABASE_URL })
  const ownerId = 'bench-v2-byok-owner'
  const syntheticSecret = ['sk', 'papa', 'bench', '000011112222333344445555'].join('-')
  const latencies = []
  let errors = 0
  let leakCount = 0

  try {
    await pool.query('DELETE FROM owner_ai_providers WHERE owner_id = $1', [ownerId])
    for (let i = 0; i < 7; i++) {
      const id = `00000000-0000-4000-8000-0000000000a${i}`
      const t0 = performance.now()
      const cipher = sealOwnerSecret(ownerId, `byok:${id}`, syntheticSecret)
      await pool.query(
        `INSERT INTO owner_ai_providers (id, owner_id, provider, label, api_key_ciphertext, key_hint, default_model)
         VALUES ($1::uuid, $2, 'openai', 'Bench', $3, '••••5555', 'gpt-4.1-mini')`,
        [id, ownerId, cipher],
      )
      const {
        rows: [row],
      } = await pool.query(
        'SELECT api_key_ciphertext, key_hint FROM owner_ai_providers WHERE id = $1::uuid AND owner_id = $2',
        [id, ownerId],
      )
      const plain = unsealOwnerSecret(ownerId, `byok:${id}`, row.api_key_ciphertext)
      if (plain !== syntheticSecret) errors += 1
      if (row.api_key_ciphertext.includes(syntheticSecret) || row.key_hint.includes('papa')) {
        leakCount += 1
      }
      buildLanguageModel({ provider: 'openai', model: 'gpt-4.1-mini', apiKey: plain })
      latencies.push(performance.now() - t0)
    }

    await pool.query('DELETE FROM owner_ai_providers WHERE owner_id = $1', [ownerId])
    const medMs = stats(latencies).median
    return {
      name: 'B4: BYOK AES-256-GCM Vault Round-Trip & Zero-Leak Check',
      roundTripMs: stats(latencies),
      shareOf1200msLlmTurnPct: Number(((medMs / 1200) * 100).toFixed(3)),
      secretLeakCount: leakCount,
      errorCount: errors,
      limiter: 'PostgreSQL INSERT/SELECT round-trip (AES-256-GCM itself is sub-millisecond)',
    }
  } finally {
    await pool.end()
  }
}

// ---------------------------------------------------------------------------
// B5: v1 vs v2 Footprint & Live Companion Memory Delta
// ---------------------------------------------------------------------------
async function runB5FootprintDelta() {
  const baseline = fs.existsSync(BASELINE_PATH)
    ? JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    : null

  const tracked = cp.execSync('git ls-files').toString().trim().split(/\r?\n/).filter(Boolean)
  const untracked = cp
    .execSync('git ls-files --others --exclude-standard')
    .toString()
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
  const allFiles = [...new Set([...tracked, ...untracked])]
  const srcFiles = allFiles.filter((f) => f.startsWith('src/'))
  let srcLoc = 0
  for (const f of srcFiles) {
    try {
      srcLoc += fs.readFileSync(f, 'utf8').split(/\r?\n/).length
    } catch {
      // ignore
    }
  }

  const walk = (d) =>
    fs.existsSync(d)
      ? fs
          .readdirSync(d, { withFileTypes: true })
          .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
      : []

  const distFiles = walk('dist/frontend')
  const jsAssets = distFiles.filter((f) => f.endsWith('.js'))
  const cssAssets = distFiles.filter((f) => f.endsWith('.css'))
  const sz = (f) => {
    const b = fs.readFileSync(f)
    return { raw: b.length, gzip: zlib.gzipSync(b).length }
  }
  const entryHtml = fs.existsSync('dist/frontend/index.html')
    ? fs.readFileSync('dist/frontend/index.html', 'utf8')
    : ''
  const entryMatch = /src="\/assets\/([^"]+\.js)"/.exec(entryHtml)
  const entryPath = entryMatch ? path.join('dist/frontend/assets', entryMatch[1]) : null

  const v2 = {
    totalWorkspaceFiles: allFiles.length,
    srcFiles: srcFiles.length,
    srcLoc,
    distFrontendTotalBytes: distFiles.reduce((s, f) => s + fs.statSync(f).size, 0),
    distJsCount: jsAssets.length,
    distJsRawBytes: jsAssets.reduce((s, f) => s + fs.statSync(f).size, 0),
    distJsGzipBytes: jsAssets.reduce((s, f) => s + sz(f).gzip, 0),
    distCssRawBytes: cssAssets.reduce((s, f) => s + fs.statSync(f).size, 0),
    distCssGzipBytes: cssAssets.reduce((s, f) => s + sz(f).gzip, 0),
    entryJs:
      entryPath && fs.existsSync(entryPath)
        ? { file: path.basename(entryPath), ...sz(entryPath) }
        : null,
  }

  // Measure live OS Companion stdio handshake + RSS
  let companionMetrics = null
  try {
    const t0 = performance.now()
    const transport = new StdioClientTransport({
      command: 'node',
      args: ['packages/papa-os-companion/server.mjs'],
      stderr: 'ignore',
    })
    const client = new Client({ name: 'bench', version: '2.0.0' })
    await client.connect(transport)
    const listed = await client.listTools()
    const handshakeMs = Number((performance.now() - t0).toFixed(2))
    await client.close()
    companionMetrics = {
      handshakeAndListToolsMs: handshakeMs,
      toolCount: listed.tools.length,
      parentNodeRssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
    }
  } catch (err) {
    companionMetrics = { error: err instanceof Error ? err.message : 'failed' }
  }

  return {
    name: 'B5: v1 vs v2 Footprint & Companion Startup Delta',
    v1Baseline: baseline,
    v2Current: v2,
    delta: baseline
      ? {
          srcFiles: v2.srcFiles - baseline.srcFiles,
          srcLoc: v2.srcLoc - baseline.srcLoc,
          srcLocPct: Number((((v2.srcLoc - baseline.srcLoc) / baseline.srcLoc) * 100).toFixed(1)),
          distJsRawBytes: v2.distJsRawBytes - baseline.distJsRawBytes,
          distJsGzipBytes: v2.distJsGzipBytes - baseline.distJsGzipBytes,
          entryJsGzipDelta:
            v2.entryJs && baseline.entryJs ? v2.entryJs.gzip - baseline.entryJs.gzip : null,
        }
      : null,
    osCompanion: companionMetrics,
    errorCount: companionMetrics?.error ? 1 : 0,
  }
}

async function main() {
  const outIdx = process.argv.indexOf('--out')
  const outPath = outIdx >= 0 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : DEFAULT_OUT

  const report = {
    capturedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    b1_dynamicMcpDiscovery: runB1DynamicDiscovery(),
    b2_osContextUiaVsPng: await runB2OsContext(),
    b3_postgresAndAttention: await runB3PostgresAndAttention(),
    b4_byokVault: await runB4ByokVault(),
    b5_footprintAndCompanion: await runB5FootprintDelta(),
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

await main()
