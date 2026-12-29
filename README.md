# PAPA — Proactive AI Personal Assistant

PAPA is a full-stack **Proactive AI Personal Assistant** that operates across **four connected life domains**—personal finance, grocery shopping, calendar/commute scheduling, and workshop events—on top of a single **PostgreSQL 17 transactional outbox, real-time SSE event bus, 4-tier autonomy ladder, and Duet split-pane workspace**.

Instead of waiting for prompts or scattering state across siloed pages, PAPA monitors structured state transitions deterministically, synthesizes cross-domain impacts before you ask, acts autonomously only when actions are safely reversible (with a 24-hour Undo Ledger), and hard-locks every high-stakes action behind explicit human-in-the-loop (HITL) approval.

> **Origin Note:** Evolved and re-architected from an earlier multi-domain hackathon prototype into a cohesive, proactive AI-native platform with typed contracts, real-time event streaming, tiered autonomy, and a self-hosted design system.

---

## Five Proactive AI-Native Pillars

1. **Cross-Domain Causal Ripple Engine**
   Relational state across money, time, inventory, and events shares one transactional outbox (`life_signals`) and `pg-boss` dispatcher (`papa-signal-dispatch`).
   - *Wallet × Shopping × Workshop*: recomputes cashflow risk whenever a cart changes or a workshop is bookmarked, proposing exact VND counter-proposals (defer event, swap pack size, or split cart).
   - *Calendar × Commute × Rain*: inserts reversible `+15m` internal departure buffers when weather or schedule gaps tighten, and suppresses redundant dinner-cooking prompts when an evening workshop overlaps.
   - *Repayment Liquidity Unlock*: detects cleared repayments and re-surfaces previously blocked carts or workshops.
   - *Memory Cascade & Clean Wipe*: preference updates re-score active watches and matches; turning AI Memory off cleanly purges derived signals and suggestions.

2. **4-Tier Autonomy Ladder + Earned Autonomy + 24h Undo Ledger**
   Every proactive action executes under an explicit policy (`autonomy_policies`) tracked in `proactive_action_ledger`:
   - **L0 Observe** — logs context into traces/briefings with zero interruption.
   - **L1 Pre-Draft (`prepare`)** — default tier; prepares a validated action card for 1-tap approval or batch triage.
   - **L2 Auto-Act with Undo (`auto_with_undo`)** — executes low-risk, reversible edits immediately with a 10-second inline Undo Toast and 24-hour Undo Ledger token (`POST /api/actions/:id/undo`).
   - **L3 Hard-Locked HITL** — `stripe_checkout`, `pretix_submit`, `calendar_external_write`, `external_call_or_message`, and `account_delete` can **never** auto-execute, regardless of policy settings.
   - **Earned Autonomy** — after 3 consecutive approvals of an L1 action class, PAPA offers promotion to L2; 2 consecutive reverts automatically demote it back to L1.

3. **Zero-Prompt Living Briefing + Ambient Signal Dot + PostgreSQL `LISTEN/NOTIFY` SSE**
   - Deterministic `proactive_briefings` synthesis runs with zero LLM calls on page load (`GET /api/briefing/current`), exposing a `tabular-nums` Pulse Strip, max 3 prioritized decisions, and recent L2 receipts.
   - An **Ambient Signal Dot** in the shell header reflects live state: **Emerald** (`calm`), **Amber** (`attention`), or **Crimson** (`urgent`).
   - A single authenticated **SSE stream (`GET /api/events`)** powered by PostgreSQL `LISTEN/NOTIFY` (`papa_owner_events`) replaces multi-endpoint polling, with `Last-Event-ID` replay, heartbeats, and strict owner isolation—requiring zero Redis infrastructure.

