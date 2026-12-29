export type CachedMcpTool = {
  id: string
  serverId: string
  serverSlug: string
  serverName: string
  toolName: string
  title: string | null
  description: string
  inputSchema: Record<string, unknown>
  defaultTier: 'L0' | 'L1' | 'L2' | 'L3'
  hardLockedL3: boolean
  tags: string[]
  policyMode?: 'observe' | 'prepare' | 'auto_with_undo' | 'disabled'
}

export type RankedMcpTool = CachedMcpTool & {
  score: number
}

// Unambiguous phrase-level bilingual aliases applied before tokenization.
// Avoids single-word collisions (e.g. Vietnamese "bai" in "bai hat" vs "bai tap").
// NOTE: Used solely by the LLM-called `discover_mcp_tools` index, NOT for chat intent routing.
const PHRASE_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['bai hat', 'track song music spotify'],
  ['nghe nhac', 'music track spotify play'],
  ['bat nhac', 'music track spotify play now_playing'],
  ['tam dung nhac', 'pause playback spotify'],
  ['tam dung', 'pause playback'],
  ['dang phat', 'now_playing playing spotify'],
  ['hoc bai', 'study playlist'],
  ['bai tap', 'assignments assignment homework deadline moodle'],
  ['mon hoc', 'courses course moodle'],
  ['hoc ky', 'grades moodle'],
  ['diem so', 'grades moodle'],
  ['courses uit', 'moodle courses assignments'],
  ['tin nhan', 'message messages unread zalo telegram'],
  ['nhan tin', 'send_message message reply zalo'],
  ['chua doc', 'unread list_unread'],
  ['tra loi', 'reply send_message'],
  ['gui thong bao', 'send_message notification telegram'],
  ['man hinh', 'screen ocr screenpipe'],
  ['ghi am', 'audio transcripts transcript screenpipe'],
  ['cuoc hop', 'meeting audio transcripts screenpipe'],
  ['vua xem', 'screen ocr frames recent screenpipe'],
  ['ung dung', 'apps top_apps window activitywatch'],
  ['nhieu nhat', 'top_apps summary activitywatch'],
  ['tap trung', 'focus focus_score activitywatch'],
  ['thoi gian', 'time daily_summary activitywatch'],
  ['ghi chu', 'note notes obsidian vault markdown'],
  ['lien quan', 'backlinks obsidian'],
  ['gan day', 'recent list_recent_notes'],
  ['chi tieu', 'summary expense transactions firefly'],
  ['so du', 'accounts balance balances firefly actual'],
  ['tai khoan', 'accounts firefly'],
  ['ngan sach', 'budget month_budget actual firefly'],
  ['phong bi', 'envelope envelope_balances actual'],
  ['hoa don', 'bills bill document invoice paperless firefly'],
  ['tai lieu', 'document documents paperless'],
  ['bat tat den', 'light call_light_service homeassistant'],
  ['den phong', 'light call_light_service homeassistant'],
  ['khoa cua', 'lock check_lock_status homeassistant'],
  ['smart home', 'homeassistant home assistant'],
  ['nha', 'homeassistant'],
  ['cua so', 'window windows active_window os'],
  ['bo nho tam', 'clipboard os'],
  ['ui tree', 'ui_tree uia accessibility'],
]

