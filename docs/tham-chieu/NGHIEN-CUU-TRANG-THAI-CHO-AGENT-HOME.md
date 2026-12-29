# Nghiên cứu trạng thái chờ trong Agent Home

## Phương án cho PAPA

Hiện một dải hồng mảnh di chuyển trong ô trả lời đang chờ. Thời lượng tìm công thức, truy vấn Abby và sinh câu trả lời phụ thuộc vào nguồn, nên giao diện chỉ báo tác vụ đang chạy. Hiển thị phần trăm khi hệ thống có số đo tương ứng. [Material Design · Progress indicators](https://m2.material.io/components/progress-indicators)

Dưới dải màu, giữ một dòng trạng thái làm nguồn phản hồi chính. Bắt đầu với “Đang chuẩn bị câu trả lời…”. Cập nhật dòng này khi nhận sự kiện tiến độ từ Shopping, chẳng hạn “Đang tìm công thức…”. Khi chữ bắt đầu đến, hiển thị nội dung trực tiếp. Dừng hiệu ứng khi nhận kết quả hoặc lỗi. Các nhãn này là cách PAPA áp dụng hướng dẫn về chỉ báo tiến độ vào luồng NDJSON đang có. [W3C · Status Messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html) · [Luồng stream ở Home](../../src/frontend/src/features/home/ChatHome.tsx)

## Tiếp cận và kiểm thử

- Đặt nội dung ngắn về trạng thái trong vùng `role="status"` đã có trước khi đổi nhãn. `aria-atomic="true"` giúp trình đọc màn hình thông báo cả cụm. Giữ nguyên vị trí focus và hiển thị từng đoạn trả lời bên ngoài vùng trạng thái để tránh đọc lặp khi chữ đến theo stream. [W3C · ARIA22](https://www.w3.org/WAI/WCAG22/Techniques/aria/ARIA22)
- Mặc định dùng dải tĩnh. Bật chuyển động qua `prefers-reduced-motion: no-preference` để người bật chế độ giảm chuyển động vẫn thấy nhãn và dấu hiệu đang xử lý. [W3C · C39](https://www.w3.org/WAI/WCAG22/Techniques/css/C39)
- Kiểm trên mobile và desktop khi API đang chờ, khi Shopping đổi bước, khi chữ đang đến, khi kết thúc và khi gửi lại. Kiểm chế độ giảm chuyển động và dùng bàn phím để xác nhận trạng thái mới không giành focus. [W3C · Kiểm thử ARIA22](https://www.w3.org/WAI/WCAG22/Techniques/aria/ARIA22#tests) · [W3C · Kiểm thử C39](https://www.w3.org/WAI/WCAG22/Techniques/css/C39#tests)
