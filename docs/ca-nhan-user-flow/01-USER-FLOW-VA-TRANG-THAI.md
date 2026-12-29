# 01 · User Flow và Ma trận Trạng thái (Chat Home ↔ Cá nhân)

Tài liệu này mô tả toàn bộ hành trình từ góc nhìn người dùng cuối (những gì người dùng thấy, nhập, bấm và nhận lại), độc lập với ngôn ngữ lập trình hay kiến trúc nội bộ, giữ **Chuẩn bị chuyến đi & Đặt xe (US-A1)** làm trục chính.

---

## 1. Sơ đồ 1 · User Flow Tổng quát trên Chat Home & Trang Cá nhân hỗ trợ

```mermaid
flowchart TD
    ENTRY(["Mở Chat Home hoặc bấm thẻ từ trang Cá nhân"]) --> SOURCE{"Trạng thái lịch hiện tại"}
    SOURCE -->|"Chưa kết nối lịch"| NO_CAL["Hiện gợi ý + nút Kết nối lịch cá nhân hoặc Dùng lịch mẫu"]
    SOURCE -->|"Quyền đọc lịch hết hạn"| REAUTH["Báo hết quyền + nút Kết nối lại lịch"]
    SOURCE -->|"Đã sẵn sàng lịch thật hoặc lịch mẫu"| READY["Hiện gợi ý nhanh + ô nhập yêu cầu tự nhiên"]

    NO_CAL --> INPUT
    REAUTH --> INPUT
    READY --> INPUT["Người dùng gõ yêu cầu hoặc bấm chip gợi ý"]

    INPUT --> INTENT{"Người dùng muốn làm gì?"}

    INTENT -->|"Ngoài phạm vi hỗ trợ"| UNSUP["Báo rõ giới hạn + gợi ý cách tự làm hoặc soạn sẵn lời nhắn nháp"]
    INTENT -->|"Tạo hoặc dời lịch hẹn"| CAL_WRITE["Hỏi phần còn thiếu hoặc hiện bản nháp lịch để bấm Xác nhận lưu"]
    INTENT -->|"Hỏi lịch chung hoặc chuẩn bị họp"| INFO{"Loại sự kiện"}

    INFO -->|"Không có lịch sắp tới"| EMPTY["Báo lịch trống + gợi ý mở trang Cá nhân hoặc tạo lịch"]
    INFO -->|"Đã hủy hoặc sự kiện cả ngày"| PASSIVE["Báo trạng thái lịch và không gợi ý di chuyển"]
    INFO -->|"Họp online"| ONLINE["Hiện giờ họp + tóm tắt ghi chú + nút Vào phòng họp"]
    INFO -->|"Hẹn gặp trực tiếp - vào US chính"| MATCH

    INTENT -->|"Hỏi giờ đi, thời tiết hoặc đặt xe - US chính"| MATCH{"Xác định được đúng 1 cuộc hẹn?"}
    MATCH -->|"Trùng từ 2 cuộc hẹn trở lên"| PICK_EVENT["Bot hỏi ngược 1 câu + hiện chip từng cuộc hẹn để chọn 1 chạm"]
    PICK_EVENT -->|"Người dùng chọn 1 cuộc hẹn"| LOC_CHECK
    MATCH -->|"Rõ 1 cuộc hẹn"| LOC_CHECK{"Đủ điểm đi và điểm đến chưa?"}

    LOC_CHECK -->|"Thiếu điểm đi hoặc điểm đến"| ASK_LOC["Bot hỏi ngược trong chat: Lấy vị trí hiện tại, Chọn điểm đã lưu, hoặc Nhập địa chỉ"]
    ASK_LOC -->|"Người dùng cung cấp địa điểm"| CALC["Hệ thống tính tuyến, giờ nên đi và khả năng mưa"]
    LOC_CHECK -->|"Đã có điểm đi mặc định và điểm đến"| CALC

    CALC -->|"Lỗi nguồn tuyến hoặc thời tiết"| FALLBACK_ROUTE["Hiện giờ hẹn + link bản đồ tự tra + nút Thử tính lại"]
    CALC -->|"Tính thành công"| TRAVEL_CARD["Hiện kết quả mở sẵn: Giờ nên đi, ETA, Mưa + nút Đặt xe, Tự đi, Phương án khác"]

    READY -->|"Mở trang Cá nhân để cài đặt nền"| PROFILE["Trang Cá nhân: Sửa tên SĐT, lưu Điểm đi mặc định, xem Lịch 7 ngày, bật tắt Cuộc gọi"]
    PROFILE -->|"Bấm Xử lý trong Chat trên 1 lịch"| INPUT
```