4. **Duet Co-Working Split-Pane + 1-Tap Batch Triage**
   - Desktop (`>=1024px`) runs a persistent **44% / 56% Duet Split-Pane**: Living Briefing + unified Chat/Voice dock on the left; live interactive Artifact Canvas (Cart + Spend Guard, Finance Ledger/Forecast, Calendar Week, Workshop Ticket, or Proactive Ops & Undo Ledger) on the right.
   - Mobile (`<1024px`) switches smoothly between `Briefing & Chat` and `Canvas` via a 2-tab pill with `44×44px` touch targets.
   - Full SPA routing preserves live calls, active NDJSON streams, composer drafts, and the Undo stack across transitions.
   - Eligible L1 cards support atomic 1-tap batch triage (`POST /api/actions/batch`); L3 cards stay visually isolated behind amber/crimson rails and inline confirmations.

5. **Attention Budgeter + Contextual Quiet Hours + "Why Silent?" Proof**
   - A centralized **Attention Gate** evaluates quiet hours (`Asia/Ho_Chi_Minh`, default `22:00–07:00`), active meeting windows (`deferred_meeting`), and daily interruption caps (default `5` live pushes/day).
   - Non-urgent notices fold silently into the briefing; 3 dismissals in 14 days automatically cool a trigger down to briefing-only.
   - The **"Why Silent?" proof log** (`GET /api/proactive/silent-log`) surfaces suppressed and deferred decisions directly inside the Ambient Signal Dot popover and Ops Canvas.

---

## Architecture

```mermaid
flowchart LR
  subgraph Client["React 19 SPA (Vite 7 + PA1 Tokens)"]
    UI["Duet Split-Pane (44% / 56%)"]
    Dot["Ambient Signal Dot + Quiet-Hours Popover"]
    GenUI["14 GenUI Widgets + L0-L3 HitlActionBar"]
    Demo["Lazy Bilingual Demo Drawer (4 Missions)"]
  end

  subgraph API["Fastify 5 Backend (Node 24, Strict TS)"]
    SSE["SSE Hub (GET /api/events)"]
    Brief["Living Briefing + Attention Gate"]
    Ripple["Ripple Synthesizer + Action Ledger"]
    Agents["AI SDK v6 Orchestrator + MCP Subagents"]
    DemoAPI["Demo Sandbox API (PAPA_DEMO_MODE=1)"]
  end

  subgraph Data["PostgreSQL 17 + pg-boss"]
    Outbox["life_signals (Transactional Outbox)"]
    Notify["LISTEN/NOTIFY (papa_owner_events)"]
    Policies["autonomy_policies + proactive_briefings"]
    Ledger["proactive_action_ledger + attention_log"]
    Jobs["pg-boss Queues (papa-*)"]
  end

  subgraph External["External Integrations"]
    LLM["AI Providers (Gateway / OpenAI / Google)"]
    OAuth["Google Calendar OAuth + OIDC"]
    Pay["Stripe Sandbox + Pretix"]
    Geo["OSRM + Open-Meteo + Web Push"]
  end

  UI <-->|"NDJSON / REST"| Agents
  UI <-->|"GET /api/briefing/current"| Brief
  Dot <-->|"EventSource (SSE)"| SSE
  Demo -->|"POST /api/demo/*"| DemoAPI
  Agents --> Outbox
  DemoAPI --> Outbox
  Outbox --> Jobs
  Jobs --> Ripple
  Ripple --> Ledger
  Ripple --> Policies
  Ripple --> Notify
  Notify --> SSE
  Agents --> LLM
  Agents --> OAuth
  Agents --> Pay
  Agents --> Geo
```

### Tech Stack

