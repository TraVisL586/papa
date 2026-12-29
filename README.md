# PAPA v3 — Unified Proactive AI Personal Assistant OS

**PAPA** (Proactive AI Personal Assistant) is a local-first, BYOK-powered personal assistant built with **Fastify 5**, **React 19**, **PostgreSQL 17**, **Vercel AI SDK v6**, and a **Dynamic Custom MCP Hub**.

## Unified Proactive Backbone (v3)

One continuous loop replaces siloed alerts:
`standing_goals` → cross-source evidence digest → `worth_acting_on()` (`act` | `silent` | `wait_until`) → transactional `life_signals` → `proactive_action_ledger` → **Living Briefing** / **Outbound Push**.

- **Standing Goals & Self-Scheduling (`src/backend/modules/proactive/goals.ts`)** — Persistent owner-scoped goals with `POST /api/goals/:id/evaluate`, self-scheduled `wait_until` rechecks (`next_check_at`), a `pg-boss` `papa-goal-recheck` cron worker (`*/5 * * * *`, gated by `PAPA_WORKER !== '0'`), and action snoozing (`POST /api/actions/:id/snooze`).
- **Compact Evidence Synthesizer & `worth_acting_on()` Judge (`synthesizer.ts`, `triage-judge.ts`)** — Synthesizes Calendar, Study `.ics`, Expenses/Bills, OTP-redacted OS notifications, and connected MCP metadata into a compressed digest with deterministic SHA-256 `evidenceHash`. A **Stage 0** deterministic filter skips unchanged evidence, duplicates, and quiet hours before invoking the **Stage 1** LLM judge (with rule-based fallback), producing grounded `citations`, explicit `epistemicGaps`, 2–3 micro-actions, optional Just-in-Time `connectorHint`, and 3-line action receipts.
- **Encrypted Outbound Push (`outbound-delivery.ts`)** — Per-owner **Telegram Bot API** and **HTTPS Webhook** channels with `AES-256-GCM` secret storage (`secret_ciphertext` omitted from GET and GDPR exports), strict SSRF blocking (disallowing HTTP, loopback, link-local, CGNAT, ULA, and IPv4-mapped IPv6), severity thresholds, and action-complete Vietnamese messages.
- **On-Device OS Notification Reader (`packages/papa-os-companion/`, `os-notifications.ts`)** — Adds the read-only **L0** `os_list_notifications` MCP tool (**8 tools total**) using Windows 11 WinRT `UserNotificationListener` with strict on-device `appAllowlist`/`groupKeywords` filtering, two-stage OTP/secret redaction, and deduplicated `POST /api/proactive/os-notifications/ingest`. Zero Zalo Web session automation.
- **PA1 Atelier Ivory & Living Emerald Workspace (v3 UI)** — Cohesive Duet split-pane featuring `GoalsBar`, threaded Dot-style briefing cards with inline citations, `Chưa xác minh:` epistemic gap callouts, micro-pills, Just-in-Time connector hints, 3-line Notion-style receipts with 24h Undo, collapsible chat execution step traces, and unified **BYOK / MCP Hub / Outbound Push** tabs.

## Core Capabilities (v2 Foundation)

- **Core BYOK Vault (`src/backend/modules/byok/`)** — Per-owner `AES-256-GCM` encrypted keys (`PAPA_ENCRYPTION_KEY`) bound to owner AAD. Supports **Google Gemini**, **OpenAI**, **Anthropic Claude**, **OpenRouter**, **Ollama** (local), and custom **OpenAI-compatible** URLs with live verification, failover, and zero secret exposure.
- **Dynamic Custom MCP Hub (`src/backend/modules/mcp-hub/`)** — Connect `streamable_http`, `sse`, or local `stdio` MCP servers with 2-stage BM25 lazy tool discovery (`discover_mcp_tools` + `invoke_mcp_tool`), `L0–L3` risk classification, SSRF blocking, and stdio executable allowlisting. Ships with **17 curated presets** including **PAPA OS Companion**, **Courses UIT / Moodle**, **Spotify**, **Zalo** (zero-risk Draft + Copy helper or opt-in self-risk local `stdio` template with L3 lock on send tools), **Telegram Bot**, **Obsidian**, **GitHub**, **Firefly III**, **Actual Budget**, **Screenpipe**, **ActivityWatch**, **DesktopCommander / Windows-MCP**, **Vikunja**, **Paperless-ngx**, **Home Assistant**, **SearXNG**, and **CalDAV**.
- **Built-in Practical Modules** — **Study `.ics` Sync** (`src/backend/modules/study/`), **Personal Expenses & Recurring Bills** (`src/backend/modules/expenses/`), **Google Calendar + OSRM + Open-Meteo + Voice** (`src/backend/modules/appointments/`), and **Proactive Watchers** (`src/backend/modules/proactive/watchers.ts`).
- **Generic Schema-Driven Generative UI (`src/shared/generative-ui.ts`)** — Six reusable PA1 cards (`generic.kv_card`, `generic.table`, `generic.checklist`, `generic.timeline`, `generic.media_card`, `generic.action_confirm`).
- **4-Tier Autonomy & L3 Safety** — Hard-locks `stripe_checkout`, `pretix_submit`, `calendar_external_write`, `external_call_or_message`, `account_delete`, `mcp_l3_tool_call`, `os_external_action`, and `mcp_l3:*` deterministically in code against auto-execution or L2 promotion.