---

## 2. Sơ đồ 2 · User Flow Chi tiết Luồng Đặt xe (US-A1) & Xử lý thay đổi

```mermaid
flowchart TD
    START_BOOK(["Người dùng bấm Đặt xe trên thẻ hoặc nhắn Đặt xe giúp mình"]) --> PRE_CHECK{"Còn trước giờ nên xuất phát?"}

    PRE_CHECK -->|"Đã qua giờ nên đi"| EXPIRED["Khóa đặt xe theo kế hoạch cũ + Hiện Xem tuyến, Soạn lời báo trễ, Ghi phương án khác"]
    PRE_CHECK -->|"Vẫn còn thời gian"| QUOTE["Hiện phương án đặt xe để duyệt: Điểm đón, Điểm đến, Giờ đón dự kiến, Nhãn rõ trạng thái thử hoặc thật"]

    QUOTE --> USER_ACT{"Phản hồi của người dùng"}

    USER_ACT -->|"Chưa đồng ý, hỏi thêm hoặc im lặng"| HOLD["Dừng ở bước tư vấn, tuyệt đối không tự đặt xe"]
    USER_ACT -->|"Đổi ý sang tự đi"| SELF["Lưu Tự đi hoặc tính lại giờ tự xuất phát, dừng luồng đặt xe"]
    USER_ACT -->|"Đổi điểm đón"| RECALC["Tính lại tuyến + giờ đón mới và bắt buộc hiện phương án mới để duyệt lại"]
    RECALC --> QUOTE

    USER_ACT -->|"Bấm Xác nhận đặt xe hoặc đồng ý qua thoại"| LOCK{"Kiểm tra trạng thái lịch mới nhất"}
    LOCK -->|"Lịch vừa đổi giờ, địa điểm hoặc bị hủy"| STALE["Báo Hồ sơ vừa thay đổi, nạp lại trạng thái mới để xem và duyệt lại"]
    LOCK -->|"Người dùng bấm đúp hoặc gửi trùng"| IDEMPOTENT["Chỉ giữ đúng 1 yêu cầu đặt xe và trả lại chuyến đó"]
    LOCK -->|"Lỗi hệ thống đặt xe"| BOOK_ERR["Báo rõ lỗi chưa đặt được + nút Thử lại hoặc chuyển sang Tự đi"]
    LOCK -->|"Hợp lệ"| TRIP["Hiện thẻ Chuyến xe của bạn: Đã xác nhận, Xe đang đến, Xe đã đến + Xem tuyến"]

    TRIP --> CANCEL_OPT{"Người dùng đổi ý trước giờ đi?"}
    CANCEL_OPT -->|"Bấm Hủy hoặc đổi phương án"| CANCELED["Cập nhật trạng thái phương án mới trong hồ sơ"]
```

---

## 3. Sơ đồ 3 · User Flow Chủ động (Nhắc giờ, Lịch đổi, Cuộc gọi nhắc & Quá giờ)

```mermaid
flowchart TD
    BG(["Sự kiện nền: Tới giờ nhắc đi hoặc Lịch thay đổi"]) --> GUARD{"Lịch còn hiệu lực và chưa chốt?"}
    GUARD -->|"Đã hủy, họp online hoặc đã chốt từ trước"| SILENT["Im lặng và thu hồi lời nhắc hoặc cuộc gọi cũ nếu lịch vừa hủy"]
    GUARD -->|"Lịch vừa đổi giờ hoặc đổi địa điểm"| INVALIDATE["Vô hiệu phương án cũ, tính lại tuyến mới và báo người dùng xem lại"]
    GUARD -->|"Còn hiệu lực và cần quyết định"| URGENCY{"Mức độ khẩn cấp"}

    URGENCY -->|"Còn dư thời gian"| NOTIFY["Lưu tin vào Hộp thư + gửi thông báo đẩy"]
    NOTIFY -->|"Bấm mở thông báo"| OPEN_CARD["Mở đúng cuộc hẹn trên Chat Home kèm nút Đặt xe hoặc Tự đi"]

    URGENCY -->|"Sắp trễ và đã bật Cuộc gọi"| CALL["Bật màn hình Cuộc gọi nhắc ngay trên Chat Home"]
    CALL -->|"Nghe máy"| SPEAK["Trao đổi thoại: nói mơ hồ thì bot hỏi lại 1 câu, muốn đặt xe thì bot đọc lại chờ xác nhận"]
    SPEAK -->|"Đồng ý rõ ràng"| SAVE_RIDE["Chốt chuyến xe và hiện thẻ Chuyến xe của bạn trên Chat Home"]
    CALL -->|"Từ chối, bỏ lỡ hoặc rớt mic"| TO_CHAT["Tự động đẩy thẻ Cần bạn chọn xuống Chat Home với các nút Tự đi, Đặt xe, Khác"]

    OPEN_CARD --> LATE_CHECK{"Lúc mở đã qua giờ nên đi chưa?"}
    TO_CHAT --> LATE_CHECK
    LATE_CHECK -->|"Chưa quá giờ"| ACT["Cho chọn Đặt xe, Tự đi hoặc Phương án khác"]
    LATE_CHECK -->|"Đã qua giờ nên đi"| LATE_FLOW["Khóa nút cũ + Hiện Xem tuyến, Soạn lời báo trễ, Ghi phương án khác"]
```

