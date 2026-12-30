---
name: papa-ui
description: Living Design System & UX skill for PAPA's PA1 Atelier Ivory & Living Emerald aesthetic (Light/Dark WCAG 2.1 AA tokens, Tactile Paper hairline surfaces, Duet Split-Pane, Living Briefing, Ambient Signal Dot, L0-L3 Autonomy, Undo Toast, and Bilingual Demo Drawer). Uses progressive disclosure via modular reference files.
metadata:
  version: "1.2.2"
---

# PAPA Design System — PA1 Atelier Ivory & Living Emerald

This skill is the **Single Source of Truth** for PAPA's visual identity and proactive interaction patterns, synchronized with [DESIGN.md](../../../DESIGN.md) and `src/frontend/src/styles/papa-tokens.css`.

---

## 1. Progressive Disclosure Routing

Load only the reference file needed for your current task:

| Task | Reference File |
| :--- | :--- |
| Light/Dark tokens, WCAG 2.1 AA contrast, self-hosted fonts, spacing, radius | `references/tokens.md` |
| Tactile Paper surfaces, opaque cards, hairline borders, elevation, no nested blur | `references/surfaces.md` |
| `<PapaMark />`, Ambient Signal Dot, `WidgetEnvelope`, `HitlActionBar`, buttons, tables, Undo Toast | `references/components.md` |
| Duet Split-Pane, Living Briefing, Batch Triage, Quiet Hours popover, Bilingual Demo Drawer | `references/ux-patterns.md` |

---

## 2. Quick Defaults (PA1 DNA)

- **Light Canvas:** Ivory `--bg: #F7F5F0`, `--surface: #EFECE4`, opaque `--card: #FFFFFF`, hairline `--border: #D9D4C8`, ink `--ink-primary: #161A18` / `--ink-muted: #555E59`.
- **Dark Canvas:** Deep-forest slate `--bg: #101312`, `--surface: #171B19`, `--card: #1E2421`, `--border: #2F3833`, ink `--ink-primary: #F3F1EB` / `--ink-muted: #A3ADA7`.
- **Semantic Accents:** Living Emerald `--primary` (`#0E6B52` light / `#34D399` dark), Warm Amber `--accent` (`#B45309` / `#F59E0B`), Crimson `--danger` (`#B91C1C` / `#F87171`).
- **Typography (Self-Hosted Only):** `Newsreader Variable` (editorial display), `Be Vietnam Pro` (UI & Vietnamese body), `JetBrains Mono Variable` (`tabular-nums` data/amounts/timers). Zero external Google Fonts links.
- **Surfaces:** Opaque Tactile Paper cards + crisp `1px` hairline borders. Zero nested `backdrop-filter` blur.
- **Brand Mark:** `<PapaMark />` Compass-Spark `"P"` monogram in an emerald squircle. Zero legacy mascot or pink/magenta styling.

---

## 3. Living Governance Protocol

### A. Auto-Extend (New Component or Pattern)
1. Compose strictly from `references/tokens.md` and `references/surfaces.md` (WCAG 2.1 AA in both Light and Dark themes).
2. Implement cleanly using existing CSS custom properties and React components without adding heavy UI frameworks.
3. Document the addition briefly in `references/components.md` or `references/ux-patterns.md` and bump the minor version above.

### B. Controlled Evolve (Intentional Theme / UX Change)
1. Update `DESIGN.md`, `src/frontend/src/styles/papa-tokens.css`, and the affected `references/*.md` file together in the same change.
2. Bump the version in frontmatter and record one crisp changelog entry below.

---

## 4. Changelog

- **v1.2.2** — Replaced nav-duplicating `/` shortcuts with 10 built-in executable Slash Skills (`GET /api/skills`, `src/shared/skills.ts`) + owner private skills and removable composer Skill Pills; fixed NDJSON `done`/`error` termination and keyboard `scrollIntoView` clipping in both `ChatHome` and `CommandBar`; upgraded sent/received chat thread UX (optimistic bubbles, timestamps, Copy, Regenerate, Stop, inline Retry/Restore, persisted step traces, smart scroll, safe GFM streaming) and coalesced `AppShell` sidebar refreshes.
- **v1.2.1** — Added the Stage-1 Decision Gate observability card in `OpsPage.tsx` (`GET /api/proactive/decision-gate`) reusing existing PA1 hairline card, `2×2` `tabular-nums` KPI grid, semantic status pill, and `scaleX(...)` progress bar tokens; aligned dark `theme-color` (`#111214`) in `index.html`.
- **v1.2.0** — Added PAPA v3.5 Chat-Centric A/B/C layouts (`useLayoutMode`: `canvas` / `stream` / `split` + `[A | B | C]` switcher & `⌘K`), Hero Chat Stage with sticky above-the-fold composer and `/` slash commands, progressive-disclosure `LivingBriefing` modes (`whisper`, `inline-stream`, `compact-bar`, `drawer`), Master–Detail `InboxPage`, 2-col `OpsPage` with RPD Budget Pacer, and full `/unslop-anything` cleanup (`39 -> 0` detector findings).
- **v1.1.0** — Added PAPA v3 proactive UI primitives: `GoalsBar` (Standing Goals + `wait_until` badges), threaded Dot-style briefing cards (`↳ <goalTitle>`, clickable citations, 2–3 micro-pills), `Chưa xác minh:` epistemic gap callout, Just-in-Time connector hint card, 3-line Notion-style receipts with 24h Undo, ChatHome collapsible execution trace, and Hub Outbound Push (Telegram / Webhook) + OpenRouter `:free` highlights.
- **v1.0.0** — Initial PA1 **Atelier Ivory & Living Emerald** design system for PAPA: Light/Dark WCAG 2.1 AA tokens, self-hosted fonts, Tactile Paper hairline elevation, `<PapaMark />`, Ambient Signal Dot, Duet Split-Pane, Living Briefing, L0–L3 `HitlActionBar` with 10s Undo Toast, and lazy bilingual Demo Mission Drawer.
