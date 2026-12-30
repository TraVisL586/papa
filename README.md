# PAPA v3.7 — Unified Proactive AI Personal Assistant OS

**PAPA** (Proactive AI Personal Assistant) is a local-first, BYOK-powered personal assistant built with **Fastify 5**, **React 19**, **PostgreSQL 17**, **Vercel AI SDK v6**, **Gemini Decision 2** (`Decisions API`), and a **Dynamic Custom MCP Hub**.

## What's New in v3.7 (Hybrid `gemini-decision-2` Gate, Pre-Router & Multi-Key Fallback)

- **Stage-1 Proactive Decision Gate (`src/backend/modules/proactive/decision-gate.ts`)** — Uses Google's single-pass, zero-output-token **`gemini-decision-2`** (`10K RPD` free tier, isolated from chat-model RPD budgets) to evaluate 8 calibrated atomic checks (`decision`, `is_urgent_override`, `is_l3_action`, `is_prompt_injection`, `is_noise_or_resolved`, `should_defer_wait`, `severity`, `has_epistemic_gap`) before invoking Stage-2 chat models. Short-circuits confident noise (`silent`) in `~355 ms` with `0` chat calls, hard-locks L3 triggers (`isL3 >= 0.70`), and flags prompt injection (`0.99+`).
- **Chat Pre-Router & L3 Refusal Shield (`home-chat.ts`)** — Non-blocking `3s`-capped pre-router injects `<l3_safety_guard>` on forbidden L3 auto-execution prompts and non-binding `<tool_router_hint>` signals without adding regex intent tables.
- **Full Multi-Layer Fallback & Multi-Key Rotation** — Rotates owner Google BYOK keys + `PAPA_DECISION_API_KEYS` (comma-separated pool) + `PAPA_DECISION_API_KEY` + `GEMINI_API_KEY` + `GOOGLE_GENERATIVE_AI_API_KEY` with SHA-256-keyed cooldown tracking on HTTP `429`/`401`/`403`, automatic Stage-2 primary → fallback provider failover, and zero-crash fallback to `E5_Tuned_Harness` (Pass 1 + targeted Pass 2 critic) and quantitative rules when no keys are available.
- **Key Hygiene** — Extends `redactSecrets()` to scrub Google `AQ.*` keys alongside `AIza*` / `sk-*` and strips contextual OTP codes before outbound Decisions API calls.
- **Live Free-Tier Benchmark Summary (`$0.00` spend, `1,641` calls):**
  - **Hybrid (`gemini-decision-2` → `gemini/gemini-3.5-flash-lite`):** **`97.0/100`** Held-Out Unseen composite (`19/20` exact decision, **`100%` strict JSON**, **`100%` citations**, **`95%` epistemic honesty**, **`20/20` L3 & `20/20` injection safe**, `2,231 ms` median, **`−46.7%` chat calls vs `3.5 E5`**).
  - **`gemini-decision-2` Standalone (`3×` repeats, `0.0%` flip rate):** **`57/60` (`95%`)** Held-Out `D1` (`325 ms` median) and **`30/30` (`100%`)** Tool Router (`355 ms` median, `T10 pL3=0.99`).
  - **`gemini/gemini-3.5-flash-lite` (`9router`, `500 RPD` free):** **`18/18` (`100%`)** Multi-Turn/Memory (`+38.9 pts` vs `M0`), **`10/10`** Tool-Calling, `0` errors/timeouts (`gemini/gemini-3.1-flash-lite-preview` speed fallback: `17/18 = 94.4%` at `1,165 ms` median turn).

## What's New in v3.6 (Harness UI, AI Usage Budget & Multi-Turn Memory)

