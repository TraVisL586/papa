# Cá nhân và Chat Home · Bàn giao

## Thiết kế và thứ tự sửa

Một agent dùng mô hình để hiểu mục tiêu, tra dữ kiện bằng công cụ và chọn bước tiếp theo. Một luồng chủ động bắt đầu từ tín hiệu có quyền truy cập, chẳng hạn lịch vừa đổi. Worker kiểm tra điều kiện rồi quyết định lúc báo, kênh báo và hồ sơ sẽ mở. Hai cơ chế kết hợp khi worker phát hiện khả năng trễ và mô hình đề xuất cách xử lý dựa trên thời gian còn lại. [Building effective agents](https://www.anthropic.com/research/building-effective-agents) · [A practical guide to building agents](https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/)

1. Sửa nền tảng hội thoại trước. Chat Home cũ khóa composer và giữ một lượt hỏi cuộc hẹn trong React. Luồng mới hiển thị tin ngay, xử lý FIFO, cấp ID cho từng lượt và gửi lại cùng ID khi mất phản hồi. PostgreSQL trả tối đa 64 lượt trong 7 ngày theo cookie phiên. Model nhận ngữ cảnh gần nhất theo chủ đề. [Effective context engineering](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
2. Sửa cách trả lời và chọn dữ kiện. Câu chào và câu tổng quát vào Gemini. Câu hỏi lịch lấy sự kiện từ nguồn của phiên rồi Gemini chọn sự kiện và trường phù hợp. Backend dùng giờ, địa điểm và link từ chính sự kiện. Câu hỏi giờ hiện giờ ngay trên từng lựa chọn. Ghi chú chỉ hiện khi người dùng hỏi. Khi cần cấp quyền, nút kết nối mở luồng OAuth.
3. Tách trang Cá nhân và màn gọi. `/ca-nhan` có hồ sơ do người dùng nhập, lịch 7 ngày theo giờ Việt Nam và cài đặt dịch vụ. Hồ sơ cuộc hẹn có đường dẫn riêng. Popup gọi hiển thị người gọi, trạng thái, thời lượng, bản chép lời trực tiếp, tắt mic và gác máy.
4. Nối tín hiệu chủ động vào Chat Home. Worker lưu tin thay đổi lịch vào Hộp thư và gửi Web Push khi có đăng ký. Cập nhật lịch đã biết cần nằm trong 2 giờ tới, lịch mới cần nằm trong 30 phút tới. Lượt đồng bộ đầu tiên của Calendar dùng để lập mốc. Lịch hủy, sự kiện đã qua và trường hợp tắt nhắc được bỏ qua. Lời mời gọi khẩn chỉ phát khi đã bật cuộc gọi, sắp tới giờ đi và Calendar không cho thấy người dùng đang bận ở một cuộc hẹn khác. Gemini Live bắt đầu khi người dùng nghe máy và cho phép dùng mic. [Web Push và thao tác thông báo](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/showNotification) · [Quyền microphone](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

## Phần dùng chung cần review

| Phần | Thay đổi | Đầu mối theo bảng phân công |
|---|---|---|
| Chat Home | `GET/POST /api/chat` giữ lịch sử theo phiên, phân luồng và trả câu trả lời kèm hành động. Route Abby nhận lại đúng message và ID qua API hiện có. | Core Chat Home. |
| Generative UI | `AgentActions` dựng nút OAuth, liên kết nghiệp vụ và lựa chọn có dữ kiện theo câu hỏi. Backend chọn mã hành động và đường dẫn cho phép. | Các luồng sử dụng. |
| Hộp thư và Web Push | Dùng lại `publishNotice` và đường mở hồ sơ. Push lời mời khẩn có nút mở cuộc gọi trên thiết bị hỗ trợ. | Notifications & Web Push. |
| PostgreSQL | Migration `010_agent_conversations.sql` thêm lịch sử Chat Home và hồ sơ Cá nhân. | Database Infrastructure. |

Yêu cầu Abby từ Chat Home giữ nguyên ID khi chuyển vào luồng Mua sắm. Phản hồi trong lịch sử Abby giữ cùng ID để trả đúng lượt khi phải gửi lại. Hai luồng Gemini thử lại một lần khi lỗi nhà cung cấp cho phép thử lại.

## Những điểm nhóm còn cần chốt

- **Truy hồi theo nghiệp vụ.** Lịch và Abby có nguồn đọc theo phiên. Với ví, đối soát và workshop, cần thêm quyền đọc từng hồ sơ, dữ kiện có nguồn và hành động đúng ngữ cảnh khi những luồng đó nối vào chat. Tìm kiếm ngữ nghĩa chỉ có ích khi nhóm có tập tài liệu đủ lớn hoặc không truy vấn được theo trường.
- **Thanh toán.** Nút trong chat dẫn người dùng tới luồng nghiệp vụ. Chọn phương thức và cấp quyền giao AI thanh toán cần thiết kế cùng chủ luồng, gồm hồ sơ, phiên bản, hạn mức, xác nhận và kết quả. Quyền đọc ngữ cảnh không cấp quyền giao dịch.
- **Kênh chủ động.** Lời mời Gemini Live dùng thông báo trình duyệt và màn gọi trong app. Số điện thoại trong hồ sơ phục vụ hiển thị. Cuộc gọi qua mạng điện thoại cần kênh riêng và quyền liên hệ.
- **Nghiệm thu chất lượng.** Dùng bộ câu hỏi nhiều lượt để kiểm tra ý định, trường dữ kiện, đổi chủ đề và lặp request. Với chủ động, đo thời điểm phát, tin trùng và các ca cần im lặng. Đăng ký Push và cấp quyền OAuth trên hồ sơ trình duyệt dùng để nghiệm thu.

## Kiểm tra local

Mở [Chat Home để thử gọi và duyệt xe](http://localhost:3096/?thu=cuoc-goi) rồi chọn **Bật cuộc gọi và tạo hẹn thử**. Ca này còn khoảng 90 giây tới giờ nên xuất phát. Worker lập lịch kiểm tra theo giờ đến hạn, còn Chat Home kiểm tra tin mới mỗi 2 giây khi đang hiển thị. Popup đổ chuông tối đa 30 giây, giới hạn bởi mốc xuất phát. Nếu trình duyệt yêu cầu thao tác để phát tiếng, dùng **Bật tiếng chuông**.

Từ chối hoặc bỏ lỡ sẽ để lại câu hỏi và các lựa chọn trong chat. Đến giờ nên đi, máy chủ khóa lựa chọn đi theo kế hoạch cũ và phát tin mới để xem tuyến, soạn lời báo trễ hoặc ghi phương án khác. Migration `011_appointment_call_followup.sql` lưu phản hồi cuộc gọi và mốc cập nhật qua các lần tải lại.

Ca local ở 390 px hiện chuông sau khoảng 2,1 giây kể từ lúc tạo hẹn thử. Đã kiểm từ chối rồi tải lại, nhấc máy với Gemini Live, duyệt xe mô phỏng ngay trong chat và mở từ Hộp thư. Sau mốc xuất phát, nút xe bị khóa và API trả 409 cho yêu cầu cũ. Bộ kiểm A1 xác nhận cuộc gọi bỏ lỡ sinh một tin hỏi qua chat.

Trong cuộc gọi, Gemini hỏi lại khi ý định đi hẹn hoặc phương tiện còn mơ hồ. Im lặng, câu hỏi và yêu cầu gợi ý giữ cuộc trò chuyện ở bước tư vấn. Luồng đặt xe cần một lượt yêu cầu và một lượt đồng ý sau câu hỏi xác nhận. Sau khi chốt, thẻ **Chuyến xe của bạn** hiển thị điểm đón, điểm đến và tiến trình của chuyến thử. Luồng dùng lại quyết định theo phiên và phiên bản của hồ sơ. Không cần migration mới.

Đã kiểm Gemini Live với lời nói tiếng Việt thử gồm từ chối đi, xác nhận vắng, đổi ý và yêu cầu đặt xe, rồi đồng ý. Chuyến được ghi nhận sau xác nhận và mở lại được khi tải trang. Kiểm giao diện 390 px qua ba trạng thái của chuyến.

- `pnpm build` và bộ kiểm migration chạy thành công. PostgreSQL local đã áp dụng migration `010`. Bộ kiểm A1 đi qua đổi lịch, chống gửi trùng, tách phiên, phát tin, duyệt phương án và xóa ngữ cảnh khi Google thu hồi quyền.
- Gemini 3.5 Flash-Lite trả lời bằng ngữ cảnh đã lưu sau khi tải lại trang giữa ba tin đang chờ. Hai câu hỏi riêng về giờ và địa điểm chỉ hiện trường được hỏi. Luồng Abby nhận đúng SKU B12191 từ nguồn, lưu một lượt và trả lại cùng kết quả khi gửi lại ID.
- Playwright kiểm tra vùng cuộn ở 390 px và 1440 px, trang Cá nhân riêng, lịch 7 ngày và lưu hồ sơ. Nút trong chat tạo yêu cầu OAuth Google thật với callback local. Bộ kiểm A1 dùng nguồn Calendar mô phỏng để đi hết callback, đọc sự kiện và thu hồi quyền.
- Một cuộc hẹn thử kích hoạt Hộp thư và popup đến trên Chat Home. Nút nghe máy kết nối Gemini Live thật với mic giả lập, hiển thị lời chào trong transcript, thời lượng, tắt mic và gác máy.
- Bộ kiểm xác nhận worker gửi đúng payload tới Web Push và service worker dựng nút mở đúng hồ sơ. Hai hồ sơ Chrome tự động chưa đăng ký thành công với dịch vụ Push, nên chuyển phát ngoài tab tùy trình duyệt vẫn cần kiểm trên thiết bị chạy app.

## Bàn giao luồng Home và Cá nhân ngày bản hiện hành

Từ **Cá nhân**, mở cuộc hẹn kế tiếp để xử lý ngay trong Home. Với nhiều cuộc hẹn phù hợp, chọn một kết quả trước khi tính đường hoặc duyệt chuyến. Liên kết giữ mã hồ sơ khi tải lại. Có thể bỏ cuộc hẹn đang chọn để bắt đầu chủ đề mới.

- **Hỏi tự do và sửa lịch.** Khi bật AI, agent Cá nhân chọn sự kiện, có thể gọi công cụ đọc kế hoạch di chuyển và điền bản nháp tạo hoặc sửa lịch từ lời người dùng. Người dùng xem lại trường dữ liệu và xác nhận trước khi ghi vào Google Calendar. Quyền đọc và quyền sửa được yêu cầu theo thao tác.
- **Chủ động.** Home ưu tiên hồ sơ có hạn quyết định sớm. Worker quản lý mốc nhắc và cuộc gọi. Người dùng có thể trả lời bằng thẻ khi từ chối hoặc lỡ cuộc gọi. Khi quá giờ nên đi, Home cho xem tuyến và soạn lời báo trễ để người dùng tự gửi.
- **Duyệt và đổi phương án.** Xem lại điểm đón, điểm đến, thời gian chờ và nhãn mô phỏng trước khi xác nhận xe. Thay đổi hồ sơ khiến bản duyệt cũ hết hiệu lực. Có thể đổi lựa chọn đã ghi nhận trong thời hạn của hồ sơ.
- **Điểm đi thường dùng.** Người dùng có thể lưu hoặc bỏ điểm mặc định. Khi chưa có mặc định, hệ thống xét tối đa mười cuộc hẹn Google gần đây trong 30 ngày. Cùng một điểm đi phải xuất hiện trong ít nhất hai quyết định tự đi hoặc đi xe của chính người dùng mới được đề xuất. Chỉ nút chấp nhận mới lưu điểm mặc định.
- **Định vị.** Tọa độ, liên kết có ghim và GPS trong trình duyệt dùng được ngay. Tìm địa chỉ theo tên cần đặt biến máy chủ `PAPA_GEOCODER_URL` tới endpoint `/search` tương thích Nominatim. Yêu cầu tìm kiếm phát sinh khi bấm tra. Người dùng chọn một kết quả trước khi tính tuyến. [Đặc tả Nominatim Search](https://nominatim.org/release-docs/latest/api/Search/)
