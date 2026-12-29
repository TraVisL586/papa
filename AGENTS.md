# AGENTS.md — PAPA Engineering Guide

Concise working contract for human contributors and AI coding agents operating in this repository.

## Start Here

- Product overview, env vars, quickstart, and demo mode: [README.md](README.md)
- Visual design tokens, Light/Dark WCAG AA palette, typography, and layout: [DESIGN.md](DESIGN.md)
- Architecture & domain specs: [docs/README.md](docs/README.md) · [docs/architecture/agentic-harness.md](docs/architecture/agentic-harness.md) · [docs/architecture/agent-home-design.md](docs/architecture/agent-home-design.md)
- Debugging & intent-routing rules: [.agents/skills/papa-root-cause/SKILL.md](.agents/skills/papa-root-cause/SKILL.md)
- Living UI/UX skill (**PA1 Atelier Ivory & Living Emerald**): [.agents/skills/papa-ui/SKILL.md](.agents/skills/papa-ui/SKILL.md)

## Non-Negotiable Engineering Guardrails

1. **L3 Hard-Locked HITL Safety**
   - `stripe_checkout`, `pretix_submit`, `calendar_external_write`, `external_call_or_message`, `account_delete`, `mcp_l3_tool_call`, `os_external_action`, and any `mcp_l3:*` tool class must **never** auto-execute or be promoted to L2 (`auto_with_undo`).
   - All mutating endpoints validate input with Zod, enforce ownership + optimistic version checks (`409` on stale state), and preserve `Idempotency-Key` safety.

2. **Transactional Outbox & Real-Time Bus**
   - Domain mutations emit typed `life_signals` rows inside the **same PostgreSQL transaction** as the state write before notifying `papa_owner_events` or scheduling `pg-boss` work.
   - Gate background workers cleanly with `PAPA_WORKER !== '0'`.
   - Enforce strict `owner_id` isolation on SSE (`GET /api/events`), briefings, action ledger queries, and demo resets.

3. **Intent-Routing & Proactive Honesty**
   - Never use regex, `includes`, or keyword tables to classify natural-language chat intents or bypass the LLM router (see [papa-root-cause](.agents/skills/papa-root-cause/SKILL.md)).
   - Never claim simulated/sandbox fixtures are live data; propagate honest provenance (`Live` / `Sandbox` / `Simulated`).
   - Turning AI Memory off must cleanly purge derived `life_signals` and prepared `memory_derived_match` actions.

4. **Naming, Config & Zero Secrets**
   - Prefix all new app environment variables with `PAPA_*` and document them in `.env.example` and [README.md](README.md).
   - Keep runtime demo endpoints strictly gated behind `PAPA_DEMO_MODE=1`.
   - Never commit `.env`, API keys, tokens, personal emails, hardcoded deployment URLs, or scratch notes in the repository root. Use `.scratch/` locally if needed.

5. **UI & Accessibility Discipline**
   - Follow **PA1 Atelier Ivory & Living Emerald** in [DESIGN.md](DESIGN.md) and [.agents/skills/papa-ui/SKILL.md](.agents/skills/papa-ui/SKILL.md): self-hosted fonts, WCAG 2.1 AA contrast in Light and Dark themes, crisp opaque cards with hairline borders (no nested card blur), `tabular-nums` for amounts/counts, and `44×44px` minimum mobile touch targets.

6. **Verification Before Reporting Done**
   - Always run:
     - `corepack pnpm check` (`typecheck`, `lint`, `format:check`, `build`, `test`)
     - `corepack pnpm test:db` when touching migrations, SQL queries, outbox logic, SSE, auth, or proactive modules (requires PostgreSQL via `corepack pnpm db:up && corepack pnpm migrate`).
   - Do not weaken assertions, silence ESLint/TS errors, or skip failing checks.
