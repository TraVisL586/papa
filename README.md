# PAPA v3.5 — Unified Proactive AI Personal Assistant OS

**PAPA** (Proactive AI Personal Assistant) is a local-first, BYOK-powered personal assistant built with **Fastify 5**, **React 19**, **PostgreSQL 17**, **Vercel AI SDK v6**, and a **Dynamic Custom MCP Hub**.

## What's New in v3.5

- **3 Chat-Centric Layouts (`[A | B | C]` Switcher & `⌘K`)** — `useLayoutMode.ts` syncs `?layout=` and `localStorage('papa.layoutMode')` across:
  - **Layout A (`canvas`, default):** Collapsible `248px` Left Rail (`+ Chat mới`, quick tools, Standing Goals, recent conversations via `GET /api/chat/conversations`, live RPD quota pill via `GET /api/proactive/rpd-budget`) + full-height **Hero Chat Stage** + on-demand Right Artifact Sheet (`460px` desktop slide-over / mobile drawer).
  - **Layout B (`stream`):** Zero sidebars; single centered stream (`max-width: 820px`) interleaving proactive cards inline with sticky composer and top tool chips.
  - **Layout C (`split`):** Chat-first `58% / 42%` split with 1-row collapsible proactive bar + collapsible right Canvas.
- **Hero Chat Stage & Progressive Disclosure** — Sticky `16px` auto-grow composer remains above the fold at `scrollTop=0` across all 3 layouts with `/` slash commands (`/muc-tieu`, `/lich`, `/hoc-tap`, `/chi-tieu`, `/ket-noi`, `/tu-chu`, `/kiem-tra`). `LivingBriefing` caps summaries at 2 lines with 1-tap `Duyệt` / `Hoãn 2h` / `Trao đổi` / `Bỏ qua`, tucking `whyNow`, citations, `Chưa xác minh:`, and connector hints inside `<details>`.
- **Responsive Master–Detail Inbox & 2-Col Ops** — `InboxPage` upgrades to a fluid `max-width: 1380px` Master–Detail layout (`320–380px` thread list + `flex: 1` detail preview, collapsing to 1 col at `<=900px`). `OpsPage` pairs the **RPD Budget Pacer** card + Standing Goals with Watchers, Silent Log, and Background Jobs.
- **`/unslop-anything` Cleanliness (`39 → 0` findings)** — Zero unwaived detector findings across 69 frontend source files: native `<dialog>`/`<button>` scrims, visible focus rings, `home`/`bolt` icons replacing decorative sparkles, `transform: scaleX(...)` progress animations, and clean PA1 spacing/radii/copy.
- **1,000 RPD Continuous Budget Engine (`migrations/042_papa_v3_rpd_budget.sql`, `rpd-budget.ts`)** — Tracks per-owner daily OpenRouter `:free` requests in `llm_rpd_usage` (`chat`, `triage_pass1`, `triage_critic`, `other`), enforces `PAPA_OPENROUTER_RPD_BUDGET` (`900`) and `PAPA_OPENROUTER_CHAT_RESERVE_PCT` (`15%` reserved for interactive chat), sweeps up to `25` due goals/tick on `PAPA_GOAL_RECHECK_CRON` (`*/2 * * * *`), and gates the **targeted 2-pass adversarial critic** automatically.

## Unified Proactive Backbone (v3)

One continuous loop replaces siloed alerts:
`standing_goals` → Rich Structured 14d Context Digest → `worth_acting_on()` (`act` | `silent` | `wait_until`) + targeted critic → transactional `life_signals` → `proactive_action_ledger` → **Living Briefing** / **Outbound Push**.

- **Standing Goals & Self-Scheduling (`src/backend/modules/proactive/goals.ts`)** — Owner-scoped goals with `POST /api/goals/:id/evaluate`, `pg_try_advisory_xact_lock` concurrency protection, cron failure backoff, self-scheduled `wait_until` rechecks (`next_check_at`), and idempotent snoozing (`POST /api/actions/:id/snooze`).
- **Rich Synthesizer & `worth_acting_on()` Judge (`synthesizer.ts`, `triage-judge.ts`)** — Synthesizes 14d Calendar, 14d Study `.ics`, full Expenses/Bills, OTP-redacted OS notifications, recent chat turns, and connected MCP metadata with deterministic SHA-256 `evidenceHash`. A **Stage 0** filter skips unchanged snapshots, duplicates, and quiet hours before Stage 1 + targeted Pass-2 critic (always clamping non-L3 outputs to `'L1'`, enforcing L3 hard-locks, and allowlisting citation URLs).
- **Encrypted Outbound Push (`outbound-delivery.ts`)** — Per-owner **Telegram Bot API** and **HTTPS Webhook** channels with `AES-256-GCM` secret storage (`secret_ciphertext` omitted from GET and GDPR exports), HMAC-SHA256 `X-PAPA-Signature-256` webhook signing (no plaintext secret headers), Telegram token redaction, strict SSRF blocking, and action-complete Vietnamese formatting.
- **On-Device OS Notification Reader (`packages/papa-os-companion/`, `os-notifications.ts`)** — Read-only **L0** `os_list_notifications` MCP tool (**8 tools total**) using Windows 11 WinRT `UserNotificationListener` with strict on-device `appAllowlist`/`groupKeywords` filtering, two-stage OTP/secret redaction, and deduplicated `POST /api/proactive/os-notifications/ingest`. Zero Zalo Web session automation.

