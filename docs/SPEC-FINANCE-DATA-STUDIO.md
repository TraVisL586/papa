# Bàn thử tài chính và dự báo từ lịch sử

bản hiện hành · Mở rộng ví/đối soát trên `main`, nền 6bdee86. Người dùng duyệt triển khai theo nghiên cứu Plaid Studio + Actual, giữ các UC cũ.

## Kết quả cần đạt

- `/tai-chinh/du-lieu` cho chọn sáu kịch bản lịch sử 180 ngày, ngày mô phỏng, chỉnh bảng theo ô, thêm/xóa dòng, dán TSV/CSV và xuất CSV. Thay đổi ở bản nháp; Áp dụng lưu một lần, báo lỗi và giữ bản nháp khi xung đột.
- Mẫu sinh lại được theo ngày neo, dữ kiện nguyên VND. Không gọi Plaid hay yêu cầu key; học workflow sandbox, không clone dịch vụ của họ. Viết engine PAPA dựa trên nghiên cứu Actual, không đưa đáp án kịch bản vào agent.
- Engine nhận diện chu kỳ tháng/tuần/hai tuần từ ít nhất ba giao dịch posted phù hợp, giữ IDs bằng chứng. Không biến mua cà phê hằng ngày thành nghĩa vụ. Suy đoán chưa là hóa đơn xác nhận; người dùng được xác nhận hoặc bỏ theo dõi chu kỳ.
- Hiện riêng dự báo theo hóa đơn đã biết và nhánh ước tính từ lịch sử. Không cộng pending vào ví; kiểm đáy số dư từng ngày, có thể thiếu trước kỳ lương dù cuối kỳ dương. Cảnh báo ước tính phải nói rõ căn cứ/lịch sử, không khẳng định hạn thật.
- FinanceAgent, UI và worker dùng chung engine, ngày nguồn và wallet revision. Sau áp dụng có job kiểm lại nếu người dùng đã bật theo dõi; im lặng khi đủ tiền, ít căn cứ, đã bỏ chu kỳ hoặc tắt theo dõi. Lưu artifact trước notice, chống trùng.

## Dữ liệu và quyền

Thêm một JSONB `finance_studio` thuộc wallet_demo_sessions để giữ ngày nguồn/kịch bản, lựa chọn chu kỳ và batch cuối. Không thêm bảng cho bản nháp hoặc kết quả nhận diện có thể tính lại. Giao dịch vẫn ở ledger hiện có. Đây là trạng thái của cùng ví và cùng quyền/lock/revision.

Studio chỉ thay dòng `studio:` của phiên hiện tại; Stripe, fixture đối soát và các giao dịch khác được hiển thị chỉ đọc. Không sửa/xóa giao dịch đã dùng trong UC khác. Số dư đầu kỳ của bộ Studio cộng tổng posted cho số dư dự kiến. Bulk apply ghi lịch sử và snapshot trong cùng transaction, balance_revision bằng revision mới để không tính tiền lịch sử hai lần. Batch ID cùng nội dung trả lại kết quả; batch khác dùng revision cũ trả 409.

Đồng hồ mô phỏng chỉ áp dụng cho bộ phân tích/dự báo tài chính, hiển thị rõ trên Home/ví. Worker đối soát cũ vẫn dùng elapsedHours theo API demo cũ; không ngầm thay lịch thật của Calendar/Checkout.

## Nghiệm thu theo seam đã thống nhất

API/worker/UI: nạp S01 và nhận ra thiếu trước lương, đổi số dư thì hết; S03 tăng giá; S02 chi tăng; S04–S06 giữ ca đối soát/pending/thiếu căn cứ. Qua API kiểm không double-count, apply lặp, xung đột, hai phiên, dữ liệu lỗi, bảo vệ dòng ngoài Studio. UI chỉnh/paste/apply rồi kiểm kết quả mới. Hồi quy bộ hiện có, migration sạch, build/typecheck; commit đúng file thay đổi, không tự push.

## Giới hạn

Không phải dự báo xác suất đã hiệu chỉnh; số lần lặp và sai lệch là bằng chứng, không đổi thành phần trăm tự tin. Không bảo đảm lương sẽ về, không tự chuyển tiền/hủy dịch vụ/ghép cọc. Không có OCR/bản kê mở rộng hoàn ứng mới, không kết nối ngân hàng thật. Detector kiểm bằng ca tổng hợp và phản chứng; chưa có backtest nhiều cửa sổ hoặc benchmark trên người dùng thật.

