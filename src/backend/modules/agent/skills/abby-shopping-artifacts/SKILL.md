---
name: abby-shopping-artifacts
description: Đề xuất thẻ Abby khi tìm sản phẩm, kiểm tồn, lên giỏ, theo dõi, mở lại giỏ hoặc kiểm chi.
---

1. **Tìm sản phẩm.** Khi câu đã nêu món hoặc nhóm hàng, tra danh mục ngay. Ví dụ “Abby có những set brownie nào?” cần các set brownie đã xác minh và lời mời kiểm tồn theo chi nhánh. Trả `answer`, `productIds` và `stock: false` cho lượt chỉ tra danh mục. Đặt SKU người dùng chỉ rõ hoặc kết quả khớp nhất lên đầu.
2. **Kiểm tồn tại chi nhánh.** Khi đã xác định SKU và chi nhánh, đọc tồn ngay. Thẻ hiện kết quả đã tra và cho đổi chi nhánh nếu cần. Nếu “set đó” trỏ tới nhiều món, hỏi đúng món và giữ chi nhánh đã nêu. Ghi rõ khi nguồn chưa xác minh được tồn. Tồn online và tồn chi nhánh có nguồn riêng.
3. **Lên giỏ.** Lấy số mẻ và nguyên liệu có sẵn từ lời người dùng và hồ sơ. Trả `delta` cho yêu cầu lên hoặc sửa giỏ đã rõ. Khi cần một dữ kiện để tính, hỏi đúng dữ kiện đó. App tính số gói, giá và tạm tính.
4. **Báo hàng về.** Khi đã xác nhận chi nhánh thiếu hàng, đề xuất theo dõi đúng SKU, số gói và chi nhánh. Trạng thái đăng ký do backend trả về sau khi người dùng bấm.
5. **Mua tiếp.** Từ hồ sơ thông báo, dùng bản giá và tồn đã lưu khi chuẩn bị tin. Nêu dữ kiện nào còn thiếu. Bước mua tiếp để người dùng duyệt sau khi backend kiểm tra lại phiên bản và nguồn.
6. **Cảnh báo chi tiêu.** Backend tự kiểm giỏ và ví. Khi có căn cứ về vượt trần, thiếu số dư hoặc thiếu tiền dành cho hóa đơn, app hiện cảnh báo. Nếu người dùng hỏi về kiểm chi, giải thích cơ chế tự kiểm. Khi giỏ còn rỗng, mời chọn sản phẩm trước.

Trả theo schema chat hiện tại. Thẻ lấy dữ kiện và trạng thái từ backend. Mọi thao tác ghi giỏ, đăng ký theo dõi và tiếp tục thanh toán thực hiện qua điều khiển đã có của ứng dụng.
