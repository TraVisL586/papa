# 02 · Chuẩn Thiết kế Workflow & Hợp đồng Nghiệp vụ

Tài liệu này quy định **các nguyên tắc kiến trúc, ranh giới dữ liệu, hợp đồng giao tiếp và các bất biến (invariants)** để xây dựng đúng luồng đã chốt trên **bất kỳ tech stack hoặc cấu trúc code nào**.

---

## 1. Phân vai rạch ròi giữa Chat Home và Trang Cá nhân

| Tiêu chí                       | Chat Home (Bề mặt chính)                                                                                                                                       | Trang Cá nhân (Bề mặt hỗ trợ)                                                                                                                                 |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mục đích**                   | Nhận yêu cầu (Input) và trả kết quả cuối cùng có thể hành động ngay (Output).                                                                                  | Lưu trữ dữ liệu nền, cấu hình dài hạn và xem lịch tổng quan 7 ngày.                                                                                           |
| **Người dùng làm gì tại đây?** | Hỏi lịch, hỏi giờ đi/thời tiết, trả lời câu hỏi ngược của bot, bấm `Đặt xe`/`Tự đi`, nhận nhắc chủ động và nghe/trả lời cuộc gọi nhắc.                         | Sửa tên/SĐT, cài **điểm xuất phát mặc định** (Nhà, Văn phòng), kết nối/ngắt lịch, bật/tắt cuộc gọi chủ động, xem lịch tuần và bấm đẩy 1 sự kiện về Chat Home. |
| **Nguyên tắc điều hướng**      | Mọi tác vụ thường ngày phải **khép kín ngay trong hội thoại** (không đẩy người dùng điền form ở trang khác trừ khi họ chủ động mở cài đặt hoặc xem hồ sơ sâu). | Mỗi sự kiện trong lịch tuần cần có lối dẫn trực tiếp vào luồng xử lý trên Chat Home với ngữ cảnh đã chọn sẵn.                                                 |

---

## 2. Cấu trúc Chuẩn cho Input → Processing → Output

### 2.1. Quy chuẩn Input

- **Định danh lượt gửi (Idempotency Key):** Mỗi tin nhắn người dùng gửi đi phải gắn một mã duy nhất từ phía giao diện. Nếu rớt mạng và gửi lại đúng mã + cùng nội dung + cùng ngữ cảnh, hệ thống phải trả lại đúng kết quả đã xử lý trước đó thay vì chạy lại AI hay tạo hành động trùng.
- **Ngữ cảnh hội thoại (Focus Context):** Theo dõi ngữ cảnh cuộc hẹn đang được trao đổi gần nhất (chỉ giữ trong cùng chủ đề). Khi người dùng chuyển sang chủ đề khác hoặc hỏi tổng quan nhiều lịch, tự động xóa focus cũ.
- **Hỗ trợ nhập liệu thực tế:** Cung cấp chip gợi ý nhanh (nhất là khi lịch trống hoặc chưa kết nối) và chỉ báo rõ nếu đang khóa ngữ cảnh vào một cuộc hẹn cụ thể (cho phép người dùng gỡ khóa bằng 1 chạm).

### 2.2. Quy chuẩn Output (Mô hình Kết quả Trực tiếp — Không giấu thông tin)

Một câu trả lời chuẩn từ trợ lý luôn gồm **2 phần tách biệt nhưng đồng bộ**:

1. **Lời đáp tự nhiên (Narrative Reply):** Trả lời trực diện câu hỏi bằng tiếng Việt tự nhiên (1–3 câu), nêu rõ trọng tâm hoặc câu hỏi làm rõ kế tiếp. **Không** để logic cứng ghi đè làm mất câu trả lời tự nhiên của AI khi dữ kiện đã đầy đủ.
2. **Thẻ dữ kiện & Hành động có cấu trúc (Structured Action Card):** Dữ liệu định lượng (giờ hẹn, địa điểm, giờ nên xuất phát, ETA, xác suất mưa, link họp, link bản đồ, trạng thái chuyến xe) **bắt buộc do backend cung cấp từ nguồn đã xác thực**, render trực tiếp dưới dạng **thẻ mở sẵn** (chỉ thu gọn thành danh sách khi trả về nhiều hơn 3 sự kiện cùng lúc).