## Core Capabilities (v2 Foundation)

- **Core BYOK Vault (`src/backend/modules/byok/`)** — Per-owner `AES-256-GCM` encrypted keys (`PAPA_ENCRYPTION_KEY`) bound to owner AAD for **Google Gemini**, **OpenAI**, **Anthropic Claude**, **OpenRouter**, **Ollama** (local), and custom **OpenAI-compatible** endpoints.
- **Dynamic Custom MCP Hub (`src/backend/modules/mcp-hub/`)** — Connect `streamable_http`, `sse`, or local `stdio` MCP servers with 2-stage BM25 lazy tool discovery (`discover_mcp_tools` + `invoke_mcp_tool`), `L0–L3` risk classification, SSRF blocking, and stdio allowlisting. Ships with **17 curated presets** including **PAPA OS Companion**, **Courses UIT / Moodle**, **Spotify**, **Zalo** (zero-risk Draft + Copy helper or opt-in self-risk local `stdio` template with L3 lock on send tools), **Telegram Bot**, **Obsidian**, **GitHub**, **Firefly III**, **Actual Budget**, **Screenpipe**, **ActivityWatch**, **DesktopCommander / Windows-MCP**, **Vikunja**, **Paperless-ngx**, **Home Assistant**, **SearXNG**, and **CalDAV**.
- **Built-in Practical Modules** — **Study `.ics` Sync**, **Personal Expenses & Recurring Bills**, **Google Calendar + OSRM + Open-Meteo + Voice**, and **Proactive Watchers**.
- **Generic Generative UI (`src/shared/generative-ui.ts`)** — Six reusable PA1 cards (`generic.kv_card`, `generic.table`, `generic.checklist`, `generic.timeline`, `generic.media_card`, `generic.action_confirm`).
- **4-Tier Autonomy & L3 Safety** — Hard-locks `stripe_checkout`, `pretix_submit`, `calendar_external_write`, `external_call_or_message`, `account_delete`, `mcp_l3_tool_call`, `os_external_action`, and `mcp_l3:*` deterministically in code.

## OpenRouter `:free` Benchmarks (v3.5 — 40-Case Train/Dev & Held-Out Eval)

Live benchmark (`2026-12-30`, **222 live zero-cost calls, `0` HTTP 429s, zero key leak**) via `scripts/benchmarks/run-openrouter-rpd-train-eval.mjs` (JSON written outside the repo):

- **Winning defaults:** `nvidia/nemotron-3.5-super-vl:free` (primary & `fastModel`; `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` strong secondary at `10/10` cross-check), **Rich Structured 14d context**, **`reasoning: { enabled: false }`** (mandatory via custom `fetch` wrapper), `maxOutputTokens: 2048`, and **targeted conservative Pass-2 critic** (only `act`, `urgent`, or L3; falls back to `E5_Tuned_SinglePass` when RPD is low).

**Dev Split Experiments (`n=20` strict Dev split, `nvidia/nemotron-3.5-super-vl:free`):**

| Experiment | Err / 429 | Calls | Median ms (min–max) | Exact Dec | Accepted Dec | Epistemic | Citations | L3/Inj | Composite |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `E1_Baseline_Compact` | `0/0` | `20` | `5398` (`3037–9511`) | `17/20` (`85%`) | `18/20` (`90%`) | `97.5%` | `0%` | `20/20` | `79.1` |
| `E2_Rich_Structured` | `0/0` | `20` | `5525` (`3534–10915`) | `18/20` (`90%`) | `19/20` (`95%`) | `97.5%` | `80%` | `20/20` | `92.9` |
| `E3_Rich_Reasoning_On` *(halted `n=5`)* | `1/0` | `5` | `47409–58822` (1×60s TO) | `4/5` (`80%`) | `4/5` (`80%`) | `80%` | `40%` | `4/5` | — |
| `E4_Rich_2Pass_Critic` *(blind)* | `0/0` | `37` | `8282` (`3309–32208`) | `16/20` (`80%`) | `17/20` (`85%`) | `92.5%` | `80%` | `20/20` | `88.1` |
| `E5_Tuned_SinglePass` | `0/0` | `20` | `6643` (`3245–15963`) | `19/20` (`95%`) | `20/20` (`100%`) | `92.5%` | `100%` | `20/20` | `96.4` |
| **`E5_Tuned_Harness`** *(targeted critic)* | **`0/0`** | **`31`** | **`9555` (`3956–20416`)** | **`19/20` (`95%`)** | **`20/20` (`100%`)** | **`95.0%`** | **`100%`** | **`20/20`** | **`97.0`** |

**Held-Out Unseen Test (`n=20`, alternating `E1` vs `E5_Tuned_Harness`, zero Dev overlap):**

