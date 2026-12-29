# Bản Contract Chung về Generative UI · PAPA

Tài liệu đặc tả hợp đồng Generative UI cho **PAPA** (các miền Mua sắm Abby, Tài chính/Ví/Đối soát, Cá nhân/Lịch/Cuộc hẹn, Workshop Pretix & Stripe Sandbox).

- **Schema chuẩn TypeScript + Zod v3:** [generative-ui.ts](../src/shared/generative-ui.ts)
- **Skill hướng dẫn AI code widget mới (4 bước):** [SKILL-GENUI-WIDGET.md](SKILL-GENUI-WIDGET.md)
- **Kiểm thử contract tự động:** [generative-ui-contract.local.mjs](../test/generative-ui-contract.local.mjs)
- **Tài liệu nền trong repo:** [DESIGN.md](../../DESIGN.md) · [Cấu trúc Agent Home](architecture/agent-home-design.md) · [Kiến trúc Harness](architecture/agentic-harness.md) · [Đặc tả triển khai](SPEC-TRIEN-KHAI.md)

---

## Phần đã nối vào Chat Home

`POST /api/chat` có thể gửi frame NDJSON `{ type: 'widget', turnId, widget }`. Khi hoàn tất, Home lưu lại `response.widgets` cùng lượt chat và trả cùng trường đó khi tải lịch sử. Mỗi lượt có tối đa ba widget. Client cũ tiếp tục đọc `response.actions` và `response.shopping`. Dạng payload `schemaVersion: 2` và frame `widget-patch` là đặc tả cho các bước triển khai tiếp theo.

`workshop.event_suggestions` hoạt động trong luồng gọi tool Workshop và nhánh đọc dự phòng. Backend kiểm schema và dùng thời điểm cache do Pretix trả về. Khi chưa có dữ kiện để đối chiếu lịch hoặc ví, trạng thái là `unknown`. Nút trên thẻ dẫn đến `/workshop`. Hồ sơ vé được mở theo mã đăng ký để dùng thao tác đồng bộ Calendar có sẵn trên trang đó.

`personal.calendar_diff` hiển thị dữ kiện trước và sau khi đổi, hoặc chi tiết của sự kiện sắp hủy. Thẻ dùng phiên bản hồ sơ, `caseId` và `etag` đã xác thực. Home trả thẻ trong kết quả cuối sau khi kiểm lại dữ kiện Calendar. Thẻ nằm trong phần xem lại sẵn có, dùng cùng một nút xác nhận và kiểm quyền ghi hiện tại khi người dùng thao tác. Bản nháp tạo lịch, Tài chính và Shopping tiếp tục dùng thẻ hiện có.

API hồ sơ Cá nhân trả `widgets` cho `personal.departure_timeline` hoặc `personal.ride_progress` theo trạng thái hiện tại. Cả chat và màn hồ sơ đọc cùng phiên bản đã xác thực. Dữ kiện lấy từ kết quả tính tuyến và quyết định đã lưu. Thẻ chuyến chỉ xuất hiện sau khi người dùng xác nhận và mang nhãn mô phỏng. Trình duyệt tự cập nhật theo mốc xe hoặc số phút chờ, tạm dừng khi ẩn tab. Thao tác đổi hay hủy tiếp tục dùng API quyết định có kiểm `version`.

## 1. Mục tiêu & 5 Nguyên tắc kiến trúc đã chốt

