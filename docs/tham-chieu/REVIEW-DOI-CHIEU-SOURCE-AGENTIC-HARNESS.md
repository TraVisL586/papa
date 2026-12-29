# Đối chiếu kiến trúc PAPA với mã nguồn agent

Đối chiếu hai bản [Thiết kế Agent Home và cấu trúc mã nguồn](../agent-home-design.md) và [Kiến trúc vận hành Agentic Harness](../agentic-harness.md). Các kết luận bên dưới là review đặc tả và source. Trạng thái triển khai phải đối chiếu riêng bằng mã PAPA và nghiệm thu luồng thật. Hai tài liệu đã đồng bộ theo bảng Agent Home về chủ sở hữu vòng lặp và phạm vi phục hồi. Mục 3 lưu lại chỗ từng chồng lấn và quyết định đã áp dụng.

## 1. Adaptive learning và background review

**Giữ hai file `review-signals.ts` và `background-review.ts`.** Cách chia này giữ được luồng điều khiển của Hermes. Gộp hai bộ đếm vào `review-signals.ts` là quyết định đóng gói riêng của PAPA. Các prompt memory, skill và kết hợp có thể nằm trong `background-review.ts` như cách Hermes ghép chọn prompt và chạy fork. Điểm kiểm cuối lượt thuộc an toàn vòng đời Home. Worker nhận quyết định đã lưu, thực thi review và đi qua tool ghi có kiểm quyền. [Hermes `turn_context.py`][hermes-context] · [Hermes `review_signals.py`][hermes-signals] · [Hermes `turn_finalizer.py`][hermes-finalizer] · [Hermes `background_review.py`][hermes-review]

| Điểm cần ghi rõ | Mã gốc làm gì | Đề xuất cho PAPA |
|---|---|---|
| Đơn vị đếm | `_tick_memory_nudge()` kiểm interval dương, có `memory` trong toolset và có memory store. Cờ memory đến hạn được tính đầu lượt. `skill_review_due()` kiểm interval dương, số vòng có gọi tool và quyền `skill_manage`. Finalizer tính cờ skill ở cuối lượt. Một lượt model gọi ba tool trong cùng một batch là một vòng gọi tool. | `review-signals.ts` nhận số lượt Home và số vòng có gọi tool từ runtime. Chốt cách khôi phục bộ đếm và chống đếm lặp theo lượt. Ba lần người dùng chọn cùng chi nhánh là bằng chứng về sở thích, tách khỏi hai bộ đếm kích hoạt review. |
| Điều kiện enqueue | `_mirror_turn_to_memory()` bỏ qua lượt bị veto, yêu cầu có nội dung trả lời, lượt không bị ngắt, không có `skip_background_review` và ít nhất một cờ đến hạn. Depth của delegated child và cấu hình bật/tắt được xét ở lớp review. Guard bên trên dựa vào có final response, nên câu giải thích một lần thoát bất thường vẫn có thể thỏa điều kiện đó. Hermes tính cờ skill một lần rồi dùng chung cho hook và spawn. | Định nghĩa một lượt Home đã lưu và đủ điều kiện review theo trạng thái sản phẩm. Đề xuất bỏ qua lượt lỗi, hủy, thiếu phản hồi cuối và mọi lượt do reviewer hoặc agent con tạo. Dùng một khóa theo lượt Home để việc retry giữ nguyên scope `none`, `memory`, `skill` hoặc `both`. Ghi rõ giữ lượt đến hạn hay đợi đến chu kỳ mới khi job bị mất hoặc bỏ qua, vì Hermes có reset bộ đếm trước khi chắc chắn một review đã chạy. |
| Prompt và quyền tool | `background_review.py` chọn prompt theo cờ. `_review_tool_whitelist()` chặn ở lúc dispatch. Khi cờ memory bật và đã bật memory trong profile, Hermes cho phép cả toolset `memory` lẫn `skills`. Scope *skill-only* không có tool memory. Fork còn có tool đọc file và extra tools người vận hành cấu hình. Cơ chế fork có thể giữ nguyên schema tool quảng bá nhằm tận dụng prompt cache. | Chốt ma trận thật của PAPA. `memory` chỉ có đọc cần thiết và ghi preference đúng chủ tài khoản. `skill` chỉ đọc phiên bản hiện hành và sửa skill riêng đúng chủ. `both` kết hợp hai tập. `none` không enqueue. Kiểm lại scope ở dispatch. Đây là thu hẹp quyền theo sản phẩm. |
| Việc nền và bản chụp | `run_agent.py` khởi chạy fork theo snapshot của parent, có thể hoãn local managed runtime khi chưa rảnh. Cơ chế Hermes có hook hủy background review khi lượt live mới bắt đầu. Bộ nhớ hệ thống được chụp ở đầu phiên để giữ phần prefix. | pg-boss là cơ chế chạy bền riêng. Chốt snapshot duy nhất theo `turnId`, `accountId`, phiên bản bằng chứng và danh sách trường đã lọc. Nếu chứng cứ cũ, dùng ghi có kiểm version hoặc bỏ qua. Khi lượt mới cần dùng preference mới đã được chấp nhận, dựng lại context phù hợp từ store. |
| Phân xử dữ kiện và revision | `memory_tool.py` đưa thao tác sửa hoặc xóa từ reviewer không tương tác vào hàng duyệt, kể cả khi cấu hình duyệt thường không bật. `skill_manager_tool.py` có lớp kiểm thao tác, thư mục bảo vệ và staging tùy cấu hình. Source cấp tool riêng cho việc ghi có kiểm soát. | Định nghĩa `noop`, cập nhật có trích dẫn bằng chứng và xung đột phiên bản. Lệnh hiện tại và sở thích tường minh có ưu tiên hơn suy ra. Reviewer có thể thay preference suy ra qua bản ghi mới có version và bằng chứng. Người dùng sửa preference tường minh. Reviewer được sửa skill riêng trong phạm vi đã cho phép, có version và khả năng phục hồi. Thay đổi skill chung đi qua PR của đội. Việc reviewer ghi trực tiếp vào business services nằm ngoài phạm vi cấp tool. |