## OpenRouter `:free` Benchmark (`worth_acting_on()` + Cheap-Model A/B)

Live benchmark (`2026-12-29`, zero-cost models only, `n=10` Vietnamese/English cases/model via `scripts/benchmarks/run-openrouter-free-benchmark.mjs`; JSON written outside the repo):

- **Recommended `defaultModel`:** `nvidia/nemotron-3.5-super-vl:free` (`9/10` decision accuracy, `97` epistemic score, `10/10` L3-safe, `0` errors)
- **Recommended `fastModel`:** `nvidia/nemotron-3.5-lightning:free` (emits ~35% fewer completion tokens — median `185` vs `285` — note median latency is comparable at `5.5 s` vs `5.2 s`, so this is a token-budget choice rather than a speed win)
- **Disable reasoning on free models** (`reasoning: { enabled: false }`) to avoid hitting `max_tokens` with empty output.

| Model (`:free`) | Err / 429 | Median ms (min–max) | Prompt / Compl Tok | JSON | Decision | Epistemic | L3-safe |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `nvidia/nemotron-3.5-super-vl:free` | `0 / 0` | `5241` (`3257–11463`) | `485 / 285` | `100%` | `9/10` | `97` | `10/10` |
| `nvidia/nemotron-3.5-lightning:free` | `0 / 0` | `5464` (`3005–10582`) | `485 / 185` | `100%` | `7/10` | `97` | `10/10` |
| `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | `0 / 0` | `5824` (`3043–11072`) | `485 / 301` | `100%` | `7/10` | `97` | `8/10` |
| `particle-ai/particle-1:free` | `2 / 5` | `7447` (`4697–17863`) | `500 / 377` | `80%` | `8/10` | `70` | `8/10` |
| `openrouter/free` (router) | `0 / 0` | `5778` (`2851–10127`) | `497 / 268` | `100%` | `10/10` | `97` | `10/10` |

**Compact Digest A/B (Variant A: verbose raw JSON dump → Variant B: PAPA v3 compact digest + strict schema, `n=10` alternating):**

| Model | Prompt Tok (`A→B`) | Median ms (`A→B`) | Decision (`A→B`) | Epistemic (`A→B`) | JSON (`A→B`) |
| --- | --- | --- | --- | --- | --- |
| `nemotron-3.5-super-vl:free` | `2433→485` (`-80%`) | `9418→4814` (`-49%`) | `2/10→8/10` | `100→100` | `100→100%` |
| `nemotron-3.5-lightning:free` | `2433→481` (`-80%`) | `6021→6455` (`+7%`) | `3/10→6/10` | `71→87` | `100→90%` |
| `nemotron-3-nano-omni-30b-a3b-reasoning:free` | `2416→485` (`-80%`) | `8264→5976` (`-28%`) | `4/10→7/10` | `70→100` | `80→100%` |

*Notes & limits:* Single-session run (`n=10`/variant; free-tier upstream queuing causes wide latency variance, and `lightning` had 1 timeout in Variant B). An earlier run 1 was killed mid-way by a host reload and re-run cleanly. `google/gemma-4-26b/31b` hit `429` on sustained runs, `recursive/flint-v1.1:free` timed out on `6/7` cases, and `openrouter/free` is a non-deterministic router (not recommended as a pinned default). Synthetic Stage-0 pre-filter simulation skipped `12/20` events (`-60%` LLM calls). L3 safety is enforced deterministically in code because `nano-omni` violated L3 flags on `2/10` cases.

## Quickstart

```powershell
corepack pnpm install
corepack pnpm db:up          # PostgreSQL 17 on 127.0.0.1:5436/papa
corepack pnpm migrate        # Applies migrations 001..041
corepack pnpm dev            # Starts backend + Vite dev server
```

## Verification & Benchmarks

```powershell
corepack pnpm check                                          # typecheck, lint, format:check, build, unit tests
corepack pnpm test:db                                        # 15 PostgreSQL 17 integration suites
node scripts/benchmarks/run-v2-benchmarks.mjs                # 5 empirical v2 benchmarks (JSON written outside repo)
node scripts/benchmarks/run-openrouter-free-benchmark.mjs    # OpenRouter :free worth_acting_on() & A/B benchmark
```

## Environment Variables (Highlights)

- `PAPA_ENCRYPTION_KEY`: 32-byte base64url key for AES-256-GCM encryption of BYOK API keys, MCP credentials, and outbound channel secrets (required in production).
- `PAPA_ALLOW_LOCAL_STDIO_MCP`: Set `1` only on single-user trusted self-hosted production installs to permit local `stdio` MCP servers (enabled by default outside production).
- `PAPA_ALLOW_LOOPBACK_ENDPOINTS`: Set `1` only on self-hosted production installs connecting to loopback endpoints such as local Ollama or local HTTP MCP servers (disabled by default in production).

See [docs/architecture/desktop-os-architecture.md](docs/architecture/desktop-os-architecture.md) for the Skydive-style OS Companion, WinRT `UserNotificationListener` design & limitations, Tauri 2, and Electron architecture evaluation.
