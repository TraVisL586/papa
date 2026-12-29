export type McpTransport = 'streamable_http' | 'sse' | 'stdio'

export type McpPreset = {
  id: string
  name: string
  category: 'os' | 'study' | 'media' | 'messaging' | 'productivity' | 'finance' | 'dev' | 'home'
  summary: string
  transport: McpTransport
  defaultCommand?: string
  defaultArgs?: readonly string[]
  defaultEndpointUrl?: string
  envKeys: readonly {
    key: string
    label: string
    required: boolean
    secret: boolean
    placeholder?: string
  }[]
  headerKeys?: readonly {
    key: string
    label: string
    required: boolean
    secret: boolean
    placeholder?: string
  }[]
  sourceRepo: string
  provenanceLabel: 'Local OS' | 'Open Source' | 'Official API' | 'Community (Self-Risk)'
  requiresRiskAck: boolean
  riskWarning?: string
  setupHint: string
}

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: 'papa-os-companion',
    name: 'PAPA OS Companion (Active Window & UIA)',
    category: 'os',
    summary:
      'Skydive-style local awareness via native Accessibility Tree (UI Automation), window list, clipboard, and notifications. Auto-redacts password fields.',
    transport: 'stdio',
    defaultCommand: 'node',
    defaultArgs: ['packages/papa-os-companion/server.mjs'],
    envKeys: [],
    sourceRepo: 'local/papa-os-companion',
    provenanceLabel: 'Local OS',
    requiresRiskAck: false,
    setupHint: 'Built into PAPA. Runs locally via stdio; os_open_target is hard-locked to L3 HITL.',
  },
  {
    id: 'screenpipe',
    name: 'Screenpipe (Screen OCR & Audio Memory)',
    category: 'os',
    summary:
      'Search continuous local screen OCR and audio history stored privately on your machine.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'screenpipe-mcp'],
    envKeys: [
      {
        key: 'SCREENPIPE_API_URL',
        label: 'Screenpipe URL',
        required: false,
        secret: false,
        placeholder: 'http://127.0.0.1:3030',
      },
    ],
    sourceRepo: 'mediar-ai/screenpipe',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Install and run Screenpipe desktop app locally first (default port 3030).',
  },
  {
    id: 'activitywatch',
    name: 'ActivityWatch (Time & Focus Tracking)',
    category: 'os',
    summary: 'Query local ActivityWatch app-usage buckets and focus analytics.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'activitywatch-mcp-server'],
    envKeys: [],
    sourceRepo: '8bitgentleman/activitywatch-mcp-server',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Requires ActivityWatch running locally on port 5600.',
  },
  {
    id: 'desktop-commander',
    name: 'DesktopCommander / Windows-MCP',
    category: 'os',
    summary:
      'Local filesystem, process, and accessibility desktop automation. Write/exec tools stay L3 locked.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@wonderwhy-er/desktop-commander'],
    envKeys: [],
    sourceRepo: 'wonderwhy-er/DesktopCommanderMCP',
    provenanceLabel: 'Open Source',
    requiresRiskAck: true,
    riskWarning:
      'Grants local command/file capabilities to your machine. Every destructive/shell/write tool is hard-locked to L3 HITL confirmation.',
    setupHint:
      'Pair with OS-level least-privilege folders. On Windows, CursorTouch/Windows-MCP is an alternative via uvx.',
  },
  {
    id: 'moodle-uit',
    name: 'Courses UIT / Moodle MCP',
    category: 'study',
    summary:
      'Query Moodle courses, assignments, grades, and forum updates directly (complementing built-in .ics sync).',
    transport: 'stdio',
    defaultCommand: 'uvx',
    defaultArgs: ['moodle-mcp'],
    envKeys: [
      {
        key: 'MOODLE_URL',
        label: 'Moodle URL',
        required: true,
        secret: false,
        placeholder: 'https://courses.uit.edu.vn',
      },
      { key: 'MOODLE_TOKEN', label: 'Moodle WebService Token', required: true, secret: true },
    ],
    sourceRepo: 'loyaniu/moodle-mcp',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint:
      'If your university blocks Moodle WebService tokens, use PAPA built-in .ics Calendar sync in Học tập tab instead.',
  },
  {
    id: 'spotify',
    name: 'Spotify (OAuth PKCE)',
    category: 'media',
    summary:
      'Search tracks, inspect now-playing, manage playlists, and control playback (Premium needed for remote control).',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@modelcontextprotocol/server-spotify'],
    envKeys: [
      { key: 'SPOTIFY_CLIENT_ID', label: 'Spotify Client ID', required: true, secret: false },
      {
        key: 'SPOTIFY_CLIENT_SECRET',
        label: 'Spotify Client Secret',
        required: true,
        secret: true,
      },
    ],
    sourceRepo: 'coconutbird/spotify-mcp',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint:
      'Create a free app at developer.spotify.com. Remote play/pause/skip requires Spotify Premium.',
  },
  {
    id: 'zalo-local-stdio',
    name: 'Zalo Personal (Local Stdio Template)',
    category: 'messaging',
    summary:
      'Connect your own self-installed local Zalo MCP over stdio. Zero unofficial Zalo code is bundled in PAPA.',
    transport: 'stdio',
    defaultCommand: 'node',
    defaultArgs: ['C:/path/to/your-local-zalo-mcp/dist/index.js'],
    envKeys: [],
    sourceRepo: 'community/local-zalo-mcp',
    provenanceLabel: 'Community (Self-Risk)',
    requiresRiskAck: true,
    riskWarning:
      'Unofficial personal Zalo automation violates Zalo ToS and carries account-ban / session-leak risk. PAPA bundles zero unofficial Zalo code; you run this locally at your own risk. All send/message tools are hard-locked to L3 HITL confirmation.',
    setupHint:
      'Prefer PAPA built-in Zalo Draft Helper (1-click Copy) for zero-risk usage, or Official Zalo OA API for business bots.',
  },
  {
    id: 'telegram-bot',
    name: 'Telegram Bot',
    category: 'messaging',
    summary:
      'Send reminders/briefings or inspect messages through the official Telegram Bot API. Send tools stay L3 locked.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@chaindead/telegram-mcp'],
    envKeys: [{ key: 'TELEGRAM_BOT_TOKEN', label: 'Bot Token', required: true, secret: true }],
    sourceRepo: 'Official Telegram Bot API',
    provenanceLabel: 'Official API',
    requiresRiskAck: false,
    setupHint: 'Create a bot via @BotFather on Telegram and copy its token.',
  },
  {
    id: 'obsidian',
    name: 'Obsidian Vault (Markdown Second Brain)',
    category: 'productivity',
    summary: 'Search notes, read frontmatter, and traverse links inside a local Obsidian vault.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'obsidian-mcp'],
    envKeys: [
      {
        key: 'OBSIDIAN_VAULT_PATH',
        label: 'Vault folder path',
        required: true,
        secret: false,
        placeholder: 'D:/Notes',
      },
    ],
    sourceRepo: 'LWaetzig/obsidian-mcp',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Works directly on Markdown files even when Obsidian is closed.',
  },
  {
    id: 'vikunja',
    name: 'Vikunja (Self-Hosted Tasks)',
    category: 'productivity',
    summary:
      'Manage tasks, projects, labels, and due dates via Vikunja native MCP (v2.7+) or community wrapper.',
    transport: 'streamable_http',
    defaultEndpointUrl: 'https://your-vikunja.example/api/v1/mcp',
    envKeys: [],
    headerKeys: [
      {
        key: 'Authorization',
        label: 'Authorization Header (Bearer <token>)',
        required: true,
        secret: true,
        placeholder: 'Bearer tk_...',
      },
    ],
    sourceRepo: 'go-vikunja/vikunja',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Generate an API token in Vikunja settings and point to your HTTPS MCP endpoint.',
  },
  {
    id: 'paperless-ngx',
    name: 'Paperless-ngx (Receipts & PDFs)',
    category: 'productivity',
    summary:
      'Search invoices, utility bills, warranties, and PDFs stored in your self-hosted archive.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'paperless-ngx-mcp'],
    envKeys: [
      { key: 'PAPERLESS_URL', label: 'Paperless URL', required: true, secret: false },
      { key: 'PAPERLESS_TOKEN', label: 'API Token', required: true, secret: true },
    ],
    sourceRepo: 'barryw/PaperlessMCP',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Create an API token under Paperless-ngx profile settings.',
  },
  {
    id: 'firefly-iii',
    name: 'Firefly III (Personal Finance)',
    category: 'finance',
    summary:
      'Read real accounts, transactions, budgets, and categories from self-hosted Firefly III.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'firefly-iii-mcp'],
    envKeys: [
      { key: 'FIREFLY_III_BASE_URL', label: 'Firefly URL', required: true, secret: false },
      { key: 'FIREFLY_III_PAT', label: 'Personal Access Token', required: true, secret: true },
    ],
    sourceRepo: 'etnperlong/firefly-iii-mcp',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Pairs seamlessly alongside PAPA built-in Personal Expenses & Bills.',
  },
  {
    id: 'actual-budget',
    name: 'Actual Budget (Local-First Finance)',
    category: 'finance',
    summary: 'Inspect envelopes, spending trends, and uncategorized transactions in Actual Budget.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'actual-mcp'],
    envKeys: [
      { key: 'ACTUAL_SERVER_URL', label: 'Actual Server URL', required: true, secret: false },
      { key: 'ACTUAL_PASSWORD', label: 'Server Password', required: true, secret: true },
      { key: 'ACTUAL_SYNC_ID', label: 'Budget Sync ID', required: true, secret: false },
    ],
    sourceRepo: 'actualbudget/actual',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Find the Sync ID under Actual Settings -> Show advanced settings.',
  },
  {
    id: 'github',
    name: 'GitHub MCP (Dynamic Toolsets)',
    category: 'dev',
    summary:
      'Inspect repositories, issues, PRs, CI runs, and code search with dynamic toolsets enabled.',
    transport: 'stdio',
    defaultCommand: 'docker',
    defaultArgs: [
      'run',
      '-i',
      '--rm',
      '-e',
      'GITHUB_PERSONAL_ACCESS_TOKEN',
      '-e',
      'GITHUB_DYNAMIC_TOOLSETS=1',
      'ghcr.io/github/github-mcp-server',
    ],
    envKeys: [
      {
        key: 'GITHUB_PERSONAL_ACCESS_TOKEN',
        label: 'GitHub Fine-Grained PAT',
        required: true,
        secret: true,
      },
    ],
    sourceRepo: 'github/github-mcp-server',
    provenanceLabel: 'Official API',
    requiresRiskAck: false,
    setupHint: 'Use a read-only fine-grained PAT whenever possible.',
  },
  {
    id: 'searxng',
    name: 'SearXNG (Private Web Search)',
    category: 'dev',
    summary:
      'Privacy-respecting self-hosted metasearch over JSON API without commercial telemetry.',
    transport: 'stdio',
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'mcp-searxng'],
    envKeys: [
      {
        key: 'SEARXNG_URL',
        label: 'SearXNG Base URL',
        required: true,
        secret: false,
        placeholder: 'http://127.0.0.1:8080',
      },
    ],
    sourceRepo: 'searxng/searxng',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Enable format=json in SearXNG settings.yml.',
  },
  {
    id: 'home-assistant',
    name: 'Home Assistant (Smart Home)',
    category: 'home',
    summary:
      'Read sensors and toggle home lights/automations with L3 locks on destructive/security actions.',
    transport: 'streamable_http',
    defaultEndpointUrl: 'https://your-ha.example/mcp_server/sse',
    envKeys: [],
    headerKeys: [
      {
        key: 'Authorization',
        label: 'Authorization Header (Bearer <token>)',
        required: true,
        secret: true,
        placeholder: 'Bearer eyJ...',
      },
    ],
    sourceRepo: 'home-assistant/core',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Enable the official Model Context Protocol Server integration in Home Assistant.',
  },
  {
    id: 'caldav',
    name: 'CalDAV (Nextcloud / Radicale / iCloud)',
    category: 'productivity',
    summary: 'Alternative open-standard calendar bridge for users outside Google Calendar.',
    transport: 'stdio',
    defaultCommand: 'uvx',
    defaultArgs: ['caldav-mcp'],
    envKeys: [
      { key: 'CALDAV_URL', label: 'CalDAV Server URL', required: true, secret: false },
      { key: 'CALDAV_USERNAME', label: 'Username', required: true, secret: false },
      { key: 'CALDAV_PASSWORD', label: 'App Password', required: true, secret: true },
    ],
    sourceRepo: 'python-caldav/caldav',
    provenanceLabel: 'Open Source',
    requiresRiskAck: false,
    setupHint: 'Use an app-specific password instead of your main account password.',
  },
] as const

export function getMcpPreset(id: string | null | undefined): McpPreset | undefined {
  if (!id) return undefined
  return MCP_PRESETS.find((preset) => preset.id === id)
}
