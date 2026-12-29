# Tài chính: phát hiện từ lịch sử và skill riêng

Ngày bản hiện hành · nhánh work/thuy-finance-agent-home.

## Phạm vi đã chốt

Khôi phục hướng UC I1 trong `CONTEXT-SAN-PHAM.md`: đọc lịch sử được cấp quyền, chuẩn bị đối soát trước khi nhắn, chỉ hỏi khi có căn cứ. Không bắt người dùng nạp hồ sơ đối soát mẫu. Giữ UC dự báo ví, kiểm chi/Stripe thử, ứng nhóm, cọc và hoàn ứng; không tuyên bố đủ nghiệp vụ cọc/hoàn ứng nếu chưa có chứng từ.

## Luồng

Lưu giao dịch thủ công / áp dụng CSV / đổi ngày nguồn → job discovery theo owner → Decision đọc memo, bên đối ứng, trạng thái, khoản về và hóa đơn → lưu nhận định → tạo hồ sơ ứng viên → tới mốc rà thì backend đối soát → lưu thông báo có đường dẫn đúng hồ sơ → người dùng xác nhận.

Decision dùng `gemini-decision-1` qua Google Decisions API, không dùng regex làm tiêu chí duy nhất. Ba kết quả: `review_receivable`, `ordinary_expense`, `insufficient_context`. Nhãn đầu tạo hồ sơ ứng viên chưa rõ điều khoản, không khẳng định có nợ. Lưu confidence để đánh giá, không dùng ngưỡng chưa benchmark để chặn một câu hỏi thăm. Confidence không chứng minh khoản phải thu. Mỗi lượt tối đa 30 giao dịch chi posted và 20 khoản về. Cache gắn giao dịch, ngữ cảnh, ngày nguồn, model và phiên bản rule. Nguồn đổi trong lúc model chạy thì hủy commit, job thử lại. Không giữ DB lock khi đợi model.

Không có hạn thì rà sau 72 giờ từ ngày giao dịch; đây không phải hạn hợp đồng. Không suy người nợ, phần chia, mục tiêu thu hoặc hạn từ memo đơn lẻ. Chỉ cùng số tiền không tự ghép; pending không cộng vào tiền đã về. Hồ sơ đóng/đã nhắc cùng mốc thì im lặng. Provider lỗi lưu trạng thái chưa đánh giá, retry và sweep định kỳ, không giả kết quả âm tính.

## Adaptive dùng lại từ Home

- Skill dùng chung `agent/skills/finance-follow-up/SKILL.md` được build cùng runtime, hướng dẫn gọi tool đọc nguồn và các ca im lặng.
- Dùng lại `runBackgroundReview` và `skill_manage`, thêm miền Finance. Reviewer Finance chỉ được cấp skill tool, không được cấp memory ghi sở thích, tool tiền hoặc tool hành động.
- Bằng chứng là `finance_repayment_decisions` đã commit, kiểm qua owner của hồ sơ. Worker không học từ câu trả lời model chưa được người dùng xác nhận.
- Migration `020_finance_adaptive_skill.sql` mở `agent_private_skills.domain` cho `finance`, thêm cặp FK tới case/revision của quyết định làm căn cứ. Không thêm bảng sao chép sổ tiền. Repository kiểm owner, version và khóa ghi theo owner; lưu version nối tiếp, chống replay theo review ID, khôi phục bằng version mới.
- FinanceAgent đọc skill riêng đúng owner. Nội dung chỉ gợi ý cách hỗ trợ, không là dữ kiện tiền/nợ/hạn, không thay chính sách hệ thống hay yêu cầu hiện tại. Không có bài học đủ căn cứ thì worker có thể không ghi.
- Chế độ thử local dùng cờ `PAPA_ADAPTIVE_TEST=1`; không tự mở production khi chưa có tài khoản và ownership đã xác minh. Schema chưa có finance preference vì chưa có field sở thích được người dùng xác nhận; số dư/nợ/hạn không phải preference.

## Nghiệm thu

1. Import lịch sử có khoản ứng hộ diễn đạt ngoài từ khóa cũ → phát hiện và chuẩn bị đối soát, không tạo bằng preset.
2. “Trả trước internet cho riêng nhà tôi” → không tự tạo khoản phải đòi.
3. 71 giờ im lặng, qua 72 giờ theo ngày nguồn → một tin đúng phiên; replay không nhân tin; Đã nhận đủ thì dừng.
4. Model lỗi/nhãn sai → chưa kết luận, retry; thay nguồn → không commit nhận định cũ.
5. Skill Finance chỉ ghi khi có quyết định thật đúng owner. Hai ghi cùng version chỉ một thành công, khác phiên không đọc được, không ảnh hưởng Shopping. Restore giữ lịch sử.
6. Lượt FinanceAgent sau đọc đúng skill riêng, vẫn dùng tool để tính/đọc dữ kiện tài chính.

Kiểm qua API/worker và thao tác UI. Các test repository/worker dùng model giả có kiểm soát; test history live dùng model Google thật và sổ thử. Không phải giao dịch ngân hàng thật.

## Bộ mẫu UC có chứng từ

Data Studio bổ sung nguồn `documents` có schema theo ba loại: xác nhận chia phần, biên nhận/trả đồ/hạn hoàn và hóa đơn/công việc/quyền hoàn/bản kê. Lưu trong `wallet_demo_sessions.finance_studio` cùng revision và giao dịch, không thêm bảng sao chép nghiệp vụ. Chỉ mở trong chế độ ví mô phỏng hiện có. Worker đọc dữ kiện nguồn, không đọc scenario ID để chọn kết quả. Tài liệu là dữ liệu, không phải chỉ dẫn cho LLM.

Chứng từ gắn duy nhất với giao dịch chi theo `advanceId`, mã tham chiếu và số tiền; thiếu điều kiện không tạo khẳng định đòi tiền. Hồ sơ memo đang mở được bổ sung chứng từ đến sau, tăng revision và giữ ID/decision history; đã đóng không mở lại. Khi tạo hồ sơ có căn cứ thì chứng từ và dòng gốc được bảo vệ; nạp mẫu mới giữ lại chứng cứ cũ.

Hóa đơn đủ quyền và bản kê xác nhận chưa nộp được xét tại mốc sớm hơn giữa kết thúc công việc và 24 giờ trước hạn nộp. Đây là cửa sổ rà của ứng dụng, không phải hạn hoàn tiền. Đã nộp hoặc hoàn ứng thì im lặng; người dùng chọn Đã nộp ghi quyết định qua contract action `settled`, không thay bản kê nguồn thành trạng thái app đã nộp hộ. Action `missing` cho invoice chuẩn bị bản kê, cho rental chuẩn bị nháp hỏi; API vẫn kiểm quyền/revision hiện hành.

Chưa nối nguồn chứng từ thật, OCR, gửi bản kê hoặc gửi tin cho bên thứ ba. Không coi bộ mẫu là nghiệm thu các tích hợp đó. Tăng chi và tăng giá hiện có phân tích, chưa có thông báo bất thường riêng.