---

## 4. Ma trận chuyển trạng thái vòng đời một Cuộc hẹn

| Trạng thái người dùng thấy         | Điều kiện vào trạng thái                                            | Hành động hợp lệ tại Chat Home                                                          | Điều kiện chuyển sang trạng thái khác                                   |
| ---------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Chưa nối lịch**                  | Chưa cấp quyền lịch và người dùng hỏi việc liên quan đến lịch       | Bấm `Kết nối lịch` hoặc `Dùng lịch mẫu`                                                 | Cấp quyền thành công hoặc chọn chế độ thử                               |
| **Thiếu ngữ cảnh**                 | Câu hỏi trùng ≥ 2 cuộc hẹn hoặc thiếu điểm xuất phát / điểm đến     | Chọn cuộc hẹn trên chip, bấm `Lấy vị trí hiện tại`, chọn điểm đã lưu, hoặc nhập địa chỉ | Có đủ 1 cuộc hẹn + điểm đi + điểm đến                                   |
| **Đã có kế hoạch**                 | Đã tính được giờ nên đi, còn trước mốc xuất phát, chưa chốt         | `Tự đi`, `Đặt xe`, `Phương án khác`, `Đổi điểm đi`, `Xem tuyến`                         | Chọn hành động, quá giờ xuất phát, hoặc lịch đổi                        |
| **Chờ duyệt đặt xe**               | Người dùng bấm `Đặt xe` hoặc yêu cầu đặt xe qua chat/thoại          | `Xác nhận đặt xe`, `Đổi điểm đón`, `Chuyển sang Tự đi`, `Hủy`                           | Xác nhận hợp lệ → **Đã đặt xe**; quá giờ → **Quá giờ đi**               |
| **Đã đặt xe**                      | Đã xác nhận đặt xe thành công                                       | Theo dõi tiến trình chuyến xe, `Xem tuyến`, `Hủy / Đổi phương án`                       | Xe đến, qua giờ họp, hoặc hủy phương án                                 |
| **Đã chốt tự đi / khác**           | Đã chọn `Tự đi`, `Đã rõ` (online) hoặc `Phương án khác`             | Xem lại biên nhận, `Xem tuyến` / `Vào phòng họp`, đổi phương án nếu còn sớm             | Hết giờ họp hoặc lịch đổi                                               |
| **Đang nhắc chủ động / Đổ chuông** | Sắp tới giờ đi, đã bật gọi nhắc, chưa chốt và không bận lịch khác   | `Nghe máy`, `Từ chối`, nói chuyện / gác máy                                             | Nghe + chốt → **Đã đặt xe**; từ chối/bỏ lỡ → rơi về thẻ chọn trong chat |
| **Quá giờ đi**                     | Đã qua giờ nên xuất phát nhưng vẫn trước giờ bắt đầu họp, chưa chốt | Khóa nút đặt xe cũ; mở `Xem tuyến`, `Soạn lời báo trễ`, `Ghi phương án khác`            | Qua giờ họp → **Đã đóng**                                               |
| **Đã đóng / Đã hủy**               | Sự kiện bị hủy hoặc đã qua giờ bắt đầu họp                          | Chỉ xem lại thông tin; không nhắc, không đặt xe                                         | Kết thúc                                                                |

---

## 5. Bảng kiểm 100% Case biên (Không bỏ sót khi thiết kế bất kỳ hệ thống nào)