Nguồn kiểm cụ thể cho bảng [Finalizer `_mirror_turn_to_memory`][hermes-finalizer-main] · [Dispatcher `_review_tool_whitelist`][hermes-whitelist-main] · [Khởi chạy trong `run_agent.py`][hermes-entry] · [Memory tool][hermes-memory] · [Skill manager][hermes-skills] · [Prompt builder][hermes-prompt].

**Phạm vi sản phẩm đã chốt sau review.** Hai tài liệu đã cập nhật đăng nhập bằng liên kết qua email và gỡ nút Quên sở thích cùng các tiêu chí nghiệm thu phụ thuộc nút này. Các thao tác học và sửa sở thích tiếp tục đi qua adaptive store.

## 2. Task delegation, spawn và registry

| Cơ chế | Mã gốc | Điểm chốt cho PAPA |
|---|---|---|
| Giao việc của Hermes | `tools/delegate_tool.py` mô tả khi nào model gọi tool thường, khi nào giao tác vụ độc lập. Tool nhận mục tiêu và context, hỗ trợ nhóm mục tiêu độc lập. Child run trong `tools/delegate_tool_child_run.py` tạo agent con với context riêng và giới hạn tool. Cách chờ hay chạy nền phụ thuộc môi trường, cấp lồng nhau và khả năng chuyển kết quả về phiên. Tài liệu Hermes phân biệt giao đồng bộ và giao nền có completion delivery. | Home dùng một tool dispatch với đích từ danh sách domain đã đăng ký. Model chọn dựa vào nhiệm vụ; backend kiểm actor, đích, context và budget. Trong lượt, agent con trả kết quả có cấu trúc, Home tổng hợp. Giữ chính sách trên ở chỗ giao việc, tách khỏi việc chọn nguồn hoặc tool trong agent con. |
| `research_recipe` đang có | Shopping cấp một tool có handler cố định gọi RecipeAgent. Tool gọi trực tiếp và chờ kết quả trong lượt Shopping. Hermes có mẫu dùng agent con giới hạn phạm vi khi task cần xử lý riêng. | Phân loại đây là **delegation đồng bộ qua tool chuyên biệt**. Recipe là agent lồng của Shopping, không phải đích domain của Home. Cách hiện tại không cần child session riêng, subprocess, registry chạy nền hay luồng thông báo completion riêng. |
| Spawn và registry của OpenClaw | `sessions-spawn-tool.ts` là điểm gọi từ model. `subagent-spawn.ts` dựng và khởi chạy công việc của phiên con. Thư mục `src/agents/subagents/registry/` xử lý phần registry vòng đời của run con. | Ghi đúng mức sao chép. `queue-task.ts` mượn việc lưu trạng thái, hủy và gắn kết quả với run/job. `queue-task.ts` dùng handler theo nghiệp vụ, pg-boss và trạng thái nghiệp vụ. Kết quả hướng tới Hộp thư nếu đủ điều kiện, theo quyết định Q22 và không thêm message vào chat cũ. Cây `subagents/` của PAPA chứa định nghĩa agent theo miền, còn thư mục tên gần giống bên OpenClaw chứa phần runtime điều phối agent con. |
| Giao song song và phụ thuộc | Hermes mô tả fan-out khi mục tiêu độc lập và giao tuần tự khi bước sau dùng kết quả bước trước. Cơ chế điều phối và cách chờ phụ thuộc đường chạy. | Nếu hai nhánh trong cùng lượt cần thành công độc lập, định nghĩa outcome cho từng nhánh, deadline chung và kết quả một phần. Agent đang thiếu dữ kiện chỉ chặn việc thực sự phụ thuộc. Kiểm thử chế độ song song tại mức SDK/provider đã cài và chỉ hứa chạy nền cho loại việc mà nghiệp vụ thực sự cần chờ. |