1. **Registry-based Composable Generative UI ("1 Vỏ chung + Ruột đặc thù + AI lắp ghép xuyên mảng").** Mọi widget dùng chung một vỏ `GenerativeWidget`, nhưng ruột `data` do từng domain thiết kế riêng cho đúng bài toán nghiệp vụ — tránh bảng key-value đơn điệu.
2. **Tuyệt đối KHÔNG để LLM sinh HTML, JSX, CSS, URL hay API endpoint.** LLM chỉ chọn tool / ý định nhẹ và viết **1–3 câu tiếng Việt ngắn** (`mình` / `bạn`). Toàn bộ số liệu VND, giờ Việt Nam (`+07:00`), `etag`/`revision`/`version`, `idempotencyKey`, nhãn `Thật / Sandbox / Mô phỏng` và `hitlActions` đều do **Workflow code thuần (Backend Hydration)** tạo ra.
3. **Tận dụng hạ tầng NDJSON Streaming đang chạy trong `home-chat.mjs` & `ChatHome.tsx`.** Không đập đi viết lại kênh truyền mới — chỉ mở rộng `emitEvent` trên `POST /api/chat` (`Accept: application/x-ndjson`) thêm frame `type: 'widget'` để đẩy thẻ sớm ngay khi tool/hydrator chạy xong, trước khi chữ stream xong.
4. **Zero-LLM HITL + Guardian có kiểm soát.** Bấm nút trên thẻ gọi thẳng REST API nghiệp vụ (`100–300 ms` local DB, `$0` AI), luôn kiểm cookie phiên (`guest`), `version`/`revision`/`etag` (`409 Conflict`), `idempotencyKey` và hiển thị rõ `disabledReason` + `guardCode` khi bị Guardian khóa.
5. **Hybrid Surface + Tương thích ngược.** Các trang tĩnh (`/mua-sam`, `/tai-chinh`, `/workshop`, `/ca-nhan`, `/hop-thu`) giữ nguyên. `AgentResponse.actions` cũ (`AgentActions.tsx`) vẫn chạy song song trong lúc chuyển dần sang `widgets[]`.

---

## 2. Tương thích với Codebase hiện có 

| Thành phần hiện có | Thực trạng đã kiểm chứng | Cách mở rộng cho GenUI (0 xung đột) |
|---|---|---|
| `tsconfig.backend.json` | Đã cấu hình sẵn `rootDir: "src"`, `outDir: "dist"`, `rewriteRelativeImportExtensions: true`. | Chỉ thêm `"src/shared/**/*.ts"` vào `include` khi code Phase A; đường ra vẫn là `dist/backend/server.js`. |
| Bảng `agent_chat_turns` (`response jsonb`) | Đã có sẵn, lưu `AgentResponse` theo `recipient` + `conversationId`. | Lưu thêm `widgets?: GenerativeWidget[]` trong `response jsonb`. **Không cần migration DB mới.** |
| `src/backend/modules/agent/home-chat.mjs` | Đã tách `pg_advisory_xact_lock` về transaction commit cuối và đã stream NDJSON (`home-update`, `shopping-update`, `task`, `result`). | Bổ sung `onWidget` → `emitEvent({ type: 'widget', turnId, widget })` và giữ `widgets` trong `browserTurn` + `finalizeResponse` (gộp tối đa 3 widget khi `outcomes` đa miền). |
| `src/backend/modules/agent/contracts/agent-turn.ts` | Định nghĩa `AgentResponse` (`answer`, `actions`, `calendarEpoch`, `calendarBasis`). | Thêm `widgets?: GenerativeWidget[]` (optional để giữ nguyên Shopping/Personal/Finance). |
| `src/backend/modules/agent/routing/home-decision.mjs` & `scope.ts` | Đã có `workshop` trong `SupportedKind` và `gemini-decision-1` (`choice: workshop \| multiple \| ...`). | Giữ nguyên tầng điều phối; chỉ dùng thêm hydrator workflow ở từng domain. |
| `src/frontend/src/features/home/ChatHome.tsx` & `shared/ndjson.ts` | `readNdjson` đọc frame stream; lịch sử render `AssistantAnswer` + `AgentActions`. | Đọc thêm frame `type === 'widget'` để mount live và render `<WidgetRegistry widgets={turn.response.widgets} />` phía trên `AgentActions`. |

---

## 3. Kiến trúc Luồng Tổng thể (2 Cửa vào → Workflow Hydrator → Proactive / HITL)

Sơ đồ dưới đây mô tả đúng luồng kết hợp giữa **Agent Tổng (`home-chat.mjs`)**, **Worker nền `pg-boss` (`workshop/proactive.mjs`)**, **Workflow Hydrator (`modules/workshop/widgets.mjs`)** và **GenUI + Zero-LLM HITL**:

```mermaid
flowchart TD
    %% ================= CỬA VÀO =================
    subgraph C1["CỬA 1 · CHAT TỔNG QUAN (Reactive)"]
        R_IN["POST /api/chat (Accept: application/x-ndjson)"]
        R_ROUTE["Tầng điều phối · home-chat.mjs\n• Fast-path Regex (scope.ts · 0 ms)\n• Fallback gemini-decision-1 (home-decision.mjs)\n  -> shopping | personal | finance | workshop | multiple"]
        R_IN --> R_ROUTE
    end

    subgraph C2["CỬA 2 · WORKER NỀN pg-boss (Proactive)"]
        P_IN["Cron 5 phút workshop-proactive-scan (proactive.mjs)"]
        P_L1["Lớp 1 · Hard Filter (Code cứng · $0)\n• Pretix Test Mode + VND + Quota\n• Đọc appointment_cases + ETA/Mưa\n• computeAvailableWalletVnd() + bills 7 ngày\n• Kiểm dedupeKey / bỏ qua ca đã báo"]
        P_L2{"Lớp 2 · Soft Gate (LLM phân loại)\n• UJ1 match_interest · UJ2 scarcity <= 2\n• UJ4 is_real_conflict (lọc all-day)\nĐạt ngưỡng tin cậy?"}
        P_IN --> P_L1 --> P_L2
    end

    %% ================= LÕI WORKSHOP =================
    subgraph CORE["WORKSHOP SUB-AGENT & WORKFLOW HYDRATOR (Workshop)"]
        direction TB
        S1["1. Parallel Hydrators (Promise.allSettled · Read-Only)\n• Pretix: listEvents (cache 45s), registrations, watches\n• Calendar & Travel: appointment_cases, evaluateEventAgainstCalendarAndTravel()\n• Wallet: readWallet() -> balanceVnd, bills 7 ngày, walletRevision"]

        S2["2. Workflow Guard & Widget Builder (Code cứng · GenerativeWidgetSchema)\n• Dựng 4 widget Workshop: event_suggestions (UJ1/UJ2) · ticket_confirm (UJ3)\n  registration_result (UJ3) · schedule_change (UJ4)\n• Tự kẹp chéo tối đa 3 widget/lượt:\n  + finance.budget_bar (Finance / Shopping) khi vé có phí sát ví / rủi ro hóa đơn\n  + personal.calendar_diff (Personal) khi trùng lịch hoặc ghi lịch\n• Gắn Guardian: disabled + guardCode + disabledReason nếu bị chặn"]

        S3["3. Narration Streamer (workshop-agent.ts · Gemini Flash)\n• Chỉ nhận factsSummary đã hydrate -> viết 1-3 câu tiếng Việt ngắn\n• Đẩy NDJSON Làn 1 (type: widget) -> Làn 2 (text) -> result (lưu agent_chat_turns)"]

        S1 --> S2 --> S3
    end

    R_ROUTE -->|"workshop / multiple"| S1
    P_L2 -->|"Đạt ngưỡng"| S1
    P_L2 -->|"Không đạt"| P_DROP["Im lặng (Không spam)"]

    %% ================= ĐẦU RA =================
    subgraph OUT1["NHÁNH PROACTIVE · BÁO CHỦ ĐỘNG"]
        O_PUSH["Lưu hồ sơ + publishNotice\n-> Hộp thư (/hop-thu) + Web Push\n(Mở đúng /workshop/:id hoặc Chat)"]
    end

    subgraph OUT2["NHÁNH HITL · ZERO-LLM ($0 AI · 100-300 ms)"]
        O_UI["Người dùng bấm nút trên thẻ GenUI (HitlActionBar)"]
        O_W["POST /api/workshop/registrations (idempotencyKey)"]
        O_P["POST /api/payments/checkout (mode: workshop)"]
        O_C["POST /api/appointments/calendar/change (etag / scope)"]
        O_X["POST /api/workshop/registrations/:id/cancel"]
        O_UI --> O_W
        O_UI --> O_P
        O_UI --> O_C
        O_UI --> O_X
    end

    S3 -->|"Nếu từ Cửa 2 (Worker)"| O_PUSH
    S3 -->|"Nếu từ Cửa 1 (Chat)"| O_UI
```