| Nhóm tình huống         | Trường hợp cụ thể                                                       | Hành vi chuẩn phải đảm bảo                                                                                                                                         |
| ----------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Nguồn lịch**          | Chưa kết nối lịch thật                                                  | Thông báo rõ nguồn dữ liệu (mẫu hay trống) kèm nút kết nối 1 chạm; không bịa rằng đã đọc được lịch cá nhân.                                                        |
| **Nguồn lịch**          | Quyền truy cập lịch bị thu hồi hoặc hết hạn                             | Dọn cache lịch cũ của phiên, thu hồi thông báo/nút bấm cũ, báo rõ và mời kết nối lại.                                                                              |
| **Nguồn lịch**          | Không có sự kiện nào trong 7 ngày tới                                   | Trả lời rõ lịch trống, gợi ý mở trang Cá nhân hoặc tạo lịch mới.                                                                                                   |
| **Loại sự kiện**        | Cuộc họp Online                                                         | Trả giờ họp, link tham gia, tóm tắt ghi chú (khi cần); tuyệt đối không tính đường hay mời đặt xe.                                                                  |
| **Loại sự kiện**        | Sự kiện cả ngày / Đã hủy                                                | Không nhắc giờ xuất phát hay đặt xe; nếu người dùng hỏi đích danh thì báo rõ trạng thái hủy/cả ngày.                                                               |
| **Ngữ cảnh hội thoại**  | Hỏi nối tiếp nhiều lượt không nhắc lại tên cuộc hẹn                     | Giữ tham chiếu tới cuộc hẹn vừa chốt ở lượt trước trong cùng mạch chủ đề; tự bỏ tham chiếu khi người dùng chuyển hẳn sang chủ đề khác.                             |
| **Từ chối có sắc thái** | _"Không đi xe, mình đi bộ"_ vs _"Mình không đi nữa"_                    | Phân biệt rạch ròi: từ chối phương tiện (vẫn dự, hỏi xem giờ xuất phát) vs từ chối tham dự (hỏi muốn báo vắng hay đổi cách đi, gợi ý soạn lời nhắn).               |
| **Địa điểm & Tuyến**    | Đủ điểm đi mặc định + điểm đến                                          | Tự tính tuyến, giờ xuất phát và dự báo mưa ngay trong lượt hỏi mà không bắt chuyển trang.                                                                          |
| **Địa điểm & Tuyến**    | Thiếu điểm đi hoặc điểm đến                                             | Hỏi ngược ngay trong chat kèm nút lấy GPS / chọn điểm lưu sẵn / dán link bản đồ hoặc địa chỉ; không ép nhập kinh độ/vĩ độ thô.                                     |
| **Địa điểm & Tuyến**    | Dịch vụ tuyến hoặc thời tiết lỗi tạm thời                               | Giữ giờ hẹn, đưa link bản đồ tự mở và nêu rõ phần dữ liệu thiếu; không bao giờ bịa ETA hoặc xác suất mưa.                                                          |
| **Đặt xe US-A1**        | Đổi điểm đón sau khi đã thấy báo giá/giờ đón                            | Vô hiệu hóa phương án cũ, tính lại toàn bộ và bắt buộc xác nhận lại trên phương án mới.                                                                            |
| **Đặt xe US-A1**        | Bấm đúp hoặc gửi trùng yêu cầu chốt                                     | Chống trùng tuyệt đối: chỉ tạo tối đa 1 chuyến xe cho cùng một quyết định; yêu cầu lặp trả lại đúng kết quả cũ.                                                    |
| **Đặt xe US-A1**        | Do dự, hỏi giá, nói _"tùy bạn"_ hoặc im lặng                            | Dừng ở bước tư vấn; tuyệt đối không tự động chốt đặt xe thay người dùng.                                                                                           |
| **Chủ động & Thoại**    | Đang bận một cuộc họp khác khi tới giờ nhắc                             | Không làm phiền bằng cuộc gọi khẩn đột ngột nếu lịch đang bận; ưu tiên nhắn nhẹ trong Hộp thư/Chat.                                                                |
| **Chủ động & Thoại**    | Lịch đổi giờ hoặc bị hủy trước giờ phát thông báo                       | Kiểm tra lại dữ kiện mới nhất ngay trước khi phát; nếu hủy thì im lặng và thu hồi tin cũ; nếu dời giờ thì tính lại rồi mới báo.                                    |
| **Chuẩn bị & Ghi lịch** | Chuẩn bị nội dung họp (F1) hoặc nhờ tạo/dời lịch                        | F1 gom link họp + ghi chú có nguồn; tạo/dời lịch hiện bản nháp chờ xác nhận (hoặc xin quyền ghi nếu thiếu), không tự ghi ngầm.                                     |
| **Phiên & Thiết bị**    | Mở 2 tab cùng lúc, rớt mạng/reload khi chờ, hoặc 2 người dùng khác nhau | Dữ liệu tách biệt hoàn toàn theo phiên; tải lại trang vẫn khôi phục lịch sử chat và trạng thái chuyến mới nhất; Hộp thư giữ tin kể cả khi không bật thông báo đẩy. |
