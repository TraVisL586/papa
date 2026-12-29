---
name: papa-genui-widget
description: Hướng dẫn từng bước để thêm hoặc nối một Generative UI widget mới vào PAPA (`papa`) đúng contract `src/shared/generative-ui.ts`, Workflow Hydration ở backend, và `DESIGN.md` ở frontend.
---

# Skill: Tạo mới & Nối Generative UI Widget trong PAPA

Dùng file này cho AI coding assistant (hoặc thành viên trong nhóm) khi cần bổ sung một widget mới thuộc mảng `workshop`, `shopping`, `finance` hoặc `personal`. **Không cho LLM tự sinh HTML, JSX, URL, endpoint hay JSON dữ liệu tài chính/lịch.**

## Nguyên tắc bắt buộc
1. **Nguồn sự thật duy nhất:** Mọi type và Zod schema nằm trong [src/shared/generative-ui.ts](../src/shared/generative-ui.ts). Không tự đặt tên trường ngoài schema.
2. **Workflow thuần ở Backend:** Dữ liệu của widget phải được hydrate bằng code TypeScript/JS thuần (`Promise.allSettled`, đọc từ DB/API theo `sessionId` đã xác thực). Không gọi LLM để dựng `data` hay `hitlActions`.
3. **Zero-LLM HITL & Guardian:** Nút bấm trên thẻ gọi thẳng REST API nghiệp vụ (`/api/...`) kèm `version`/`revision`/`etag` và `idempotencyKey`. Nếu bị chặn điều kiện, đặt `disabled: true`, `guardCode` và **bắt buộc** có `disabledReason`.
4. **Chuẩn `DESIGN.md`:** Mobile `390 px` + desktop; nền thẻ `--card`, chữ `--ink-primary`, nút chính `--primary` (`#0E6B52` Light / `#34D399` Dark), vùng chạm tối thiểu `44 × 44 px`; bắt buộc gắn `<SourceLabel>` (`Thật` / `Sandbox` / `Mô phỏng`); không biến `null` thành `0` VND.

---

## Quy trình 4 bước cố định

### Bước 1 · Kiểm tra hoặc cập nhật Schema (`src/shared/generative-ui.ts`)
- Kiểm xem `type` widget đã có trong `WIDGET_TYPES` và `GenerativeWidgetSchema` chưa.
- Nếu thêm trường/loại mới:
  - Dùng `IsoDateTimeSchema` (`z.string().datetime({ offset: true })`) cho mọi timestamp `+07:00` hoặc `Z`.
  - Dùng `VndAmountSchema` / `NonNegativeVndSchema` (số nguyên an toàn) cho tiền VND.
  - Mọi nhánh trong `z.discriminatedUnion` phải là `z.object(...).strict()` thuần (không đặt `.refine()` bên trong union).
  - Dùng cú pháp TypeScript erasable (không `enum`, không `namespace`) để chạy thẳng trên Node 24.

### Bước 2 · Viết Workflow Hydrator thuần ở Backend (`src/backend/modules/<domain>/widgets.mjs`)
- Export các hàm pure/async nhận `{ pool, sessionId, ... }` và trả về object khớp `GenerativeWidgetSchema` + chuỗi tóm tắt ngắn `factsSummary` cho LLM.
- Luôn lấy `sessionId` từ cookie/hồ sơ phía server, **không** nhận `sessionId` từ payload client.
- Gắn `caseRef` (`{ caseKind, caseId, path }`) trỏ đúng hồ sơ chi tiết, gắn `proactive` (`whyNow`, `urgency`, `trigger`, `expiresAt`) nếu là cảnh báo chủ động hoặc đối chiếu chéo.
- Đánh giá điều kiện Guardian trên từng phần tử `hitlActions` trước khi trả ra.

### Bước 3 · Nối vào Subagent & Stream (`src/backend/modules/agent/`)
- Trong subagent của domain (ví dụ `src/backend/modules/agent/subagents/workshop/workshop-agent.ts` hoặc `adapter.ts`):
  - Tool gọi Workflow Hydrator ở Bước 2, đẩy widget ra stream ngay qua `onWidget?.(widget)` (`type: 'widget'`) và trả về `factsSummary` gọn cho model.
  - Giữ `instructions` ngắn: yêu cầu model chỉ trả **1–3 câu tiếng Việt** (`mình` / `bạn`) khớp dữ kiện trên thẻ, không lặp lại toàn bộ bảng giá/lịch vào text.
  - Trả về `widgets` (tối đa 3 widget/lượt) trong `AgentResponse` cùng `actions` tương thích ngược (nếu cần).

### Bước 4 · Tạo React Component & Đăng ký Registry (`src/frontend/src/`)
- Tạo component ruột chỉ lo hiển thị `widget.data` tại:
  `src/frontend/src/features/<domain>/widgets/<WidgetName>.tsx`
- Bọc ngoài bằng vỏ dùng chung `<WidgetEnvelope widget={widget}>` và thanh thao tác `<HitlActionBar actions={widget.hitlActions} ... />` trong `src/frontend/src/shared/genui/` (không tự viết lại logic gọi API, `409 Conflict` reload hay hộp thoại xác nhận trong từng widget).
- Đăng ký cặp `widget.type -> Component` vào `WidgetRegistry.tsx`.

---

## Kiểm tra bắt buộc trước khi commit
Chạy tại thư mục gốc repo:
1. `.\node_modules\.bin\tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution Bundler --skipLibCheck src/shared/generative-ui.ts`
2. Thêm test case cho widget/dữ liệu mới vào `test/generative-ui-contract.local.mjs` và chạy:
   `node --test test/generative-ui-contract.local.mjs`
3. Chạy build toàn repo: `pnpm build`
4. Chạy test module liên quan (ví dụ `node --test test/workshop-agent.local.mjs` và các test cần DB với `--env-file-if-exists=.env`) rồi kiểm giao diện thực tế ở chiều rộng `390 px` và desktop.
