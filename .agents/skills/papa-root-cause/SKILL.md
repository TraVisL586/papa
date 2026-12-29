---
name: papa-root-cause
description: Diagnose root causes and review suspected hardcoded patches in PAPA. Use when fixing bugs, changing chat intent handling, or verifying AI-written code against regex intent guessing, demo-specific shortcuts, swallowed tool errors, or proactive/L3/undo state regressions.
---

# PAPA Root-Cause Diagnostics

Read [AGENTS.md](../../../AGENTS.md) before modifying code. When auditing chat, proactive routing, MCP tools, or context hydration, cross-check [docs/SPEC-TRIEN-KHAI.md](../../../docs/SPEC-TRIEN-KHAI.md) and [docs/architecture/agentic-harness.md](../../../docs/architecture/agentic-harness.md). Follow the contract for the exact execution path being debugged.

## Intent-Routing Hygiene

- **Never** use regex, `.includes()`, exact-sentence matching, or keyword lookup tables to infer intent, pick a route, select a tool, refuse a request, or choose a canned reply from free-form chat input. This applies equally to pre-model fast paths, orchestrators, and fallbacks.
- Use structured UI signals whenever the user triggers an explicit button/card/action. For natural-language input, use the existing intent/decision flow with conversation history and owner profile context. When missing facts would change the decision, ask a clarifying question.
- Prefer schemas (Zod), standard parsers, and typed APIs for structured validation. Restrict regex strictly to deterministic syntax/format validation. Permission checks, autonomy gates, and state transitions always rely on structured backend state.

## 4-Step Root-Cause Workflow

1. **Create a crisp failure signal.** Record expected vs. observed behavior, entrypoint, owner/session context, active flags (`PAPA_AI`, `PAPA_DEMO_MODE`, `PAPA_WORKER`), and minimal reproduction (unit test, local request, or sanitized trace). Note clearly if reproduction is partial or relies on mocks/fixtures.
2. **Locate the first wrong layer.** Trace from the real entrypoint through routing, history hydration, owner profile/memory, model/decision call, MCP tool, transactional outbox (`life_signals`), action ledger, and UI rendering—including early returns and fallbacks. Run a discriminating check (e.g., keep message identical while changing open context, or keep context identical while paraphrasing the message).
3. **Fix at the owning layer.** Fix missing context in the context builder, missing tool arguments in schema/contract, brittle instructions at the general rule level (verified across paraphrases), and business-state bugs inside the owning domain service with transactional outbox + version checks intact.
4. **Verify regressions.** Re-run the reproduction case before and after the fix through the real entrypoint. For chat-intent bugs, verify the original phrasing, at least one paraphrase with the same intent, and one near-miss with overlapping words but different intent (negation, quote, multi-intent). Verify route, tool call, returned GenUI widget, and persisted DB state.

## Proactive, Undo & L3 Safety Checks

When reviewing or fixing proactive flows, verify every invariant below:

- **L3 Hard-Lock:** Confirm `stripe_checkout`, `pretix_submit`, `calendar_external_write`, `external_call_or_message`, and `account_delete` cannot auto-execute, bypass inline HITL confirmation, or be promoted to L2 (`auto_with_undo`).
- **Transactional Outbox & Owner Isolation:** Confirm `life_signals` rows are written in the same PostgreSQL transaction as the domain change, `papa_owner_events` notifies only after commit, and SSE (`GET /api/events`) / briefings / resets strictly scope by `owner_id`.
- **Undo & Optimistic Locking:** Confirm L2 `auto_with_undo` actions store complete rollback state in `undo_payload`, enforce `undo_expires_at`, return `409` on stale versions, and respect `Idempotency-Key`.
- **Memory Wipe Hygiene:** Confirm disabling AI Memory purges derived `life_signals` and prepared `memory_derived_match` entries and refreshes `proactive_briefings`.
- **Honest Provenance & Errors:** Confirm fallbacks never swallow provider errors, never report fake success, and preserve honest provenance (`Live` / `Sandbox` / `Simulated`).

## Patch Review Checklist

- Search diffs for `if/else`, `switch`, regex, `.includes()`, keyword tables, and prompt examples tied to a single failing sentence. Read every caller to confirm it cannot hijack routing or mask errors.
- Report review findings with `file:line`, execution path, input + context, observed behavior, and proven cause vs. open hypothesis.
- Report fixes with the exact layer changed, before/after evidence, environment/data mode used (`Live` / `Sandbox` / `Simulated`), and explicit disclosure if verified only against mocks or unit tests.