#### Bốn loại Thẻ Chuẩn trên Chat Home

| Loại thẻ                                                       | Khi nào hiển thị                                        | Thành phần tối thiểu                                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Thẻ Kết quả Cuộc hẹn (`Appointment Card`)**                  | Đã xác định đúng cuộc hẹn và có dữ kiện trả lời         | Tiêu đề, nhãn nguồn (`Thật` / `Mô phỏng`), các dòng dữ kiện mở sẵn, và nút hành động phù hợp trạng thái (`Đặt xe`, `Tự đi`, `Vào phòng họp`, `Xem tuyến`).                                                  |
| **Thẻ Hỏi ngược 1 chạm (`Clarification Card`)**                | Trùng ≥ 2 cuộc hẹn hoặc thiếu điểm xuất phát / điểm đến | 1 câu hỏi ngắn của bot + các nút chọn nhanh (tên từng cuộc hẹn kèm giờ; hoặc `Dùng vị trí hiện tại`, `Điểm đã lưu`, `Nhập địa chỉ`).                                                                        |
| **Thẻ Duyệt & Theo dõi Đặt xe (`Booking Review & Trip Card`)** | Khi người dùng bấm `Đặt xe` hoặc đã xác nhận đặt xe     | Bước duyệt: Điểm đón, Điểm đến, Giờ đón dự kiến, Nhãn mô phỏng/thật, nút `Xác nhận đặt xe` & `Đổi điểm đón`. Sau khi duyệt: Tiến trình chuyến xe (`Đã xác nhận` → `Đang đến` → `Đã đến`) + nút `Xem tuyến`. |
| **Thẻ Nháp Hành động (`Draft Action Card`)**                   | Tạo/dời lịch, chuẩn bị họp (F1) hoặc soạn lời báo trễ   | Nội dung nháp đọc sẵn + nút `Xác nhận lưu` / `Sao chép lời nhắn` / `Cấp quyền ghi lịch` (nếu thiếu quyền).                                                                                                  |

---

## 3. Quy tắc Xử lý Địa điểm Thực tế (Thay cho nhập tọa độ thô)

Người dùng cuối không nhớ vĩ độ/kinh độ. Hệ thống phải hỗ trợ phân giải địa điểm theo thứ tự ưu tiên từ tiện nhất đến dự phòng:

1. **Điểm xuất phát mặc định (Adaptive Memory):** Đọc từ hồ sơ Cá nhân (`Nhà` / `Văn phòng`). Nếu có sẵn + lịch đã có điểm đến → **tự động tính tuyến luôn** trong lượt chat đầu tiên mà không cần hỏi lại.
2. **Lấy vị trí hiện tại (GPS 1 chạm):** Ngay trên thẻ hỏi ngược ở Chat Home hoặc trang Cá nhân.
3. **Địa chỉ chữ / Link bản đồ:** Chấp nhận link Google Maps hoặc tên địa chỉ quen thuộc để trích tọa độ ở tầng dịch vụ (có timeout rõ ràng và fallback nếu dịch vụ bản đồ ngoài không phản hồi).
4. **Tọa độ thô (Fallback cuối cùng):** Chỉ giữ trong mục `Cài đặt nâng cao` cho mục đích kiểm thử kỹ thuật.

---

## 4. Các Bất biến Hệ thống (System Invariants — Bắt buộc khi xây)

Dù xây bằng framework nào, mọi hành vi của luồng Chat Home & Cá nhân đều phải tuân thủ **7 bất biến sau**:

1. **Tách biệt Đọc/Suy luận với Ghi/Thực thi (Two-Step Safety):**
   - Agent hoặc lời nhắc không bao giờ tự động chốt đặt xe, trừ tiền hay sửa lịch thật.
   - Đặt xe (qua thẻ bấm hay qua giọng nói) luôn qua 2 nhịp: **Hiển thị thông số cụ thể để duyệt** → **Người dùng xác nhận rõ ràng** → **Lưu quyết định**.
