# Context sản phẩm PAPA

PAPA là **trợ lý cá nhân AI chủ động**, giúp người dùng chuẩn bị việc sắp tới và theo dõi việc còn dở. Khi xuất hiện tín hiệu từ nguồn được phép, trợ lý chuẩn bị dữ kiện và một bước tiếp theo để người dùng quyết định. Thông báo mở đúng việc, kể cả sau khi người dùng đã đóng tab.

Tổng quan trình bày ba nhóm **Mua sắm**, **Tài chính** và **Cá nhân**. Các thẻ cập nhật dẫn tới hồ sơ thuộc phiên để người dùng xem trước khi chọn hành động. Quy tắc hiển thị nằm trong [DESIGN.md](../../DESIGN.md) và kịch bản dùng thử nằm trong [phạm vi demo](../README.md#interactive-demo-mode-papa_demo_mode1).

## Phạm vi triển khai

| Luồng | Hành vi cần có | Nguồn và nhánh im lặng |
|---|---|---|
| **Cuộc hẹn** | Tìm đúng lịch, lấy điểm đi đã xác nhận, tính tuyến và giờ xuất phát. Nếu có dự báo, hiện khả năng mưa. Người dùng có thể duyệt phương án đặt xe mô phỏng và xem trạng thái mẫu. | Module Cá nhân giữ phần đọc Google Calendar, dùng lịch mẫu khi chưa cấp quyền. OSRM và Open-Meteo đã qua bài thử riêng với tọa độ có sẵn. Hẹn hủy hoặc online thì dừng lời nhắc đi. Cuộc gọi ngoài app phụ thuộc vào nhà cung cấp, quyền liên hệ và cách chống xử lý lặp. |
| **Báo hàng về và lên giỏ Abby** | Theo dõi đúng món, biến thể và chi nhánh. Khi hàng có lại, mở đúng hồ sơ. Chọn mua tiếp rồi mới lên giỏ theo món, khẩu phần và nguyên liệu đã có. Giữ đúng giỏ khi người dùng đổi ý. | Danh mục và giá Abby đã dùng local. Tồn thật chỉ bật sau khi xác nhận quyền, độ tin cậy và cách tái hiện. Im lặng nếu đã ngừng theo dõi, nguồn chưa xác minh hoặc khác chi nhánh. |
| **Kiểm chi tiêu và thanh toán thử** | Kiểm đúng giỏ, trần chi, phí và hóa đơn chưa trả trong 7 ngày. Hiện kết quả từng phép kiểm, ghi rõ dữ liệu thiếu. Giỏ đã đổi thì kiểm lại. Sau xác nhận mở Stripe Checkout thử và ghi khoản chi vào ví khi Stripe xác nhận thành công. | Giá Abby và ví thử theo phiên. Thanh toán thử của PAPA. Tạo đơn thật phía Abby cần kết nối riêng. |
| **Đối soát** | Theo dõi khoản trả trước cho nhóm, hoàn cọc thuê đồ và nộp hóa đơn hoàn ứng. Hiện căn cứ và cho xác nhận, xem bản nháp hoặc nhắc sau tùy hồ sơ. | Sổ giao dịch và chứng từ mô phỏng theo phiên. Số tiền trùng đơn lẻ chưa đủ để ghép. Khi hoàn đủ, đã nộp hoặc đã hoàn ứng thì dừng nhắc. |
| **Workshop** | Tra và đăng ký thử qua Pretix. Mở lại đúng hồ sơ đăng ký. Bật Stripe sau khi đăng ký đã chạy. Ghi lịch khi có căn cứ đăng ký, người dùng đồng ý và có quyền ghi. | Pretix Test Mode. Ticketbox có thể dùng làm nguồn đối chiếu khi cần. Nhắc cam kết sau hẹn để tùy chọn. |

## Dữ liệu dùng chung và bằng chứng

Hai tab cùng hồ sơ trình duyệt dùng chung phiên. Đổi thiết bị hoặc trình duyệt có thể có phiên riêng. Mỗi phiên có một ví thử chung cho mọi luồng, hộp thư riêng và hồ sơ riêng. Người dùng thử có thể chỉnh số dư, số tiền và hạn hóa đơn điện nước, cùng trạng thái đã trả. Phân biệt **Thật**, **Sandbox** và **Mô phỏng** trên giao diện theo nguồn.

- **Đã thử trên máy phát triển:** giỏ Abby, tra SKU và giá thật, theo dõi tồn mô phỏng, thông báo Edge sau khi đóng tab và bấm tin trong hộp thư mở đúng hồ sơ. [Log giỏ Abby](tham-chieu/SO-DO-D1.md).
- **Đã thử riêng:** đọc một sự kiện Google Calendar có xác thực, tra tuyến và mưa tại Nhà Văn hóa Thanh Niên bằng tọa độ có sẵn. [Log Calendar](CA-NHAN-CHAT-HOME.md) · [Log dịch vụ](CA-NHAN-CHAT-HOME.md).
- **Có trên `main`:** Tổng quan, ví thử theo phiên và kiểm chi trước thanh toán. Các phần tích hợp Stripe, Pretix, cuộc hẹn, đối soát, chuyển runtime AI và nghiệm thu trên URL bản triển khai được theo dõi trong [bảng phối hợp](SPEC-TRIEN-KHAI.md).
- **Yêu cầu nghiệp vụ trước buổi chốt:** tra chi tiết về cuộc hẹn, giỏ và cả ba ca đối soát trong [đặc tả phạm vi cũ](CONTEXT-SAN-PHAM.md). Khi có khác biệt, dùng phạm vi và điểm dừng trong tài liệu này.