- **Runtime & Backend:** Node.js 24, Fastify 5, TypeScript 5.9, Zod 3.25, `pg`, `pg-boss` 12
- **AI & Tooling:** Vercel AI SDK v6 (`ai`), `@ai-sdk/google`, `@ai-sdk/openai`, `@ai-sdk/mcp`, Model Context Protocol SDK (`@modelcontextprotocol/sdk`)
- **Frontend:** React 19, Vite 7, full-SPA `pushState` router, self-hosted `@fontsource-variable/newsreader`, `@fontsource/be-vietnam-pro`, `@fontsource-variable/jetbrains-mono`
- **Database & Async:** PostgreSQL 17 (`LISTEN/NOTIFY`, partial & composite indexes, transactional outbox, `pg-boss` worker queues)
- **Integrations:** Stripe Sandbox, Pretix API & webhooks, Google OIDC & Calendar OAuth, Resend email, Web Push (`web-push` + VAPID), Brave / Tavily web search, OSRM routing, Open-Meteo forecasts

---

## Honest Data Provenance

Every GenUI widget and proactive action displays its real provenance tier (`Live` / `Sandbox` / `Simulated`) so reviewers and users never mistake mocked data for live transactions.

| Surface / Integration | Status | Backing Source | Notes |
| --- | --- | --- | --- |
| Abby baking catalog | **Live** | Public catalog scraper / cache | Real product metadata, thumbnails, and listed prices when fetched |
| Pretix workshops | **Live / Sandbox** | Pretix REST API & webhooks | Real event API integration; uses configured test/organizer instance |
| Stripe payments | **Sandbox** | Stripe Checkout test mode | Real webhook & idempotency flow (`papa-checkout:*`), zero real charges |
| Google Calendar & OIDC | **Live** | Google OAuth 2.0 / Calendar API | Real read/watch sync; external writes remain hard-locked at **L3** |
| OSRM commute routing | **Live** | Public or custom OSRM endpoint | Real travel duration estimates for departure planning |
| Open-Meteo weather | **Live** | Open-Meteo forecast API | Real precipitation signals feeding rain-buffer cascades |
| Gemini Live Voice | **Live** | `@ai-sdk/google` + Gemini Live | Requires `GOOGLE_GENERATIVE_AI_API_KEY`; daily cap via `PAPA_VOICE_DAILY_LIMIT` |
| Branch inventory stock | **Simulated** | PostgreSQL fixtures (`036_shopping_stock_fixtures.sql`) | Deterministic `listed <-> short` transitions for safe restock testing |
| Wallet ledger & repayments | **Simulated** | PostgreSQL session ledger (`wallet_demo_*`) | Editable sandbox scenarios and 72h repayment milestones; zero real bank access |
| Ride dispatch progress | **Simulated** | Shared deterministic state machine (`simulated-ride.ts`) | Safe ETA and booking confirmation simulation with version checks |

---

## Interactive Demo Mode (`PAPA_DEMO_MODE=1`)

When `PAPA_DEMO_MODE=1` is enabled, the login screen shows a **1-click "Try Live Demo / Dùng thử Interactive Demo"** button backed by an isolated sandbox account:

- **Account:** `demo@papa.local` (`demo` / display name **Minh An**)
- **Isolation:** Demo login, reset, and scenario endpoints (`/api/demo/*`) return `404` when `PAPA_DEMO_MODE !== '1'`, and resets touch **only** the demo owner's rows.
- **Bilingual EN/VI Mission Drawer:** Lazy-loaded exclusively in demo mode, offering four clickable missions:

| Mission ID | Title (EN / VI) | What It Demonstrates Live |
| --- | --- | --- |
| `proactive-triage` | **Proactive Inbox & Ripple Triage** / *Tổng hợp chủ động & Duyệt theo lô* | Seeds a cashflow shortfall ripple + 72h repayment L1 batch items + silent checks; Ambient Dot turns **Amber**, enabling batch triage and the **"Why Silent?"** proof log |
| `genui-shopping` | **Duet Shopping & L2 Auto-Undo** / *Duet Mua sắm & Tự xử lý kèm Hoàn tác* | Opens the Duet Cart Canvas + Spend Guard alongside a simulated restock triggering **L2 auto-act** branch/price swap with a live **10s Undo Toast** and 24h Undo Ledger entry |
| `hitl-calendar` | **Quiet Hours, Live Call & L3 Safety** / *Giờ yên lặng, Cuộc gọi khẩn & Khóa L3* | Defers low-priority pings during an active meeting (`deferred_meeting`), breaks through for urgent rain departure, and isolates an **L3 `calendar_external_write`** confirmation card |
| `adaptive-memory` | **Memory Cascade & Earned Autonomy** / *Lan truyền bộ nhớ & Tự chủ tích lũy* | Seeds baking preference memory, surfaces a calendar-safe workshop match, shows an **L1 -> L2 Earned Autonomy** promotion chip (`consecutive_approved = 3`), and wipes derived matches on toggle-off |

