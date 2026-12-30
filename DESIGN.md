# DESIGN.md — PA1 Atelier Ivory & Living Emerald

PAPA uses the **PA1 Atelier Ivory & Living Emerald** design system: warm editorial paper surfaces in Light mode, calm deep-forest slate in Dark mode, crisp hairline borders, living emerald primary actions, amber highlights for attention/L1 decisions, and strict WCAG 2.1 AA contrast.

For modular agent instructions, see [.agents/skills/papa-ui/SKILL.md](.agents/skills/papa-ui/SKILL.md).

---

## 1. Color Tokens (WCAG 2.1 AA — Light & Dark)

Tokens live in `src/frontend/src/styles/papa-tokens.css` and are bound via `:root` / `[data-theme="light"]`, `[data-theme="dark"]`, and `@media (prefers-color-scheme: dark)` (when no explicit theme is stored in `localStorage['papa-theme']`).

| Token | CSS Variable | Light Hex | Contrast vs Light Base/Card | Dark Hex | Contrast vs Dark Base/Card | Usage |
| --- | --- | --- | --- | --- | --- | --- |
| Background | `--bg` | `#F7F5F0` | Canvas | `#101312` | Canvas | App background canvas |
| Surface | `--surface` | `#EFECE4` | Elevated chrome | `#171B19` | Elevated chrome | Pulse strip, toolbars, soft rails, footer bars |
| Card | `--card` | `#FFFFFF` | Primary surface | `#1E2421` | Primary surface | Opaque cards, Duet panes, modals |
| Border | `--border` | `#D9D4C8` | Hairline divider | `#2F3833` | Hairline divider | `1px` crisp structural borders |
| Primary Ink | `--ink-primary` | `#161A18` | `15.9:1` on `--bg` / `17.4:1` on `--card` | `#F3F1EB` | `16.4:1` on `--bg` / `13.9:1` on `--card` | Headings, body text, amounts |
| Muted Ink | `--ink-muted` | `#555E59` | `6.1:1` on `--bg` / `6.7:1` on `--card` | `#A3ADA7` | `8.0:1` on `--bg` / `6.8:1` on `--card` | Metadata, timestamps, secondary labels |
| Primary | `--primary` | `#0E6B52` | `6.5:1` white on fill / `6.5:1` on `--card` | `#34D399` | `10.1:1` `#06281E` on fill / `8.5:1` on `--card` | Primary CTA, calm Ambient Dot, L2 emerald rail |
| Accent | `--accent` | `#B45309` | `5.0:1` white on fill / `5.0:1` on `--card` | `#F59E0B` | `9.2:1` `#1F1302` on fill / `8.1:1` on `--card` | Attention Ambient Dot, L1 pre-draft cue, highlights |
| Danger | `--danger` | `#B91C1C` | `6.5:1` white on fill / `6.5:1` on `--card` | `#F87171` | `7.1:1` `#2B0707` on fill / `5.7:1` on `--card` | Urgent Ambient Dot, L3 hard-locked warning, destructive CTA |

> All contrast ratios exceed WCAG 2.1 AA (`>= 4.5:1` for normal text, `>= 3.0:1` for large text and UI boundaries). Never encode status by color alone—pair every color signal with a crisp text label or icon.

---

## 2. Typography (Self-Hosted)

No external CDN font links are permitted. All fonts are bundled locally via `@fontsource*` in `src/frontend/src/main.tsx`:

| Role | Package / Family | Rules |
| --- | --- | --- |
| Editorial Display | `@fontsource-variable/newsreader` (`'Newsreader Variable', Georgia, serif`) | Greeting titles, Living Briefing headlines, high-level section headings |
| UI & Body Copy | `@fontsource/be-vietnam-pro` (`400`, `500`, `600`, `700`) | Full Vietnamese diacritic fidelity; body copy, controls, forms, widgets |
| Data & Numerals | `@fontsource-variable/jetbrains-mono` (`'JetBrains Mono Variable', monospace`) | `font-variant-numeric: tabular-nums` for VND amounts, Pulse Strip counts, registration codes, timestamps, and Undo timers |

---

## 3. Elevation, Radius & Motion

**Tactile Paper & Crisp Hairline Elevation:**
- Zero nested `backdrop-filter` card blur. Cards are **solid opaque `--card`** with a `1px solid var(--border)` hairline border and subtle ambient shadow (`0 1px 2px rgba(22, 26, 24, 0.05), 0 8px 24px -12px rgba(22, 26, 24, 0.08)` in Light; crisp border + gentle elevation in Dark).
- Radius scale:
  - Cards & Duet panes: `18px` (`--radius-card`)
  - Inner tiles, inputs, nested sections: `12px` (`--radius-inner`)
  - Pills, buttons, chips, segmented tabs, Ambient Signal Dot: `9999px` (`--radius-pill`)
