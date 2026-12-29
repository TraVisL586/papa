# PA1 Proactive UX & Layout Patterns

Interaction architecture for PAPA's full-SPA proactive workspace.

---

## 1. Full-SPA Navigation Shell
- All internal links and programmatic transitions go through `src/frontend/src/app/router.ts` (`history.pushState` + `popstate` + `<AppLink>`)—zero full-page reloads.
- Live Voice calls, active NDJSON streams, composer drafts, and the Undo stack survive route switches.
- Top navigation stays minimal: **4 destinations** (`Trang chủ`, `Hộp thư`, `Hoạt động nền`, `Tài khoản`) + **`⌘K` Command Bar** + **Ambient Signal Dot** + Light/Dark theme toggle.

## 2. Duet Co-Working Split-Pane
- **Desktop (`>=1024px`):**
  - **Left Pane (~44%):** Living Briefing + unified `ChatHome` + persistent Voice Call Dock.
  - **Right Pane (~56%):** Live interactive Artifact Canvas (Abby Cart + Spend Guard, Finance Ledger/Forecast, Calendar Week, Workshop Ticket, or Proactive Ops & Undo Ledger).
- **Mobile (`<1024px`):**
  - 2-tab pill switcher (`Briefing & Chat` / `Canvas`), `44×44px` minimum touch targets, zero horizontal page overflow.
- Deep links (`/mua-sam`, `/tai-chinh*`, `/ca-nhan*`, `/workshop*`, `/hop-thu`, `/hoat-dong-nen`, `/tai-khoan*`, `/gio-theo-doi/:id`, `/viec/:id`) open directly inside the Canvas with chat context attached.

## 3. Zero-Prompt Living Briefing (`/`)
- Opens immediately with deterministic backend data (`GET /api/briefing/current`)—zero spinner-blocked LLM call on page load:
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
