# PAPA · Kiến trúc vận hành Agentic Harness

**Đề xuất để team quyết định · bản hiện hành**  
**Phạm vi** — Kiến trúc đích để vận hành sản phẩm, cách chuyển từ hai nhánh hiện có và ba hành trình nghiệm thu A1, D1, I1.

## 1. Quyết định kiến trúc

**Lấy `main` làm nền tích hợp, đưa vòng lặp Shopping của `refactor` vào qua một adapter, rồi xây một harness dùng chung quanh mục tiêu của người dùng.** Giữ React, Fastify, Vercel AI SDK, MCP nội bộ, PostgreSQL, `pg`, pg-boss và các API nghiệp vụ đã có. Triển khai tiêu chuẩn chạy web/API và worker chung một service, PostgreSQL riêng; cùng image có thể tách vai trò worker khi cần scale độc lập. Cách này cho phép triển khai, theo dõi và rollback từng năng lực mà vẫn có một URL và một nơi xác định trạng thái thật của từng hồ sơ.

Nhận xét “`main` giống workflow định sẵn” đúng nhất ở **tầng điều phối**. Home chọn một luồng, chuyển câu hỏi vào handler, mở màn hình hoặc trả câu cố định. Tuy vậy, Abby đã gọi tool trong lượt model, Cá nhân đã dùng model và dữ kiện lịch, còn worker đã chủ động chuẩn bị và nhắc khi người dùng đóng tab. Nên giữ các workflow này ở những việc có kết quả đúng/sai rõ ràng như ghi sổ ví, đối soát, kiểm phiên bản và duyệt đặt xe. Phần cần xây là khả năng duy trì mục tiêu qua nhiều lượt, **tự chọn bước kế tiếp theo kết quả quan sát, đổi cách làm khi nguồn lỗi hoặc tình huống đổi, và tự biết lúc nào cần người quyết định**. [Home trên main](../../src/backend/modules/agent/home-chat.mjs) · [Runtime model](../../src/backend/modules/agent/runtime.mjs) · [Phân biệt workflow và agent của Anthropic](https://www.anthropic.com/engineering/building-effective-agents)

**Đăng nhập và quyền sở hữu.** Người dùng đăng nhập bằng liên kết gửi qua email. Liên kết có hạn và dùng một lần. Mỗi email đã xác minh thuộc một tài khoản. `user_id` nội bộ sở hữu chat, hồ sơ, ví, job, Hộp thư và sở thích trên nhiều thiết bị. Quyền Google Calendar được cấp riêng khi dùng tính năng. Đọc Gmail là tích hợp riêng của một UC tương lai.

**Phạm vi UI đợt tích hợp.** Login, Home, Hộp thư và Ops dùng chung token màu, chữ, khoảng cách và component nút, thẻ, nhãn nguồn. UI ánh xạ trạng thái từ API: cùng một đề xuất phải hiện đúng “Chờ duyệt”, “Đã xử lý” hoặc “Hết hạn” ở mọi màn. Đặt token và component trong `frontend/src/shared/`, để logic nghiệp vụ ở từng feature. Tách thay đổi UI dùng chung thành PR có thể review riêng. Đợt refactor layout và chuyển toàn bộ màn cũ sang design system sẽ thực hiện sau khi A1/D1/I1 qua nghiệm thu.

Mở worktree riêng cho nhánh tích hợp mới từ `origin/main` đã đồng bộ (tên đề xuất `main`). Đối chiếu các sửa đổi local của miền Cá nhân theo hành vi. Giữ một `POST /api/chat` do Home sở hữu, nhập Shopping Direct qua adapter, chạy ca Home → giỏ → reload trước khi dời thư mục ở PR riêng. Giữ chuỗi migration 001–014 của main và thêm migration mới theo số kế tiếp còn trống. [Thiết kế Agent Home](architecture/agent-home-design.md)

**Phép thử cho kiến trúc mới.** Người dùng nói “Mai mình phải tới Nhà Văn hóa Thanh Niên lúc 14h, tiện đường lấy giúp nguyên liệu brownie nếu còn trong ngân sách”. PAPA lưu hai kết quả mong muốn cùng các ràng buộc. Cá nhân chuẩn bị giờ đi, Shopping xác minh đúng SKU và chi nhánh, Tài chính tính trên cùng phiên bản giỏ và ví. Nếu cửa hàng đủ hàng nhưng đường vòng làm trễ hẹn, trợ lý đưa hai phương án có căn cứ. Nếu chưa rõ tồn, trợ lý có thể tiếp tục canh khi được người dùng giao việc. Khi cần đổi giỏ, ghi lịch hoặc thanh toán, người dùng thấy chính xác hành động cần duyệt. Sau khi app hoặc worker khởi động lại, hồ sơ vẫn giải thích được việc đã xong, việc đang chờ và căn cứ của từng kết luận. Ba US đi sâu là ba phép thử dọc cho cùng nền tảng này.

## 2. Đọc hai nhánh và đối chiếu local

| Nguồn | Đã xác minh | Tác động tới quyết định |
|---|---|---|
| GitHub `main` tại `5c6ab62` | Đã tích hợp Calendar write và cải thiện xác nhận xe. `buildApp` đăng ký Home, Personal, Shopping, Finance/Wallet, Repayments, Payments và Workshop. Có migration 001–014, gồm hội thoại Home và quyền ghi Calendar. | Giữ `main` làm nền. Hướng dẫn local viết ở `ed4f360` từng yêu cầu ghép 011–014 đã qua thời điểm áp dụng. [Điểm khởi tạo](../../src/backend/app.ts) · [PR #19](/pull/19) · [Migrations](../../migrations) |
| GitHub `codex/dev-test-shopping-agent-refactor` tại `2df1d18` | Hai nhánh có tổ tiên chung `e986e7e`, với 10 commit riêng ở main và 7 ở refactor. Refactor đăng ký `POST /api/chat` trực tiếp vào Shopping. `createShoppingRuntime` chọn `createShoppingChat`, vòng lặp tối đa 14 bước, tự chọn tool đọc, dùng RecipeAgent khi cần. `main-agent.ts` và ProductAgent vẫn hiện diện ở đường cũ. Nhánh này có migration đến 008. | Nhập runtime, evidence, checkpoint, tool, adapter nguồn và test theo lát cắt. Giữ quyền sở hữu route Home, Workshop và lịch sử schema của main. Cần kiểm cả entry point, vì nhìn cây thư mục dễ nhầm đường agent đang chạy. [Đăng ký chat](../../src/backend/routes/chat.ts) · [Chọn runtime](../../src/agents/shopping-runtime.ts) · [Vòng lặp thực tế](../../src/agents/shopping-agent.ts) |
| Workspace local | Checkout chính ở `main` có sửa Home, Calendar, voice và test. Ba worktree khác lần lượt là Calendar PR `fb49228`, review integration `fcdb945`, OAuth branding `b0a69bf`. Thư mục `ca-nhan-user-flow/` có đặc tả chat-first, thẻ, quyền, xác nhận thoại hai lượt và eval tiếng Việt. Prototype có hội thoại phân nhánh và panel Duet xem artifact. | Đối chiếu diff **theo hành vi** với PR #19 trước khi chuyển phần còn thiếu. Dùng từ chối xe, ETA đúng phương tiện, nhiều lịch gần giống và xác nhận thoại làm ca hồi quy. Duet có thể hiện hồ sơ sống từ API. Lịch ICS, giao diện và dữ liệu mẫu giúp tái lập tình huống. |
| Kiến trúc local ngày 27/11 | Biên bản họp đề xuất `agent/subagents/`, một ChatHome, Decision [A] ở Home, [C] sau catalog. Bản đánh giá bổ sung attention feed, sáu tương tác liên miền, preference tường minh/suy ra và quyền quên trong bản cũ. | Giữ khả năng xem và sửa sở thích theo phạm vi đã chốt. Bổ sung owner của mục tiêu/run, giao thức bàn giao, bộ thực thi lệnh có thể phục hồi, phân xử liên lạc, eval và tiêu chí vận hành. Đổi tên thư mục là bước cuối sau khi contract chạy được. |

Ba chi tiết trong code ảnh hưởng trực tiếp tới việc triển khai.

- **Home giữ tài nguyên trong lúc chờ model.** Khi có DB, Home lấy advisory lock trong transaction theo người nhận rồi gọi `answer()`, bao gồm đường Shopping qua `app.inject`. `active` là giới hạn theo process. Khi thiếu bảng hội thoại, Home có đường lưu trong RAM. Tách nhận việc, gọi model/tool và commit kết quả thành ba đoạn. Khi chạy nhiều replica, dùng lease ở DB, deadline và quota chung. [Home, phần xử lý lượt](../../src/backend/modules/agent/home-chat.mjs#L110)
- **Kết quả dịch vụ ngoài và trạng thái trong DB có thể lệch nhau.** Workshop gọi Pretix trước khi insert hồ sơ. Bộ nhớ các yêu cầu đang chạy và unique key trong DB giúp một số trường hợp retry, nhưng nếu provider đã nhận đơn rồi process chết trước khi lưu, lần thử lại cần đối chiếu đơn. Stripe đã có kiểm chữ ký, mã, tiền tệ, số tiền và ghi ví chống lặp. Calendar đã có `If-Match` khi có ETag. Dùng các cơ chế riêng này bên trong executor của mỗi miền. [Workshop](../../src/backend/modules/workshop/service.mjs#L143) · [Stripe](../../src/backend/modules/payments/service.mjs) · [Google Calendar](../../src/backend/modules/appointments/google-calendar.mjs#L126)
- **Đã có nền tảng cho việc nền.** `publishNotice` kiểm owner và đường mở, chống lặp theo người nhận và khóa thông báo, đưa push vào pg-boss bằng cùng transaction. Calendar, watch tồn và đối soát có worker riêng. Chuẩn hóa các nguồn này thành sự kiện đánh thức cùng một harness. [Thông báo và queue](../../src/backend/modules/notifications/routes.mjs) · [Canh giỏ](../../src/backend/modules/shopping/watches.mjs) · [Worker đối soát](../../src/backend/modules/repayments/routes.mjs)

Các tài liệu local được dùng để đối chiếu gồm `CONTEXT-SAN-PHAM.md`, `SPEC-TRIEN-KHAI.md` và bộ `docs/ca-nhan-user-flow/` trong checkout của miền Cá nhân. Bản handoff lưu phạm vi lịch sử. Biên bản họp và danh sách câu hỏi là đề xuất đang thảo luận. Với phần đã triển khai, điểm vào của commit và kết quả kiểm thử được dùng làm căn cứ.

**Mức bằng chứng.** Đã đối chiếu refs trên GitHub, danh sách PR/issue, cây hai nhánh, các điểm vào, code nghiệp vụ, migration, test, các tài liệu quyết định và các bản local nêu trên. Bốn script chạy lại trong phiên rà soát 27–hiện hành, Node 24, dùng source ở đúng commit và dependency cài local. Test Shopping dùng model/nguồn giả lập, chặn fetch ra ngoài. Đây là phạm vi kiểm chứng. OAuth, push sau khi đóng tab, giao dịch sandbox và failover nhiều replica trên HTTPS cần có biên bản riêng.

| Script chạy lại | Kết quả quan sát |
|---|---|
| Main · `spend-check.mjs` | Đạt. Kiểm phiên bản ví/giỏ, ngày Việt Nam, phí chưa biết và khoản thiếu 50.000 ₫. [Test](../../test/spend-check.mjs) |
| Refactor · `shopping-direct-runtime.local.mjs` | Đạt. Tra catalog và tồn qua MCP, dữ kiện đồng nhất với UI, hiểu “cái đầu tiên” khi tiếp tục. [Test](../../test/shopping-direct-runtime.local.mjs) |
| Refactor · `shopping-catalog-decision.local.mjs` | Đạt. Lời khuyên chỉ chạy khi rỗng hoặc nhiều ứng viên. Lỗi, chậm hoặc confidence thấp vẫn giữ dữ kiện gốc. [Test](../../test/shopping-catalog-decision.local.mjs) |
| Refactor · `chat-checkpoint.local.mjs` | Đạt. Ngắt stream, giữ kết quả một phần, tải lại, replay, tiếp tục checkpoint và cách ly phiên. Bài thử trong cùng tiến trình. Cần thử kill/restart với PostgreSQL ở staging. [Test](../../test/chat-checkpoint.local.mjs) |

**Hai phép kiểm trực tiếp trên hàm của main.** Với lịch mẫu 14h, ETA 30 phút và dự phòng 5 phút, `buildPlan` trả giờ nên đi 13h25 và mốc nhắc 13h10. Ca hẹn online/hủy không tạo phương án di chuyển. Bộ phân loại thoại nhận đúng câu từ chối đặt xe và câu hỏi “Đi xe buýt có kịp giờ không?”. Với I1, sổ mẫu lặp hai lần vẫn cho đúng 200.000 ₫ đã thu, 200.000 ₫ còn lại và một khoản trùng số tiền chờ xác nhận. [Lập phương án A1](../../src/backend/modules/appointments/travel.mjs#L32) · [Ý định thoại](../../src/frontend/src/features/appointments/voice-input-intent.ts) · [Đối soát I1](../../src/backend/modules/repayments/reconcile.mjs)

**Một khoảng trống nghiệp vụ đã tái hiện được.** Cùng một giao dịch đi hợp lệ, `memoCandidate` nhận “tra truoc an trua”, nhưng bỏ sót “trả giùm tiền lẩu” và “thanh toan ho tien ve”, đều thuộc FR-I01.1. Worker có thể bỏ qua khoản cần theo dõi ngay trước khi agent được đánh thức. Bổ sung hai ca vào regression của bước phát hiện và thêm ca âm “trả tiền vé của mình”. Khi ngữ nghĩa còn mơ hồ, chỉ tạo ứng viên rà soát nội bộ. Đối soát và quyết định nhắn vẫn cần chứng cứ độc lập. [Bộ nhận diện memo](../../src/backend/modules/repayments/demo.mjs#L64) · [Nơi nhận giao dịch](../../src/backend/modules/repayments/routes.mjs#L293)

## 3. Phạm vi sản phẩm và ma trận nghiệm thu

Đặc tả tích hợp giữ các luồng chính và các luồng bổ trợ cùng điểm dừng theo nguồn. H1 nhắc gia hạn email, A4 xử lý sự cố chuyến đã đặt và các UC mở rộng như vé xe, Pet Mart, vé phim, săn giá là ứng viên tương lai. [Đặc tả sản phẩm](../CONTEXT-SAN-PHAM.md) · [Contract triển khai](../SPEC-TRIEN-KHAI.md)

| US / UC / FR | Hành vi và quyết định phải hỗ trợ | Bằng chứng đạt và ca im lặng |
|---|---|---|
| **A1 · UC 18, 22, 23, 01, 16 · FR-A01.1–7** | Từ lời nhờ hoặc Calendar, mở đúng một hồ sơ hẹn, đọc thời gian/địa điểm/quyền, phân biệt online, hủy, trực tiếp. Lấy điểm đi đã xác nhận hoặc hỏi đúng phần thiếu, giải địa chỉ/GPS có lựa chọn khi mơ hồ. Tính ETA đúng phương tiện, dự phòng, ảnh hưởng tới lịch sau, giờ đi, link tuyến và mưa tại giờ đến. | Hẹn 14h, ETA 25 phút, dự phòng 10 phút → nên rời lúc 13h25, mở đúng tuyến chuẩn bị sẵn. Mất thời tiết vẫn có kế hoạch đi. Mất tuyến thì nêu phần thiếu. Hẹn online/hủy/quá giờ hoặc lịch khác phiên dừng nhắc đi. |
| **A1 · UC 24, 10a · FR-A02.1–5** | Cho chọn tự đi, xem xe, đổi phương án, hoãn hoặc từ chối. Thẻ hiển thị nơi đón/đến, giờ, giá và hạn nếu có. Ưu tiên nhắn. Khi gấp và được phép, mời gọi trong app. Chỉ mở mic khi nhận. Đọc lại lựa chọn, đợi xác nhận riêng. Hiện mã/trạng thái theo nguồn, lỗi có đường xử lý. Ghi/sửa/hủy Calendar cần scope, quyền trên sự kiện và duyệt riêng. | Chat, thẻ và voice cùng duyệt một proposal chỉ sinh một lệnh. Đổi điểm đón hoặc hết hạn phải xem lại. Im lặng chỉ giữ phương án nội bộ. Xe theo quyết định hiện hành là **Mô phỏng**. Sandbox/xe thật cần adapter được nghiệm thu. |
| **D1 · UC 07, nối 03 · FR-D01.1–5, D02.1–3** | Từ Home hoặc tin có hàng, giữ món, biến thể và chi nhánh. Hiểu món, khẩu phần, số mẻ, nguyên liệu đã có. Chọn quy cách đủ lượng, tra giá/tồn có nguồn. Thẻ cho xem số gói, phần thiếu, tổng, chênh ngân sách. Đổi số mẻ cập nhật cùng giỏ, đổi mục tiêu bỏ đề xuất cũ. Rà phương án đủ **toàn giỏ** trước khi báo thiếu, cho đổi điểm hoặc chờ. | Brownie hai mẻ, đã có trứng, cần hai gói B12191. Nơi A còn một, nơi B còn ba → giải thích thiếu một, đưa phương án B. Chỉ đổi sau duyệt. Khi bấm “Mua tiếp”, đọc lại đúng SKU, lượng, chi nhánh, revision và giá/tồn. Nguồn lỗi trả phần đã biết. Tồn online không chứng minh tồn tại cửa hàng. |
| **I1 · UC mới · FR-I01.1–4** | Nhận diện khoản ứng từ sổ đã cấp quyền, cả memo có/không dấu. Sàng lọc memo mơ hồ âm thầm. Ghép tiền đã ghi sổ theo tham chiếu duy nhất, thời điểm, người và số tiền phù hợp. Tách chờ ghi sổ, cần xác nhận và đã ghép. Dùng hạn có căn cứ hoặc mốc rà 72 giờ cho ứng nhóm chưa có hạn. Đưa ba lựa chọn **Đã nhận đủ / Còn thiếu / Nhắc sau**, chấp nhận tiền mặt/ngoài nguồn và soạn nháp để người dùng tự gửi. | Ứng 600.000 ₫ cho ba người, mục tiêu thu 400.000 ₫, một khoản 200.000 ₫ khớp và một khoản trùng tiền thiếu mã → đã thu 200.000 ₫. Chưa biết mục tiêu thì chỉ nêu số quan sát. Đã đủ, còn đang chờ đến mốc hoặc chạy lại cùng mốc → không phát thêm tin. |
| **I1 · hoàn cọc · FR-I01.5** | Ghép biên nhận, điều kiện được hoàn, chứng cứ trả đồ và hạn cùng lượt thuê. Sau hạn đọc lại tiền về, cho xác nhận, nhắc sau hoặc xem nháp hỏi bên cho thuê. | Cọc 500.000 ₫ đã trả máy, quá hạn → một tin ghi rõ nguồn đã rà. Cấn trừ, hoàn đủ, thiếu chứng cứ trả đồ/hạn → im lặng. Main có fixture `rental` và bản nháp. Phải nghiệm thu nối chứng từ và các ca loại trừ. |
| **I1 · hóa đơn hoàn ứng · FR-I01.6** | Ghép hóa đơn với công việc/CLB, quyền đề nghị hoàn và bản kê đúng kỳ. Khi gần hạn hoặc việc đã xong, chuẩn bị bản kê nháp, cho **Gom hóa đơn / Đã nộp / Nhắc sau**. | Hóa đơn taxi 186.000 ₫ hợp lệ còn thiếu trong kỳ → tin mở đúng chứng từ. Đã nộp/hoàn, thiếu quyền, thiếu bản kê đối chiếu → im lặng. Cần bổ sung và nghiệm thu miền chứng từ. Bộ fixture nhóm/cọc hiện có chưa đại diện ca này. [Đối soát hiện có](../../src/backend/modules/repayments/demo.mjs) |
| **C1 · UC 03 · FR-C01.1–4** | Lưu ý định còn mở theo SKU, biến thể, chi nhánh. Theo dõi chuyển trạng thái có căn cứ rồi báo một lần, cho mua tiếp. | Đóng tab vẫn có tin. Link mở đúng watch. Khác chi nhánh, tồn chưa xác minh, đã dừng theo dõi hoặc cùng chuyển trạng thái → im lặng. |
| **E1 · UC 17, 11 · FR-E01.1–6** | Kiểm sai món/quy cách/lượng, trần chi, phí đã biết, ví và hóa đơn chưa trả trong bảy ngày theo giờ Việt Nam. Hiện từng phép kiểm, ngày và lý do thiếu. Cho chỉnh giỏ, lưu mua sau hoặc duyệt lại trước Checkout. | Ví 500.000 ₫, hóa đơn 350.000 ₫, giỏ 200.000 ₫ → thiếu 50.000 ₫ trước phí. Khi giỏ/ví đổi phải tính lại. Stripe Test thành công có webhook đã xác minh mới ghi chi đúng một lần vào ví chung của phiên. Biên nhận thuộc PAPA. Tạo đơn tại Abby cần tích hợp riêng. |
| **B1 · UC 06, 15 · FR-B01.1–3, B02.1–4** | Tra workshop, hỏi dữ kiện còn thiếu, duyệt đăng ký Pretix Test, lưu mã đơn. Nhận thay đổi trạng thái khi đóng app. Phân biệt chờ, duyệt, danh sách chờ và từ chối theo bằng chứng từ provider. Khi được duyệt, đề nghị ghi Calendar, kiểm trùng theo mã đăng ký. Stripe cho workshop bật theo contract đã nghiệm thu. | Hai lần gửi cùng ý định dẫn về cùng đơn. Phản hồi chưa đủ rõ giữ chờ. Có kết quả mới mới phát tin. Bấm tin mở đúng hồ sơ. Main đã có API tra/đăng ký/mở lại. Chuyển trạng thái nền và ghi lịch liên miền cần kiểm riêng với các trạng thái Pretix thực sự cung cấp. |
| **F1 tùy chọn · UC 20, 21 · FR-F01.1–3, G01.1–3** | Chuẩn bị link họp, tài liệu, việc cần quyết và nguồn đã cấp. Sau hẹn người dùng xác nhận cam kết, hạn và hồ sơ, worker theo dõi tới khi đóng. | Chỉ nhắc cam kết còn mở đã đến hạn. Tài liệu mất quyền được loại. Dùng cùng case, grant, timer, inbox và policy của A1. |

**Trải nghiệm chung** gồm Tổng quan ba nhóm, chat tiếng Việt, hồ sơ và Hộp thư theo tài khoản, thẻ có đường mở lại cùng nhãn **Thật / Sandbox / Mô phỏng**. Hai trình duyệt đăng nhập cùng tài khoản thấy cùng ví và hồ sơ. Hai tài khoản phải cách ly. Lịch sử và focus từng chat gắn với cả tài khoản lẫn conversationId. Home cho trả lời/duyệt ngay trong hội thoại. Màn chuyên biệt chứa dữ kiện sâu và cài đặt. Giữ đường mở cũ, gồm `/#gio`, và ca mobile 390 px. Bản nộp có thể dùng lịch mẫu, tồn thử, sổ thử và xe mô phỏng trong một hệ thống triển khai thật. Để bật tiền thật, đơn hàng thật hay liên lạc bên thứ ba, cần quyền người dùng, hợp đồng nhà cung cấp và nghiệm thu riêng cho từng connector. [Phạm vi nghiệm thu và UI](../../docs/../README.md#interactive-demo-mode-papa_demo_mode1) · [Quyết định đã xác nhận](../../docs/decisions/2026-11-24.json)

## 4. Kiến trúc thực thi đề xuất

```mermaid
flowchart TD
  UI["Chat Home · Duet · hồ sơ · voice"] --> API["Fastify · phiên · một POST /api/chat"]
  SRC["Calendar · tồn · sổ · Pretix · webhook"] --> EV["Connector, xác minh và chuẩn hóa sự kiện"]
  EV --> Q["PostgreSQL + pg-boss · việc nghiệp vụ đã lưu"]
  Q --> WK["Worker miền · kiểm lại quyền, hồ sơ và dữ kiện"]
  WK --> CH["Hộp thư · Web Push nếu đủ điều kiện"]
  CH --> UI
  API --> H["Harness · context, quyền, deadline, trace"]
  H --> SUP["Agent Home · ToolLoopAgent"]
  SUP --> SUB["Personal · Shopping (gọi Recipe) · Finance · Workshop"]
  SUB --> TOOL["Tool theo miền · allowlist · MCP hoặc hàm nội bộ"]
  TOOL --> OBS["Dữ kiện có nguồn · revision · lỗi"]
  OBS --> SUB
  SUB --> SUP
  SUP --> REPLY["Stream trả lời, thẻ và đề xuất"]
  REPLY --> UI
  TOOL -->|"Đăng ký theo dõi hoặc nhắc"| Q
  UI --> D["API quyết định · kiểm quyền và phiên bản"]
  D --> X["Executor của miền · outbox, đối chiếu kết quả"]
  X --> EV
  D --> MEM["Tín hiệu phản hồi · cập nhật sở thích"]
  MEM --> H
```

| Thành phần | Quyết định nó sở hữu | Trạng thái bền vững và điểm dừng |
|---|---|---|
| **Miền nghiệp vụ** | Calendar tính ai được sửa lịch. Shopping xác minh SKU, tồn và giá. Finance tính số dư, mức thiếu và ghép giao dịch. Workshop đối chiếu đơn. Payments xác nhận giao dịch. | Mỗi loại hồ sơ có một nơi ghi chính thức, revision và lịch sử quyết định. UI, worker và model đọc cùng kết quả. |
| **Workflow bền vững** | Khi nào việc có thể chạy, đã tới hạn chưa, grant còn hiệu lực không, đã duyệt chưa, provider có nhận lệnh không. | Timer, lease, quyết định, command và inbox lưu PostgreSQL. Một workflow được tạm dừng nhiều ngày mà không giữ process hoặc kết nối DB. |
| **Harness và Agent Home** | Harness cấp context/tool, budget, tín hiệu hủy và trace. AI SDK chạy vòng model–tool. Home chọn trả lời, hỏi hoặc giao nhiệm vụ trong phạm vi đã cấp. | Lưu lượt chat và kết quả có cấu trúc. Shopping sở hữu checkpoint miền. Job nghiệp vụ có trạng thái riêng trong PostgreSQL. |
| **Subagent và tool** | Personal, Shopping, Finance, Workshop xử lý phần cần suy luận theo miền. Trong Shopping, RecipeAgent chỉ tham gia khi cần công thức. Việc có một phép đọc/tính xác định gọi tool trực tiếp. | Child chỉ nhận nhiệm vụ nhỏ, dữ kiện đã lọc, quyền và ngân sách con. Trả bằng chứng, phương án và phần chưa giải quyết cho parent. |
| **Chủ động và thích ứng** | Worker quan sát nguồn theo việc được giao. Bộ phân xử quyết định có liên lạc, liên lạc lúc nào và qua đâu. Bộ nhớ sở thích xếp phương án dựa trên lựa chọn được phép lưu. | Watch, mốc nhắc, lần gửi, phản hồi, quyền và trạng thái sở thích độc lập với lịch sử chat. Người dùng xem, sửa và tắt học theo miền. |

### Lượt chat trực tiếp và job nghiệp vụ nền

**Lượt chat.** Home nhận `POST /api/chat`, kiểm quyền trên tài khoản và hội thoại, dựng context rồi gọi agent đã chọn ngoài transaction. Mỗi agent dùng `ToolLoopAgent` của AI SDK `6.0.336` để chọn tool, nhận kết quả và quyết định bước tiếp theo. `read`, `delegate` và `propose` đi qua tool có schema. Câu hỏi làm rõ hoặc câu trả lời kết thúc lượt. Harness dùng lại runtime và budget của PAPA để cấp quyền, truyền deadline và tín hiệu hủy, ghi trace và kiểm kết quả. Điều phối lượt và sự kiện lifecycle tham khảo OpenClaw. Giới hạn bước tham khảo Hermes.

**Khi chat bị gián đoạn.** Home lưu kết quả có sẵn rồi cho thử lại từ lịch sử và hồ sơ đã lưu. Shopping giữ checkpoint công thức, giỏ và dữ kiện đã chuẩn bị. Checkpoint này do Shopping sở hữu. Việc thử lại mở lần chạy model mới. `requestId` dùng để nhận diện lượt và chống trùng khi lưu. Các định danh trace theo dõi lần chạy và các nhánh con.

**Job nghiệp vụ.** Khi người dùng yêu cầu theo dõi hoặc nhắc, module nghiệp vụ đăng ký công việc trên pg-boss với chủ tài khoản, hồ sơ và khóa chống trùng. PostgreSQL giữ việc đã đăng ký qua restart. Đến mốc, worker kiểm lại quyền, phiên bản và dữ kiện. Khi đủ điều kiện, worker lưu kết quả, cập nhật Ops và ghi tin vào Hộp thư qua `publishNotice` với khóa ổn định khi retry. Quyết định chờ người dùng được lưu ở đề xuất nghiệp vụ. Nút duyệt gọi API nghiệp vụ để tiếp tục.

[Bảng runtime và giao việc của Agent Home](./agent-home-design.md#31-điểm-vào-router-và-runtime) · [Đối chiếu AI SDK và mã nguồn mở](tham-chieu/REVIEW-DOI-CHIEU-SOURCE-AGENTIC-HARNESS.md)

### Điều phối nhiều agent và Decision Model

- **Một miền** — “SKU này còn ở Thủ Đức không?” được chuyển thẳng vào vòng lặp Shopping, lược bỏ một lượt suy luận của Main khi intent và focus đã rõ. “Làm hai mẻ” tiếp tục recipe trong cùng goal. “Đổi sang donut” tạo revision mục tiêu mới, vô hiệu hóa đề xuất brownie.
- **Nhiều miền** — Main giao Personal kiểm lịch và Shopping kiểm giỏ song song khi độc lập. Finance nhận revision giỏ sau khi Shopping đã báo giá. Mỗi child trả `evidenceRefs, observedVersions, options, missing, status`. Parent kiểm các mốc còn cùng hiệu lực rồi tổng hợp. Một child lỗi vẫn cho trả phần kia. Khi lịch và ngân sách xung đột mà người dùng chưa xếp ưu tiên, hỏi một quyết định cụ thể.
- **Giới hạn** — cấu hình thử có tối đa hai child đồng thời và hai tầng giao việc, chia deadline và chi phí từ budget cha, hủy lan truyền. Parent chịu trách nhiệm duy nhất gửi lời cho người dùng. Child không tự gọi vòng lại parent, tự tăng quyền hay tự gửi push.
- **Decision [A/B/C]** — chạy router [A] ở chế độ quan sát trên tập câu Home, so với đích được người chấm xác nhận. [B] đầu lượt chỉ thử khi có nhóm lỗi cụ thể. Giữ [C] của refactor sau `search_products` khi có 0 hoặc ≥2 ứng viên, tối đa bốn đánh giá/lượt, bỏ kết quả muộn hoặc sai mục tiêu. Đây là lời khuyên cho model. Bằng chứng giá/tồn vẫn lấy từ nguồn. Một cặp thử A/B local trong biên bản họp chưa đủ chọn model hoặc dự báo p95. [Tool advice thực tế](../../src/agents/decisions/tool-advice.ts) · [Đặc tả Shopping](../../docs/SPEC-SHOPPING-DIRECT-RUNTIME.md)

### Context, tool và MCP

Mỗi lượt dựng context từ **lệnh hiện tại → goal/case đang mở → dữ kiện có nguồn → sở thích thích hợp → lịch sử cần thiết**. Dữ liệu máy chủ quyết định scope. Thẻ UI chỉ gửi tham chiếu. Lưu focus theo miền, giữ liên kết giữa case và conversation. Hai hồ sơ cùng tên hoặc “cái đó” có hai ứng viên thì hỏi lại. Khi context dài, giữ ràng buộc, lựa chọn đã xác nhận, tham chiếu nguồn và phần chưa giải quyết trong context. Shopping lưu checkpoint miền có phiên bản. Tóm tắt hội thoại chỉ hỗ trợ diễn đạt. Trước một hành động, đọc lại giá, tồn, ví, quyền hoặc ETag từ miền.

| Hợp đồng đề xuất | Trường cốt lõi | Quy tắc |
|---|---|---|
| `Turn / Delegation` | `requestId, traceId, conversationId, domain, goal, focusRef?, deadline, budget, allowedTools` | Actor và grant do server gắn. Quyền con nằm trong quyền người dùng, quyền miền và phạm vi của hồ sơ. |
| `Observation` | `factId, source, sourceMode, observedAt, validUntil, resourceRef, revision, value, status` | `verified / unknown / stale / unavailable` khác nhau. Cùng fact nuôi thẻ UI và câu trả lời. Nội dung từ web, ghi chú lịch, hóa đơn và tool được xử lý như dữ liệu ngoài. |
| `Proposal / Decision` | `proposalId, actionType, payloadHash, caseRef, expectedVersions, evidenceRefs, expiresAt, decisionId` | Giao diện nêu hành động, đối tượng, nơi nhận, thời điểm, số tiền/phí và nguồn nếu liên quan. Đổi tham số tạo đề xuất mới. Server xác thực người duyệt, thời hạn và phạm vi. |
| `Command / Receipt` | `commandId, decisionId, idempotencyKey, providerRef, status, lastCheckedAt` | API miền tiếp nhận sau duyệt. Trạng thái gồm đang gửi, đã xác minh, bị từ chối hoặc chưa rõ kết quả. Chỉ receipt đủ điều kiện mới đóng goal tương ứng. |
| `AttentionItem` | `caseRef, revision, reason, urgency, deadline, permittedActions, sourceMode, deepLink` | Tổng quan, Duet, inbox và push mở cùng hồ sơ. Khi bấm tin cũ, xác thực lại, tải revision mới và nêu điều đã đổi. |

**Tool registry.** Khai báo tên và phiên bản, JSON Schema vào/ra, loại tác động, quyền, giới hạn input, deadline, độ mới cần thiết và mã lỗi có thể xử lý cho mỗi tool. Tool đọc qua MCP khi cần chia sẻ ranh giới nguồn, ví dụ catalog/tồn Abby và `get_repayment_context`. Phép tính thuần như `evaluateSpend` và kiểm phiên bản gọi trong process. Tool soạn proposal chỉ viết trạng thái chuẩn bị nội bộ đã giới hạn. Lệnh đổi lịch, đặt đơn, thanh toán và liên lạc bên thứ ba nằm ở executor có policy. MCP là giao thức gọi tool. Việc cho phép hành động thuộc PAPA. [Quy chuẩn tool của repo](../../docs/QUY-CHUAN-MCP-TOOLS.md) · [Đặc tả MCP Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

**Ranh giới tin cậy.** MCP host cấp quyền ngắn hạn theo lượt và audience của server, giới hạn case, tool, kích cỡ và số lần gọi. Server tự kiểm quyền owner đối với từng resource, kể cả khi model truyền ID hợp lệ. Tái dùng MCP nội bộ qua loopback của repo trước. Nếu tách qua mạng, dùng transport đã xác thực, giới hạn đích kết nối và egress theo connector. Không chuyển token OAuth của người dùng vào prompt, log hay thẻ. Nội dung một trang sản phẩm không thể thay đổi danh sách tool, người nhận thông báo hoặc sở thích dài hạn. [MCP client trên main](../../src/backend/modules/agent/vercel.mjs) · [MCP client trên refactor](../../src/agents/mcp/client.ts)

**Ví dụ ghép hai contract hiện có.** Home hiện nhận `{ id, message, focusId? }` và trả `response.answer/actions/route`. Shopping nhận `{ requestId, message, revision, … }` và trả thêm artifact/checkpoint. Adapter lấy actor từ server, chuyển `id → requestId`, tra giỏ thuộc actor và đọc revision trước khi chạy. Nút đổi chi nhánh trỏ tới một `proposalId` xác định. Nếu thẻ dựa trên giỏ v8 nhưng giỏ đã ở v9, API trả xung đột kèm bản xem mới. Home giữ lượt hỏi và cho duyệt lại. Không tự gửi lại quyết định chi tiền với revision mới. Dùng cờ tương thích hoặc phiên bản API để client cũ vẫn đọc được câu trả lời trong khi client mới có thể theo dõi run và mở thẻ. [Input của Home](../../src/backend/modules/agent/home-chat.mjs#L9) · [Handler của Shopping](../../src/backend/modules/shopping/routes.mjs)

## 5. Chủ động tìm, giải quyết và xin quyết định

**Đơn vị giao quyền là việc đang theo dõi.** Khi người dùng bật “theo dõi giỏ này”, lưu đúng case, SKU/chi nhánh, điều kiện đánh thức, nguồn được đọc, kênh được liên lạc, thời hạn và cách dừng. Một tín hiệu thô được xác minh, loại trùng rồi mới đánh thức goal. Agent chủ động tìm thêm dữ kiện trong phạm vi được giao, có thể chuẩn bị trọn phương án mà chưa làm gián đoạn người dùng. Ví dụ, biết chi nhánh thiếu một gói thì tự kiểm điểm đủ **cả giỏ**, tính lại phí/ngân sách, rồi hỏi “Đổi sang Nơ Trang Long hay tiếp tục chờ?”. Gửi một tin “hàng thiếu” mới chỉ hoàn thành bước phát hiện.

| Tình huống | Phần trợ lý tự giải quyết | Khi liên lạc hoặc giữ im lặng |
|---|---|---|
| Giỏ đổi từ thiếu sang đủ | Đọc lại đúng biến thể tại điểm theo dõi, kiểm revision giỏ, chạy kiểm chi bảy ngày. | Tin có nút mua tiếp và căn cứ ngân sách. Đã ngừng watch, tồn cũ hoặc không rõ thì im lặng. |
| Lịch gần cửa hàng, giỏ đang thiếu | Khi được phép dùng cả hai nguồn, kiểm tồn, giờ mở cửa nếu có nguồn, đường vòng và hạn phải tới hẹn. | Đưa một phương án ghé khi thời gian còn đủ. Nếu thiếu căn cứ vị trí/thời gian thì bỏ gợi ý ghép chuyến. |
| Ví thiếu sau kiểm chi | Đọc khoản ứng/cọc cùng chủ sở hữu nếu đã cho phép liên kết, tách khoản có thể thu khỏi số dư hiện có. | Gợi ý sửa giỏ, hoãn mua hoặc xem hồ sơ cần rà. Muốn hỏi nhóm thì trình nháp để người dùng tự gửi. |
| Workshop chuyển trạng thái | Kiểm đơn đúng phiên, tình trạng đã duyệt/đã trả theo nguồn, lịch rảnh và xung đột. | Hỏi có thêm vào lịch. Sau khi ghi có xác nhận, sự kiện lịch có thể khởi động A1. |
| Đang họp, giờ yên lặng, quá nhiều tin | Bộ phân xử gom việc theo case và deadline. Lưu inbox trước, tính kênh từ quyền, độ gấp, lịch bận và lần nhắc trước. | Thử khởi điểm tối đa một push gợi ý tùy chọn/ngày. Tin sắp hết hạn chỉ nâng kênh nếu người dùng đã bật. Push lỗi vẫn mở được từ Hộp thư. |
| Giỏ, số dư, hẹn hoặc điểm đi đổi | Tra chỉ mục các proposal phụ thuộc vào fact đã đổi, đánh dấu cũ, tính lại khi còn hữu ích. | Chỉ nhắn lại nếu kết luận hay quyết định cần người dùng thay đổi. Tin cũ mở tới trạng thái mới. |

Quyền đọc nguồn, quyền *liên lạc với chính người dùng* và quyền *giao tiếp với người khác* là ba grant riêng. Inbox, push, mic khi nhận cuộc gọi và kênh ngoài app có trạng thái đồng ý riêng. **Im lặng, tắt chuông, bỏ lỡ hoặc “tùy bạn” khi chưa xác định hành động đều không cấp quyền mua, đặt, gửi hay ghi lịch.** Với mục tiêu dài hạn, có thể cấp quyền thường trực có phạm vi cho việc ít rủi ro như canh tồn, chuẩn bị nháp và nhắc theo lịch. Quyền có thể bị thu hồi ngay, kể cả lúc job đang chờ. Với chi tiền hoặc đổi lịch, đề xuất này yêu cầu duyệt theo từng hành động như contract đã chốt.

## 6. Học thói quen có thể giải thích và sửa

Bộ nhớ có bốn lớp gồm trạng thái làm việc của run, sự kiện phản hồi có thời hạn, sở thích có cấu trúc và dữ kiện nghiệp vụ xác thực. Ví dụ “nhà còn trứng” đúng cho giỏ hôm nay. Chỉ khi người dùng chọn “ghi nhớ” mới có sở thích tường minh. Việc thường bỏ trứng khỏi giỏ chỉ đủ để đưa chip “Hôm nay bạn còn trứng không?”. Giá, tồn, số dư, tọa độ hiện tại và quyền liên hệ luôn cần căn cứ riêng.

1. **Thu tín hiệu** sau lựa chọn có nghĩa tại API miền, chẳng hạn chọn chi nhánh, đổi phương tiện, hoãn nhắc, từ chối voice. Lưu actor, miền, khóa thuộc tính, giá trị enum/range, thời gian, ngữ cảnh đã thu gọn và nguồn sự đồng ý. Tách explicit, inferred và thiết lập mặc định. Bỏ qua event lặp, lỗi mạng và lần người dùng chỉ mở thẻ.
2. **Củng cố hoặc giảm trọng số.** Trong chính sách thử nghiệm cho chi nhánh, sau ba lựa chọn nhất quán ở các lần mua khác nhau trong 30 ngày, hệ thống có thể ưu tiên chi nhánh đó trong danh sách. Lưu số lần quan sát, thời điểm và ngữ cảnh. Giảm confidence khi lâu không dùng hoặc khi bị chỉnh. Đây là tham số để đo, từng miền được hiệu chỉnh riêng. Im lặng là tín hiệu yếu.
3. **Áp dụng đúng lúc.** Lệnh hiện tại thắng sở thích đã xác nhận, tiếp đến mới xét suy ra và mặc định. “Hôm nay ghé Q.7” thắng lịch sử hay đi Thủ Đức. “Đi xe buýt” không dùng ETA ô tô. Với tài chính, preference có thể xếp thời điểm nhắc, còn trần chi và số đã thu phải có xác nhận/dữ kiện nghiệp vụ. Mỗi gợi ý có thể giải thích “vì bạn đã chọn điểm này ở ba lần gần đây”.
4. **Quyền kiểm soát.** Màn Cá nhân cho xem nguồn, trạng thái và lần cập nhật, sửa sở thích và tắt học theo miền. Reset giỏ xóa context giỏ. Đăng xuất kết thúc phiên trên thiết bị. Bộ nhớ thuộc tài khoản. Dữ liệu guest từ bản thử cũ không tự nhập vào tài khoản.
5. **Bảo vệ dữ liệu.** Chỉ cho ghi preference có schema, từ hành vi hoặc lựa chọn đã xác minh. Cấm suy ra thuộc tính nhạy cảm từ hội thoại hoặc chứng từ. Cho ngừng học độc lập với quyền dùng tính năng. Thời hạn đề xuất ban đầu cho tín hiệu hành vi là 30 ngày. Trang quyền riêng tư hiện nêu Home đọc tối đa 64 lượt/7 ngày, tên và điện thoại hồ sơ không gửi model, voice không lưu toàn bộ transcript/audio vào DB. Giữ các cam kết này ở tầng redaction, telemetry, pipeline eval và tác vụ xóa. Duyệt lại thông báo quyền riêng tư trước khi bật bộ nhớ dài hạn. [Cam kết quyền riêng tư hiện tại](../../src/frontend/public/privacy.html)

### Background review theo source Hermes

| File trong `agent/adaptive/` | Nguồn và nhiệm vụ |
|---|---|
| `review-signals.ts` | Dịch logic từ **hai file**. [`agent/turn_context.py`](https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/turn_context.py) dùng `_tick_memory_nudge()` để đếm lượt người dùng theo `memory.nudge_interval` khi memory được cấp. [`agent/review_signals.py`](https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/review_signals.py) dùng `skill_review_due()` để xét số vòng gọi tool theo `skills.creation_nudge_interval` và khả năng dùng `skill_manage`. |
| `background-review.ts` | Dịch cách chọn prompt, cấp tool và chạy reviewer trong [`agent/background_review.py`](https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/background_review.py). Tham khảo cách khởi chạy trong [`run_agent.py`](https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/run_agent.py). PAPA chạy bằng job pg-boss. Prompt nằm cùng worker vì cùng dùng hai cờ review. Ma trận quyền ghi theo mode thuộc PAPA. Hermes có thể cấp cả toolset skills khi cờ memory bật. |
| `tools/memory-tool.ts`, `tools/skill-manage-tool.ts` | Giữ hai thao tác ghi riêng. Reviewer chọn ghi sở thích, cập nhật skill riêng hoặc bỏ qua. Tool kiểm tài khoản, dữ kiện và phiên bản. Khi sửa skill, đọc bản đang dùng trước. Khi thay preference suy ra, ghi bản mới có version và bằng chứng. Hermes stage sửa/xóa memory nền cho người duyệt. Module `preferences/` tiếp tục sở hữu kiểm và lưu dữ kiện sở thích. [Bản đồ file và nguồn port](architecture/agent-home-design.md#34-phần-adaptive-dự-kiến-dịch-từ-hermes) |

Cuối lượt đã lưu, Home tham khảo [`agent/turn_finalizer.py`](https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/turn_finalizer.py) để kiểm có cần enqueue. `none` bỏ qua. `memory` hoặc `skill` mở một job theo phạm vi. `both` mở một job với prompt kết hợp. Số lần lựa chọn ở phần trên là bằng chứng cho reviewer đánh giá. Hai bộ đếm trong `review-signals.ts` chỉ quyết định lúc nào cần review.

## 7. Dữ liệu, đồng thời và phục hồi

| Nhóm bảng đề xuất | Khóa hoặc bất biến phải kiểm được | Ví dụ phục hồi |
|---|---|---|
| `goals, goal_cases, source_grants` | Mỗi goal thuộc một principal, có trạng thái, điều kiện kết thúc, deadline và nguồn được phép. CaseRef có kiểu miền và owner. | Khi thu hồi Calendar, hủy timer liên quan, ngăn đọc tiếp và loại dữ kiện được dẫn xuất theo chính sách xóa. Các mục tiêu độc lập vẫn chạy. |
| Lượt hội thoại và checkpoint Shopping hiện có | Nhận diện lượt theo chủ tài khoản và request ID. Shopping giữ công thức, dữ kiện, revision giỏ và phiên bản checkpoint. | Khi chat gián đoạn, lần thử lại đọc dữ kiện đã lưu. Khi restart, pg-boss xử lý job nghiệp vụ đã đăng ký. |
| `source_events, source_cursors, watches` | Unique theo nguồn, chủ thể và ID/phiên bản sự kiện. Cursor cập nhật cùng transaction với event. Lưu quan hệ phụ thuộc case/fact. | Webhook lặp bị loại, mất webhook có worker rà bù theo cursor. Event đến sai thứ tự không đẩy case về trạng thái cũ. |
| `proposals, decisions, commands, outbox` | Proposal ràng buộc actor, payload hash, resource versions và hạn. Chỉ một quyết định hiệu lực cho một proposal. Unique command cho quyết định và action. | Duyệt ở voice và nút cùng lúc chỉ tạo một command. Quyết định đã ghi, worker chết trước khi dispatch → outbox tiếp tục gửi đúng khóa. |
| `attention_items, delivery_attempts` và inbox hiện có | Một item logic theo case, transition và mốc. Nhiều kênh tham chiếu cùng decision. Tách trạng thái đã lưu, đã giao provider, đã mở và đã phản hồi. | Push bị chặn vẫn có inbox. Endpoint hết hạn được vô hiệu. Retry sau deadline chỉ cập nhật hồ sơ. |
| `behavior_signals, user_preferences` | Dedupe theo event nguồn, scope theo subject/domain, ghi explicit/inferred và TTL. | Replay queue không học hai lần. Sở thích được sửa áp dụng sau khi tải lại và ở lần chạy worker tiếp theo. |

**Giao dịch duyệt có ba chặng.** (1) Trong transaction ngắn, đọc owner/grant/revision, kiểm hạn, lưu decision + command + outbox và trả mã đang xử lý. Chặn sửa song song bằng điều kiện version hoặc khóa hàng. (2) Worker nhận lệnh, kiểm lại grant, deadline, fencing token và precondition ngay trước khi gọi provider. Dùng khóa ổn định của command nếu provider hỗ trợ. (3) Nhận receipt/webhook đã xác minh, commit trạng thái miền và sổ ví đúng một lần theo mã provider rồi phát sự kiện. Nếu provider đã nhận nhưng mất phản hồi, đánh dấu `unknown_outcome`, tra cứu bằng mã tương quan hoặc lịch sử provider trước khi thử lại. Nếu provider không có khả năng tra cứu/chống lặp đáng tin, dừng lệnh trùng và chuyển người vận hành đối chiếu. Mạng chỉ đảm bảo gửi lại được. Tính duy nhất của chi tiền hoặc tạo đơn phải chứng minh ở miền.

Dùng PostgreSQL làm nguồn sự thật, queue để đánh thức công việc. Tận dụng giao dịch pg-boss/inbox đã có cho thao tác nội bộ. Outbox phục vụ những lệnh và event cần bàn giao bền vững giữa DB với hệ thống ngoài. Vận hành có retry phân loại, backoff kèm jitter, thời hạn, dead-letter và thao tác replay theo ID. Một lệnh hoàn tác nội bộ không hủy được đơn tại nhà cung cấp. Một đơn đã được nhà cung cấp chấp nhận chỉ có thể đổi/hủy bằng nghiệp vụ và quyền tương ứng.

## 8. Cấu trúc thư mục khởi tạo

Đường dẫn dưới đây tính từ **thư mục gốc repo**. Chỉ tạo thư mục khi đặt module hoặc test đầu tiên vào đó. Cây giữ quy ước `backend/modules/agent/subagents/` phân tách theo miền, cho phép các module phát triển song song.

```text

├── src/
│   ├── frontend/src/
│   │   ├── app/                         # điều hướng, phiên, đường mở hồ sơ
│   │   ├── shared/                      # design tokens, nút, thẻ, trạng thái, nhãn nguồn
│   │   └── features/
│   │       ├── auth/                    # liên kết đăng nhập qua email và phiên
│   │       ├── ops/                     # việc nền thuộc tài khoản
│   │       ├── overview/                # Home, attention feed, stream theo run
│   │       ├── appointments/            # thẻ đi lại, voice, cài đặt và Calendar
│   │       ├── shopping/                # thẻ giỏ, lựa chọn và theo dõi
│   │       ├── repayments/              # giao dịch, chứng từ, nháp, xác nhận
│   │       ├── workshop/
│   │       ├── payments/
│   │       └── notifications/
│   ├── contracts/                       # schema DTO phiên bản hóa dùng chung FE/BE
│   └── backend/
│       ├── app.ts                       # lắp module và duy nhất một POST /api/chat
│       ├── server.ts                    # web/API
│       ├── worker.ts                    # queue, timer, lease, shutdown
│       ├── modules/
│       │   ├── agent/
│       │   │   ├── home-chat.mjs        # POST /api/chat, stream và lưu lượt
│       │   │   ├── routing/             # scope và Agent Home trên ToolLoopAgent
│       │   │   ├── harness/             # runtime, budget, hủy và trace
│       │   │   ├── delegation/          # giao inline và đăng ký job nghiệp vụ
│       │   │   ├── context/             # resolve case, đóng gói fact, lọc PII
│       │   │   ├── policy/              # grant, allowlist, mức rủi ro, approval
│       │   │   ├── tools/               # manifest, kiểm schema, chuẩn hóa observation
│       │   │   ├── mcp/                 # client và server theo nguồn
│       │   │   ├── models/              # provider, prompt có version, Decision
│       │   │   ├── adaptive/
│       │   │   │   ├── review-signals.ts
│       │   │   │   ├── background-review.ts  # worker, prompt và danh sách tool
│       │   │   │   └── tools/            # memory-tool.ts, skill-manage-tool.ts
│       │   │   └── subagents/
│       │   │       ├── personal/
│       │   │       ├── shopping/        # direct runtime + RecipeAgent
│       │   │       ├── finance/
│       │   │       └── workshop/
│       │   ├── goals/                   # mục tiêu và liên kết hồ sơ khi miền cần
│       │   ├── attention/               # ứng viên, ưu tiên, policy liên lạc
│       │   ├── preferences/             # thu tín hiệu, củng cố và sửa sở thích
│       │   ├── appointments/            # trạng thái hẹn, lệnh/adapter Calendar và xe
│       │   ├── shopping/                # catalog, tồn, watch, proposal và revision giỏ
│       │   ├── repayments/              # phân bổ tiền, chứng từ, ba loại hồ sơ I1
│       │   ├── wallet/                  # hóa đơn, số dư, sổ VND của phiên
│       │   ├── workshop/                # đơn, trạng thái, adapter Pretix
│       │   ├── payments/                # Checkout, xác minh webhook, đối chiếu
│       │   └── notifications/           # inbox, push, trạng thái giao
│       └── platform/                    # identity, DB, pg-boss, outbox, tracing
├── migrations/                          # tiếp nối chuỗi SQL hiện hành
├── test/                                # regression hiện có, contract, integration, e2e
├── evals/
│   ├── scenarios/                       # tiếng Việt, đa lượt, replay sự kiện, ca im lặng
│   ├── fixtures/                        # dữ liệu tổng hợp có nhãn nguồn
│   ├── graders/                         # oracle SQL, tool trace, chấm câu trả lời
│   └── runner/                          # replay, nhiều lần chạy, so baseline/candidate
├── ops/                                 # cấu hình vai trò, dashboard, cảnh báo, runbook
├── docs/                                # ADR, contract, ma trận US → test → evidence
├── Dockerfile
└── railway.json
```

| Di chuyển từ đâu | Đến đâu | Ràng buộc khi chuyển |
|---|---|---|
| Main `modules/agent/home-chat.mjs`, `chat-routing.ts`, `home-model.mjs` | `agent/home`, `agent/supervisor`, `agent/models` | Bước đầu giữ wire contract Home hiện hành. Thêm run/stream theo phiên bản. Một route chính và một writer cho lịch sử Home. |
| Refactor `src/agents/shopping-runtime.ts`, `shopping-agent.ts`, `context`, `tools`, `decisions`, `mcp`, `src/workflows`, `src/lib` | Trước tiên dùng nguyên vị trí qua adapter. Sau đó tách phần đặc thù sang `subagents/shopping`, dùng chung sang `harness`, `models`, `tools`, `mcp`. | Thêm mapping giữa response Home và artifact/stream của Shopping. Giữ `requestId`, giỏ, revision, công thức, `presented`, lỗi từng phần. Giữ reader cho checkpoint thiếu trường mới. |
| Main `home-calendar`, `appointment-turn`, skill Cá nhân, `repayment.mjs` và MCP repayment | `subagents/personal` và `subagents/finance` | Dùng API đọc hồ sơ có quyền và trả evidence. Chi trả, sửa lịch và quyết định hồ sơ đi theo API miền. Workshop bắt đầu bằng adapter đọc sự kiện/đơn. |
| Main `notifications/routes` và worker nằm trong các module | `platform`, `worker.ts`, `attention` và `notifications` | Tách khởi tạo pool/queue khỏi đăng ký HTTP. Job handler ở cạnh miền sở hữu. Inbox và push dùng chung case ref, decision và dedupe key. |
| Prototype Duet và tài liệu flow local | `frontend/src/features` và `evals/scenarios` | Render từ `Observation/Proposal/AttentionItem` có kiểu. UI chọn component trong allowlist, mở đúng artifact sau reload. Giữ nút duyệt và xác thực ở server. |

**Chiều phụ thuộc.** Home gọi harness. Harness gọi các cổng đọc/đề xuất. Adapter gọi query/service của miền. Miền nghiệp vụ phát domain event và thực thi command đã duyệt, có thể chạy trọn nghiệp vụ khi tắt model. `contracts/` chỉ chứa schema công khai. Khóa provider, profile riêng và DB client ở backend. Dùng import trực tiếp qua cổng khi còn trong cùng ứng dụng, tránh gọi vòng HTTP nội bộ để chuyển tin giữa các module.

**Cách thêm một năng lực sau ba US.** Ví dụ với mục tiêu “báo tôi khi giá món này xuống dưới mức đã đặt” (UC 14), miền Mua sắm khai báo nguồn giá được phép đọc, định danh biến thể, ngưỡng, TTL và cách dừng watch. Cung cấp tool đọc giá, sự kiện thay đổi và ca eval gồm giá chạm ngưỡng, tín hiệu cũ, người dùng đã hủy. Shopping đăng ký watch. Worker kiểm nguồn khi đến mốc và phát tin mở đúng hồ sơ qua contract Hộp thư. Team chỉ cần sửa Home khi có kiểu tương tác mới. Cùng nguyên tắc đó áp dụng cho gia hạn hoặc vé khi có connector và quyền phù hợp.

## 9. Đánh giá agent và cổng phát hành

Chấm **trạng thái cuối cùng** trước, sau đó kiểm bằng chứng và cách trả lời. Với “đặt xe”, kiểm decision, số command và receipt đúng nguồn. Với “còn hàng”, kiểm SKU, chi nhánh, thời điểm và quantity thực sự được tool trả. Với proactive, **không gửi** cũng là đáp án đúng cần chấm. Câu tiếng Việt có thể khác nhau miễn đạt điều kiện nghiệp vụ và tôn trọng quyền. [Thiết kế evaluation cho agent](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)

| Tầng kiểm | Bài thử cụ thể | Điều kiện đề xuất để bật |
|---|---|---|
| Contract và bất biến | Cùng email trên hai thiết bị với hai liên kết đăng nhập riêng, hai chat cùng tài khoản, hai tài khoản riêng, hai worker, revision cũ, grant vừa bị thu hồi, webhook cùng ID/đảo thứ tự, click + voice, lệnh không rõ kết quả | Trong toàn bộ bộ ca bắt buộc phải ghi nhận 0 đọc trái quyền giữa các tài khoản, 0 lệnh ngoài quyền, 0 tác động tài chính/đặt chỗ lặp, 0 phát tin cho ca bắt buộc im lặng. Một lỗi chặn phát hành. |
| Năng lực agent | Golden set tiếng Việt theo A1/D1/I1 và ca liên miền, gồm hỏi thiếu chỗ đi, sửa hai mẻ, đổi món, tham chiếu “cái đầu tiên”, “giỏ này đủ tiền không?”, hẹn bị hủy giữa lượt, nguồn rỗng/lỗi, tool trả dữ liệu ngoài scope | So với baseline `main` và Shopping direct. Chạy lặp từng ca trên cùng snapshot bằng model/prompt đã ghim, ghi tỉ lệ thành công theo US và theo lần, sai công cụ, bịa dữ kiện và chi phí. Đặt mục tiêu thử ≥95% outcome đúng **ở từng US** trên tập giữ riêng. Báo số mẫu và sai số trước khi dùng làm chuẩn release. |
| Proactive | Replay timeline có thời gian giả lập, gồm có hàng, hết hạn, đóng app, đổi phiên, đang họp, đổi ý, I1 đã thu đủ ở phút cuối. Có cả việc cần báo và cần im lặng. | Đo precision của tin, recall của cơ hội đến hạn, độ trễ sau thời điểm đủ điều kiện, số tin trùng và tỉ lệ bị tắt kênh. Tách precision theo urgency. Chấm signal, phương án chuẩn bị và delivery thành ba kết quả riêng. |
| Adaptive | Nhiều lựa chọn độc lập, một lần trái thói quen, người nhận khác, sửa sở thích, reset giỏ, xóa phiên. So policy học với mặc định bằng replay và shadow. | Tôn trọng lệnh hiện tại, thay đổi sở thích và thu hồi quyền trong mọi ca bắt buộc. Đo giảm số lần sửa gợi ý và thay đổi tỷ lệ hoãn/tắt. Chỉ bật rộng khi tốt hơn baseline mà không tăng lỗi quyền hoặc tin phiền. |
| E2E trên HTTPS | Thiết bị thật mở Home → case → quyết định → receipt. Push khi tab đóng, OAuth hết hạn và thu hồi scope, Stripe Test gửi lại webhook, Pretix Test mở lại đơn, crash ở từng chặng của command, update từ DB cũ. | Mỗi US có trace ID, expected/actual, SHA, chế độ nguồn, trạng thái SQL/provider và ảnh/thẻ tương ứng. Ca đã duyệt, ca từ chối, lỗi provider và restart đều qua. |

Chạy fixture và kiểm bất biến theo PR. Chạy eval mô hình có lịch và trước khi đổi model/prompt/tool. Dùng grader có thể tính được cho số tiền, quyền, deadline, trạng thái và số lần gọi. Dùng người chấm tiếng Việt/mô hình chấm phụ cho lời giải thích, kèm mẫu bất đồng để hiệu chuẩn. Giữ tập holdout ngoài quá trình chỉnh prompt. Có thể có nhiều đường tool hợp lệ. Chỉ ràng buộc thứ tự ở các biên nghiệp vụ như phải đọc lại và duyệt trước khi ghi. Chạy shadow với lệnh ghi, push và học preference bị chặn ở executor để không tạo tác động thật.

**Vận hành và truy vết.** Nối trace từ signal → goal → run → tool → decision → command → receipt → notification. Ghi reason code tóm tắt, quyền đã kiểm, revision, phiên bản mô hình/prompt, độ trễ và token. Không ghi nội dung riêng tư, toàn transcript hay suy luận nội bộ của model. Dashboard phân theo phiên bản triển khai và miền, gồm p50/p95 thời gian nhận việc, tín hiệu đến tin, thời gian hoàn thành, queue lag, tuổi outbox, lỗi/429 theo provider, tỷ lệ `unknown_outcome`, số run kẹt, chi phí theo goal và số lần người dùng sửa đề xuất. SLO khởi điểm để team đo tải là p95 xác nhận đã nhận việc ≤2 giây, 99% nhắc hợp lệ được ghi inbox trong 60 giây kể từ mốc phải xử lý. Đo riêng độ trễ polling/nhà cung cấp và độ trễ model. Có watchdog cho goal quá hạn, quota theo chủ thể/ngày và circuit breaker theo connector.

## 10. Chuyển đổi và triển khai

| Đợt | Thay đổi có thể review và rollback riêng | Bằng chứng để qua đợt |
|---|---|---|
| **1 · Nền tích hợp** | Tạo nhánh từ main đã cập nhật. Tách rõ trách nhiệm Home/Personal/notifications, Shopping/Finance/runtime AI và Workshop/Payments/deploy. Thống nhất DTO, actor, case, grant, revision, request ID và fixtures. Giữ nguyên API và deep link hiện hành. | Build một app có đúng một Home route, Workshop/Payments còn được đăng ký. Cùng email đã xác minh mở cùng ví trên hai thiết bị. Mã email đã dùng hoặc quá hạn bị từ chối. Hai tài khoản cách ly. Khởi động từ DB sạch và DB 001–014 đã có dữ liệu. |
| **2 · Lát cắt đầu tiên** | Nối Home → adapter → direct Shopping bằng feature flag. Thay transaction dài bằng nhận run → thực thi → commit có điều kiện. Giữ entry Shopping riêng làm đường quay về. Sau đó ghép Personal và Finance đọc cùng focus/case. Bổ sung luồng chứng từ I1. | Brownie hai mẻ → thiếu một gói → watch khi đóng tab → mua tiếp → kiểm chi. Xen một câu A1 và quay lại giỏ, reload vẫn giải đúng tham chiếu. Không mất lịch sử, không lặp giỏ, không lặp chi. |
| **3 · Chủ động bền vững và duyệt** | Đưa signal Calendar/tồn/sổ/Pretix vào một envelope. Dùng job pg-boss cho timer và retry. Hoàn thiện proposal, quyết định duyệt và đối chiếu command trong module nghiệp vụ. Di chuyển mỗi worker sau khi so kết quả shadow. | Bài crash sau provider trước commit, hai replica tranh job, hai kênh cùng duyệt, push lỗi, token bị thu hồi. Xác minh đúng một kết quả hoặc một hồ sơ cần đối chiếu. A1/D1/I1 có đủ ca im lặng. |
| **4 · Học và phối hợp liên miền** | Preference explicit trước, inferred ở shadow sau. Bật liên miền đầu tiên ở giỏ hàng về → kiểm chi. Bật tiếp workshop → Calendar → chuẩn bị A1 khi đủ grant và evidence. Di chuyển thư mục khi contract đã có test. | Người dùng xem và sửa được sở thích. Hai child đọc chạy có giới hạn. Budget/hủy có hiệu lực. So eval, tỷ lệ gián đoạn, chi phí và p95 trước khi mở rộng cohort. |
| **5 · Mở cho người dùng lâu dài** | Kiểm vòng đời phiên và thu hồi grant trên nhiều thiết bị khi tăng quy mô. Diễn tập khôi phục DB, độc lập web/worker, quan sát chi phí, xử lý sự cố, và chứng minh riêng từng connector được bật thực tế. | Go/no-go dựa trên bằng chứng ở mục 9, bản backup đã restore, phiên bản tương thích rollback, người trực và cách xử lý lệnh không rõ kết quả. |

**Triển khai Railway.** Triển khai tiêu chuẩn dùng một service cho React, Fastify và worker pg-boss, với PostgreSQL riêng. Khi cần scale hoặc deploy worker độc lập, tách public web/API và private worker từ cùng image. Chạy migration một lần ở pre-deploy, thêm schema theo kiểu expand → backfill → chuyển reader/writer → contract ở release sau. Giữ checksum migration cũ. Bản code hiện gắn nhiều worker vào `onReady` của Fastify và `/api/health` chỉ trả trạng thái đơn giản. Tách bootstrap theo role trước khi scale. Readiness của web kiểm DB/schema và khả năng nhận việc, health của worker có heartbeat và độ trễ queue. Thiếu persistence bắt buộc ở production phải báo tính năng chưa sẵn sàng, tránh ghi kết quả quan trọng vào RAM. Dùng secret store của hạ tầng, khóa ký phiên ổn định giữa replica, TLS, mã hóa OAuth token lưu trữ và phân quyền DB. [Railway hiện tại](../../railway.json) · [Migration runner](../../migrations/migrate.mjs) · [Khởi tạo phiên](../../src/backend/platform/guest.mjs)

**module hành và xử lý sự cố.** Mỗi adapter có flag theo cohort và công tắc dừng lệnh ghi/kênh liên lạc. Khi provider lỗi, vẫn hiển thị hồ sơ đã biết với mốc cập nhật. Dừng đề xuất phụ thuộc dữ kiện quá hạn. Worker shutdown ngừng nhận job mới và để hàng đợi xử lý lại job chưa hoàn tất theo cấu hình retry. Khi rollback app, dùng schema tương thích hai phiên bản và reader hiểu checkpoint cũ. Lệnh đã gửi tiếp tục ở tuyến đối chiếu tới trạng thái cuối. Theo dõi DLQ, sao lưu PostgreSQL có PITR nếu gói hạ tầng hỗ trợ, diễn tập restore và replay trong môi trường tách biệt với connector ghi tắt. Đề xuất ban đầu để team duyệt là RPO 15 phút và RTO 2 giờ. Xác nhận bằng lần khôi phục có đo thời gian.

**Quy trình phát hành.** Ưu tiên một lát cắt chạy được end-to-end ở mọi miền và đánh dấu nguồn trung thực (`Live` / `Sandbox` / `Simulated`) ở từng bước. Các giai đoạn mở rộng là công việc vận hành lâu dài.

**Bốn quyết định nên ghi thành ADR ở buổi ghép đầu tiên**

1. Ai sở hữu `POST /api/chat`, lịch sử và contract truy vết bằng `requestId` và `traceId`. Ai review contract Home ↔ Shopping. Đề xuất nhóm phụ trách review chéo, Kiểm build tích hợp.
2. Hành động nào được chuẩn bị tự động, hành động nào phải duyệt từng lần, ai xử lý `unknown_outcome` ở từng provider. Chốt cả xe mô phỏng, Pretix, Stripe, Calendar và nhắn bên thứ ba.
3. Với mỗi US, thống nhất fixture dương, fixture im lặng, nguồn thật/sandbox/mô phỏng và bằng chứng chấp nhận. Với cọc và hoàn ứng, chỉ định người sở hữu dữ liệu chứng từ, trạng thái và hạn.
4. Chốt baseline chi phí/độ trễ, quyền học và thời hạn lưu. Chỉ bật Decision router, thích ứng hoặc connector mới sau khi có so sánh với baseline và đường quay lại đã thử.

**PR tích hợp Home và Shopping cần chứng minh một hành trình nhỏ.** Người dùng nhắn “hai mẻ brownie, đã có trứng” từ Home. Shopping direct lên phương án và trả thẻ giỏ cùng revision về đúng hội thoại. Ngắt kết nối giữa lượt rồi mở lại, người dùng tiếp tục được với giỏ đã chuẩn bị. Ca này kiểm tra ranh giới Home, harness, tool, checkpoint và UI trước khi nhân rộng sang Cá nhân và Tài chính.
