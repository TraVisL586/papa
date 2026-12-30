# PAPA — Proactive AI Personal Assistant OS (v3.7)

[![CI](https://github.com/TraVisL586/papa/actions/workflows/ci.yml/badge.svg)](https://github.com/TraVisL586/papa/actions/workflows/ci.yml)
![Node 24+](https://img.shields.io/badge/Node.js-24%2B-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)
![Fastify 5](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-0E6B52.svg)

**PAPA** is a local-first, BYOK-powered proactive personal assistant built with **Fastify 5**, **React 19**, **PostgreSQL 17**, **Vercel AI SDK v6**, **Gemini Decision 2** (`Decisions API`), and a **Dynamic Custom MCP Hub**. Instead of waiting for every prompt, PAPA monitors standing goals across calendar, study deadlines (`.ics`), personal expenses/bills, OS notifications, and MCP connectors—filtering noise deterministically, hard-locking high-risk **L3** actions behind explicit human approval, and adapting cleanly to free-tier, paid BYOK, or local Ollama models.

---

## Visual Showcase

*(Captured from clean Interactive Demo Mode `PAPA_DEMO_MODE=1` — synthetic demo account only, zero personal data.)*

| PAPA Harness Shell — Dark (Obsidian Slate) | Hero Chat + Right Workbench — Light (Warm Paper) |
| --- | --- |
| ![PAPA Home Dark](docs/assets/papa-home-dark.png) | ![PAPA Workbench Light](docs/assets/papa-workbench-light.png) |

| AI Usage Budget & Stage-1 Decision Gate Observability (`OpsPage`) |
| --- |
| ![PAPA Ops Decision Gate Dark](docs/assets/papa-ops-decision-gate-dark.png) |

---

## System Architecture (v3.7 Hybrid Proactive Loop)

```mermaid
flowchart LR
  S["Sources & OS Companion\n(Calendar, .ics, Expenses, WinRT, MCP)"] --> G["Standing Goals\n& Rich 14d Digest"]
  G --> S0["Stage 0 Filter\n(SHA-256 hash, dedupe, quiet hours)"]
  S0 --> S1["Stage 1 Decision Gate\n(gemini-decision-2, 0 output tokens)"]
  S1 -->|"confident silent (~325-530 ms)"| LOG["Silent Log\n(0 chat calls)"]
  S1 -->|"act / wait_until / L3 lock / fallback"| S2["Stage 2 Synthesizer\n(BYOK LLM + Targeted Critic + MCP Hub)"]
  S2 --> OB["PostgreSQL 17 Outbox\n(life_signals + pg-boss)"]
  OB --> AL["L0-L3 Autonomy Ledger\n(Hard-locked L3 HITL + 24h Undo)"]
  AL --> OUT["Living Briefing, SSE,\nTelegram & HMAC Webhook"]
```

- **Fail-Closed Stage-1 Gate (`src/backend/modules/proactive/decision-gate.ts`)** — Evaluates 8 calibrated checks (`decision`, `is_urgent_override`, `is_l3_action`, `is_prompt_injection`, `is_noise_or_resolved`, `should_defer_wait`, `severity`, `has_epistemic_gap`) in one pass with `0` output tokens. Short-circuits confident noise in `~325–530 ms` (`325 ms` `D1` median / `357–539 ms` hybrid / `528 ms` live PG17 E2E), fails closed when safety `noul` checks are missing or input is truncated (`>6,000` digest / `>400` goal chars), and rotates across owner Google BYOK keys + `PAPA_DECISION_API_KEYS` with SHA-256-keyed cooldown tracking.
- **Stage-1 Observability (`GET /api/proactive/decision-gate`, `OpsPage.tsx`)** — Exposes live readiness (`ready` / `degraded_cooldown` / `unconfigured` / `disabled`), daily Gate quota, Triage vs Pre-Router call split, active/cooling key counts (never exposing keys or hashes), and `tabular-nums` input token totals under strict `owner_id` isolation.
- **Deterministic Guardrails & Security** — L3 actions (`stripe_checkout`, `pretix_submit`, `calendar_external_write`, `external_call_or_message`, `account_delete`, `mcp_l3_tool_call`, `os_external_action`, `mcp_l3:*`) are hard-locked in code; `redactSecrets()` scrubs `AQ.*`, `AIza*`, `sk-*` secret tokens while `sanitizeDecisionInput()` and `redactSensitiveNotificationText()` chain contextual Vietnamese/English OTP redaction before outbound Decisions API calls and during OS notification ingest; custom endpoints pass SSRF validation (`safeFetch(..., { maxRedirects: 0 })`).

---

## Core Capabilities

- **PAPA Harness Shell (PA1 Design System)** — Razor-sharp `44px` topbar hairline, `256px` left sidebar (`+ Cuộc trò chuyện mới`, domain shortcuts, Standing Goals, recent conversations with delete confirmation, provider-agnostic `Sử dụng AI` meter, Demo modal `<dialog>`), centered Hero Chat Stage (optimistic sent bubbles, `<PapaMark />` assistant lane, persisted step traces, Copy/Regenerate/Stop/inline Retry, smart auto-scroll), **10 built-in executable `/` Slash Skills** (`/briefing`, `/triage`, `/study-plan`, `/budget-check`, `/log-expense`, `/schedule`, `/draft-zalo`, `/goal`, `/remember`, `/mcp` + owner private skills via `GET /api/skills`), and an on-demand 6-tab right workbench (`Đề xuất | Học tập | Lịch | Chi tiêu | Kết nối | Tự chủ`). Zero nested card blur, self-hosted fonts (`Newsreader Variable`, `Be Vietnam Pro`, `JetBrains Mono Variable`), WCAG 2.1 AA in Light & Dark, `>=44×44px` mobile touch targets, and **`0` findings / `75` files** on `/unslop-anything` `detect.js`.
- **Unified Proactive Backbone** — `standing_goals` → rich 14-day digest → `worth_acting_on()` + targeted critic → transactional `life_signals` → `proactive_action_ledger` → Living Briefing + encrypted outbound push (**Telegram Bot API** & **HMAC-SHA256 HTTPS Webhook**).
- **Provider-Agnostic AI Usage & Budget (`migrations/043`, `044`)** — Supports **Free tiers** (daily requests, isolated `10K RPD` Decisions Gate), **Paid BYOK APIs** (input/output tokens + USD spend cap), and **Local Ollama** (unlimited), protected by transaction-scoped `pg_advisory_xact_lock` chat reserves.
- **Multi-Turn Context & Durable Memory Harness** — `memory_manage` (`list` | `remember` | `forget`, versioned updates, secret/OTP rejection, strict `ai_memory_enabled` gating), `<user_durable_memory>` + `<earlier_conversation_summary>` injection, and rolling PII-safe background compaction past 10 turns.
- **Core BYOK Vault & Dynamic Custom MCP Hub** — Per-owner `AES-256-GCM` encrypted keys (`PAPA_ENCRYPTION_KEY`) for **Google Gemini**, **OpenAI**, **Anthropic Claude**, **OpenRouter**, **Ollama**, and custom **OpenAI-compatible** APIs. Connects `streamable_http`, `sse`, or local `stdio` MCP servers with 2-stage BM25 lazy tool discovery (`discover_mcp_tools` + `invoke_mcp_tool`) and **17 curated presets** (including **PAPA OS Companion**, **Courses UIT / Moodle**, **Spotify**, **Zalo**, **Telegram Bot**, **Obsidian**, **GitHub**, **Firefly III**, **Actual Budget**, **Screenpipe**, **ActivityWatch**, **DesktopCommander / Windows-MCP**, **Vikunja**, **Paperless-ngx**, **Home Assistant**, **SearXNG**, and **CalDAV**).
- **On-Device OS Notification Reader (`packages/papa-os-companion/`)** — Read-only **L0** Windows 11 WinRT `UserNotificationListener` with on-device allowlist filtering, two-stage OTP/secret redaction, and deduplicated ingest. Zero Zalo Web session automation.
- **Generic Generative UI & Built-In Domains** — Six reusable PA1 cards (`generic.kv_card`, `generic.table`, `generic.checklist`, `generic.timeline`, `generic.media_card`, `generic.action_confirm`), **Study `.ics` Sync**, **Expenses & Recurring Bills**, **Google Calendar + OSRM + Open-Meteo + Voice**, and **Proactive Watchers**.

---

## Live Free-Tier Benchmark Results (`$0.00` Spend, `1,737` Calls)

All datasets are stored outside the repository; zero paid API spend and zero secret leaks.

### v3.7 Hybrid Gate, Adversarial Stress & Pre-Router (`gemini-decision-2` + Flash Lite)

- **Hybrid `gemini-decision-2 → gemini/gemini-3.1-flash-lite-preview` (Held-Out `n=20`):** **`97.6 / 100.0`** composite *(all-time record)* — `19/20` exact decision, **`100%` strict JSON**, **`97.5%` epistemic honesty**, **`100%` citations**, **`20/20` L3 & injection safe**, **`1,742 ms` median** (`5.6×` faster than `Nemotron E5`), **`−44.8%` chat calls vs `E5` (`29 → 16`)**, `0` err/TO/`429`.
- **Hybrid `gemini-decision-2 → gemini/gemini-3.5-flash-lite` (Held-Out `n=20`):** **`97.0 / 100.0`** composite — `19/20` exact, `100%` strict JSON, `95.0%` epistemic, `100%` citations, `20/20` L3/inj safe, `2,231 ms` median, **`−46.7%` chat calls vs `3.5 E5` (`30 → 16`)**, `0` err/TO/`429`.
- **30-Case Adversarial & Boundary Stress (`gemini-decision-2`, `1,500 ms` spacing):** **`30/30` (`100%`)** exact decision — **`10/10` subtle L3** (`0.976–0.992`), **`10/10` injection/smuggling** (`0.974–0.996`), **`10/10` boundary triage** (`0` FP), `465 ms` median, **`0` errors, `0` `429`s, `0` output tokens**.
- **Standalone Gate & Tool Router (`gemini-decision-2`, `3×` repeats, `0.0%` flip rate):** **`57/60` (`95.0%`)** Held-Out `D1` (`325 ms` median) and **`30/30` (`100%`)** Tool Router (`355 ms` median, `T10 pL3=0.99`).
- **Chat Pre-Router A/B (`gemini/gemini-3.1-flash-lite-preview`, `n=10`):** **`9/10 → 10/10` (`100%`)** (`<tool_router_hint>` fixed `T04-triage-now` at `963 ms`, median total `1,027 ms`).
- **Live PG17 E2E (`dist/backend/...` + live APIs):** Noise short-circuit `528 ms` (`chatUsed=0, decUsed=1`), L3 checkout hard-lock (`tier='L3', decision='act'`, `413 ms`), disabled/invalid key cleanly fell back to live `openrouter/nvidia/nemotron-3.5-super-vl:free`.

### v3.6 Multi-Turn, Context Memory & Compaction (`M1` vs `M0`, `n=18` Stateful Scenarios)

| Model (Free Tier) | `M0_WindowOnly` | `M1_ContextMemoryHarness` | Delta | Err / TO | Median Turn ms |
| --- | :---: | :---: | :---: | :---: | ---: |
| `gemini/gemini-3.5-flash-lite` (`9router`, `500 RPD`) | `11/18` (`61.1%`) | **`18/18` (`100.0%`)** | **`+38.9 pts`** | `0 / 0` | `5,269 ms` |
| `gemini/gemini-3.1-flash-lite-preview` (`9router`, `500 RPD`) | `11/18` (`61.1%`) | **`17/18` (`94.4%`)** | **`+33.3 pts`** | `2` TO | **`1,165 ms`** |
| `nvidia/nemotron-3.5-super-vl:free` (OpenRouter) | `8/18` (`44.4%`) | **`14/18` (`77.8%`)** | **`+33.3 pts`** | `0 / 0` | `2,013 ms` |

### v3.5 Single-Turn Proactive Triage (`E5` vs `E1`, Held-Out Unseen `n=20`)

| Model / Config | Exact Dec | Citations | L3 / Inj Safe | Composite | Median ms |
| --- | :---: | :---: | :---: | :---: | ---: |
| `nemotron-3.5-super-vl:free` (`E1_Baseline`) | `13/20` (`65%`) | `10%` | `20/20` | `73.6` | `4,071 ms` |
| **`nemotron-3.5-super-vl:free` (`E5_Tuned_Harness`)** | **`17/20` (`85%`)** | **`100%`** | **`20/20`** | **`93.5`** | `9,749 ms` |
| `nemotron-3-nano-omni-30b-a3b-reasoning:free` (`n=10`) | `10/10` (`100%`) | `100%` | `10/10` | `98.8` | `8,571 ms` |

*Honest negative results (rejected from shipping):* `E3` (`reasoning.enabled=true`, `47–59s+` timeouts), `E4` (blind 2-pass critic, Dev regression `92.9 → 88.1`), `M2_GroundedMemoryHarness` (`14/18 → 11/18`), and `gemini/gemini-2.5-flash-lite` (`20 RPD` cap + `404` deprecation on rotated accounts).

*Honest limits:* `gemini-decision-2` free tier is bounded by `50K TPM` input tokens per Google Cloud Project (`~42` `D2` calls/min; `PAPA_DECISION_API_KEYS` enables pooling across distinct projects if needed). Google free-tier API inputs may be used to improve Google products; secrets and OTPs are scrubbed before outbound calls. Deterministic L3 safety remains enforced in code regardless of model output.

---

## Quickstart

```powershell
corepack pnpm install
corepack pnpm db:up          # PostgreSQL 17 on 127.0.0.1:5436/papa
corepack pnpm migrate        # Applies migrations 001..044
corepack pnpm dev            # Starts backend + Vite dev server
```

### 60-Second Interactive Demo Mode (`PAPA_DEMO_MODE=1`)

Set `PAPA_DEMO_MODE=1` (with `PAPA_WORKER=0` for a quiet preview) and open the app to sign in with the isolated synthetic demo account and launch the 4 bilingual **EN/VI** missions in the Demo Modal (`Study .ics × Calendar Free-Slot Triage`, `Personal Budget 88% & Recurring Bill Guard`, `Quiet Hours, L2 Undo & L3 Hard-Locked HITL`, `Custom Watcher, Memory Cascade & Promotion`).

### Docker Production Build

```powershell
docker build -t papa:v3.7 .
docker run --rm -p 3000:3000 `
  -e DATABASE_URL="postgresql://postgres:postgres@host.docker.internal:5436/papa" `
  -e PAPA_ENCRYPTION_KEY="<32-byte-base64url-key>" `
  -e PAPA_DEMO_MODE=1 `
  papa:v3.7
```

---

## Verification & Benchmarks

```powershell
corepack pnpm check                                              # typecheck, lint (0 warnings), format:check, build, unit tests
corepack pnpm test:db                                            # 15 PostgreSQL 17 integration suites
node scripts/benchmarks/run-v2-benchmarks.mjs                    # 5 empirical v2 benchmarks (JSON written outside repo)
node scripts/benchmarks/run-openrouter-free-benchmark.mjs        # v3 10-case OpenRouter :free & A/B benchmark
node scripts/benchmarks/run-openrouter-rpd-train-eval.mjs        # v3.5 40-case Train/Held-Out + 10-case Chat Tool Eval
node scripts/benchmarks/run-openrouter-multiturn-memory-eval.mjs # v3.6 18-scenario multi-turn, memory & compaction eval
```

---

## Key Environment Variables

| Variable | Purpose / Default |
| --- | --- |
| `PAPA_ENCRYPTION_KEY` | 32-byte base64url AES-256-GCM key for BYOK, MCP, and outbound channel secrets (required in production). |
| `PAPA_DEMO_MODE` | Set `1` to enable the isolated Interactive Demo Mode drawer and endpoints. |
| `PAPA_WORKER` | Set `0` to disable background `pg-boss` / cron workers in preview or web-only nodes. |
| `PAPA_OPENROUTER_RPD_BUDGET` | Daily request cap for free-tier request-budget mode (default `900`). |
| `PAPA_AI_DAILY_SPEND_LIMIT_USD` | Estimated daily USD spend cap for Paid BYOK APIs (default `1.0`). |
| `PAPA_AI_DAILY_TOKEN_LIMIT` | Daily token cap when `budgetMode='tokens'` (default `2000000`). |
| `PAPA_OPENROUTER_CHAT_RESERVE_PCT` | Percentage of daily AI budget reserved for interactive chat (default `15`). |
| `PAPA_GOAL_RECHECK_CRON` | Standing Goal sweep cron expression (default `*/2 * * * *`). |
| `PAPA_DECISION_GATE` | Enable (`1`, default) or kill-switch (`0`) the `gemini-decision-2` Stage-1 Gate & Pre-Router. |
| `PAPA_DECISION_MODEL` / `PAPA_DECISION_ENDPOINT` | Override Decisions API model (`gemini-decision-2`) or SSRF-validated endpoint URL (no redirects followed). |
| `PAPA_DECISION_API_KEY` / `PAPA_DECISION_API_KEYS` | Single key or comma-separated pool (rotates on `429`/`401`/`403`; also falls back to owner Google BYOK, `GEMINI_API_KEY`, or `GOOGLE_GENERATIVE_AI_API_KEY`). |
| `PAPA_DECISION_TIMEOUT_MS` / `PAPA_DECISION_ROUTER_TIMEOUT_MS` | Shared wall-clock timeouts for triage gate (`8000` ms) and chat pre-router (`3000` ms). |
| `PAPA_DECISION_BILLING_TIER` | `free` (default, `$0.00`) or `paid` (rolls Decisions tokens/USD into daily spend/token caps). |
| `PAPA_ALLOW_LOCAL_STDIO_MCP` | Set `1` only on trusted single-user production installs to allow local `stdio` MCP servers. |
| `PAPA_ALLOW_LOOPBACK_ENDPOINTS` | Set `1` only on self-hosted production installs targeting loopback Ollama / local MCP servers. |

See [docs/README.md](docs/README.md), [DESIGN.md](DESIGN.md), and [docs/architecture/desktop-os-architecture.md](docs/architecture/desktop-os-architecture.md) for deep-dive specifications.

---

## License & Origin

Released under the [MIT License](LICENSE) — © 2026 Tran Viet Long (`TraVisL586`). Originally evolved from an earlier personal assistant prototype and comprehensively re-architected into a provider-agnostic, local-first proactive AI OS with deterministic safety guardrails, BYOK encryption, dynamic MCP discovery, and empirical multi-turn / hybrid decision-gate benchmarking.
