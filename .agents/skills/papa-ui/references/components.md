# PA1 Core & Proactive Components

All components compose from `references/tokens.md` and `references/surfaces.md` and work seamlessly across Light and Dark themes.

---

## 1. Brand Mark (`<PapaMark />`)
- **Path:** `src/frontend/src/shared/ui/PapaMark.tsx` (mirrored in `public/favicon.svg`, `app-192.png`, `app-512.png`).
- **Spec:** Inline SVG emerald rounded squircle (`#0E6B52`) containing a crisp ivory `"P"` monogram integrated with a four-point compass spark.
- Keep zero mascot illustrations, pink gradients, or heavy raster assets.

## 2. Ambient Signal Dot
- **Spec:** `8–10px` circular indicator (`--radius-pill`) in the top navigation bar with accessible `aria-label` reflecting current state:
  - `calm` -> `--primary` (steady)
  - `attention` -> `--accent` (1–3 prepared decisions)
  - `urgent` -> `--danger` (imminent departure, `<24h` shortfall, or conflict)
- **Popover:** Clicking opens the **Autonomy & Quiet-Hours Popover** containing L0–L2 domain toggles, locked L3 indicator, quiet-hours range (`Asia/Ho_Chi_Minh`), daily push cap, and the **"Why Silent?"** proof list (`GET /api/proactive/silent-log`).

## 3. GenUI `WidgetEnvelope`
- **Spec:** Level 2 opaque card with `4px` left semantic rail (`--border`, `--primary`, `--accent`, or `--danger`).
- **Header:** Concise title + honest **provenance badge** (`Live` / `Sandbox` / `Simulated` — Vietnamese label with English tooltip where appropriate) + **autonomy tier pill** (`L1 Soạn sẵn`, `L2 Tự động`, `L3 Xác nhận bắt buộc`).
- Preserves all 14 `WidgetRegistry` widget types without letting legacy payload color fields override PA1 tokens.

## 4. `HitlActionBar` & 10s Undo Toast
- **L1 Pre-Draft:** `--surface` hairline footer with 1-tap `Approve`, `Snooze`, and `Dismiss`. Multiple eligible L1 cards expose a **`Duyệt nhanh (N)`** batch bar (`POST /api/actions/batch`).
- **L2 Auto-Acted:** Emerald left rail + `"Tự động"` pill + immediate **10-second Undo Toast** (bottom-center/bottom-right pill using `--ink-primary` fill or elevated card with `tabular-nums` countdown and `Hoàn tác` button backed by `POST /api/actions/:id/undo`). Replaces blocking `window.confirm()` dialogs for low-risk reversible edits.
- **L3 Hard-Locked:** Amber/crimson left rail + inline confirmation panel stating exact consequence before calling allowlisted mutation endpoints with `expectedVersion` and `Idempotency-Key`.

## 5. Buttons, Inputs & Controls
- **Primary Button:** Pill (`9999px`), `--primary` fill, `--on-primary` ink, min-height `36px` desktop / `44px` mobile.
- **Secondary / Outline:** Pill or `12px`, `--card` fill, `1px solid var(--border)`, `--ink-primary` ink.
- **Ghost:** Transparent fill, `--ink-muted` hover to `--ink-primary` on `--surface`.
- **Destructive:** `--danger` fill with `--on-danger` ink (or soft danger tint + `--danger` ink with explicit border).
- **Inputs / Composer:** `--card` fill, `1px solid var(--border)`, `--radius-inner`, `2px` focus ring using `--primary`, mobile font size `>=16px` to prevent unwanted zoom.

## 6. Command Bar (`⌘K`)
- Keyboard-triggered (`⌘K` / `Ctrl+K`) elevated overlay listing domain jumps, quick prompts, theme toggle, and Demo scenarios (when `PAPA_DEMO_MODE=1`). Full keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`).

## 7. Data Tables, Ledgers & Voice Dock
- Semantic `<table>` inside `--radius-inner` scrollable container, sticky `--surface` header, hairline `1px solid var(--border)` row dividers, `JetBrains Mono` `tabular-nums` amounts with explicit `+`/`−` signs and text badges.
- Native `<dialog>` for Live Voice calls and transaction edits: `Escape` closes safely unless saving; live transcript sits in a bounded `--surface` scroll region; call end button uses `--danger`.

## 8. Bilingual Demo Mission Drawer
- Lazy-loaded via `React.lazy()` strictly when `PAPA_DEMO_MODE=1`.
- Crisp **EN/VI** mission titles + 1-line explanations for the 4 portfolio missions, `Run Scenario` buttons, and `Reset Demo`. Uses subtle `data-demo-*` anchors—no full-screen tutorial blocker.

## 9. PAPA v3 Proactive Primitives
- **`GoalsBar`:** Horizontal scrollable pills for active `StandingGoal` rows displaying self-scheduled wait badges (`Chờ dd/mm` / `Đang canh`), inline `+ Mục tiêu` quick-create popover, and `Đánh giá ngay` trigger.
- **Dot Briefing Card:** Threaded `↳ <goalTitle>` eyebrow, tier pill + domain mineral pill (`study`, `finance`, `personal`, `mcp`, `os`, `system`), inline clickable citation chips, and 2–3 micro-pills (`Duyệt 1 chạm` / `Xác nhận L3`, `Nhắc lại sau`, `Trao đổi`, `Bỏ qua`).
- **Epistemic Gap Callout:** Subtle calm amber hairline box prefixed with **`Chưa xác minh:`** so unverified claims are never disguised as facts.
- **Just-in-Time Connector Card:** Info-tinted inline prompt suggesting an optional connector (e.g., GitHub) with 1-click jump to Hub and *"Vẫn tiếp tục được với dữ liệu đã có"*.
- **3-Line Notion Receipt:** Completed L2 / approved cards show emerald check status, max 3 bullet lines with links, trace link, and **`Hoàn tác 24h`**.
- **Hub 3 Sub-Tabs:** **BYOK** (highlighting OpenRouter `:free` with 1-click fill), **MCP Hub** (searchable/filterable presets + Custom MCP form + risk acknowledgment), and **Đẩy chủ động** (Telegram Bot / HTTPS Webhook channels with masked secret hint).

## 10. PAPA v3.5 Chat-Centric & Anti-Slop Rules
- **Layout Switcher (`[A | B | C]`):** Compact segmented control in header & `⌘K` CommandBar toggling `canvas` / `stream` / `split`.
- **RPD Budget Pacer Card (`OpsPage` & Left Rail pill):** Displays `usedToday / dailyBudget`, interactive `chatReserve`, `remainingBackground`, sweep eligibility, and VN reset timestamp (`resetAtUtcIso`).
- **Accessibility & `/unslop-anything` Baseline (`0` findings):** Native `<dialog>` / `<button>` scrims (no clickable `<div>`), visible keyboard focus rings, crisp `home` / `bolt` icons instead of decorative sparkles, `transform: scaleX(...)` progress animations instead of layout animations, zero decorative pulses/glows/edge-stripes, and no trailing template arrows or em-dash clutter in UI copy.