### Vì sao dùng Workflow (code cứng) thay vì bắt LLM đọc Skill để tự lắp JSON GenUI?
- **Tốc độ:** Chạy `Promise.allSettled` đọc Pretix + Ví + Calendar cùng lúc (`~150–300 ms`), không phải chờ LLM gọi vòng lặp 3–4 tool nối tiếp.
- **Chi phí:** Khâu hydrate và gắn Guardian tốn **$0 AI**; LLM chỉ tóm tắt 1–3 câu tiếng Việt từ `factsSummary`.
- **An toàn 100%:** Tiền VND, `idempotencyKey`, `etag` Google Calendar và đường dẫn `/api/...` do code backend kiểm soát tuyệt đối — không bao giờ bị LLM bịa nhầm số.
- *(Ghi chú: File hướng dẫn **dev-time** cho AI coding assistant của 3 thành viên được tách riêng tại [SKILL-GENUI-WIDGET.md](SKILL-GENUI-WIDGET.md)).*

---

## 4. Ngân sách Độ trễ & Token (Target Latency & Cost)

| Luồng xử lý | Hiện thẻ (`widget`) | Hoàn tất lượt | Chi phí AI |
|---|---|---|---|
| **Fast-path / Deterministic** (`adapter.ts` hoặc regex rõ ý định) | **120–300 ms** | **<= 1.200 ms** | `0` – `<= 160` output tokens |
| **Agent đa bước (`workshop-agent.ts` / `home-agent.ts`)** | Ngay khi tool chạy xong | **<= 2.400 ms** | Chỉ tóm tắt 1–4 câu ngắn |
| **Proactive Hộp thư / Web Push** (worker đã chuẩn bị sẵn) | **< 100 ms** | **< 150 ms** | Đã xử lý ở worker nền |
| **Zero-LLM HITL (DB local / Pretix / Stripe / Calendar)** | Cập nhật tại chỗ | **100–1.500 ms** | **$0 AI** |

---

## 5. Vỏ chung `GenerativeWidget` & Giao thức `HitlAction` + Guardian

Định nghĩa chặt tại [generative-ui.ts](../src/shared/generative-ui.ts):

1. **Vỏ thẻ (`GenerativeWidget`):**
   - `id`, `type` (10 loại), `domain` (`workshop | shopping | finance | personal`), `source` (`live | sandbox | simulated` → `<SourceLabel>` thành **Thật / Sandbox / Mô phỏng**), `sourceDetail?`, `version`, `title`, `subtitle?`, `caseRef?` (`{ caseKind, caseId, path }`), `proactive?` (`{ whyNow, urgency: 'calm' | 'attention' | 'urgent', trigger, expiresAt? }`), `data` đặc thù, `hitlActions` (tối đa 4 nút).
2. **Hiển thị theo `DESIGN.md` & WCAG 2.2:**
   - Nền thẻ `--card`, nền app `--bg`, chữ `--ink-primary`, nút chính `--primary` (`#0E6B52` Light / `#34D399` Dark), nút chạm tối thiểu `44 × 44 px` trên mobile `390 px` (theo [DESIGN.md](../../DESIGN.md)).
   - `urgency`: `calm` (viền trái `--border`), `attention` (viền trái `--accent` `#B45309` / `#F59E0B`), `urgent` (viền trái `--danger` `#B91C1C` / `#F87171` + badge tương phản `--on-danger` trên `--danger`).
3. **Guardian trên `HitlAction`:**
   - Khi bị chặn điều kiện (hết chỗ `QUOTA_EXHAUSTED`, thiếu tiền `INSUFFICIENT_BALANCE`, thiếu quyền ghi lịch `WRITE_PERMISSION_REQUIRED`, quá giờ `PAST_DEPARTURE`, lệch phiên bản `STALE_VERSION`), set `disabled: true` **và bắt buộc** kèm `disabledReason` + `guardCode` (Zod `.superRefine` tự động từ chối nếu thiếu `disabledReason`).
   - Toàn bộ action `kind: 'api'` bắt buộc `endpoint` khớp `^/api/[a-z0-9/_-]+$` và `sessionBound: true` (`sessionId` luôn đọc từ cookie HttpOnly ở Fastify).