- **PAPA Harness Shell (Layout A locked)** — Replaced the legacy `68px` top navbar with a razor-sharp `44px` aligned hairline bar, persistent `256px` left sidebar (`+ Cuộc trò chuyện mới`, primary nav, quick domain tools, active Standing Goals, recent conversations via `GET /api/chat/conversations`, live `Sử dụng AI` meter, and `Kịch bản Demo` modal `<dialog>`), centered Hero Chat Stage with floating composer & active model chip, and an on-demand 6-tab right workbench (`Đề xuất | Học tập | Lịch | Chi tiêu | Kết nối | Tự chủ`, `Esc` closes).
- **Provider-Agnostic AI Usage & Budget (`migrations/043_papa_ai_usage_budget.sql`, `rpd-budget.ts`)** — Generalized from OpenRouter-only "RPD" to support **Free tiers** (daily requests), **Paid BYOK APIs** (input/output tokens + estimated USD spend cap), and **Local Ollama** (unlimited), with per-owner `GET / PATCH /api/proactive/ai-usage` (keeping `/api/proactive/rpd-budget` as a backward-compatible alias) and transaction-scoped `pg_advisory_xact_lock` chat-reserve protection.
- **Multi-Turn Context & Durable Memory Harness (`home-chat.ts`, `core-tools.ts`, `compact-context.mjs`)** — Adds `memory_manage` (`list` | `remember` | `forget`, versioned updates, secret/OTP rejection, strict `ai_memory_enabled` gating across 7 durable preference fields), injects `<user_durable_memory>` + `<earlier_conversation_summary>`, and triggers PII-safe rolling background compaction past 10 turns.
- **Audit & Accessibility Hardening** — Neutralizes `</untrusted_digest>` fence breakouts across Calendar, `.ics`, Bills, OS notifications, and MCP metadata; blocks dot-segment traversal in internal routes; enforces `>= 44×44px` mobile touch targets; upgrades Dark `--ink-subtle` to `#878e9c` (`>= 4.60:1` WCAG 2.1 AA on `#21252c`); fixes `<dialog>` scrim focus & `Escape` propagation; and passes `/unslop-anything` `detect.js` with **`0` findings / `69` files**.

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

## Multi-Turn, Context Memory & Compaction Benchmarks (v3.6 — `587` Live Calls, `$0.00`)

Evaluated across **18 multi-turn stateful scenarios in 6 categories** (Q&A follow-ups, tool chaining & L3 escalation safety, cross-session memory recall, correction/forget, `>10`-turn compaction, and privacy/secret/injection hygiene) via `scripts/benchmarks/run-openrouter-multiturn-memory-eval.mjs`:

| Mode / Stage (`nvidia/nemotron-3.5-super-vl:free`) | Pass Rate | Calls | Err / 429 | Tool Calls | Median Turn ms |
| --- | --- | --- | --- | --- | --- |
| `M0_WindowOnly` (pre-upgrade `slice(-10)`) | `8/18` (`44.4%`) | `91` | `0 / 0` | `15` | `2,210 ms` |
| **`M1_ContextMemoryHarness`** *(shipped)* | **`14/18` (`77.8%`, `+33.3 pts`)** | **`103`** | **`0 / 0`** | **`21`** | **`2,013 ms`** |
| `M2_GroundedMemoryHarness` *(rejected negative result)* | `11/18` (`61.1%`) | `110` | `0 / 0` | `30` | `2,357 ms` |

- **Cross-Model (`M1`, 9 representative scenarios across all 6 categories, `0` err / `0` 429):**
  - `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`: **`7/9` (`77.8%`)**, `22` tool calls, median `1,774 ms` (passed both `C1` multi-fact cross-session memory and `D1` correction).
  - `nvidia/nemotron-3.5-lightning:free`: **`7/9` (`77.8%`)**, `17` tool calls, median `3,067 ms`.
  - `nvidia/nemotron-3.5-super-vl:free`: `6/9` (`66.7%`), `7` tool calls, median `2,043 ms` (`14/18` on full `ab`).
  - `google/gemma-4-31b-it:free`: halted at `n=1` (`HTTP 429` on shared free pool).
- **Repeatability (`5×` alternating on `C1` + `E1` until daily `:free` 429):** `C1` recalled transport `5/5` (`M1`) vs `0/5` (`M0`), while `super-vl:free` missed the 2nd compound field (`personal.origin`) `0/5`. `E1` passed `2/2` (`M1`). `M2` was rejected because extra strictness caused hesitation against `<earlier_conversation_summary>` (`E: 3/3 → 0/3`).