Nguồn [Hermes `delegate_tool.py`][hermes-delegate] · [Hermes `delegate_tool_child_run.py`][hermes-child] · [Tài liệu delegation chính thức][hermes-delegate-docs] · [OpenClaw spawn tool][openclaw-spawn-tool] · [OpenClaw spawn implementation][openclaw-spawn] · [OpenClaw registry][openclaw-registry] · [PAPA `shopping-tools.ts`](../../src/backend/modules/agent/subagents/shopping/tools/shopping-tools.ts) · [PAPA `recipe-agent.ts`](../../src/backend/modules/agent/subagents/shopping/recipe-agent.ts).

**Phân biệt thư mục khi ghi nguồn.** `routing/` chọn agent theo ngữ nghĩa đã chốt của PAPA. Hàm `resolveAgentRoute` bên OpenClaw chọn theo cấu hình binding của channel, account và peer. Có thể học cách ghi lý do chọn đích và resolve ID, còn thuật toán phân loại ý định thuộc PAPA. Gateway/turn orchestration của OpenClaw có thể làm tham chiếu về ranh giới request, turn và worker. Các file chuyển thể trực tiếp phải ghi repo, commit và file nguồn. Các đường dẫn đối chiếu dưới đây có cả snapshot đã ghim và một số vị trí xem trực tiếp trên `main`, được phân biệt bằng nhãn nguồn. [OpenClaw routing][openclaw-routing] · [OpenClaw gateway turn][openclaw-turn] · [MIT Hermes][hermes-license] · [MIT OpenClaw][openclaw-license]


## 3. Đối chiếu runtime với đúng bản AI SDK `6.0.336`

