# Finance GenUI · triển khai từ b041743

Ngày bản hiện hành, nhánh `main`. Contract gốc từ `b041743` được nhập có chọn lọc (schema, tài liệu, ví dụ và test), không merge các thay đổi Workshop ngoài phạm vi. Xem [review trước triển khai](kiem-thu/REVIEW-GENUI-FINANCE-B041743.md).

## Phạm vi đã triển khai

- Vỏ chung `WidgetEnvelope`, `HitlActionBar`, `WidgetRegistry` trong frontend `shared/genui`.
- Hai loại đang render là `finance.repayment_card` và `finance.budget_bar`. Các loại khác có schema nhưng chưa có renderer trong nhánh này. Chưa thay màn Shopping/Workshop/Personal bằng widget.
- `widgets` là trường optional của AgentResponse và lịch sử Home. Không có migration vì response đã là JSONB. Không đổi API quyết định thành API LLM.
- Các trang ví/đối soát/Hộp thư hiện có giữ nguyên. Home dùng GenUI thay FinanceSummary khi có widget hợp lệ; chỉ bỏ action cũ đã được thẻ tương ứng đại diện, giữ đường mở các hồ sơ còn lại.

## Đường chạy

```text
POST /api/chat → Home → FinanceAgent
  → tool đọc ví/forecast/hồ sơ đúng owner
  → hydrator thuần của Wallet/Repayments → Zod validate
  → kiểm financeBasis (wallet/case/cart revision) trước khi emit
  → NDJSON widget frame: UI hiện sớm, các nút quyết định còn khóa
  → model diễn giải 1–3 câu / fallback dữ kiện
  → kiểm lại basis tại commit → lưu response.widgets → result
  → UI bỏ thẻ tạm, dùng thẻ đã commit

Thẻ final hoặc lịch sử
  → đọc lại /api/repayments/:id/widget hoặc /api/wallet/widget
  → source đúng owner, Zod hợp lệ → mới mở nút quyết định
  → bấm nút API đã allowlist, body revision/action do hydrator dựng
  → REST kiểm phiên và revision → đọc lại widget, không gọi model
```

Final stale/503 không được giữ nút trên thẻ tạm. Khi mở lịch sử, thẻ chưa được xác minh lại không được thao tác. Body lịch sử không bị sửa; UI ghi rõ nếu thẻ hiện tại đã cập nhật sau lượt trả lời. Trạng thái lỗi mạng khi bấm quyết định khóa các nút lặp cho tới khi lấy lại nguồn, vì request có thể đã tới server.

## Contract Finance bổ sung

- Repayment nhận `invoice` và giữ `expense` để tương thích fixture cũ. Có detection, chứng từ, memo/reference/status, chi tiết pending, counts/truncation và phần chia/ phần của người ứng.
- Budget nhận số dư âm, zero, null; dữ liệu Date từ PG được chuẩn hóa ISO. Pending không cộng số dư. Có nhánh dự báo lịch sử riêng, nguồn/ngày/evidence IDs và nhãn Ước tính; không đổi chu kỳ thành hóa đơn chắc chắn.
- Cửa sổ bills là 1–30 ngày để khớp tool forecast thực tế, mặc định vẫn 7 ngày. Không ghi 7 ngày cho kết quả 30 ngày.
- `caseRef` hỗ trợ finance. Action disabled bắt buộc có guardCode và disabledReason. Schema không thay thế kiểm quyền backend.
- API repayment giữ đúng body strict `{revision,action}`; không tự thêm idempotencyKey vào mọi endpoint. Bấm lặp cùng revision bị chặn, không tạo quyết định thứ hai. Chưa mở checkout chung từ budget card vì chưa có giỏ/order đã duyệt trong luồng tư vấn.

## Trách nhiệm theo file

