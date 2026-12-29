# Đặc tả triển khai PAPA

Kiến trúc hiện hành gồm React và Fastify cùng một container trên nền tảng quản lý, PostgreSQL riêng, `pg`, migration SQL có phiên bản và pg-boss. runtime AI chuyển lượt AI của Abby sang Vercel AI SDK chạy trong Fastify và giữ MCP Abby hiện có. Phân công và các contract dưới đây ghi bổ sung sau khi module xác nhận ngày 25/11. [JSON buổi họp](decisions/2026-11-24.json) · [Cấu hình model và điểm kích hoạt](../README.md#chạy-chat-abby-qua-vercel-ai-sdk).

## Vị trí code và người phụ trách

| Vị trí trong repo | Trách nhiệm | Đầu mối |
|---|---|---|
| `src/frontend/src/app/`, `features/` | Khung điều hướng chung, màn hình và thẻ riêng từng nghiệp vụ | Frontend shell & từng miền nghiệp vụ |
| `src/backend/platform/`, `modules/notifications/` | Phiên, kiểm quyền và phiên bản dùng chung, hàng đợi, hộp thư, Web Push | Personal |
| `src/backend/modules/appointments/` | Lịch hẹn, Google Calendar, tuyến, thời tiết và xe mô phỏng | Personal |
| `src/backend/modules/shopping/`, `repayments/`, `wallet/` | Abby, kiểm chi tiêu, đối soát và ví dùng chung theo phiên | Shopping / Finance |
| `src/backend/modules/agent/` | Vercel AI SDK, đăng ký MCP, lựa chọn dữ kiện theo phiên/hồ sơ | Shopping / Finance |
| `src/backend/modules/workshop/`, `payments/` | Pretix, Stripe Checkout thử và xác minh kết quả | Workshop / Payments |
| `migrations/`, `Dockerfile` | Chạy migration SQL, build/deploy và bàn giao URL | Workshop / Payments |
| `main` | Nhánh tích hợp | Tích hợp chính |

Vị trí mới chỉ tạo khi có code cần đặt. Mỗi module chịu trách nhiệm cho hành động nghiệp vụ và migration do mình thay đổi.

## Contract dùng chung

- **Phiên và hồ sơ.** Fastify lấy người dùng từ cookie phiên. Mỗi module kiểm quyền sở hữu khi đọc, thay đổi hoặc mở hồ sơ từ tin. ID từ trình duyệt chỉ là tham chiếu tới hồ sơ. Các luồng giữ trạng thái riêng và dùng chung quy ước điều hướng, nhãn nguồn.
- **Hộp thư và việc nền.** Worker kiểm tra lại quyền, dữ liệu và trạng thái tại mốc phát tin. Mọi luồng gửi qua contract phát tin bên dưới.
- **Duyệt và thực thi.** Mỗi luồng giữ API riêng, dùng chung phần kiểm quyền, phiên bản và phản hồi lặp. Lưu quyết định rồi mới thực hiện. Nếu dữ liệu đã thay đổi, trả phương án mới để duyệt lại. Bấm lặp chỉ tạo một yêu cầu cho cùng quyết định.
- **Báo hàng về và giỏ.** Chuyển mã hồ sơ để backend lấy SKU, biến thể, chi nhánh từ nguồn tin thuộc phiên. Chọn mua tiếp rồi mới tạo giỏ. Kiểm chi tiêu nhận giỏ của phiên, gắn kết quả với phiên bản đã xem. Mỗi phép kiểm có kết quả riêng. Thiếu phí thì công bố tổng tạm tính.
- **Ví và đối soát.** Module Agent/Finance cung cấp số dư, mốc ghi nhận, hóa đơn và sổ giao dịch theo phiên. Ví dùng VND. Mốc 7 ngày tính theo giờ Việt Nam. Phân biệt dữ liệu chưa biết với số 0. Hóa đơn phải trả phục vụ kiểm chi tiêu. Chứng từ hoàn ứng thuộc hồ sơ đối soát. Khoản đang chờ hoàn chưa tính vào số dư.
- **Calendar và workshop.** module cấp phần đọc chi tiết sự kiện có địa điểm, thời gian, trạng thái và nhãn nguồn. Module Workshop có thể dùng phần đọc lịch rảnh và xin quyền ghi cho workshop đã xác nhận. Khi ghi, gắn mã đăng ký để ngăn trùng. Dùng lịch mẫu theo phiên khi chưa cấp quyền.
- **AI, MCP và ngữ cảnh.** Worker phát hiện sự kiện và quyết định khi nào cần mở lượt AI. Backend cấp đúng hồ sơ và tool đọc theo contract bên dưới. AI diễn giải, tra cứu và đề xuất.

### Tài khoản và phiên theo thiết bị

- UUID `app_accounts.id` là chủ dữ liệu. Trong các module hiện có, `recipient`, `ownerId` và tham số `sessionId` của `publishNotice` nhận UUID này khi bật auth. ID phiên thiết bị chỉ dùng để thu hồi đăng nhập và gắn Web Push.
- `POST /api/auth/link` nhận `{ email, returnTo? }`. `POST /api/auth/verify` nhận `{ token }` và trả `{ account, returnTo }` kèm cookie phiên. Mỗi thiết bị yêu cầu một link riêng. Email được chuẩn hóa, link hết hạn sau 15 phút và tiêu thụ trong cùng giao dịch tạo phiên.
- `GET /api/auth/session` trả `{ required, available, account }`. `POST /api/auth/logout` thu hồi phiên thiết bị và đăng ký Push của phiên đó. Link mở một đường dẫn cùng origin. Webhook Stripe xác thực bằng chữ ký riêng.
- Bản deploy yêu cầu auth. Fixture local có thể dùng phiên khách. Dữ liệu khách cũ giữ UUID khách và không nhập tự động vào tài khoản.

### Job nghiệp vụ và Ops

- `GET /api/ops/jobs` lấy owner từ phiên backend. Mỗi mục có `id`, `kind`, `resourceId`, `state`, `delivery`, `reason`, `scheduledAt`, `updatedAt`, `noticePath` và `watchActive`. `state` là `queued`, `running`, `completed`, `cancelled` hoặc `failed`. `delivery` là `none`, `silent` hoặc `notified`, phản ánh kết quả trong Hộp thư.
- Worker nghiệp vụ ghi kết quả và tham chiếu tin trong giao dịch của bước xử lý. pg-boss là nguồn trạng thái cho các lượt đang chờ hoặc thử lại. Khi job hết lượt thử, hàng đợi lỗi ghi trạng thái cuối vào sổ Ops để người dùng vẫn thấy lỗi sau khi dữ liệu job được dọn. Một lần kiểm tồn hoàn tất vẫn có thể có `watchActive: true` khi theo dõi còn tiếp tục.
- Nút dừng theo dõi gọi API Shopping. Nút xem tin mở `/hop-thu?tin=<noticeId>` và Hộp thư chỉ đọc tin của tài khoản đang mở. Web Push vẫn chạy riêng từ Hộp thư.

### Từng luồng → hộp thư

Module Notifications cung cấp hàm nội bộ `publishNotice` cho các module gọi. `caseKind` phân biệt hồ sơ cuộc hẹn, mua sắm, đối soát hoặc workshop.

| Phần | Quy ước |
|---|---|
| Đầu vào | `sessionId`, `caseKind`, `caseId`, `title`, `body`, `path`, `dedupeKey`. Module lấy `sessionId` từ hồ sơ phía máy chủ. `path` là đường dẫn nội bộ mở hồ sơ đó. `dedupeKey` giữ nguyên khi thử lại cùng lần chuyển trạng thái. |
| Trả về | `{ noticeId, created }`. Nếu cùng phiên và mã chống trùng đã có tin, trả mã tin cũ với `created: false`. |
| Thiếu dữ liệu hoặc mất quyền | Module dừng trước khi phát nếu dữ kiện chưa đủ để nhắn hoặc quyền nguồn đã bị thu hồi. Hộp thư từ chối hồ sơ không thuộc phiên hay đường dẫn không hợp lệ. Lỗi lưu tạm thời để hàng đợi thử lại. |

Lưu tin trước khi gửi Web Push. Cả hai kênh dùng cùng đường mở hồ sơ. Thiết bị chưa cấp quyền hoặc push lỗi thì người dùng vẫn xem được tin trong app. Mỗi lần xử lý gửi tới mọi thiết bị hợp lệ của tài khoản. Job thử lại chỉ gửi cho thiết bị chưa có kết quả cuối. Endpoint hết hạn bị bỏ, các thiết bị khác tiếp tục nhận tin.

API nội bộ là `registerCaseType(kind, { path, owns })` và `publishNotice(client, input)`. Đăng ký đúng đường dẫn hồ sơ và hàm kiểm quyền từ module nghiệp vụ trong lúc khởi động app. Worker gọi `publishNotice` bằng PostgreSQL client của giao dịch đang lưu thay đổi. Ví dụ một cập nhật workshop dùng `caseKind: 'workshop'`, `caseId` của đăng ký và `dedupeKey: 'workshop/<id>/registered'`. Không tạo khóa mới khi retry. Migration `005_appointment_cases.sql` tạo các cột dùng chung cho thông báo và chỉ mục chống trùng. Đường phát tin Abby đang có vẫn đọc được các dòng cũ.

Worker `workshop-proactive-scan` bắt đầu mỗi 5 phút. Mỗi job xử lý tối đa 100 chủ hồ sơ theo thứ tự UUID, gộp các chủ xuất hiện ở nhiều nguồn và ưu tiên job trang kế tiếp. Con trỏ và ID job nằm trong pg-boss để có thể chạy tiếp sau restart. Mỗi trang dùng chung một lần đọc catalog Pretix. Một lượt đánh giá lỗi không chặn các chủ còn lại. Lần quét sau sẽ xét lại chủ đó. Dấu đã báo hoặc bản ghi cảnh báo được lưu cùng giao dịch với tin Hộp thư và job Web Push. Giá chưa xác minh được bỏ qua ở đánh giá đủ ví.

### Hồ sơ → AI

Module Agent/Finance cung cấp hàm nội bộ `loadAgentContext`. PostgreSQL giữ dữ kiện nghiệp vụ và các lượt chat cần thiết theo phiên và hồ sơ. Module sở hữu hồ sơ là nơi lưu dữ kiện đã xác nhận.

| Phần | Quy ước |
|---|---|
| Đầu vào | `sessionId`, `caseKind`, `caseId`. Backend lấy phiên từ cookie khi có người dùng, hoặc từ hồ sơ đã kiểm quyền khi chạy nền. |
| Trả về | `{ caseVersion, facts, recentMessages, missingFacts }`. Mỗi dữ kiện có nguồn khi tra được. Backend cấp danh sách tool đọc riêng cho từng luồng. |
| Thiếu dữ liệu hoặc mất quyền | Hồ sơ sai phiên hoặc nguồn đã mất quyền thì dừng trước khi đưa dữ liệu vào AI. Khi người dùng đang chat, hỏi bổ sung nếu thiếu dữ kiện có thể đổi phương án. Khi chạy nền, dùng hành vi của luồng để quyết định hỏi hay im lặng. |

Ví dụ câu “làm hai mẻ” lấy giỏ đang mở và dữ kiện “nhà có trứng” của phiên đó. Phiên khác không đọc được dữ kiện này.

## Thanh toán thử và ví chung

Cập nhật thiết kế: **giỏ Abby dùng Stripe Checkout ở chế độ thử**. Quyết định này thay lựa chọn chuyển tiếp sang Abby trong bản JSON. Giỏ dùng dữ liệu Abby. Biên nhận là giao dịch thử của PAPA. Tạo đơn ở Abby cần tích hợp riêng.

Sau khi người dùng xác nhận giỏ và số tiền, Module Payments tạo checkout gắn với giao dịch nội bộ của đúng phiên. Backend xác minh chữ ký thông báo từ Stripe và đối chiếu giao dịch, số tiền, tiền tệ, trạng thái đã trả. Khi đủ căn cứ, phần ví của miền Tài chính ghi giao dịch và cập nhật số dư một lần cho cùng mã thanh toán. Nếu giao dịch chưa thành công, ví giữ nguyên. Nếu ví có 500.000 đồng và checkout thử 120.000 đồng thành công, ví còn 380.000 đồng và luồng khác trong cùng phiên đọc được số mới. [Stripe Testing](https://docs.stripe.com/testing) · [Xử lý kết quả Checkout](https://docs.stripe.com/checkout/fulfillment?ui=full-page).

### Stripe → ví thử

Module Payments gọi hàm nội bộ `recordTestPayment` do Module Agent/Finance cung cấp, sau khi xác minh Stripe và lấy thông tin từ giao dịch nội bộ đã lưu.

| Phần | Quy ước |
|---|---|
| Đầu vào | `sessionId`, `caseKind`, `caseId`, `paymentId` nội bộ, `stripeCheckoutSessionId`, `amountVnd` nguyên dương và `paidAt` theo ISO 8601. Phiên và số tiền lấy từ giao dịch nội bộ đã đối chiếu với Stripe. |
| Trả về | `{ transactionId, applied }`. Ghi khoản chi và cập nhật số dư trong cùng một giao dịch PostgreSQL. Khi nhận lại cùng mã thanh toán đã áp dụng, trả mã giao dịch cũ với `applied: false`. |
| Sai dữ liệu hoặc lỗi tạm thời | Nếu không khớp phiên, hồ sơ, số tiền, tiền tệ hoặc trạng thái đã trả, ghi nhận để kiểm tra và giữ nguyên ví. Lỗi ghi tạm thời cho phép thử lại với cùng mã thanh toán. Hủy hoặc thất bại thì không gọi hàm ghi khoản chi. |

Workshop làm đăng ký Pretix trước khi bật Stripe. Đặt xe là mô phỏng. Bản JSON có ý định dùng Stripe cho cả ba, còn mốc bật Stripe và nguồn xác nhận giao dịch của workshop/xe cần chốt khi nối mỗi luồng. Gửi hóa đơn thanh toán thử và phát hành kết quả nghiệp vụ theo đúng nhãn nguồn.

## Git flow và kiểm tra trước khi gộp

`main` là nhánh tích hợp. Nhóm điều phối việc gộp PR đến khi nộp.

| Mục | Quy ước | Ví dụ |
|---|---|---|
| Nhánh làm việc cá nhân | Mỗi người tạo một nhánh `work/<ten>` từ `origin/main` và dùng lại cho các ticket. Dùng tên viết thường, không dấu. | `feat/<scope>` |
| Tiêu đề PR | `[MÃ TICKET] Mô tả kết quả`. Có thể ghép các ticket cùng mục tiêu trong một PR và ghi đủ mã. Dùng `[DOCS]` cho tài liệu ngoài bảng việc. | `feat(shell): add shared case navigation frame` |
| Mô tả PR | Ghi phần thay đổi, contract và bên bị ảnh hưởng, môi trường và dữ liệu thử, kết quả đã quan sát, phần còn chờ. | `Local · hai phiên · mở đúng hồ sơ · chờ thử Web Push` |

1. Tra mã và phụ thuộc trong [bảng phân công](SPEC-TRIEN-KHAI.md). Trước khi làm, lấy `origin/main` mới nhất và đồng bộ nhánh cá nhân. Nếu cần code của PR khác, ghi rõ PR phụ thuộc và đồng bộ sau khi PR đó gộp.
2. Đẩy code lên nhánh cá nhân và mở PR vào `main`. Trong lúc PR đang review, chỉ đẩy các commit thuộc phạm vi PR đó vì chúng sẽ xuất hiện trong PR. Mời chủ phần và bên dùng contract review khi thay giao diện dùng chung hoặc contract. Tài liệu điều phối có thể cập nhật trực tiếp trên `main` khi đội đã duyệt nội dung.
3. Kiểm tra bằng màn hình hoặc API với dữ liệu thử. Với phần liên quan, kiểm hai phiên độc lập, tin gửi lại, giỏ cũ và Stripe trả kết quả lặp. Trước khi đổi adapter AI, thử câu “làm hai mẻ” vẫn giữ nguyên liệu đã có và tra đúng giá/tồn Abby.
4. Sau khi gộp PR, giữ nhánh cá nhân và đồng bộ lại từ `origin/main` trước lượt làm việc tiếp theo. Cập nhật trạng thái dựa trên bằng chứng nghiệm thu và xác nhận của người phụ trách.

Ghi cấu hình nhà cung cấp container, OAuth, lệnh migration và tên biến môi trường khi thiết lập bản online. Lưu khóa ở môi trường chạy và đưa cấu hình mẫu vào repo.


### Tối ưu đọc Hộp thư · bản hiện hành
Resolver miền vẫn cung cấp `present(recipient,id)` cho push; có thể thêm `presentMany(recipient,ids)` cho GET Hộp thư trả map theo ID. Batch phải giữ kiểm phiên, cùng cách tính presentation và dữ liệu mới; không sửa tin đã gửi hoặc cache khẳng định hồ sơ cũ. Nếu không có batch, Hộp thư giữ resolver cũ với concurrency giới hạn. [Bằng chứng và giới hạn](kiem-thu/ROOT-CAUSE-HOP-THU-CHAM-30-11.md).


### Home điều phối theo ý nghĩa · bản hiện hành
Home không dùng regex để chọn miền/chặn câu trước model. Model nhận yêu cầu và hội thoại đúng phiên, giao mục tiêu qua delegate_task; đánh giá tài chính cá nhân phải đọc Finance trước khi tư vấn. Câu kiến thức chung/viết nháp không tự đọc ví. completeTurn tùy chọn dừng sau nhóm task cuối đã thành công; backend tiếp tục kiểm nguồn/revision trước phát dữ kiện hoặc cho duyệt. [Bằng chứng trước/sau](kiem-thu/ROOT-CAUSE-HOME-FINANCE-INTENT-30-11.md).