const SINGLE_TOKEN_ALIASES: Readonly<Record<string, readonly string[]>> = {
  nhac: ['music', 'track', 'spotify', 'playlist'],
  moodle: ['courses', 'assignments', 'grades', 'deadlines'],
  zalo: ['message', 'messages', 'unread', 'send_message'],
  telegram: ['send_message', 'chats', 'updates'],
  obsidian: ['note', 'notes', 'vault', 'backlinks'],
  firefly: ['summary', 'accounts', 'bills', 'transactions'],
  actual: ['budget', 'envelope', 'balances'],
  screenpipe: ['ocr', 'transcripts', 'frames'],
  activitywatch: ['apps', 'focus', 'daily_summary'],
  paperless: ['document', 'documents', 'search_documents'],
  homeassistant: ['entity', 'light', 'lock'],
  nha: ['homeassistant'],
  den: ['light', 'call_light_service'],
  khoa: ['lock', 'check_lock_status'],
  pdf: ['document', 'documents', 'paperless'],
  pr: ['pull', 'requests', 'github'],
  ci: ['workflow', 'runs', 'github'],
  todo: ['task', 'vikunja'],
  viec: ['task', 'vikunja'],
  lich: ['calendar', 'caldav', 'event'],
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd')
    .replace(/[^a-z0-9\s_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokenize(text: string): string[] {
  return normalize(text)
    .split(/[\s_]+/)
    .filter((tok) => tok.length >= 2)
}

function expandQuery(rawQuery: string): { direct: Set<string>; expanded: Set<string> } {
  const norm = normalize(rawQuery)
  const direct = new Set(tokenize(norm))
  const expanded = new Set<string>()

  for (const [phrase, target] of PHRASE_ALIASES) {
    if (norm.includes(phrase)) {
      for (const tok of tokenize(target)) {
        if (!direct.has(tok)) expanded.add(tok)
      }
    }
  }

  for (const tok of [...direct]) {
    const aliases = SINGLE_TOKEN_ALIASES[tok]
    if (aliases) {
      for (const alias of aliases) {
        for (const sub of tokenize(alias)) {
          if (!direct.has(sub)) expanded.add(sub)
        }
      }
    }
  }

  return { direct, expanded }
}

/**
 * 2-stage BM25-inspired dynamic tool retriever over an owner's cached MCP tool inventory.
 * Called lazily by the LLM via `discover_mcp_tools` to avoid dumping hundreds of schemas into context.
 */
export function rankMcpTools(
  tools: readonly CachedMcpTool[],
  query: string,
  limit = 6,
): RankedMcpTool[] {
  const enabledTools = tools.filter((t) => t.policyMode !== 'disabled')
  if (!enabledTools.length) return []

  const rawTokens = tokenize(query)
  if (!rawTokens.length) {
    return enabledTools.slice(0, limit).map((t) => ({ ...t, score: 0 }))
  }

  const { direct, expanded } = expandQuery(query)
  const N = enabledTools.length

  const docs = enabledTools.map((tool) => {
    const propNames =
      tool.inputSchema &&
      typeof tool.inputSchema === 'object' &&
      'properties' in tool.inputSchema &&
      tool.inputSchema.properties &&
      typeof tool.inputSchema.properties === 'object'
        ? Object.keys(tool.inputSchema.properties as Record<string, unknown>).join(' ')
        : ''
    const serverTokens = new Set(tokenize(`${tool.serverSlug} ${tool.serverName}`))
    const toolTokens = new Set(tokenize(`${tool.toolName} ${tool.title ?? ''}`))
    const fieldText = `${tool.serverSlug} ${tool.serverName} ${tool.toolName} ${tool.title ?? ''} ${tool.description} ${tool.tags.join(' ')} ${propNames}`
    const tokens = tokenize(fieldText)
    const counts = new Map<string, number>()
    for (const tok of tokens) counts.set(tok, (counts.get(tok) ?? 0) + 1)
    return { tool, tokens, serverTokens, toolTokens, counts, len: Math.max(1, tokens.length) }
  })

  const avgLen = docs.reduce((sum, d) => sum + d.len, 0) / Math.max(1, N)
  const df = new Map<string, number>()
  const allTerms = new Set([...direct, ...expanded])
  for (const term of allTerms) {
    let freq = 0
    for (const doc of docs) {
      if (doc.counts.has(term)) freq += 1
    }
    if (freq > 0) df.set(term, freq)
  }

  const k1 = 1.5
  const b = 0.75

  const ranked = docs.map((doc) => {
    let score = 0
    let serverMatched = false
    for (const term of allTerms) {
      const tf = doc.counts.get(term) ?? 0
      if (tf === 0) continue
      const docFreq = df.get(term) ?? 1
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5))
      const bm25 = idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (doc.len / avgLen))))
      const isDirect = direct.has(term)
      const weight = isDirect ? 1.0 : 0.7
      let fieldBoost = 1.0
      if (doc.serverTokens.has(term)) {
        fieldBoost = 2.5
        serverMatched = true
      } else if (doc.toolTokens.has(term)) {
        fieldBoost = 1.6
      }
      score += bm25 * weight * fieldBoost
    }
    // Slight tie-breaker when server name explicitly matched AND a tool verb matched
    if (serverMatched && score > 0) score *= 1.15
    return { ...doc.tool, score: Number(score.toFixed(4)) }
  })

  return ranked
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.toolName.localeCompare(b.toolName))
    .slice(0, Math.max(1, Math.min(20, limit)))
}