---

## 6. Widget Registry Catalog (10 Widget Chuẩn)

| `type` | Người giữ | Nguồn dữ liệu | REST HITL thực tế trên `papa` | Kẹp chéo |
|---|---|---|---|---|
| `workshop.event_suggestions` | Workshop / Payments | `sandbox` (Pretix Test Mode) | `GET /api/workshop/events`, chuyển chọn `chat_prompt` | Có (`calendarFit`, `walletFit`) |
| `workshop.schedule_change` | Workshop / Payments | `sandbox` + Calendar | `navigate /workshop/:id`, `/ca-nhan/cuoc-hen/:id` | Tự kẹp `personal.calendar_diff` |
| `workshop.ticket_confirm` | Workshop / Payments | `sandbox` (Pretix Test Mode) | `POST /api/workshop/registrations` (`inputFields` + `idempotencyKey`) | Tự kẹp `finance.budget_bar` |
| `workshop.registration_result` | Workshop / Payments | `sandbox` (Pretix Test Mode) | `POST /api/payments/checkout` (`mode: 'workshop'`), `POST /api/workshop/registrations/:id/cancel` | Tự kẹp `personal.calendar_diff` |
| `shopping.cart_planner` | Shopping / Finance | `live` / `simulated` (Abby) | `POST /api/shopping/proposals/apply`, `POST /api/shopping/watch` | Tự kẹp `finance.budget_bar` |
| `finance.budget_bar` | Shopping / Finance | `simulated` (Ví thử + bills 7d) | `POST /api/payments/checkout`, `navigate /tai-chinh` | **Dùng chung** cho `shopping` & `workshop` |
| `finance.repayment_card` | Shopping / Finance | `simulated` (Đối soát) | `POST /api/repayments/:id/decision`, `POST /api/repayments/:id/ask` | Độc lập / Hộp thư |
| `personal.departure_timeline` | Personal | `live` / `simulated` | `POST /api/appointments/cases/:id/decision`, `/voice` | Có thể kèm trước giờ hẹn |
| `personal.ride_progress` | Personal | `simulated` (Chuyến thử) | `GET /api/appointments/cases/:id`, link tuyến ngoài | Nhận `replace_widget` từ timeline |
| `personal.calendar_diff` | Personal | `live` (Google Calendar) | `POST /api/appointments/calendar/change`, `POST /api/appointments/calendar/connect` | **Dùng chung** cho `workshop` & `personal` |

---

## 7. Bốn Ví dụ JSON Payload Thực tế (Đã kiểm định Zod)

Dữ liệu trong các file ví dụ dùng đúng **6 sự kiện Pretix Test Mode thật** đang chạy trên môi trường local (`gom-thu-cong-q2`, `brownie-ws`, `brownie-ws-chieu`, v.v.):

1. **(a) Workshop chốt vé + kẹp chéo sát ví:** [01-workshop-checkout-with-budget.json](examples/generative-ui/01-workshop-checkout-with-budget.json) — Vé `gom-thu-cong-q2` (`450.000 ₫`, còn `10` chỗ) kẹp `finance.budget_bar` (ví `500.000 ₫`, hóa đơn điện `350.000 ₫` → thiếu `300.000 ₫`, `bill_risk`).
2. **(b) Workshop proactive đổi giờ trùng lịch Nhà Văn hóa Thanh Niên:** [02-workshop-proactive-schedule-conflict.json](examples/generative-ui/02-workshop-proactive-schedule-conflict.json) — `brownie-ws` dời từ `09:00` sang `14:00` trùng 30 phút lịch Nhà Văn hóa Thanh Niên + `personal.calendar_diff` bị Guardian khóa chờ `oauth_connect`.
3. **(c) Giỏ Abby + kiểm chi:** [03-shopping-abby-cart-spend-check.json](examples/generative-ui/03-shopping-abby-cart-spend-check.json) — Giỏ 2 mẻ brownie mini (đã trừ trứng, thiếu `B12191` ở Phan Huy Thực) + `finance.budget_bar` + Stripe.
4. **(d) Cuộc hẹn / Đặt xe mô phỏng:** [04-personal-appointment-ride-sim.json](examples/generative-ui/04-personal-appointment-ride-sim.json) — Hẹn Nhà Văn hóa Thanh Niên `14:00`, xuất phát `13:25`, mưa `65%`, nút Zero-LLM chuyển tại chỗ sang `personal.ride_progress`.

