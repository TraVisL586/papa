# Bộ chuẩn thiết kế · Luồng Chat Home & Cá nhân (Đặt xe US-A1 trọng tâm)

**Phạm vi:** Bộ chuẩn độc lập công nghệ (không phụ thuộc stack, framework hay cấu trúc thư mục cụ thể). Dùng làm nguồn tham chiếu gốc để xây dựng **User Flow, Workflow nghiệp vụ, Prompt/Agent và Bộ kiểm thử** sao cho đầy đủ, nhất quán và không bỏ sót tình huống thực tế.

---

## 1. Triết lý cốt lõi khi xây dựng

1. **Chat Home là trung tâm Input → Final Output:** Người dùng nhập yêu cầu bằng ngôn ngữ tự nhiên (hoặc trả lời tin nhắc chủ động) và nhận **kết quả cuối cùng mở sẵn kèm nút hành động** ngay trong cuộc hội thoại, hạn chế tối đa việc đẩy người dùng sang trang khác chỉ để xem thông tin hay bấm xác nhận.
2. **Màn hình Cá nhân là hậu phương dữ liệu:** Lưu hồ sơ người dùng, **điểm xuất phát mặc định**, thói quen đi lại, cài đặt thông báo/cuộc gọi, trạng thái kết nối lịch và lịch tổng quan 7 ngày (có lối đưa sự kiện quay lại Chat Home để xử lý).
3. **Chủ động đúng lúc, hỏi ngược tinh gọn:**
   - _Chủ động theo sự kiện:_ Khi lịch thay đổi, tới giờ nhắc hoặc sắp trễ, hệ thống tự kiểm tra điều kiện hợp lệ trước khi nhắn/gọi.
   - _Hỏi ngược theo ý định:_ Khi thiếu dữ kiện làm đổi phương án (thiếu điểm đi, trùng nhiều cuộc hẹn), trợ lý hỏi đúng 1 câu ngắn kèm lựa chọn 1 chạm thay vì đoán mò.
4. **Suy luận tách rời Thực thi (Safety & Confirmation Boundary):** AI chỉ làm nhiệm vụ hiểu ngữ cảnh, tổng hợp, đề xuất và hỏi làm rõ. Mọi thao tác làm thay đổi trạng thái (đặt xe, ghi/sửa lịch, lưu quyết định) phải đi qua tầng kiểm tra phiên, phiên bản dữ liệu mới nhất và xác nhận rõ ràng của người dùng.
5. **Đặt xe (US-A1) là trục hành trình chính:** Mọi bước chuẩn bị (kết nối lịch → xác định cuộc hẹn → lấy điểm đi/đến → tính giờ đi & mưa → báo phương án → duyệt lại nếu đổi thông số → xác nhận 1 lần duy nhất → khóa khi quá giờ) phải thông suốt trên cả chat chữ, thẻ bấm và cuộc gọi thoại.

---

## 2. Cấu trúc bộ tài liệu chuẩn

| Tài liệu                                                                      | Giá trị mang lại                             | Nội dung bên trong                                                                                                                                                                |
| ----------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [01 · User Flow và Trạng thái](01-USER-FLOW-VA-TRANG-THAI.md)                 | Khóa chặt hành trình người dùng              | 3 sơ đồ User Flow đầy đủ (Chat Home tổng quát, Chi tiết Đặt xe US-A1, Chủ động nền), Ma trận chuyển trạng thái và Bảng 100% case biên.                                            |
| [02 · Chuẩn Workflow và Hợp đồng Nghiệp vụ](02-CHUAN-WORKFLOW-VA-HOP-DONG.md) | Xây hệ thống & API đúng chuẩn trên mọi stack | Ranh giới Input/Output trừu tượng, thiết kế thẻ hành động, quy tắc xử lý địa điểm thực tế, các bất biến an toàn (version lock, idempotency, anti-spam) và chuẩn đồng bộ đa luồng. |
| [03 · Chuẩn Prompt và Guardrails](03-PROMPT-VA-GUARDRAILS.md)                 | Xây tầng AI/Agent chính xác, không ảo giác   | Phân tầng vai trò AI, blueprint system prompt (router, agent cá nhân, recommender, voice), quy tắc tool chỉ đọc, xác nhận 2 lượt cho Voice và ma trận chống lỗi.                  |
| [04 · Chuẩn Nghiệm thu và Kịch bản Kiểm thử](04-KE-HOACH-KIEM-THU.md)         | Đảm bảo chất lượng trước khi bàn giao        | Bộ tiêu chí "Đạt chuẩn", kịch bản kiểm thử Given–When–Then (logic, đồng thời, UX, voice, bảo mật phiên) và bộ 12 câu Eval tiếng Việt cho LLM.                                     |