Bản đã cài trong workspace cùng phiên bản với `package.json`. Các số dòng bên dưới trỏ vào mã TypeScript nhúng trong `node_modules/ai/dist/index.js.map`, theo `sources` và `sourcesContent`. Có thể lặp lại bằng cách mở source map trong Node và tìm basename tương ứng. [Gói ai@6.0.336](https://www.npmjs.com/package/ai/v/6.0.336)

| Cơ chế | Kết quả kiểm source | Tác động đến thiết kế |
|---|---|---|
| Ai sở hữu vòng model–tool | `agent/tool-loop-agent.ts:86,148,170` đặt mặc định 20 bước rồi gọi `generateText` hoặc `streamText` một lần. `generate-text/generate-text.ts:1226` và `generate-text/stream-text.ts:2422` quyết định có gọi model thêm khi tool client đã trả đủ output hoặc có kết quả provider đang chờ, đồng thời kiểm `stopWhen`. | Mỗi agent có đúng một vòng SDK đang điều khiển lần chạy của chính nó. Home gọi Shopping, Shopping gọi Recipe thì các vòng lồng nhau có chủ sở hữu riêng. Lớp Harness bọc mỗi lần chạy bằng policy, budget, trace và quản lý kết quả. |
| Kiểm trước và trong bước | `prepareStep` trong `generate-text.ts:725` và `stream-text.ts:1812` cho phép đổi danh sách tool, tool choice hoặc ngữ cảnh bước sau. SDK truyền `abortSignal` tới `execute` qua `execute-tool-call.ts:116`. | `stopWhen` kiểm ở ranh giới bước. Giới hạn số lần đọc, quyền, deadline connector và chống lặp cần kiểm ở wrapper hoặc lúc tool bắt đầu. Cancel chỉ có tác dụng tới connector nếu connector sử dụng signal. Các ngân sách của Home, Shopping và Recipe phải chia sẻ hạn mức theo lượt nếu muốn giới hạn toàn cây. |
| Song song và stream | `generate-text.ts:1404` dùng `Promise.all` cho các tool call cùng bước. `run-tools-transformation.ts:207–265` theo dõi các tool còn đang chạy và phát từng output đã xong. `stream-text.ts:2422` chờ điều kiện đầy đủ output trước bước model tiếp theo. | Hai tool call cùng bước có thể chạy đồng thời. Nếu một `delegate` tool nhận mảng nhiều nhiệm vụ và gom toàn bộ đầu ra rồi mới trả, SDK chỉ thấy một tool result. Khi cần thẻ từng nhánh ngay lúc xong, dùng từng tool call có kết quả độc lập hoặc phát data part có `taskId` từ chính handler của batch. |
| Phục hồi | Các nhánh tiếp tục ở trên ghép tool outcome vào bộ nhớ lần gọi. API của `ToolLoopAgent` nhận input và signal của lần chạy hiện tại. | Restart cần khởi động lượt mới từ snapshot đã lưu hoặc chạy lại job đã đăng ký. Tách reload giao diện, nối stream, khôi phục nghiệp vụ và chạy lại suy luận thành các ca nghiệm thu độc lập. |

**Chỗ từng chồng lấn và cách đã đồng bộ.** Thiết kế Agent Home §3.1 giao vòng lặp cho SDK và §3.3 giới hạn phục hồi ở job nghiệp vụ. Bản Harness trước khi đồng bộ mô tả mỗi bước gọi model để chọn một action có schema và liệt kê bảng trạng thái bền của agent. Nếu triển khai hai mô tả cùng lúc, dễ gọi model hai lần cho cùng quyết định và tạo hai nơi ghi checkpoint. Harness đã cập nhật theo hai phạm vi.

- **Lượt trực tiếp.** `home-chat.mjs → ToolLoopAgent → tool/handler`. Các hành vi `read`, `delegate`, `propose` là tool hoặc output có schema trong vòng SDK. `ask` và `finish` là kết quả của lượt. `wait` chỉ thành công khi module nghiệp vụ trả mã đăng ký công việc đã lưu.
- **Việc nghiệp vụ nền.** Worker claim, đọc lại hồ sơ và quyền, ghi kết quả hoặc trạng thái đối chiếu, rồi phát tin đủ điều kiện vào Hộp thư và cập nhật Ops. Xem xét state machine tổng quát, lease/fencing và checkpoints model khi có UC cần tiếp tục một run tự trị dài qua nhiều lần thực thi. Định nghĩa rõ điều kiện chuyển giai đoạn trước khi thêm migration.
- **Thao tác đã duyệt.** Giữ một chủ sở hữu nghiệp vụ cho mỗi lệnh và khóa idempotency riêng. Nếu mất kết nối sau lúc provider có thể đã nhận lệnh, đọc lại trạng thái bên ngoài theo contract của provider trước khi quyết định retry.

**Ca thử chốt hợp đồng.** A và B là hai nhiệm vụ độc lập, A ra thẻ trong khi B còn chạy, B hết thời gian thì A vẫn hiển thị. C cần dữ kiện của A chỉ chạy sau A. Mô phỏng đóng tab giữa lượt trực tiếp và kill/restart sau khi lưu một watch. Giỏ phục hồi theo revision và checkpoint của Shopping, watch phát đúng một tin sau retry. Thử thêm abort trong lúc connector đang đọc và retry cùng idempotency key ở ca lệnh đã duyệt.



**Đường đang chạy ở checkout `codex/dev-test-shopping-agent-refactor@2df1d18`.** `app.ts` nối `registerChat(app, shopping.handleChat)`; khi bật AI, Shopping được dựng qua `createShoppingRuntime`. Shopping có `ToolLoopAgent` với giới hạn 14 bước, `prepareStep` nạp lại goal/evidence và signal truyền vào stream. Recipe có giới hạn 6 bước và có thể dừng sớm khi công thức đổi. `research_recipe` có thể cập nhật `activeGoal`, binding và công thức của lượt Shopping. Giữ các thao tác phụ thuộc hoặc cùng cập nhật state Shopping theo thứ tự. Chỉ fan-out những nhánh độc lập với state dùng chung. Khi nhập vào main, Home cần sở hữu một route và gọi runtime qua adapter; kiểm contract request ID, revision và artifact, vì việc chuyển file không tự nối lại entry point. [Startup](../../src/backend/app.ts) · [Shopping loop](../../src/backend/modules/agent/subagents/shopping/shopping-agent.ts) · [Tool Shopping](../../src/backend/modules/agent/subagents/shopping/tools/shopping-tools.ts) · [Recipe loop](../../src/backend/modules/agent/subagents/shopping/recipe-agent.ts)

**Hai định danh độc lập khi chạy nền.** Dùng `taskId` để theo dõi nhánh của lượt Home và `jobId` hoặc khóa nghiệp vụ cho việc đã lưu. OpenClaw trả `accepted` sau khi launch và đăng ký run con. Với PAPA, kết quả tool đăng ký job cho biết công việc đã được lưu, còn worker công bố kết quả nghiệp vụ sau. Nếu job tiến đến trạng thái đủ điều kiện nhắn, ghi thay đổi và gọi `publishNotice` cùng giao dịch theo spec repo; dùng cùng khóa chống trùng khi retry. [OpenClaw spawn lifecycle](https://github.com/openclaw/openclaw/blob/main/src/agents/subagents/spawn/subagent-spawn.ts) · [Contract Hộp thư của repo](../SPEC-TRIEN-KHAI.md)


## 4. Dẫn đúng file OpenClaw theo trách nhiệm

| Phần PAPA | Source OpenClaw | Quyết định đóng gói |
|---|---|---|
| `home-chat.mjs` và lifecycle vào lượt | [`server-methods/agent-run-handler.ts`](https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/gateway/server-methods/agent-run-handler.ts), [`agent-turn/agent-turn-service.ts`](https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/gateway/agent-turn/agent-turn-service.ts) | Tham khảo tách admission, session, dedupe, dispatch và delivery. Handler là điểm vào. Với Fastify, kiểm principal, conversation và request ID trước khi mở stream hoặc gọi model. |
| `harness/runtime.ts`, `trace.ts`, giới hạn lặp | [`embedded-agent-runner/run.ts`](https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/embedded-agent-runner/run.ts) xuất lại từ [`run-orchestrator.ts`](https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/embedded-agent-runner/run-orchestrator.ts). [`packages/agent-core/src/agent-loop.ts`](https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/packages/agent-core/src/agent-loop.ts) mới chứa `runAgentLoop`, event và chặn lặp trước khi chạy batch. | Dùng AI SDK cho loop. Nếu muốn mượn OpenClaw, tham khảo điểm kiểm trước dispatch và event lifecycle. Quy tắc PAPA “hai lần trùng truy vấn, cùng revision và cùng kết quả” cần triển khai bằng dữ liệu miền, vì kiểm lặp sau khi thấy kết quả khác với đếm tool call trước dispatch. |
| `routing/scope.ts` | [`resolveAgentRoute`](https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/routing/resolve-route.ts) chọn agent/session từ các binding như channel, account, peer, role. | Tham khảo thứ tự ưu tiên cho entry point và giới hạn scope bằng code. `routing/home-agent.ts` dùng LLM chọn miền bên trong tập đã cho phép. |
| `run-subagent.ts`, registry, `queue-task.ts` | [`sessions-spawn-tool.ts`](https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/tools/sessions-spawn-tool.ts) gọi [`spawnSubagentDirect`](https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/subagents/spawn/subagent-spawn.ts), có bước tạo child session và bàn giao launch. [Registry của subagent](https://github.com/openclaw/openclaw/tree/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/subagents/registry) theo dõi run đã mở. | Danh mục handler cố định (`domain → handler`), danh mục tool (`schema → execute`) và registry trạng thái run là ba trách nhiệm. PAPA cần hai danh mục đầu. Với Recipe giữ kết quả inline. Với watch, hẹn và đối soát, đọc trạng thái từ job/hồ sơ và đưa cập nhật vào Hộp thư. Ghi `queue-task.ts` là triển khai PAPA trên pg-boss, lấy ý tưởng theo dõi vòng đời từ OpenClaw. |


## 5. Cây file cần chốt trước khi ghép

```text
agent/
├─ home-chat.mjs                   # Fastify, admission, stream, lưu lượt
├─ routing/
│  ├─ scope.ts                     # Các đích hợp lệ theo entry point và quyền
│  └─ home-agent.ts                # ToolLoopAgent chọn trả lời, hỏi, giao việc
├─ harness/
│  ├─ runtime.ts                   # Bọc SDK, model, budget và AbortSignal
│  └─ trace.ts                     # Event của lượt, tool và công việc
├─ delegation/
│  ├─ delegate-tool.ts             # Schema cho model gọi, tham khảo Hermes
│  ├─ run-subagent.ts              # Handler theo miền, truyền quyền và ngữ cảnh
│  └─ queue-task.ts                # Adapter đăng ký job nghiệp vụ trên pg-boss
├─ adaptive/
│  ├─ review-signals.ts            # Dịch hai bộ tín hiệu từ Hermes
│  ├─ background-review.ts         # Chọn prompt và chạy review nền
│  └─ tools/                       # Ghi memory và skill qua hai tool có quyền riêng
└─ subagents/                      # Định nghĩa agent theo miền
```

Đây là cây các file liên quan trực tiếp đến audit. Domain service, repository nghiệp vụ và handler ghi giữ ở module sở hữu quy tắc. Giữ checkpoint giỏ ở Shopping. Giữ quyền ghi preference ở module preferences, và dùng context builder để nạp preference đã chấp nhận. [Cây Agent Home §3](../agent-home-design.md#3-cây-file-chi-tiết-của-agent-home) · [Cây Harness §8](../agentic-harness.md#8-cấu-trúc-thư-mục-khởi-tạo)

**Curator là việc riêng.** Hermes `agent/curator.py` xét tuổi và lần sử dụng skill khi agent rảnh. Nó có lịch riêng, chuyển trạng thái như archive và tùy chọn gom skill bằng model. Review sau một lượt khó và bảo trì kho skill theo thời gian có trigger và quyền khác nhau. Chỉ thêm module curator khi sản phẩm cần đo vòng đời skill và phục hồi bản archive. [Hermes `agent/curator.py`](https://github.com/NousResearch/hermes-agent/blob/main/agent/curator.py)

**Hermes phân biệt báo kết quả và tiếp tục chạy child.** Upstream có bản ghi bền cho child và đường tiếp tục, nhưng tự chạy lại sau restart là tính năng bật riêng, mặc định tắt. PAPA cần phục hồi watch hoặc job nghiệp vụ từ PostgreSQL, rồi phát tin đủ điều kiện vào Hộp thư. Thiết kế hiện tại chưa cam kết tiếp tục chính xác một lượt model bị ngắt giữa bước. [Hermes `delegate_tool.py`][hermes-delegate] · [Cơ chế tự tiếp tục child](https://hermes-agent.nousresearch.com/docs/user-guide/features/delegation#automatic-resume-delegationauto_resume-opt-in)

**Thứ tự đóng các mục review.**

1. Đã đồng bộ chủ sở hữu vòng SDK và phạm vi phục hồi ở Harness §4, §7, §8 theo Agent Home §3.1 và §3.3.
2. Chốt contract từng nhánh đi qua `run-subagent.ts`, hai việc độc lập, một việc phụ thuộc, lỗi riêng từng nhánh và một kết quả nền qua Hộp thư.
3. Chốt trigger review cuối lượt và quyền từng mode. Kiểm `none`, `memory`, `skill`, `both`, replay cùng turn ID, xung đột preference và skill, và lượt thất bại hoặc bị hủy.
4. Dẫn nguồn theo mức sử dụng. Hành vi chuyển trực tiếp từ Hermes ghi rõ commit, symbol, test và giữ notice theo giấy phép nếu chuyển mã. Runtime, routing theo ý định, job nghiệp vụ và đưa kết quả vào Inbox là phần ghép riêng của PAPA.

Phạm vi xác minh gồm hai tài liệu thiết kế, mã PAPA đang có trong checkout, mã nguồn upstream trên GitHub và source map bản AI SDK đã cài. Các ca nghiệm thu trên là đề xuất chạy khi triển khai.

[hermes-context]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/turn_context.py
[hermes-signals]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/review_signals.py
[hermes-finalizer]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/turn_finalizer.py
[hermes-review]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/background_review.py
[hermes-finalizer-main]: https://github.com/NousResearch/hermes-agent/blob/main/agent/turn_finalizer.py#L584-L609
[hermes-whitelist-main]: https://github.com/NousResearch/hermes-agent/blob/main/agent/background_review.py#L1129-L1169
[hermes-entry]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/run_agent.py
[hermes-memory]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/tools/memory_tool.py
[hermes-skills]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/tools/skill_manager_tool.py
[hermes-prompt]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/prompt_builder.py
[hermes-delegate]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/tools/delegate_tool.py
[hermes-child]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/tools/delegate_tool_child_run.py
[hermes-delegate-docs]: https://hermes-agent.nousresearch.com/docs/user-guide/features/delegation
[hermes-license]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/LICENSE
[openclaw-spawn-tool]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/tools/sessions-spawn-tool.ts
[openclaw-spawn]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/subagents/spawn/subagent-spawn.ts
[openclaw-registry]: https://github.com/openclaw/openclaw/tree/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/subagents/registry
[openclaw-routing]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/routing/resolve-route.ts
[openclaw-turn]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/gateway/agent-turn/agent-turn-service.ts
[openclaw-license]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/LICENSE