---

## Environment Variables

Copy `.env.example` to `.env` before running locally. Never commit real secrets.

### Core Server, Database & Auth

| Variable | Default / Example | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port (`1–65535`) |
| `HOST` | `127.0.0.1` | Bind host (`0.0.0.0` in containers) |
| `SESSION_SECRET` | *(required in prod)* | Secret used to sign cookies and persist inbox access across restarts |
| `SESSION_COOKIE_NAME` | `papa_guest` | Guest session cookie name (customize when running multiple local instances) |
| `COOKIE_SECURE` | `0` | Set to `1` behind HTTPS |
| `DATABASE_URL` | `postgresql://postgres:postgres@127.0.0.1:5436/papa` | Primary PostgreSQL 17 connection URL |
| `MIGRATION_DATABASE_URL` | *(falls back to `DATABASE_URL`)* | Optional privileged DDL connection URL for `pnpm migrate` |
| `PG_POOL_MAX` | `12` | Maximum PostgreSQL pool connections per process |
| `PAPA_AUTH` | `0` | Enable email/password & OIDC account authentication (`1` to enable) |
| `PAPA_AUTH_FROM` | *(optional)* | Sender address for auth emails sent via Resend |
| `RESEND_API_KEY` | *(optional)* | Resend API key for transactional auth emails |
| `PAPA_PUBLIC_ORIGIN` | `http://127.0.0.1:3000` | Canonical origin for CSRF, cookies, and OAuth callbacks |
| `APP_PUBLIC_URL` | `http://127.0.0.1:3000` | Public return URL used by Stripe Checkout and links |
| `PAPA_TRUST_PROXY` | `0` | Set to `1` behind a single reverse proxy (e.g., Railway) |

### Proactive Runtime, Demo Mode & Workers

| Variable | Default / Example | Description |
| --- | --- | --- |
| `PAPA_DEMO_MODE` | `0` | Set to `1` to enable `/api/demo/*`, `demo@papa.local` sandbox login, and the lazy EN/VI Mission Drawer |
| `PAPA_WORKER` | `1` | Set to `0` to disable background `pg-boss` workers in API-only or test processes |
| `PAPA_ADAPTIVE` | `1` | Toggle adaptive post-turn review workers |
| `PAPA_ADAPTIVE_TEST` | `0` | Enable disposable local PostgreSQL fixtures for adaptive tests |

### AI Providers, Routing & Search