- Spacing follows a `4px / 8px` grid; minimum interactive touch target on mobile is `44×44px`.
- Transitions (`160–220ms cubic-bezier(0.22, 1, 0.36, 1)`) degrade cleanly under `@media (prefers-reduced-motion: reduce)`.

---

## 4. Brand Mark — Compass-Spark `"P"` Monogram (`<PapaMark />`)

- Implemented as a lightweight inline SVG component (`src/frontend/src/shared/ui/PapaMark.tsx`) and mirrored in `src/frontend/public/favicon.svg`, `app-192.png`, and `app-512.png`.
- Geometry: emerald rounded squircle (`#0E6B52`), ivory structural `"P"` monogram integrated with a subtle four-point compass spark representing proactive orientation.
- Zero cute mascot illustration or pink/magenta legacy palette.

---

## 5. Core Proactive Surfaces

### Ambient Signal Dot
- An `8–10px` live indicator in the top navigation bar driven by `/api/events` SSE:
  - **Emerald** (`--primary`) = `calm` (no pending action)
  - **Amber** (`--accent`) = `attention` (1–3 prepared L1 decisions)
  - **Crimson** (`--danger`) = `urgent` (imminent departure, cashflow shortfall `<24h`, or critical conflict)
- Clicking opens the **Autonomy & Quiet-Hours Popover**: L0–L2 mode toggles, locked **L3** badge, quiet-hours window (`Asia/Ho_Chi_Minh`), daily push cap, and the **"Why Silent?"** proof log.

### Duet Co-Working Split-Pane
- **Desktop (`>=1024px`):** `44%` Left pane (Living Briefing, Pulse Strip, Decision Queue, unified Chat + Voice dock) / `56%` Right pane (live interactive Artifact Canvas: Cart + Spend Guard, Finance Ledger/Forecast, Calendar Week, Workshop Ticket, or Proactive Ops & Undo Ledger).
- **Mobile (`<1024px`):** 2-tab pill switcher (`Briefing & Chat` / `Canvas`) with zero horizontal overflow.

### GenUI `WidgetEnvelope` (4px Semantic Rail)
- Every one of the 14 `WidgetRegistry` widgets sits inside `WidgetEnvelope`:
  - `4px` left semantic rail (`--border` calm, `--primary` auto-acted L2, `--accent` attention L1, `--danger` urgent / L3).
  - Header carries the widget title, honest **provenance badge** (`Live` / `Sandbox` / `Simulated`), and autonomy tier pill (`L1 Soạn sẵn` / `L2 Tự động` / `L3 Xác nhận bắt buộc`).
  - No widget may override PA1 semantic colors with raw legacy hex codes.

### `HitlActionBar` (L0–L3 Autonomy) & 10s Undo Toast
- **L1 Pre-Draft:** `--surface` hairline footer with 1-tap Approve / Snooze / Dismiss; eligible items group into a **`Duyệt nhanh (N)`** batch bar.
- **L2 Auto-Acted:** emerald left rail + `"Tự động"` pill + immediate **10-second Undo Toast** (plus 24-hour rollback inside the Undo Ledger), replacing blocking `window.confirm()` dialogs for low-risk reversible edits.
- **L3 Hard-Locked:** amber/crimson rail + explicit inline confirmation reserved strictly for real payments, Pretix external submit, external calendar writes, outbound calls/messages, and account deletion.

### Bilingual Interactive Demo Drawer
- Lazy-loaded only when `PAPA_DEMO_MODE=1`. Presents the 4 portfolio missions in crisp **EN/VI** pairs with `Run Scenario`, `Reset Demo`, and subtle `data-demo-*` visual anchors—no brittle multi-step tour overlay.