| Phần | File chính |
|---|---|
| Contract dùng chung | `src/shared/generative-ui.ts` |
| Thẻ ứng/cọc/hóa đơn | `src/backend/modules/repayments/widgets.mjs` |
| Thẻ ví/kiểm chi | `src/backend/modules/wallet/widgets.mjs` |
| Lượt Finance/tool/narration | `src/backend/modules/agent/subagents/finance/finance-agent.mjs` |
| Stream/kiểm phiên bản/lưu/replay | `src/backend/modules/agent/home-chat.mjs` |
| Nhận frame/render Home | `src/frontend/src/features/home/ChatHome.tsx` |
| Vỏ/registry/thi hành nút | `src/frontend/src/shared/genui/` |
| Ruột Finance | `features/repayments/widgets/FinanceRepaymentCard.tsx`, `features/wallet/widgets/FinanceBudgetBar.tsx` |

## Guardian và tương thích nghiệp vụ

Ghép đủ tiền không đồng nghĩa người dùng đã kết thúc hồ sơ. Với pending nhưng remaining=0, vẫn có Đã nhận đủ/Đã nộp để người dùng chốt; không mời nhắc thu thêm. Settled/archived hoặc detection không hợp lệ khóa đúng các nút. Cần xác nhận không được hiển thị như người khác chắc chắn chưa trả. Phần chia, mã hóa đơn, bản kê, quyền hoàn, biên nhận/xác nhận trả đồ và hạn theo nguồn phải xem được trên thẻ trước quyết định.

Registry hiện chỉ cho thực thi API quyết định repayment với endpoint/caseId/method/body/version khớp thẻ. API khác không được chạy chỉ vì có tiền tố `/api`. Điều hướng Finance giới hạn `/tai-chinh` hoặc đường hồ sơ của thẻ. Thêm domain mới phải bổ sung renderer và adapter thực thi rõ ràng. Không dùng LLM sinh endpoint, HTML hay số tiền.

## Kiểm thử

- `generative-ui-contract.local.mjs`: bốn nhóm gốc/10 loại schema/ví dụ NDJSON và SSE.
- `finance-genui.mjs`: invoice, chứng từ, phần chia, pending kết thúc bằng xác nhận, guard settled/rejected, revision, strict body, zero/unknown/negative và Date của PG.
- `finance-genui-stream.local.mjs`: widget đúng nguồn trước result, lưu/replay, nguồn thay đổi không emit thẻ.
- `finance-genui-api.local.mjs`: DB sạch, invoice/chứng từ, strict action body, duplicate 409, trạng thái đóng, revision ví và tách owner.
- `finance-home.local.mjs`: hồi quy tool Finance, fallback, stale wallet, tách phiên/hội thoại.
- `finance-legacy-recheck.local.mjs`: hồi quy hồ sơ chi thường bị nhận nhầm và ca 450k/hai khoản về.
- `finance-genui.browser.js`: source/API/worker local với dữ liệu thử, model live hoặc fallback hiện hành; 390px, xem nguồn, 409, lỗi mạng giả lập, xác nhận trực tiếp, cập nhật thẻ, không lặp FinanceSummary.

Đã chạy qua TypeScript frontend/backend, Vite build, bốn nhóm contract gốc, Finance hydrator, stream/lưu/replay/stale, API DB sạch/ownership/duplicate và Home Finance hồi quy. Browser mobile đã qua cả lỗi mạng giả lập khóa bấm lặp, lấy lại nguồn, 409 và xác nhận thành công. Đã xem ảnh thực tế ở 390px. Vite hiện cảnh báo bundle chính hơn 500kB; build vẫn thành công, chưa tối ưu chia chunk trong phần này. Không coi test fixture/schema là độ chính xác model hoặc nghiệm thu Web Push Android thật. Cấu hình deploy push giữ tài liệu TRIEN-KHAI-PUSH-ANDROID.md.

## Review hai trục

Standards: 2 phát hiện — khóa nhầm xác nhận khi ghép đủ và bỏ hết action của các hồ sơ ngoài giới hạn 2 thẻ. Đã sửa: vẫn cho người dùng chốt pending đủ tiền, và chỉ ẩn action có widget thật đại diện.

Spec: 3 phát hiện — khóa xác nhận như trên, thiếu phần chia từng người và thiếu căn cứ chứng từ invoice/cọc. Đã bổ sung phần của người ứng, expected/received/remaining từng người, ID/bản kê/trạng thái/quyền hoàn/biên nhận/trả đồ/hạn theo nguồn. Không mở thêm nghiệp vụ ghép tiền thủ công.