| Variable | Default / Example | Description |
| --- | --- | --- |
| `PAPA_AI` | `0` | Set to `1` to enable LLM orchestration (deterministic flows still run at `0`) |
| `PAPA_AI_PROVIDER` | `gateway` | `gateway`, `openai`, or `google` |
| `PAPA_AI_MODEL` | *(provider model id)* | Primary orchestration model |
| `PAPA_FINANCE_MODEL` | *(inherits `PAPA_AI_MODEL`)* | Optional model override for Finance subagent |
| `PAPA_FINANCE_DECISION_MODEL` | `gemini-decision-1` | Optional semantic classifier model for finance history |
| `PAPA_DECISION_MODEL` | *(optional)* | Decision model override for home/catalog/tool advice |
| `PAPA_DECISION_MIN_CONFIDENCE` | *(optional)* | Confidence threshold for decision routing |
| `PAPA_DECISION_TIMEOUT_MS` | *(optional)* | Timeout budget for decision calls (ms) |
| `PAPA_CHAT_TIMEOUT_MS` | *(optional)* | Global chat stream timeout budget (ms) |
| `PAPA_HOME_DECISION` | `1` (google) / `0` (other) | Enable decision-model routing on Home (`0` tests deterministic fallback) |
| `PAPA_CATALOG_DECISION` | *(optional)* | Toggle catalog result decision helper |
| `PAPA_TOOL_DECISION` | *(optional)* | Toggle tool-advice decision helper |
| `PAPA_SHOPPING_MAIN_MODEL` | *(optional)* | Override model for Shopping coordinator |
| `PAPA_SHOPPING_MODEL` | *(optional)* | Default model override for Shopping tasks |
| `PAPA_SHOPPING_RECIPE_MODEL` | *(optional)* | Model override for recipe extraction |
| `PAPA_SHOPPING_PRODUCT_MODEL` | *(optional)* | Model override for product matching |
| `PAPA_WEB_SEARCH_PROVIDER` | *(optional)* | Web search provider selector (`brave` / `tavily`) |
| `AI_GATEWAY_API_KEY` | *(optional)* | API key when `PAPA_AI_PROVIDER=gateway` |
| `OPENAI_API_KEY` | *(optional)* | API key when `PAPA_AI_PROVIDER=openai` |
| `GOOGLE_GENERATIVE_AI_API_KEY` | *(optional)* | API key for Google Gemini & Live Voice |
| `GEMINI_DECISION_API_KEY` | *(optional)* | Optional separate key for finance history classification |
| `BRAVE_SEARCH_API_KEY` | *(optional)* | Brave Search API key for live market/recipe search |
| `TAVILY_API_KEY` | *(optional)* | Tavily API key for live market/recipe search |
| `PAPA_VOICE_MODEL` | *(optional)* | Gemini Live voice model identifier |
| `PAPA_VOICE_DAILY_LIMIT` | *(optional)* | Daily live-voice session cap per user |

### External Integrations & Push

| Variable | Default / Example | Description |
| --- | --- | --- |
| `GOOGLE_AUTH_CLIENT_ID` | *(optional)* | Google OIDC client ID (falls back to `GOOGLE_CALENDAR_CLIENT_ID`) |
| `GOOGLE_AUTH_CLIENT_SECRET` | *(optional)* | Google OIDC client secret |
| `GOOGLE_AUTH_REDIRECT_URI` | *(optional)* | Google OIDC callback URL |
| `GOOGLE_CALENDAR_CLIENT_ID` | *(optional)* | Google Calendar OAuth client ID |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | *(optional)* | Google Calendar OAuth client secret |
| `GOOGLE_CALENDAR_REDIRECT_URI` | *(optional)* | Google Calendar OAuth callback URL |
| `GOOGLE_CALENDAR_TOKEN_KEY` | *(optional)* | Encryption key for stored Calendar OAuth tokens |
| `PAPA_GEOCODER_URL` | *(optional)* | Optional custom geocoder endpoint for travel plans |
| `STRIPE_SECRET_KEY` | *(optional)* | Stripe secret key (test/sandbox mode recommended) |
| `STRIPE_WEBHOOK_SECRET` | *(optional)* | Stripe webhook signing secret |
| `PRETIX_BASE_URL` | `https://pretix.eu` | Pretix server base URL |
| `PRETIX_ORGANIZER` | *(optional)* | Pretix organizer slug |
| `PRETIX_API_TOKEN` | *(optional)* | Pretix API token |
| `PRETIX_WEBHOOK_SECRET` | *(optional)* | Pretix webhook signature/verification secret |
| `VAPID_PUBLIC_KEY` | *(optional)* | Web Push VAPID public key |
| `VAPID_PRIVATE_KEY` | *(optional)* | Web Push VAPID private key |
| `VAPID_SUBJECT` | `mailto:hello@papa.local` | Contact URI for Web Push delivery |

