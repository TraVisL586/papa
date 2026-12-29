# PA1 Proactive UX & Layout Patterns

Interaction architecture for PAPA's full-SPA proactive workspace.

---

## 1. Full-SPA Navigation Shell
- All internal links and programmatic transitions go through `src/frontend/src/app/router.ts` (`history.pushState` + `popstate` + `<AppLink>`)—zero full-page reloads.
- Live Voice calls, active NDJSON streams, composer drafts, and the Undo stack survive route switches.
- Top navigation stays minimal: **4 destinations** (`Trang chủ`, `Hộp thư`, `Hoạt động nền`, `Tài khoản`) + **`⌘K` Command Bar** + **Ambient Signal Dot** + Light/Dark theme toggle.

## 2. Chat-Centric Layouts (A / B / C Switcher, v3.5)
- Managed by `src/frontend/src/shared/layout/useLayoutMode.ts` (`'canvas' | 'stream' | 'split'`), synced with `?layout=`, `localStorage('papa.layoutMode')`, `popstate`, `storage`, and `papa:set-layout` (default `'canvas'`).
- **Layout A (`canvas`, default):** Collapsible `248px` Left Rail (`+ Chat mới`, quick tools, active Standing Goals, recent conversations via `GET /api/chat/conversations`, live RPD quota pill via `GET /api/proactive/rpd-budget`) + Center Hero Chat + On-Demand Right Artifact Sheet (`0px` closed -> `460px` desktop / mobile drawer, `Esc` or `×`).
- **Layout B (`stream`):** Zero sidebars; centered `max-width: 820px` stream interleaving proactive cards inline with sticky composer and top tool chips.
- **Layout C (`split`):** Chat-first `58% / 42%` split with 1-row collapsible proactive bar + collapsible right Canvas.
- Deep links (`/mua-sam`, `/tai-chinh*`, `/ca-nhan*`, `/workshop*`, `/hop-thu`, `/hoat-dong-nen`, `/tai-khoan*`, `/gio-theo-doi/:id`, `/viec/:id`) open directly inside the Canvas/sheet with chat context attached.
- **Responsive Master–Detail & Ops:** `InboxPage` uses a `max-width: 1380px` 2-pane Master–Detail layout (`320–380px` thread list + `flex: 1` detail preview with `"Mở trong Chat"`, 1 col at `<=900px`). `OpsPage` uses a `max-width: 1380px` 2-col grid pairing the **RPD Budget Pacer** + Standing Goals with Watchers, Silent Log, and Background Jobs.

## 3. Hero Chat Stage & Zero-Prompt Living Briefing (`/`)
- `ChatHome` keeps the `16px` auto-grow sticky composer **above the fold at `scrollTop=0`** across all 3 layouts, with `/` slash commands (`/muc-tieu`, `/lich`, `/hoc-tap`, `/chi-tieu`, `/ket-noi`, `/tu-chu`, `/kiem-tra`).
- `LivingBriefing` opens immediately with deterministic backend data (`GET /api/briefing/current`) in progressive-disclosure modes (`whisper`, `inline-stream`, `compact-bar`, `drawer`): max 2 summary lines per card + 1-tap `Duyệt` / `Hoãn 2h` / `Trao đổi` / `Bỏ qua`, with `whyNow`, citations, `Chưa xác minh:`, and connector hints inside collapsible `<details>`:
  1. **Pulse Strip:** 1-line `tabular-nums` health summary (`N cần 1 chạm · G mục tiêu · W chờ kiểm tra · D deadline 72h · S đã chặn nhiễu`).
  2. **`GoalsBar`:** Scrollable horizontal strip of active `Standing Goals` with self-scheduled wait badges (`Chờ dd/mm` / `Đang canh`), inline `+ Mục tiêu` popover, and `Đánh giá ngay`.
  3. **Decision Queue:** max **3** prioritized threaded Dot cards (`↳ <goalTitle>`, inline citations, calm amber `Chưa xác minh:` epistemic gap callout, Just-in-Time connector hint, and 2–3 micro-pills). Eligible L1 cards group under a **`Duyệt nhanh (N)`** batch bar; L3 cards stay visually isolated with explicit confirmation.
  4. **3-Line Notion Receipts Digest:** collapsible receipt of recent L2 / approved actions showing emerald check status, max 3 bullet links, trace link, **`Hoàn tác 24h`**, and **Earned Autonomy** promotion chip (`consecutive_approved >= 3`).

## 4. Real-Time SSE Updates & Calm Interruption
- A single authenticated `EventSource` (`GET /api/events`) updates the Ambient Signal Dot, Pulse Strip, Decision Queue, and Undo Ledger immediately on backend `papa_owner_events` notifications.
- Avoid stacking competing toast banners. Non-urgent events fold into the briefing automatically during quiet hours (`22:00–07:00` `Asia/Ho_Chi_Minh`) or active meetings (`deferred_meeting`).
- Expose **"Why Silent?"** proof entries inside the Ambient Dot popover and Ops Canvas so users trust what PAPA chose *not* to interrupt them with.

## 5. Error, Loading & Empty States
- **Loading:** Soft neutral shimmer matching `--surface` / `--card` (zero bright pink shimmer); preserve interactive layout geometry.
- **Conflict (`409`):** Never fake success or silently overwrite; refresh authoritative state from backend and ask the user to confirm against fresh data.
- **Empty:** Compact `--surface` card with clear 1-line status and 1 primary action.
- **Undo vs Confirm:** Prefer reversible **L2 + 10s Undo Toast** over `window.confirm()` for low-risk edits. Reserve inline confirmation strictly for **L3** irreversible actions.
