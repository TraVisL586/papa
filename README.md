# PAPA v2 — Practical AI-Native Personal Assistant OS

**PAPA** (Proactive AI Personal Assistant) is a local-first, BYOK-powered personal assistant built with **Fastify 5**, **React 19**, **PostgreSQL 17**, **Vercel AI SDK v6**, and a **Dynamic Custom MCP Hub**.

## Core Capabilities (v2)

- **Core BYOK Vault (`src/backend/modules/byok/`)** — Per-owner `AES-256-GCM` encrypted keys (`PAPA_ENCRYPTION_KEY`) bound to owner AAD. Supports **Google Gemini**, **OpenAI**, **Anthropic Claude**, **OpenRouter**, **Ollama** (local), and custom **OpenAI-compatible** URLs with live connection verification, latency metrics, fallback failover, and zero secret exposure in GET responses or GDPR exports.
- **Dynamic Custom MCP Hub (`src/backend/modules/mcp-hub/`)** — Connect `streamable_http`, `sse`, or local `stdio` MCP servers with 2-stage BM25 lazy tool discovery (`discover_mcp_tools` + `invoke_mcp_tool`), automatic `L0–L3` risk classification, SSRF blocking, and stdio executable allowlisting. Ships with **17 curated presets** including:
  - **PAPA OS Companion** (`packages/papa-os-companion/` — native Windows 11 UIA Accessibility Tree, active window, clipboard, notifications, password auto-redaction, L3-locked `os_open_target`)
  - **Courses UIT / Moodle** (built-in `.ics` sync + optional `loyaniu/moodle-mcp`)
  - **Spotify** (OAuth PKCE; Premium required for remote playback)
  - **Zalo** (built-in zero-risk Draft Helper with 1-click Copy + optional self-risk local `stdio` template requiring explicit risk acknowledgement and L3 lock on send tools; zero unofficial Zalo code bundled)
  - **Telegram Bot**, **Obsidian**, **GitHub**, **Firefly III**, **Actual Budget**, **Screenpipe**, **ActivityWatch**, **DesktopCommander / Windows-MCP**, **Vikunja**, **Paperless-ngx**, **Home Assistant**, **SearXNG**, and **CalDAV**.
- **Built-in Practical Modules** — Real **Study `.ics` Sync** (`src/backend/modules/study/`), **Personal Expenses & Recurring Bills** (`src/backend/modules/expenses/`), **Google Calendar + OSRM + Open-Meteo + Voice** (`src/backend/modules/appointments/`), and **User-Defined Proactive Watchers** (`src/backend/modules/proactive/watchers.ts`).
- **Generic Schema-Driven Generative UI (`src/shared/generative-ui.ts`)** — Six reusable PA1 cards (`generic.kv_card`, `generic.table`, `generic.checklist`, `generic.timeline`, `generic.media_card`, `generic.action_confirm`) so any connected MCP renders crisp Atelier Ivory & Living Emerald UI with inline HITL confirmations.
- **4-Tier Autonomy & L3 Safety** — Hard-locks `stripe_checkout`, `pretix_submit`, `calendar_external_write`, `external_call_or_message`, `account_delete`, `mcp_l3_tool_call`, `os_external_action`, and `mcp_l3:*` against auto-execution or L2 promotion.

## Quickstart

```powershell
corepack pnpm install
corepack pnpm db:up          # PostgreSQL 17 on 127.0.0.1:5436/papa
corepack pnpm migrate        # Applies migrations 001..040
corepack pnpm dev            # Starts backend + Vite dev server
```

## Verification & Benchmarks

```powershell
corepack pnpm check                               # typecheck, lint, format:check, build, unit tests
corepack pnpm test:db                             # 15 PostgreSQL 17 integration suites
node scripts/benchmarks/run-v2-benchmarks.mjs     # 5 empirical benchmarks (JSON written outside repo)
```

## Environment Variables (v2 Highlights)

- `PAPA_ENCRYPTION_KEY`: 32-byte base64url key for AES-256-GCM encryption of BYOK API keys and MCP credentials (required in production).
- `PAPA_ALLOW_LOCAL_STDIO_MCP`: Set `1` only on single-user trusted self-hosted production installs to permit local `stdio` MCP servers (enabled by default outside production).
- `PAPA_ALLOW_LOOPBACK_ENDPOINTS`: Set `1` only on self-hosted production installs connecting to loopback endpoints such as local Ollama or local HTTP MCP servers (disabled by default in production).

See [docs/architecture/desktop-os-architecture.md](docs/architecture/desktop-os-architecture.md) for the Skydive-style OS Companion, Tauri 2, and Electron architecture evaluation.