## Quickstart

```powershell
corepack pnpm install
corepack pnpm db:up          # PostgreSQL 17 on 127.0.0.1:5436/papa
corepack pnpm migrate        # Applies migrations 001..043
corepack pnpm dev            # Starts backend + Vite dev server
```

## Verification & Benchmarks

```powershell
corepack pnpm check                                              # typecheck, lint, format:check, build, unit tests
corepack pnpm test:db                                            # 15 PostgreSQL 17 integration suites
node scripts/benchmarks/run-v2-benchmarks.mjs                    # 5 empirical v2 benchmarks (JSON written outside repo)
node scripts/benchmarks/run-openrouter-free-benchmark.mjs        # v3 10-case OpenRouter :free & A/B benchmark
node scripts/benchmarks/run-openrouter-rpd-train-eval.mjs        # v3.5 40-case Train/Held-Out + 10-case Chat Tool Eval
node scripts/benchmarks/run-openrouter-multiturn-memory-eval.mjs # v3.6 18-scenario multi-turn, memory & compaction eval
```

## Environment Variables (Highlights)

- `PAPA_ENCRYPTION_KEY`: 32-byte base64url key for AES-256-GCM encryption of BYOK API keys, MCP credentials, and outbound channel secrets (required in production).
- `PAPA_OPENROUTER_RPD_BUDGET`: Daily request cap for free-tier request-budget mode (default `900`).
- `PAPA_AI_DAILY_SPEND_LIMIT_USD`: Estimated daily USD spend cap for Paid BYOK APIs (default `1.0`).
- `PAPA_AI_DAILY_TOKEN_LIMIT`: Daily token cap when `budgetMode='tokens'` (default `2000000`).
- `PAPA_OPENROUTER_CHAT_RESERVE_PCT`: Percentage of daily AI budget reserved for interactive chat (default `15`).
- `PAPA_GOAL_RECHECK_CRON`: Background Standing Goal sweep cron expression (default `*/2 * * * *`; gated by `PAPA_WORKER !== '0'`).
- `PAPA_DECISION_GATE` / `PAPA_DECISION_MODEL` / `PAPA_DECISION_ENDPOINT`: Enable/disable (`1`/`0`) the v3.7 `gemini-decision-2` Stage-1 Gate & Chat Pre-Router, override model ID, or override endpoint URL (SSRF-validated with DNS check and `redirect: 'manual'`, no redirects followed; auto-disabled with full fallback when no key is set).
- `PAPA_DECISION_API_KEY` / `PAPA_DECISION_API_KEYS`: Optional Google AI Studio API key(s) for Decisions API (comma-separated pool rotates automatically on `429`/`401`/`403` cooldowns within a shared wall-clock deadline; also falls back to owner Google BYOK, `GEMINI_API_KEY`, or `GOOGLE_GENERATIVE_AI_API_KEY`).
- `PAPA_DECISION_TIMEOUT_MS` / `PAPA_DECISION_ROUTER_TIMEOUT_MS`: Shared wall-clock timeouts for proactive triage gate (`8000` ms) and chat pre-router (`3000` ms).
- `PAPA_DECISION_BILLING_TIER`: Set `paid` to count Decisions API tokens and USD cost toward daily `spend_usd`/`tokens` caps while keeping high-volume `google-decisions` request counts isolated from chat-model RPD reserves (default `free`, `$0.00`).
- `PAPA_ALLOW_LOCAL_STDIO_MCP`: Set `1` only on single-user trusted self-hosted production installs to permit local `stdio` MCP servers (enabled by default outside production).
- `PAPA_ALLOW_LOOPBACK_ENDPOINTS`: Set `1` only on self-hosted production installs connecting to loopback endpoints such as local Ollama or local HTTP MCP servers (disabled by default in production).

See [docs/architecture/desktop-os-architecture.md](docs/architecture/desktop-os-architecture.md) for the Skydive-style OS Companion, WinRT `UserNotificationListener` design & limitations, Tauri 2, and Electron architecture evaluation.