2. **Kiểm tra Phiên bản & Snapshot (`Optimistic Locking + Stale Guard`):**
   - Mỗi hồ sơ cuộc hẹn có số `version` tăng dần mỗi khi giờ họp, địa điểm, tuyến hoặc lựa chọn thay đổi.
   - Mọi thao tác tính tuyến, gọi nhắc hay chốt đặt xe phải gửi kèm `version`. Nếu lịch vừa đổi hoặc quá giờ nên đi → từ chối thao tác cũ (`Conflict / 409`) và trả phương án mới nhất để duyệt lại.
3. **Chống trùng tuyệt đối (`Idempotency`):**
   - Bấm đúp nút `Xác nhận đặt xe`, phản hồi đồng thời qua cả Chat lẫn Voice, hoặc worker chạy lại cùng một sự kiện chỉ được tạo **duy nhất 1 chuyến xe** và **duy nhất 1 thông báo** cho cùng mục đích.
4. **Nhất quán giữa Chat Turn và Proactive Attention:**
   - Nếu cùng một cuộc hẹn vừa nằm trong kết quả chat vừa nằm trong danh sách nhắc chủ động, mọi cập nhật trạng thái (ví dụ vừa bấm `Đặt xe` ở thẻ này) phải phản ánh ngay sang thẻ còn lại, và chỉ được mở **tối đa 1 popup chuông/cuộc gọi** tại một thời điểm.
5. **Chống làm phiền & Tự dọn dẹp (`Anti-Fatigue & Revocation`):**
   - Im lặng với sự kiện đã hủy, sự kiện online (không gợi ý đi xe), sự kiện đã chốt phương án từ trước, hoặc khi lịch đang cho thấy người dùng bận ở một cuộc hẹn khác (với lời mời gọi).
   - Khi lịch bị hủy hoặc quyền đọc lịch bị thu hồi → hủy lịch hẹn nền, thu hồi các thông báo cũ phụ thuộc vào kế hoạch đã hết hiệu lực và xóa ngữ cảnh lịch cá nhân khỏi bộ nhớ phiên.
6. **Cô lập tuyệt đối theo Phiên (`Tenant / Session Isolation`):**
   - Lịch sử chat, hồ sơ, điểm xuất phát mặc định, hộp thư, cuộc gọi và trạng thái chuyến xe phải gắn chặt với định danh phiên phía máy chủ (không tin ID gửi từ client nếu chưa kiểm quyền sở hữu).
7. **Trung thực về Nguồn và Giới hạn (`Source Provenance`):**
   - Phân biệt rõ trên UI dữ liệu **Thật**, **Sandbox** hay **Mô phỏng**. Không bao giờ hiển thị số liệu ước lượng tự chế thay cho kết quả từ nguồn tuyến/thời tiết/đối tác; khi nguồn lỗi, báo rõ phần thiếu và cho lối đi thay thế.

---

## 5. Chuẩn Mở rộng để Đồng bộ với các Luồng khác

Nếu hệ thống có thêm các luồng như **Mua sắm**, **Tài chính** hoặc **Đăng ký sự kiện/Workshop**, áp dụng thống nhất các điểm nối sau để tránh đứt gãy:

- Dùng chung **1 khung phân phối hội thoại đầu vào** (nhận diện ý định đơn miền hoặc chuyển tiếp sang luồng tương ứng mà không làm mất lịch sử chung của phiên).
- Dùng chung **1 chuẩn Thẻ kết quả mở sẵn + Nút xác nhận gắn `version`** trên Chat Home để mọi luồng đều có trải nghiệm Input → Output tại chỗ đồng nhất.
- Dùng chung **1 cơ chế Hộp thư & Thông báo đẩy** với khóa chống trùng (`dedupeKey`) và đường dẫn mở lại đúng hồ sơ theo phiên.