## Feedback giao diện hiện hành

Chủ sản phẩm chốt lại lịch sử tài chính vẫn theo theme chung PAPA; chỉ bổ sung xanh thu–đỏ chi và tăng độ rõ dữ liệu. Dùng hệ màu **PA1 Atelier Ivory & Living Emerald** (`DESIGN.md`): nền ngà `#F7F5F0` / slate tối `#101312`, card trắng/tối mờ viền mảnh hairline, bảng kẻ rõ, dòng số có dấu, tìm kiếm và trạng thái. Không tách theme navy/blue. Lịch sử và số liệu đi trước khối theo dõi. [Bằng chứng nghiệm thu](SPEC-FINANCE-DATA-STUDIO.md).


## Luồng thiết lập hợp nhất · bản hiện hành
Chốt Q1A, Q2A và nút Chỉnh sửa góc trên. `/tai-chinh`, `/tai-chinh/vi`, `/tai-chinh/du-lieu` cùng mở FinanceStudio. Hồ sơ đối soát và deep link dự báo giữ đường cũ.

1. Chưa có số dư, giao dịch hoặc kịch bản: hiện chưa thiết lập và Bắt đầu. Ví có sẵn được mở thẳng ở trạng thái đang dùng.
2. Thiết lập: Nạp bản nháp chỉ GET kịch bản; chỉnh giao dịch/balance/bills/documents trong bộ nhớ. Không ghi ledger hay opt-in. Hủy trả lại nguồn đã lưu.
3. Kích hoạt: POST Studio nhận thêm `replace?: boolean`, `monitoringEnabled?: boolean`. Revision và requestId tiếp tục bảo vệ xung đột/replay. Đổi kịch bản xác nhận thay thế trước POST. UI cấp identity mới cho giao dịch/tham chiếu để không lẫn hồ sơ cũ.
4. Backend cùng transaction khóa ledger, kiểm dữ liệu/bằng chứng, archive snapshot hồ sơ Studio cũ khi replace, cập nhật ledger và lựa chọn theo dõi. Giữ Stripe/manual ngoài Studio. Không tạo migration; dùng JSONB `finance_studio.monitoringEnabled`. Payload cũ tiếp tục hợp lệ.
5. Theo dõi tắt: không discovery hoặc phát nhắc Studio; công việc đang chờ kiểm lại trạng thái trước khi gửi. Khi bật lại, enqueue rà lịch sử và dòng tiền. Tin đã gửi vẫn đọc từ lịch sử; hồ sơ archived không được duyệt tiếp.
6. Màn đang dùng: số dư + thu/chi + theo dõi + phân tích, lịch sử có nút Sửa, hóa đơn trong disclosure. Chỉnh sửa góc trên mở thiết lập; sửa từng dòng tại màn đang dùng lưu ngay với thông báo rõ. Giao dịch làm bằng chứng vẫn chỉ đọc; khoản pending được ghi sổ qua API riêng.

Nghiệm thu: `test/finance-setup.live.mjs` (API/worker/phiên), `test/finance-setup.browser.js` (mobile/desktop và bản nháp), hồi quy `test/finance-studio.live.mjs`.


## Chốt lại màn sử dụng · bản hiện hành
Sau kích hoạt, ví chỉ hiển thị số dư, Thu/Chi, theo dõi và danh sách giao dịch (gồm giao dịch ngoài Studio), lọc Tất cả/Thu/Chi và tìm kiếm. Nhấp dòng mở chi tiết chỉ đọc. Không có nút Chỉnh sửa/Thêm, form chỉnh số dư/hóa đơn/chứng từ hoặc xác nhận chu kỳ thay dữ liệu ở màn này. Các thao tác soạn dữ liệu chỉ xuất hiện ở thiết lập trước kích hoạt. Lượt bàn giao local dùng cookie phiên mới để thử từ Chưa thiết lập, giữ nguyên dữ liệu của phiên cũ trong DB.


## Nguồn đối soát và reset · bản hiện hành
Ứng nhóm phải qua Finance Decision đọc giao dịch trước, chứng từ phần chia mẫu chỉ dùng sau khi confirmedByUser=true qua xác nhận trong setup. Bộ tổng hợp mặc định dùng lịch sử không roster. Chưa ghép tiền không khẳng định chưa trả. Có API reset theo revision/requestId; archive hồ sơ Studio và snapshot trước trả ví về chưa thiết lập, dừng watch, giữ giao dịch luồng khác. [Bằng chứng](SPEC-FINANCE-DATA-STUDIO.md).