---

## Quickstart

**Prerequisites:** Node.js `>=24`, Corepack (`pnpm@10.34.1`), and Docker Desktop (for PostgreSQL 17 on port `5436`).

### 1. Local Production Build (Docker Compose + PostgreSQL 17)

```bash
cp .env.example .env
# Set DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5436/papa
# Set PAPA_DEMO_MODE=1 to explore the 4-Mission Interactive Demo

corepack pnpm install --frozen-lockfile
corepack pnpm db:up && corepack pnpm migrate && corepack pnpm build && corepack pnpm start
```

> **Windows PowerShell note:** Use `;` instead of `&&` when chaining commands in Windows PowerShell 5.1 (`corepack pnpm db:up; corepack pnpm migrate; corepack pnpm build; corepack pnpm start`).

Open `http://127.0.0.1:3000`. Health endpoint: `http://127.0.0.1:3000/api/health`.

### 2. Development Mode

```bash
corepack pnpm db:up
corepack pnpm migrate
corepack pnpm dev
```

`vite.config.ts` proxies `/api` requests to `http://127.0.0.1:3000` with streaming/SSE compatibility.

### 3. Quality Gates & Tests

```bash
corepack pnpm typecheck      # Frontend + backend strict TypeScript checks
corepack pnpm lint           # ESLint across src, scripts, migrations, test
corepack pnpm format:check   # Prettier formatting check
corepack pnpm build          # Frontend Vite build + backend tsc + runtime skills copy
corepack pnpm test           # Unit tests (no DB required)
corepack pnpm test:db        # PostgreSQL integration tests (requires db:up + migrate)
corepack pnpm check          # Full local check: typecheck + lint + format + build + test
```

---

## Deployment (Docker & Railway)

PAPA ships with a multi-stage `node:24-bookworm-slim` [Dockerfile](Dockerfile) using pnpm cache mounts, an isolated `prod-deps` stage, non-root `USER node`, strict `.dockerignore`, and a built-in HTTP `HEALTHCHECK` against `/api/health`.

- **Build & Run with Docker:**
  ```bash
  docker build -t papa:latest .
  docker run --rm -p 3000:3000 \
    -e DATABASE_URL="postgresql://user:pass@host:5432/papa" \
    -e SESSION_SECRET="change-me-to-a-long-random-secret" \
    -e PAPA_DEMO_MODE=0 \
    papa:latest
  ```
- **Railway:** [railway.json](railway.json) builds from `Dockerfile`, runs `node migrations/migrate.mjs` as `preDeployCommand`, and verifies readiness via `/api/health`. Set `PAPA_PUBLIC_ORIGIN`, `APP_PUBLIC_URL`, `COOKIE_SECURE=1`, and `PAPA_TRUST_PROXY=1` on HTTPS deployments.

---

## Documentation & Agent Guides

- **[DESIGN.md](DESIGN.md)** — **PA1 Atelier Ivory & Living Emerald** design system (Light + Dark WCAG 2.1 AA tokens, self-hosted fonts, Duet Split-Pane, GenUI rail, `PapaMark`).
- **[AGENTS.md](AGENTS.md)** — Contributor and AI coding agent guardrails (L3 safety, transactional outbox, `PAPA_*` conventions, verification).
- **[docs/README.md](docs/README.md)** — Architecture docs (`agentic-harness.md`, `agent-home-design.md`), domain specs, Generative UI contracts, MCP tool standards, and JSON examples.
- **[.agents/skills/papa-root-cause/SKILL.md](.agents/skills/papa-root-cause/SKILL.md)** — Intent-routing hygiene and 4-step root-cause diagnostic workflow.
- **[.agents/skills/papa-ui/SKILL.md](.agents/skills/papa-ui/SKILL.md)** — Living UI/UX skill for PA1 Atelier Ivory & Living Emerald.