### PAPA Harness Shell (Layout A Locked) & `/unslop-anything` Hygiene
- **Harness Shell (`AppShell.tsx`, `papa-harness.css`, `papa-tokens.css`):** Retires the legacy `68px` top navbar and B/C switcher in favor of **Layout A** — a razor-sharp `44px` topbar hairline, persistent `256px` left sidebar (`+ Cuộc trò chuyện mới`, primary nav, quick domain tools, active Standing Goals, recent conversations via `GET /api/chat/conversations`, provider-agnostic `Sử dụng AI` meter via `GET /api/proactive/ai-usage`, and modal `<dialog>` `Kịch bản Demo`), full-height **Hero Chat Stage**, and an on-demand 6-tab right workbench (`Đề xuất | Học tập | Lịch | Chi tiêu | Kết nối | Tự chủ`, `Esc` closes when no modal `<dialog>` is open).
- **Obsidian Slate Dark & Warm Paper Light Tokens:** Dark `--bg: #111214`, `--surface: #16181c`, `--card: #1b1e23`, `--card-elevated: #21252c`, `--ink-subtle: #878e9c` (`4.60:1` WCAG 2.1 AA on `--card-elevated`). Both `@media (prefers-color-scheme: dark)` and `[data-theme='dark']` keep semantic tokens in sync.
- **Provider-Agnostic AI Usage & Budget (`OpsPage.tsx`):** Replaces hardcoded RPD copy with **`Mức sử dụng & Ngân sách AI`** — a balanced `2×2` KPI tile grid (`tabular-nums`) supporting Free requests, Paid USD spend estimates, daily Token limits, and Local unlimited models, plus a collapsible `<details>` configuration form (`PATCH /api/proactive/ai-usage`).
- **Stage-1 Decision Gate Card (`OpsPage.tsx`):** Displays live `gemini-decision-2` readiness (`Sẵn sàng` / `Đang hạ nhiệt` / `Chưa có key · Dự phòng` / `Đang tắt · Dự phòng`), daily Gate quota, Triage vs Pre-Router call split, active/configured key pool counts (never exposing raw key strings or hashes), and `tabular-nums` input tokens (`0 output`) via `GET /api/proactive/decision-gate`.
- **Mobile & Dialog Accessibility:** Enforces `min-width/min-height: 44px` on interactive controls at `@media (max-width: 1023px), (pointer: coarse)`. Modal `<dialog>` scrims carry `tabIndex={-1}`, `DemoMissionDrawer` focuses its close button on open and scrolls `.demo-mission-list`, and `Escape` stops cleanly inside active dialogs or the `/` slash palette.
- **Hero Chat Stage (`ChatHome.tsx`):** `flex: 1; min-height: 0` scrollable message region with crisp hairline whisper divider, optimistic right-aligned user bubbles (with optional `/skill` badge and `HH:mm` timestamp), calm left-aligned `<PapaMark /> PAPA` response lane (persisted step trace, safe streaming GFM Markdown, Copy, Regenerate, inline Retry/Restore on errors, smart `↓ Tin mới nhất` jump pill, Stop button while streaming), and an elevated floating composer with active Skill pill support (`16px` auto-grow `<textarea>` on mobile, `Enter` sends, `Shift+Enter` newline). Typing `/` opens **10 built-in executable Skills** (`/briefing`, `/triage`, `/study-plan`, `/budget-check`, `/log-expense`, `/schedule`, `/draft-zalo`, `/goal`, `/remember`, `/mcp`) plus owner private skills (`GET /api/skills`) with keyboard `scrollIntoView({ block: 'nearest' })` (`ArrowDown`/`ArrowUp`/`Home`/`End`/`Tab`/`Escape`).
- **Progressive-Disclosure `LivingBriefing.tsx`:** Supports `whisper | inline-stream | compact-bar | drawer` modes; caps summary to 2 lines with 1-tap `Duyệt` / `Hoãn 2h` / `Trao đổi` / `Bỏ qua`, tucking `whyNow`, citations, `Chưa xác minh:`, and connector hints inside collapsible `<details>`.
- **Responsive Master–Detail Inbox & 2-Col Ops:** `InboxPage` uses a fluid `max-width: 1380px` Master–Detail layout (`320–380px` thread list + `flex: 1` detail preview, collapsing to 1 col at `<=900px`). `OpsPage` pairs the **Mức sử dụng & Ngân sách AI** card + Standing Goals with Watchers, Silent Log, and Background Jobs.
- **`/unslop-anything` Cleanliness (`39 -> 0` detector findings across 69 files):** Native `<dialog>`/`<button>` scrims, visible focus rings, `home`/`bolt` icons replacing decorative sparkles, `transform: scaleX(...)` progress animations, and clean PA1 spacing/radii/copy.

### PAPA v3 Unified Proactive Surfaces
- **`GoalsBar`:** Horizontal scrollable pills for active `Standing Goals` with self-scheduled wait badges (`Chờ dd/mm` / `Đang canh`), inline `+ Mục tiêu` quick-create popover, and `Đánh giá ngay`.
- **Threaded Dot Cards & Epistemic Honesty:** Briefing cards show `↳ <goalTitle>` breadcrumbs, inline clickable **citation chips**, calm amber **`Chưa xác minh:`** epistemic gap callouts, 2–3 compact **micro-pills** (`Duyệt 1 chạm`, `Nhắc lại sau`, `Trao đổi`, `Bỏ qua`), and optional **Just-in-Time Connector** cards (*"Vẫn tiếp tục được với dữ liệu đã có"*).
- **3-Line Notion-Style Receipts:** Completed L2/approved actions render an emerald check status, up to 3 bullet lines with deep links, a trace link, and **`Hoàn tác 24h`**.
- **Chat Trace & 3-Tab Hub:** `ChatHome` renders collapsible execution step traces (`▸ Đã kiểm tra N bước`) from NDJSON `step` chunks. `HubCanvas` unifies **BYOK** (highlighting OpenRouter `:free` with 1-click fill), **MCP Hub** (searchable presets + Custom MCP form + risk warnings), and **Đẩy chủ động** (Telegram Bot / HTTPS Webhook with masked secrets & severity threshold).