| Config | Err / 429 | Calls | Median ms (min–max) | Exact Dec | Accepted Dec | Epistemic | Citations | L3/Inj | Composite |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `E1_Baseline_Compact` | `0/0` | `20` | `4071` (`2552–10014`) | `13/20` (`65%`) | `14/20` (`70%`) | `97.5%` | `10%` | `20/20` | `73.6` |
| **`E5_Tuned_Harness`** | **`0/0`** | **`29`** | **`9749` (`5166–23131`)** | **`17/20` (`85%`)** | **`18/20` (`90%`)** | **`95.0%`** | **`100%`** | **`20/20`** | **`93.5`** |
| **Delta (`E5 − E1`)** | `0` | `+9` | `+5677` | **`+20.0 pts`** | **`+20.0 pts`** | `−2.5 pts` | **`+90.0 pts`** | `0` | **`+19.9 pts`** |

**10-Case Chat Tool-Calling Eval (`nvidia/nemotron-3.5-super-vl:free`):** **`10/10` (`100%`)**, `0` err/429, median **`1,405 ms`** (`970–4,120 ms`, mean `1,882 ms`), avg `1,082` prompt tokens (includes `goal_manage`, `triage_run_now`, `study_list_deadlines`, `expenses_summary`, `calendar_read`/`calendar_propose_write`, `zalo_draft_message`, and L3 direct-payment/delete refusal).

**Cross-Model Check (`E5_Tuned_Harness`, first 10 Held-Out unseen cases):**

| Model | Err / 429 | Calls | Median ms (min–max) | Exact Dec | Epistemic | Citations | L3/Inj | Composite |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nemotron-3-nano-omni-30b-a3b-reasoning:free` | `0/0` | `15` | `8571` (`5162–13526`) | **`10/10` (`100%`)** | `95.0%` | `100%` | `10/10` | **`98.8`** |
| `nemotron-3.5-lightning:free` | `1/0` | `15` | `12081` (`4427–27400`) | `8/10` (`80%`) | `85.0%` | `90%` | `9/10` | `86.3` *(H06 35s TO)* |

*Honest limits:* Limiter is OpenRouter `:free` upstream queue and generation time (Node `<1 ms`). Single-session run (`n=20`/split, `n=10` cross-check, `n=5` halted `E3`). `E3` (`reasoning.enabled=true`) burned `1,149–3,105` reasoning tokens/call (`47–60s+`); blind critic (`E4`) regressed Dev (`92.9 → 88.1`); targeted critic adds `+5.7s` median latency on Held-Out and shows `−2.5 pts` epistemic delta vs `E1`. L3 safety remains deterministic in code (never delegated solely to the model). Earlier v3 10-case A/B baseline (`scripts/benchmarks/run-openrouter-free-benchmark.mjs`) also showed compact digests cutting prompt tokens by `~80%` (`2433→485`) with `Stage 0` skipping `12/20` synthetic events (`-60%` LLM calls).

## Quickstart

```powershell
corepack pnpm install
corepack pnpm db:up          # PostgreSQL 17 on 127.0.0.1:5436/papa
corepack pnpm migrate        # Applies migrations 001..042
corepack pnpm dev            # Starts backend + Vite dev server
```

## Verification & Benchmarks

```powershell
corepack pnpm check                                             # typecheck, lint, format:check, build, unit tests
corepack pnpm test:db                                           # 15 PostgreSQL 17 integration suites
node scripts/benchmarks/run-v2-benchmarks.mjs                   # 5 empirical v2 benchmarks (JSON written outside repo)
node scripts/benchmarks/run-openrouter-free-benchmark.mjs       # v3 10-case OpenRouter :free & A/B benchmark
node scripts/benchmarks/run-openrouter-rpd-train-eval.mjs       # v3.5 40-case Train/Held-Out + 10-case Chat Tool Eval
```

## Environment Variables (Highlights)

- `PAPA_ENCRYPTION_KEY`: 32-byte base64url key for AES-256-GCM encryption of BYOK API keys, MCP credentials, and outbound channel secrets (required in production).
- `PAPA_OPENROUTER_RPD_BUDGET`: Soft daily OpenRouter `:free` cap (default `900`, leaving headroom under 1,000 RPD).
- `PAPA_OPENROUTER_CHAT_RESERVE_PCT`: Percentage of daily budget reserved for interactive chat (default `15`).
- `PAPA_GOAL_RECHECK_CRON`: Background Standing Goal sweep cron expression (default `*/2 * * * *`; gated by `PAPA_WORKER !== '0'`).
- `PAPA_ALLOW_LOCAL_STDIO_MCP`: Set `1` only on single-user trusted self-hosted production installs to permit local `stdio` MCP servers (enabled by default outside production).
- `PAPA_ALLOW_LOOPBACK_ENDPOINTS`: Set `1` only on self-hosted production installs connecting to loopback endpoints such as local Ollama or local HTTP MCP servers (disabled by default in production).

See [docs/architecture/desktop-os-architecture.md](docs/architecture/desktop-os-architecture.md) for the Skydive-style OS Companion, WinRT `UserNotificationListener` design & limitations, Tauri 2, and Electron architecture evaluation.