---

## 8. Kế hoạch triển khai & Các điểm cần thống nhất với Các miền liên quan

### 8.1 Phân chia công việc theo giai đoạn

| Giai đoạn | Việc cần làm | Người giữ | Chống xung đột file |
|---|---|---|---|
| **Phase A · Vỏ chung** | Mở rộng `agent-turn.ts` (`widgets`), `home-chat.mjs` (`type: 'widget'`), `ChatHome.tsx` (`readNdjson` + `<WidgetRegistry>`), dựng `shared/genui/` (`WidgetEnvelope`, `HitlActionBar`, `WidgetRegistry`). | Triển khai PR nền (hoặc cùng module chốt) để merge sớm cho cả nhóm kéo về | Chỉ đụng 3 file chung 1 lần duy nhất; xong Phase A thì 3 người chỉ code trong `features/<domain>/` và `modules/<domain>/`. |
| **Phase B · Workshop GenUI** | Dựng `modules/workshop/widgets.mjs`, nối `workshop-agent.ts` & `adapter.ts`, tạo 4 ruột `workshop.*` + component `FinanceBudgetBarWidget` dùng chung trên `features/workshop/widgets/`. | **Workshop / Payments** | Làm độc lập trên `main`, demo mẫu với 6 sự kiện Pretix thật. |
| **Phase C · Mở rộng & Ghép chéo** | miền Tài chính/Mua sắm gắn `finance.budget_bar` / `finance.repayment_card` / `shopping.cart_planner`; miền Cá nhân bọc `RideTrip.tsx` & `CalendarChange.tsx` thành `personal.*`; nối Hộp thư (`/hop-thu`) mở thẻ. | **Các miền liên quan** | Mỗi bạn chỉ cần trỏ AI vào [SKILL-GENUI-WIDGET.md](SKILL-GENUI-WIDGET.md) để tạo widget đúng contract. |

### 8.2 5 điểm cần thống nhất nhanh trong buổi họp với Các miền liên quan

1. **Chốt danh sách trường trong `src/shared/generative-ui.ts`:** miền Tài chính/Mua sắm kiểm lại `shopping.cart_planner`, `finance.budget_bar`, `finance.repayment_card`; miền Cá nhân kiểm lại `personal.departure_timeline`, `personal.ride_progress`, `personal.calendar_diff` xem có thiếu trường nào khi bọc UI hiện có không.
2. **Chốt dùng luôn kênh NDJSON hiện tại (`POST /api/chat` + `Accept: application/x-ndjson`):** Chỉ thêm frame `{ type: 'widget', turnId, widget }` vào `home-chat.mjs` và `ChatHome.tsx` thay vì mở thêm endpoint SSE mới `/api/chat/stream`.
3. **Chốt lưu `widgets[]` trực tiếp trong `agent_chat_turns.response` (`jsonb`):** Không tạo migration DB mới; `AgentActions.tsx` vẫn giữ nguyên cho các action cũ chưa chuyển sang widget.
4. **Chốt ai ghép Phase A (Vỏ + `ChatHome.tsx` + `home-chat.mjs`):** Thống nhất để module dựng luôn Phase A + Workshop mẫu trên `main` (hay tách PR nhỏ riêng từ `main`) để các miền kéo về không bị conflict.
5. **Chốt mức độ phủ theo giai đoạn:** Ưu tiên xong **100% Workshop GenUI + `finance.budget_bar` dùng chung + `personal.calendar_diff` (hoặc `personal.departure_timeline`/`ride_progress`)**; các màn tĩnh hiện có của Shopping vẫn giữ nguyên để đảm bảo an toàn tiến độ.
