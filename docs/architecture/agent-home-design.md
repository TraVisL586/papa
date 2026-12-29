# PAPA · Thiết kế Agent Home và cấu trúc mã nguồn

**Thiết kế triển khai Agent Home.** Tài liệu ghi cây thư mục đích, nhiệm vụ từng file và nguồn phần mã dự kiến chuyển thể. Các file mới trong cây là thiết kế, chưa phải code đã triển khai. Nền ghép là `main@5c6ab62`. Khi chuẩn bị PR, lấy bản Home và chuỗi migration ở nền mới rồi đối chiếu phần Shopping Direct Runtime cần ghép.

## 1. Quyết định đã chốt

- **Một service ứng dụng.** React, Fastify và worker pg-boss chạy chung một service từ cùng Docker image. PostgreSQL chạy riêng. AI SDK đang ở phiên bản `6.0.336`.
- **Đăng nhập tài khoản PAPA bắt buộc.** Người dùng xác minh tài khoản bằng liên kết đăng nhập gửi qua email. Người dùng/demo reviewer đều xem được Ops Mode cho tài khoản của mình, cùng một trải nghiệm và không có vai trò quản trị trong app.
- **Agent Home điều phối.** LLM có thể tự trả lời, hỏi lại hoặc chia việc cho Shopping, Cá nhân, Workshop và Tài chính. Việc độc lập có thể chạy song song và hiện từng phần khi xong. Việc có phụ thuộc chạy nối tiếp.
- **Hai kiểu chạy.** Recipe trả kết quả trong lượt Shopping. Việc cần đợi nguồn hoặc mốc thời gian ở Mua sắm, Tài chính và Cá nhân được lưu và chạy nền. Đóng tab hoặc restart vẫn giữ việc đã đăng ký. Khi có kết quả đủ điều kiện, worker phát tin vào Hộp thư và cập nhật Ops.
- **Hộp thư nhận kết quả nền.** Tin mở đúng hồ sơ và giữ căn cứ lúc phát. Khi mở lại, module kiểm dữ kiện mới. Push gửi theo điều kiện của từng luồng khi đến lúc cần nhắc. ChatHome tiếp tục stream kết quả của lượt trực tiếp.
- **Adaptive có hai đầu ra.** LLM tự chọn học sở thích, cập nhật skill riêng của tài khoản, hoặc bỏ qua. Thay đổi skill dùng chung đi qua PR của đội. Không đưa quyền duyệt skill dùng chung vào Ops Mode của demo reviewer.

Mở worktree riêng cho nhánh tích hợp mới từ `origin/main` đã đồng bộ (tên đề xuất `main`). Đối chiếu các sửa đổi local của miền Cá nhân theo hành vi. Giữ một `POST /api/chat` do Home sở hữu, nhập Shopping Direct qua adapter, chạy ca Home → giỏ → reload trước khi dời thư mục ở PR riêng. Giữ chuỗi migration 001–014 của main và thêm migration mới theo số kế tiếp còn trống.

**Phạm vi UI đợt tích hợp.** Login, Home, Hộp thư và Ops dùng chung token màu, chữ, khoảng cách và component nút, thẻ, nhãn nguồn. UI ánh xạ trạng thái từ API: cùng một đề xuất phải hiện đúng “Chờ duyệt”, “Đã xử lý” hoặc “Hết hạn” ở mọi màn. Đặt token và component trong `frontend/src/shared/`, để logic nghiệp vụ ở từng feature. Tách thay đổi UI dùng chung thành PR có thể review riêng. Đợt refactor layout và chuyển toàn bộ màn cũ sang design system sẽ thực hiện sau khi A1/D1/I1 qua nghiệm thu.

**Quyết định còn giao module Workshop/Payments.** Chốt cách module Workshop và Payments xử lý khi provider có thể đã nhận lệnh nhưng PAPA chưa nhận được kết quả. Module sở hữu hồ sơ và trả trạng thái cho UI. Quyết định này không chặn chốt cây thư mục.

## 2. Cây thư mục toàn ứng dụng

Các file dưới `frontend/src/features/` là màn hoặc thành phần theo tính năng. Các thư mục dưới `backend/modules/` sở hữu API và dữ liệu hoặc một vai trò điều phối hoàn chỉnh. Bên trong `agent/`, thư mục chuyên môn chứa code hội thoại và tool, còn các module nghiệp vụ xử lý thay đổi trạng thái.

```text

├─ package.json, pnpm-lock.yaml
├─ Dockerfile, docker-compose.yml
├─ vite.config.ts, tsconfig.frontend.json, tsconfig.backend.json
├─ .env.example
├─ migrations/
│  ├─ migrate.mjs                      # Runner SQL có phiên bản hiện có
│  └─ *.sql                             # Thêm migration đã chốt theo thứ tự
├─ scripts/
│  └─ copy-build-skills.mjs             # Đóng gói tài nguyên skill khi build
├─ docs/
├─ test/
│  ├─ auth-login.local.mjs              # Liên kết đăng nhập qua email và cách ly tài khoản
│  ├─ agent-home.local.mjs             # Đề xuất ca Home, nhiều việc và stream
│  ├─ agent-completion.local.mjs       # Đề xuất ca job, chat và Hộp thư
│  ├─ adaptive-review.local.mjs         # Đề xuất ca học/ghi/đọc lại/hoàn tác
│  └─ migrations.local.mjs              # Bài kiểm migration hiện có
└─ src/
   ├─ frontend/
   │  ├─ public/sw.js                  # Push hiện có
   │  └─ src/
   │     ├─ main.tsx
   │     ├─ app/                       # App.tsx, AppShell.tsx
   │     ├─ features/
   │     │  ├─ auth/                   # LoginPage.tsx
   │     │  ├─ home/                   # ChatHome và tiến độ lượt trực tiếp
   │     │  ├─ inbox/                  # InboxPage, mở đúng noticeId
   │     │  ├─ ops/                    # OpsPage, việc của tài khoản
   │     │  ├─ shopping/
   │     │  ├─ appointments/
   │     │  ├─ workshop/
   │     │  ├─ repayments/ và wallet/
   │     │  └─ payments/
   │     └─ shared/                    # HTTP, chat text, design tokens và component dùng chung
   └─ backend/
      ├─ server.ts                     # Khởi động và đóng ứng dụng
      ├─ app.ts                        # Ghép các module và đăng ký API
      ├─ config/env.ts
      ├─ platform/
      │  ├─ auth/                      # routes, email-link, phiên, tài khoản
      │  ├─ jobs/                      # pg-boss và theo dõi việc chạy nền
      │  └─ transaction.mjs
      └─ modules/
         ├─ agent/                     # Agent Home và agent chuyên môn
         ├─ shopping/                  # Abby, giỏ, kiểm chi và watch
         ├─ appointments/              # Calendar, cuộc hẹn, tuyến và nhắc giờ
         ├─ workshop/                  # Pretix và hồ sơ đăng ký
         ├─ repayments/ và wallet/     # Đối soát, ví và sổ giao dịch
         ├─ payments/                  # Checkout, Stripe webhook và ghi nhận
         ├─ notifications/             # Hộp thư, đường mở hồ sơ và Push
         └─ ops/                       # API trình bày job của tài khoản
```

Chat Home và Hộp thư hiện ở `features/home/` và `features/inbox/`. Các thư mục auth, Ops, hạ tầng job, contracts, memory, delegation, adaptive và adapter Workshop đã được tạo để giữ vị trí trong Git. Xem [cây checkout hiện tại](../../README.md#cây-thư-mục-trên-nhánh-hiện-tại) để biết phần đã có code chạy.

## 3. Cây file chi tiết của Agent Home

```text
src/backend/modules/agent/
├─ home-chat.mjs
├─ mcp/abby.mjs                       # Đăng ký tool Abby dùng chung
├─ routing/
│  ├─ home-agent.ts
│  ├─ scope.ts
│  └─ instructions.ts
├─ contracts/
│  └─ agent-turn.ts
├─ context/
│  ├─ home-context.ts
│  └─ handoff.ts
├─ memory/
│  ├─ conversation-repository.ts
│  ├─ preferences-repository.ts
│  └─ skills-repository.ts
├─ harness/
│  ├─ runtime.mjs
│  ├─ budget.ts
│  └─ trace.mjs
├─ delegation/
│  ├─ delegate-tool.ts
│  ├─ run-subagent.ts
│  └─ queue-task.ts
├─ adaptive/
│  ├─ review-signals.ts
│  ├─ background-review.ts             # Worker, prompt và danh sách tool
│  └─ tools/
│     ├─ memory-tool.ts
│     └─ skill-manage-tool.ts
└─ subagents/
   ├─ shopping/
   │  ├─ shopping-runtime.ts
   │  ├─ shopping-agent.ts
   │  ├─ shopping-models.ts
   │  ├─ recipe-agent.ts
   │  ├─ instructions.ts
   │  ├─ context/
   │  │  ├─ checkpoint.ts
   │  │  ├─ shopping-context.ts
   │  │  ├─ shopping-evidence.ts
   │  │  ├─ shopping-goal.ts
   │  │  └─ shopping-turn.ts
   │  ├─ tools/shopping-tools.ts
   │  ├─ decisions/
   │  │  ├─ catalog-result.ts
   │  │  └─ tool-advice.ts
   │  └─ mcp/
   │     ├─ client.ts
   │     ├─ localhost.mjs
   │     └─ servers/recipe.mjs, market.mjs
   ├─ personal/
   │  ├─ home-calendar.mjs
   │  ├─ calendar-model.mjs
   │  ├─ appointment-turn.mjs
   │  └─ tools/read-travel-plan.mjs
   ├─ workshop/
   │  └─ adapter.ts
   └─ finance/
      ├─ repayment.mjs
      └─ mcp/repayment.mjs
```

**Cách đọc bản đồ nguồn ở phần sau**

| Nhãn | Nghĩa |
|---|---|
| **Dịch logic** | Dự kiến chuyển thuật toán, điều kiện hoặc contract cụ thể từ Python sang TypeScript, kèm test đối chiếu. |
| **Tham khảo** | Dùng source để chọn cách phân trách nhiệm hoặc vòng đời. File PAPA được viết cho contract của app. |
| **Dùng lại** | Code có trong PAPA hoặc nhánh tích hợp, sau đó sửa interface hoặc chuyển vị trí. |
| **Viết mới** | Chức năng đặc thù PAPA, dùng SDK và module hiện có khi phù hợp. |

### 3.1 Điểm vào, router và runtime

Đường dẫn đích trong bảng này tính từ `src/backend/modules/agent/`.

| File đích | Nguồn và cách chuyển | Trách nhiệm |
|---|---|---|
| `home-chat.mjs` | **Dùng lại** [Home trên main][main-home]. **Tham khảo** [OpenClaw agent-run-handler.ts][oc-handler]. | Sở hữu `POST /api/chat`. Nhận account từ auth, đọc trạng thái, gọi Home Agent, stream và lưu kết quả. Tách thời gian giữ kết nối DB khỏi thời gian chờ model/tool. |
| `routing/home-agent.ts` | **Viết mới** trên [AI SDK ToolLoopAgent][ai-loop]. **Tham khảo** mô tả giao việc trong [Hermes delegate_tool.py][h-delegate]. | Agent Home có quyền trả lời, hỏi hoặc gọi agent theo danh sách đã cấp. Home nhận các kết quả có cấu trúc để ghép câu trả lời. |
| `routing/scope.ts` | **Dùng lại** [chat-routing.ts hiện có](../src/backend/modules/agent/routing/scope.ts). **Tham khảo** cách chọn binding rõ ràng của [OpenClaw resolve-route.ts][oc-route]. | Xử lý các lối vào rõ ràng và giới hạn danh sách agent hợp lệ. PAPA chọn miền từ câu hỏi và ngữ cảnh. |
| `routing/instructions.ts` | **Viết mới** theo hành vi đã chốt. [Hermes delegate_task][h-delegate] là mẫu hướng dẫn model. | Một mục tiêu dùng nhiều nguồn vẫn có thể giao một agent. Việc độc lập được giao song song. Việc phụ thuộc đợi kết quả bước trước. Câu hỏi làm rõ chỉ chặn nhánh thiếu dữ kiện. |
| `contracts/agent-turn.ts` | **Viết mới** bằng TypeScript và schema hiện có của app. | Định nghĩa đầu vào giao việc, kết quả, lỗi, thẻ và sự kiện tiến độ. Dữ kiện quyền đến từ server. |
| `harness/runtime.mjs` | **Dùng lại** `runtime.mjs` của miền Cá nhân, [ai-provider.ts](../src/backend/modules/agent/harness/ai-provider.ts) và AI SDK. **Tham khảo** [OpenClaw run-orchestrator.ts][oc-run]. | Chọn model theo vai trò, truyền signal, gọi `generate` hoặc `stream` và chuẩn hóa lỗi. `ToolLoopAgent` của AI SDK `6.0.336` sở hữu vòng model–tool của mỗi agent. Harness cấp policy, budget và trace quanh vòng đó. |
| `harness/budget.ts` | **Dùng lại** [budget.ts](../src/backend/modules/agent/harness/budget.ts). **Tham khảo** [Hermes conversation_loop.py][h-loop] về kiểm lượt và dừng lặp. | Dùng deadline chung cho Home và các lượt con, giới hạn bước theo vai trò. Tool đọc cần truyền signal xuống nguồn. |
| `harness/trace.mjs` | **Dùng lại** `agentTrace()` trong runtime module. **Tham khảo** lifecycle event của [OpenClaw agent-core][oc-loop]. | Gắn `traceId` từ Home tới agent, tool, job và Decision. Ops dùng trạng thái, thời gian và mã lỗi đã lọc. |

`Decision Model` trong Shopping tiếp tục tư vấn sau tra catalog mơ hồ theo code hiện có. Bản đầu để chính LLM Home quyết định giao việc. Sau khi có ca định tuyến khó và số đo, nhóm có thể thử Decision ở Home qua một adapter riêng. Quyết định đó chỉ thay cách chọn việc tại `routing/`.

### 3.2 Context và dữ liệu lưu lâu dài

| File đích | Nguồn và cách chuyển | Trách nhiệm |
|---|---|---|
| `context/home-context.ts` | **Dùng lại** [context.mjs](../src/backend/modules/agent/context/home-context.mjs). **Tham khảo** [Hermes turn_context.py][h-context]. | Nạp lịch sử giới hạn, luồng/hồ sơ đang mở và sở thích có liên quan. Trình duyệt chỉ cung cấp ID tham chiếu. Backend kiểm quyền trước khi nạp. |
| `context/handoff.ts` | **Viết mới** theo contract PAPA. **Tham khảo** cách Hermes chuyển nhiệm vụ và context tới agent con. | Truyền `requestId`, `traceId`, `conversationId`, chủ tài khoản và tham chiếu hồ sơ. Agent miền tự đọc dữ kiện cần thiết từ module gốc. |
| `memory/conversation-repository.ts` | **Dùng lại** query lịch sử Home và schema `013_agent_conversations.sql` trên [main][main-migrations]. **Tham khảo** [OpenClaw session-manager.ts][oc-session]. | Đọc/ghi lượt chat và focus cho hội thoại đang mở. Shopping giữ revision giỏ và checkpoint của mình. |
| `memory/preferences-repository.ts` | **Viết mới** trên PostgreSQL dựa vào contract ghi nhớ của [Hermes memory_tool.py][h-memory]. | Đọc và ghi sở thích của đúng tài khoản, lưu căn cứ tối thiểu và version hoặc trạng thái thay thế. |
| `memory/skills-repository.ts` | **Viết mới** trên PostgreSQL dựa vào cơ chế skill có phiên bản của thiết kế PAPA. [Hermes skill_manager_tool.py][h-skill] là nguồn tham khảo thao tác. | Áp dụng và hoàn tác skill riêng theo tài khoản. Hướng dẫn dùng chung do đội phát hành từ source qua PR. |

Giỏ, lịch hẹn, đơn, ví và đối soát là nguồn dữ kiện của module nghiệp vụ. Lịch sử hội thoại phục vụ câu hỏi tiếp theo. Tín hiệu hủy và các phần stream chưa hoàn tất sống trong lượt chạy. Giữ dữ liệu đủ cho job tiếp tục hoặc gửi lại kết quả qua PostgreSQL dứt điểm trước khi xác nhận hoàn thành.

### 3.3 Giao việc và chuyển kết quả nền vào Hộp thư

| File đích | Nguồn và cách chuyển | Trách nhiệm |
|---|---|---|
| `delegation/delegate-tool.ts` | **Tham khảo** tên, mô tả và shape mục tiêu từ [Hermes delegate_tool.py][h-delegate]. | Tool mà LLM Home gọi. Schema chỉ có đích đã đăng ký, nhiệm vụ và dữ kiện cần thiết. Code kiểm quyền và quyết định cách thực thi. |
| `delegation/run-subagent.ts` | **Dùng lại** đường gọi Recipe qua [shopping-tools.ts](../src/backend/modules/agent/subagents/shopping/tools/shopping-tools.ts). **Tham khảo** [OpenClaw subagent-spawn.ts][oc-spawn]. | Gọi handler gắn sẵn, truyền context, trace và phần budget còn lại. Shopping nhận kết quả Recipe trong cùng lượt. |
| `delegation/queue-task.ts` | **Viết mới** trên pg-boss. **Tham khảo** vòng đời của [OpenClaw sessions-spawn-tool.ts][oc-spawn-tool] và [registry][oc-registry]. | Ghi việc được phép chạy sau bằng loại job, chủ tài khoản, tham chiếu hồ sơ và khóa chống tạo trùng. Module nghiệp vụ đăng ký handler. Worker đưa kết quả đủ điều kiện vào Hộp thư qua [contract publishNotice](SPEC-TRIEN-KHAI.md#từng-luồng--hộp-thư). |

**Ranh giới với OpenClaw:** `sessions_spawn` là tool model gọi. Code spawn mở một lượt con. Registry ghi nhận runtime đã tạo lượt nào và còn đang chạy hay đã kết thúc. PAPA dùng handler cố định cho Recipe, pg-boss và bảng trạng thái nghiệp vụ cho việc nền. `queue-task.ts` là code PAPA trên pg-boss. OpenClaw cung cấp mẫu phân biệt lúc chấp nhận công việc và lúc có kết quả. Registry của OpenClaw theo dõi run có child session riêng, còn Ops đọc job và hồ sơ nghiệp vụ của PAPA.

**Đơn vị phục hồi là việc nghiệp vụ đã đăng ký.** Worker nạp lại quyền và hồ sơ trước khi chạy. Nếu có kết quả đủ điều kiện, ghi trạng thái nghiệp vụ và phát tin với cùng khóa khi retry. Một lượt model trực tiếp đang dở có thể báo gián đoạn và cho thử lại. Shopping tiếp tục dùng checkpoint có sẵn để giữ công thức, giỏ và dữ kiện đã chuẩn bị.

### 3.4 Phần adaptive dự kiến dịch từ Hermes

Đây là nhóm dịch sát nhất. Giữ nguyên ý nghĩa của các bước: **xét đến nhịp review → dựng bản chụp đã giới hạn → mở reviewer nền → cho model chọn memory, skill hoặc bỏ qua → chạy thao tác đã kiểm quyền → nạp kết quả ở lượt phù hợp tiếp theo**. Phần phát sinh từ Python thread, filesystem và profile của Hermes được thay bằng worker, repository và quyền tài khoản của PAPA.

| File đích | Source cụ thể | Phần dịch và điểm thay thế |
|---|---|---|
| `adaptive/review-signals.ts` | **Dịch logic** từ hai file [agent/turn_context.py][h-context] (`_tick_memory_nudge()`) và [agent/review_signals.py][h-signals] (`skill_review_due()`). **Tham khảo** [agent/turn_finalizer.py][h-finalizer] cho điểm kiểm cuối lượt. | Đầu lượt, nhịp memory đếm lượt người dùng theo `memory.nudge_interval` khi có store và tool memory. Cuối lượt, nhịp skill xét số vòng có gọi tool theo `skills.creation_nudge_interval` và kiểm có `skill_manage`. Gom hai cờ thành `none`, `memory`, `skill` hoặc `both`. |
| `adaptive/background-review.ts` | **Dịch logic** từ [agent/background_review.py][h-review]. **Tham khảo** [_spawn_background_review() trong run_agent.py][h-entry] cho cách khởi chạy ngoài lượt chính. | Worker pg-boss nạp bản chụp đã giới hạn, chọn prompt theo hai cờ, cấp tool theo policy PAPA, chạy reviewer với budget và ghi trace. Prompt memory, skill và kết hợp đặt cùng worker vì cùng phụ thuộc vào phạm vi của job. |
| `adaptive/tools/memory-tool.ts` | **Chuyển thể thao tác và kiểm đầu vào** từ [tools/memory_tool.py][h-memory]. | Ghi sở thích có cấu trúc qua repository. Thay thế giá trị suy ra dùng bản ghi mới có version và bằng chứng. Sở thích tường minh do người dùng sửa. Hermes tự động stage `patch`/`remove` trong review nền để duyệt. Kiểm kiểu, phạm vi tài khoản, phiên bản và căn cứ trước khi gọi repository. Hermes ghi file profile. PAPA ghi dữ liệu có cấu trúc trong PostgreSQL. |
| `adaptive/tools/skill-manage-tool.ts` | **Chuyển thể thao tác và quy tắc đọc trước khi sửa** từ [tools/skill_manager_tool.py][h-skill]. | Đọc skill hiện hành, tạo bản mới hoặc cập nhật một phần theo ID và version. Reviewer có thể tự áp dụng phiên bản **riêng của tài khoản** trong phạm vi đã cấp. Bản phát hành dùng chung được duyệt qua PR. |

**Đường gọi.** Khi lượt hoàn tất và đã lưu, đường xử lý cuối lượt dùng các tín hiệu đã tính để quyết định enqueue. `none` kết thúc tại đây. Nếu memory và skill cùng đến nhịp, enqueue một job `both`. `background-review.ts` chọn prompt và giới hạn quyền ghi theo mode PAPA: `memory` ghi preference, `skill` ghi skill riêng, `both` cấp cả hai. Hermes cho phép cả memory và skills ở dispatch khi cờ memory bật và profile có memory. Hai bộ đếm quyết định lúc review. LLM quyết định điều gì đáng lưu và có thể bỏ qua. Tool ghi tiếp tục kiểm quyền và phiên bản theo tài khoản.

**Nguồn hỗ trợ, chưa cần file riêng.** [Hermes prompt_builder.py][h-prompt] hướng dẫn nạp memory phù hợp vào context. Áp dụng vào `context/home-context.ts` và `handoff.ts`. [Hermes curator.py][h-curator] xử lý bảo trì thư viện skill và có cơ chế hợp nhất theo cấu hình. Xem xét tách `adaptive/curator.ts` khi có ca bảo trì nhiều skill.

**Ca B.** Các sự kiện xác nhận lựa chọn gợi ra một sở thích, chẳng hạn chi nhánh hoặc cách di chuyển. Reviewer tự quyết định dữ kiện có đủ để lưu hay nên bỏ qua. Lượt sau chỉ agent liên quan nhận sở thích đó. Yêu cầu rõ ở lượt hiện tại có ưu tiên cao hơn sở thích suy ra.

**Ca C.** Reviewer thấy cách tra SKU hiệu quả hơn qua một lượt người dùng sửa hoặc qua kết quả công cụ. Nó có thể cập nhật skill riêng của tài khoản, ghi version trước–sau và ca nguồn. Ví dụ đổi cách tìm tên sản phẩm trong catalog. Tập quyền của agent và các luật giao dịch vẫn do backend cấp và kiểm.

### 3.5 File của từng agent chuyên môn

| Luồng | File đích trong `subagents/` | Nguồn và trách nhiệm |
|---|---|---|
| **Shopping** | `shopping/shopping-runtime.ts`, `shopping/shopping-agent.ts`, `shopping/shopping-models.ts` | **Dùng lại** runtime trực tiếp tại [shopping-runtime.ts](../src/backend/modules/agent/subagents/shopping/shopping-runtime.ts). Shopping dùng AI SDK để chọn tool. |
| **Recipe** | `shopping/recipe-agent.ts`, `shopping/instructions.ts` | **Dùng lại** [RecipeAgent](../src/backend/modules/agent/subagents/shopping/recipe-agent.ts) và phần hướng dẫn từ nhánh hiện tại. Chỉ Shopping gọi qua `research_recipe`. |
| **Tool Shopping** | `shopping/context/`, `shopping/tools/shopping-tools.ts`, `shopping/decisions/`, `shopping/mcp/` | **Dùng lại** checkpoint, schema tool, tư vấn catalog và MCP đang chạy. Đối chiếu code cũ trước khi bỏ ProductAgent hoặc đường MCP trùng. |
| **Personal** | `personal/home-calendar.mjs`, `calendar-model.mjs`, `appointment-turn.mjs`, `tools/read-travel-plan.mjs` | **Dùng lại** `home-calendar.mjs`, phần Calendar trong `home-model.mjs`, `appointment-turn.mjs` và `skills/personal-calendar.mjs` từ [main][main-agent]. Phần đọc OAuth, tuyến và hồ sơ vẫn gọi qua `modules/appointments/`. Chốt khi nào tách file Calendar khỏi model Home để giảm xung đột ghép. |
| **Workshop** | `workshop/adapter.ts` | **Viết mới** lớp đọc mỏng trước `modules/workshop/service.mjs` của module Workshop trên `origin/main`. Tra sự kiện hoặc trạng thái đăng ký. Xác nhận đặt chỗ và checkout đi qua API nghiệp vụ. |
| **Finance** | `finance/repayment.mjs`, `finance/mcp/repayment.mjs` | **Dùng lại** [điểm hỏi hồ sơ](../src/backend/modules/agent/subagents/finance/repayment.mjs) và [MCP đọc hồ sơ](../src/backend/modules/agent/subagents/finance/mcp/repayment.mjs). Luồng hỏi ví và kiểm chi dùng output từ module ví/Shopping. |

## 4. Auth, job, thông báo và Ops Mode

| File đích | Nguồn và việc cần làm |
|---|---|
| `src/backend/platform/auth/routes.ts` | **Viết mới** các điểm bắt đầu đăng nhập, callback, đọc phiên và đăng xuất. Xác minh liên kết gửi qua email trước khi cấp phiên đăng nhập. |
| `src/backend/platform/auth/email-link.ts` | **Viết mới** phần gửi liên kết, lưu mã dạng băm với hạn dùng cho đăng nhập. Tiêu thụ mã một lần bằng thao tác nguyên tử, giới hạn tần suất gửi. |
| `src/backend/platform/auth/session.ts` và `account-repository.ts` | **Dùng lại** cách phát cookie phía server từ [guest.mjs](../src/backend/platform/guest.mjs) ở mức cơ chế, thay định danh khách bằng phiên đăng nhập và lookup tài khoản. Hai phiên đăng nhập khác nhau của cùng tài khoản truy cập cùng hồ sơ. |
| `src/backend/platform/jobs/queue.ts` | **Dùng lại** phần nối pg-boss hiện nằm trong [notifications/routes.mjs](../src/backend/modules/notifications/routes.mjs) khi tái tổ chức. Đăng ký handler sau khi khởi tạo DB và kiểm migration. |
| `src/backend/platform/jobs/job-repository.ts` | **Viết mới** chỉ cho phần trạng thái Ops và khả năng tra job mà pg-boss hoặc hồ sơ hiện có chưa đủ. Lưu mã job, `userId`, nhánh nghiệp vụ, trạng thái và mã lỗi gọn. |
| `src/backend/modules/ops/routes.ts` | **Viết mới** API xem job của tài khoản đang đăng nhập. Lấy `userId` từ phiên backend. Ops phân biệt **việc đã chạy xong** và **đã có tin trong Hộp thư**. Ca đạt điều kiện im lặng có thể hoàn tất mà không phát tin. |
| `src/backend/modules/notifications/routes.mjs` | **Dùng lại** contract Hộp thư và kiểm quyền. Mỗi tin mở đúng hồ sơ nghiệp vụ. Push theo điều kiện của luồng, sau khi thông báo đã được lưu. |
| `src/frontend/src/features/auth/LoginPage.tsx` | **Viết mới** màn nhập email và yêu cầu gửi liên kết đăng nhập. Sau xác minh đi vào Home. |
| `src/frontend/src/features/home/ChatHome.tsx`, `chat-client.ts` | **Dùng lại** [ChatHome.tsx](../src/frontend/src/features/home/ChatHome.tsx) và code stream Shopping khi ghép Home. Hiện câu trả lời, thẻ và tiến độ của tác vụ trong lượt trực tiếp. |
| `src/frontend/src/features/inbox/InboxPage.tsx` | **Dùng lại** [InboxPage.tsx](../src/frontend/src/features/inbox/InboxPage.tsx) đã tách từ App. Nối thao tác mở thông báo theo `noticeId` khi triển khai Ops. |
| `src/frontend/src/features/ops/OpsPage.tsx` | **Viết mới** danh sách việc đang chờ, chạy, hoàn tất hoặc lỗi. Phản ánh đã có tin, hoàn tất im lặng hoặc gặp lỗi khi phát tin theo dữ liệu sẵn có. Link về Hộp thư khi có tin. Dừng theo dõi qua API nghiệp vụ tương ứng. |

**Đăng nhập và quyền sở hữu.** Người dùng đăng nhập bằng liên kết gửi qua email. Liên kết có hạn và dùng một lần. Mỗi email đã xác minh thuộc một tài khoản. `user_id` nội bộ sở hữu chat, hồ sơ, ví, job, Hộp thư và sở thích trên nhiều thiết bị. Quyền Google Calendar được cấp riêng khi dùng tính năng. Đọc Gmail là tích hợp riêng của một UC tương lai. Đề xuất dùng UUID tài khoản làm chủ sở hữu ở các module đang nhận `recipient`, sau khi kiểm FK. Dữ liệu guest của bản thử cũ không tự nhập vào tài khoản mới. Model nhận dữ kiện cần cho tác vụ theo quyền đã kiểm.

**Cập nhật giao diện.** Client tiếp tục stream lượt chat trực tiếp. Hộp thư và Ops tải dữ liệu đã commit qua API. Việc nền chỉ tạo tin trong Hộp thư, kể cả khi người dùng tạo việc từ ChatHome.

### Các file nghiệp vụ giữ nguyên chủ sở hữu

Các nhóm dưới đây đều **dùng lại code PAPA**. Thêm entry point đọc cần cho adapter nếu service hiện tại chỉ xuất route HTTP.

| Thư mục trong `backend/modules/` | File nền và nhiệm vụ |
|---|---|
| `shopping/` | `routes.mjs`, `journey.mjs` giữ giỏ và hành động từ UI. `abby.mjs`, `stock.mjs` đọc nguồn. `watches.mjs` kiểm điều kiện và phát tín hiệu. `spend-check.mjs` thực hiện phép kiểm chi. |
| `appointments/` | `routes.mjs`, `cases.mjs` giữ API và hồ sơ. `google-calendar.mjs` giữ tích hợp Calendar. `travel.mjs`, `meeting-preparation.mjs` chuẩn bị phương án. `voice.mjs` giữ đường nhắc giọng nói hiện có. |
| `workshop/` | `routes.mjs`, `service.mjs`, `pretix.mjs` trên `origin/main` giữ đăng ký, hồ sơ và kết nối Pretix. |
| `repayments/` | `routes.mjs`, `reconcile.mjs`, `demo.mjs` giữ hồ sơ, đối soát và dữ liệu demo. |
| `wallet/` | `routes.mjs`, `ledger.mjs`, `payments.mjs` giữ ví, sổ giao dịch và dữ liệu khoản chi đã xác minh. |
| `payments/` | `routes.mjs`, `service.mjs` giữ Stripe Checkout và xác minh webhook. |
| `notifications/` | `routes.mjs` giữ đăng ký loại hồ sơ, phát tin, kiểm quyền mở tin và Web Push. |

## 5. Contract và dữ liệu cần lưu

Đây là thiết kế dữ liệu logic để chốt quyền sở hữu và đường chạy. Tên bảng cuối cùng phụ thuộc vào các migration đã có trên nhánh nền và môi trường deploy.

| Dữ liệu | Phần sở hữu | Vì sao cần giữ |
|---|---|---|
| Tài khoản, email, mã đăng nhập một lần và phiên đăng nhập | `platform/auth/` | Nhận ra cùng người qua hai thiết bị, duy trì phiên và đăng xuất. Một email đã xác minh có khóa duy nhất và thuộc một tài khoản. |
| Hội thoại, lượt chat và focus | `agent/memory/` | Mở lại đúng chat và hiểu câu nối lượt trực tiếp. Focus của UI có thể theo từng chat. Giỏ vẫn giữ revision trong module Shopping. |
| Job và tiến độ cần xem | `platform/jobs/` cùng module tạo job | Chạy sau khi tab đóng hoặc service restart và cho Ops xem trạng thái. Lưu loại job, chủ tài khoản, hồ sơ, mốc chạy và tham chiếu thông báo nếu có. Dùng pg-boss làm nguồn trạng thái thực thi khi đáp ứng được truy vấn. |
| Thông báo và đường mở hồ sơ | `notifications/` | Chi tiết nằm ở một thông báo có quyền sở hữu. Một chuyển trạng thái nghiệp vụ giữ một `dedupeKey` xuyên retry. |
| Tín hiệu và kết quả adaptive | `agent/adaptive/` thu tín hiệu, `agent/memory/` giữ kết quả | Nhận ra sở thích hoặc cách làm đáng học, có căn cứ và có thể hoàn tác. Giữ sự kiện đã xảy ra và phần cần review theo ngân sách ngữ cảnh. |
| Giỏ, hồ sơ hẹn, đơn, ví, đối soát và thanh toán | Module nghiệp vụ tương ứng | Là dữ kiện có thẩm quyền cho UI, phép tính và cập nhật. Khi agent cần giá/tồn hiện tại, gọi nguồn tra cứu. |

**Handoff tối thiểu** gồm `requestId`, `traceId`, `userId` từ phiên backend, `conversationId`, `domain`, `goal` và `focusRef` nếu có. Cấu trúc đầu ra gồm tóm tắt, thẻ có dữ liệu đã xác minh, hành động hợp lệ và trạng thái thiếu dữ kiện hoặc lỗi. Worker nhận mã và loại job đã kiểm, rồi đọc lại dữ kiện hiện hành khi chạy. Reviewer adaptive chỉ nhận phần có liên quan, như lựa chọn hoặc sửa đổi đã xảy ra với một hồ sơ.

**Dữ kiện cho cả agent và UI.** Thêm kiểu kết quả đọc trong `contracts/agent-turn.ts` gồm `source`, `observedAt`, trạng thái xác minh, và `resourceRef` hoặc `revision` khi module có chúng. Phân biệt dữ kiện đã xác minh, chưa rõ và lỗi nguồn. Khi kết hợp Shopping và Tài chính, kiểm chi phải dùng revision giỏ vừa báo giá. Giỏ hoặc ví đã đổi thì chạy phép kiểm lại trước bước xác nhận.

**Mở lại thông báo cũ.** Nội dung tin giữ căn cứ lúc phát, gồm mốc kiểm, SKU và chi nhánh với Abby. Khi người dùng mở hồ sơ, lấy trạng thái mới nhất từ module. Trước **Mua tiếp**, kiểm lại đúng SKU, số lượng, chi nhánh, quyền và revision giỏ. Nếu lần mới cho kết quả hết hàng hoặc chưa xác minh, hiển thị rõ và cho người dùng chọn phương án còn phù hợp. Áp dụng nguyên tắc đọc lại hồ sơ cho cuộc hẹn và đối soát.

**Ghi kết quả và chống trùng.** Mỗi chuyển trạng thái đáng báo có một khóa do module sở hữu tạo. Khi job thử lại, `publishNotice` dùng lại khóa đó. Nếu push lỗi sau khi commit, người dùng vẫn mở được tin từ Hộp thư. Với lượt chat trực tiếp gửi lại cùng `requestId`, chỉ tái dùng kết quả trong đúng tài khoản và hội thoại. Cùng mã với nội dung khác phải được xử lý như xung đột.

**Lưu trữ hiện hành.** PostgreSQL đủ cho dữ liệu có cấu trúc và truy vấn theo ID. RAG chỉ nên thêm khi có kho tài liệu cụ thể cần tìm theo nội dung, ví dụ chính sách từ nhiều nguồn. Luồng tồn/giá, ví và lịch tiếp tục đọc qua module hoặc tool theo quyền.

## 6. Bốn đường chạy cần kiểm

```text
1. Lượt trực tiếp nhiều ý
Đăng nhập bằng email → Home xác định user và chat → LLM chia việc
  ├─ Cá nhân đọc lịch và trả kết quả
  └─ Tài chính đọc ví và trả kết quả
Home hiện từng phần khi xong → lưu lượt

2. Việc nền được giao từ Home
Home tạo job theo tài khoản và hồ sơ → người dùng có thể đóng tab
  → worker đọc lại quyền và nguồn khi đến mốc → lưu tin ở Hộp thư
  → gửi Push nếu điều kiện của luồng đã đến → Hộp thư mở đúng hồ sơ
Ops hiện trạng thái thực thi và trạng thái phát tin

3. Việc nền do hệ thống tự phát hiện
Watch Abby / đối soát / nhắc đi hẹn → worker xác nhận tín hiệu
  ├─ Đủ điều kiện → lưu tin ở Hộp thư → Push theo quy tắc của luồng
  └─ Chưa đủ điều kiện → tiếp tục chờ hoặc đóng việc theo quy tắc nghiệp vụ
Khi mở tin, UI đọc lại dữ kiện của hồ sơ trước bước xác nhận

4. Adaptive sau lượt
Kết quả đã lưu → xét đến nhịp review → reviewer LLM chạy nền
  → chọn sở thích, sửa skill riêng hoặc bỏ qua
  → backend kiểm tài khoản/nguồn/version → lượt phù hợp sau đọc lại
```

| Ca nghiệm thu | Kết quả cần nhìn thấy |
|---|---|
| Đăng nhập cùng email bằng hai liên kết riêng ở hai trình duyệt | Hai trình duyệt cùng tài khoản mở được dữ liệu của mình. Hai chat cùng tài khoản giữ focus riêng. Tài khoản khác không đọc được chat, job, Hộp thư hay hồ sơ của người trước. |
| Liên kết email hết hạn hoặc đã được sử dụng | Mã hết hạn hoặc đã dùng bị từ chối. Người chỉ đăng nhập chưa cấp quyền Calendar hay Gmail. |
| “Mai mấy giờ đi Nhà Văn hóa Thanh Niên và ví còn bao nhiêu?” | Home có thể chạy hai việc độc lập. Kết quả xong trước xuất hiện trước. Một nhánh lỗi vẫn giữ kết quả nhánh kia. |
| “Giỏ này có đủ tiền trả không?” và “làm hai mẻ” | Câu đầu vào Shopping để dùng đúng giỏ và phép kiểm chi. Sau reload, câu tiếp lời giữ đúng công thức, pantry và giỏ theo account. |
| Tạo watch từ chat, đóng tab, restart trước giờ kiểm, rồi cho worker thử lại cùng kết quả | Việc đã lưu vẫn chạy khi service lên lại. Hộp thư có đúng một tin và mở đúng SKU/chi nhánh. Ops hiện trạng thái xác nhận được. Chat chỉ có lịch sử lượt trực tiếp. |
| Hai job độc lập cùng hoàn tất hoặc Push gặp lỗi | Mỗi chuyển trạng thái đủ điều kiện có một tin riêng. Ops phản ánh từng job. Khi Push lỗi, Hộp thư vẫn có tin đã lưu. |
| Mở tin Abby lúc 16h khi kết quả ghi lúc 10h đã đổi | Thấy được căn cứ lúc phát. Hồ sơ hiện kết quả kiểm mới. Nếu đã hết hoặc chưa xác minh, app giữ giỏ và cho người dùng chọn bước phù hợp. |
| Lịch đã hủy, ứng nhóm đã thu đủ hoặc tồn chưa xác minh | Kết quả đi theo ca im lặng hiện có của từng module. Worker chạy lại cùng mốc vẫn giữ đúng trạng thái và số tin. |
| Adaptive B/C | Reviewer có thể bỏ qua ca thiếu căn cứ. Khi ghi một sở thích hoặc sửa một skill, chỉ account đó thấy tác động, có thể xem phiên bản đã áp dụng và quay lại. Skill dùng chung chờ quy trình PR của đội. |
| Deploy sạch và deploy nâng cấp | Migration, build tài nguyên `SKILL.md` và boot từ `dist/` chạy được. Web và worker chạy cùng service với PostgreSQL riêng. Workshop, Calendar và Stripe vẫn đi qua các entry point nghiệp vụ. Webhook lặp không ghi ví lần hai. |

**Trước khi gộp PR tích hợp**, chạy build sạch, migration trên DB mới và DB đang dùng, kiểm duy nhất một route Home và đủ đăng ký module. Chạy lại ca auth hai tài khoản, Home → Shopping đúng giỏ, job qua restart → đúng một tin Hộp thư và mở tin cũ → kiểm lại dữ kiện. Với PR adaptive, chạy riêng ca reviewer có căn cứ, bỏ qua, và skill chỉ tác động tới tài khoản sở hữu. Ghi commit, môi trường, dữ liệu thật/thử, kết quả và người xác nhận. Trước khi chốt bản triển khai, chạy lại các luồng chính trên URL HTTPS, bao gồm Push khi người dùng đã cấp quyền.

## 7. Thứ tự triển khai và nguồn gốc mã

1. **Ghép nền tài khoản và Home.** Bắt đầu từ [`main@5c6ab62`][main-commit] và giữ chuỗi migration hiện hành. Nối đăng nhập bằng email vào Home và kiểm cùng một tài khoản trên hai thiết bị. Giữ một `POST /api/chat`. Tách transaction khỏi thời gian gọi agent. Sau khi ghép, kiểm đủ đăng ký Workshop, Payments và các module nền.
2. **Ghép runtime và job theo luồng thật.** Nối Shopping tại vị trí hiện có, giữ `research_recipe` chạy trong lượt. Nối Personal, Finance và Workshop theo contract đọc có sẵn. Chạy một ca nền qua restart tới Hộp thư/Ops, rồi dùng lại cơ chế phát kết quả cho ba miền có việc nền. Miền Personal/Platform quản lý Home, quyền phiên và Hộp thư; miền Shopping/Finance quản lý giỏ, ví và adaptive; miền Workshop/Payments quản lý đăng ký, Stripe và migration.
3. **Port adaptive và kiểm hai ca học.** Chuyển phần tín hiệu, worker review và hai tool ghi theo mục 3.4 bằng cách giữ hành vi nguồn được chọn, thay adapter lưu trữ và runner. Chạy B và C trên dữ liệu thử, đối chiếu quyết định của reviewer với bằng chứng đã lưu.
4. **Dời file sau khi ca ghép chạy được.** Di chuyển qua PR riêng nếu thay đổi import lớn. Khi skill đổi đường dẫn, cập nhật [script build](../scripts/copy-build-skills.mjs), kiểm NodeNext và khởi động lại từ build sạch. Chỉ mở rộng repo job hoặc curator khi có chức năng dùng đến.

**Ghi nguồn khi thực sự port.** Đường dẫn upstream dưới đây ghim snapshot tham chiếu. Hai repo dùng giấy phép MIT ở snapshot đã đối chiếu. Với phần code chuyển thể trực tiếp, giữ thông báo bản quyền và giấy phép theo file `LICENSE`, ghi repo/commit/file gốc trong PR, và nêu phần logic đã đổi. Các file đánh dấu **Tham khảo** ở trên vẫn dẫn source để người review thấy mô hình tổ chức. [Giấy phép Hermes][h-license] · [Giấy phép OpenClaw][oc-license]

[Kiến trúc Agentic Harness và ma trận nghiệm thu](architecture/agentic-harness.md)

**Nguồn trong repo.** [Phân công đội](SPEC-TRIEN-KHAI.md) · [Đặc tả triển khai](SPEC-TRIEN-KHAI.md) · [Phạm vi sản phẩm](CONTEXT-SAN-PHAM.md) · [Sơ đồ Mua sắm D1](tham-chieu/SO-DO-D1.md) · [Đặc tả Tài chính](SPEC-AGENT-TAI-CHINH.md)

[ai-loop]: https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent
[main-commit]: ../../
[main-home]: ../../src/backend/modules/agent/home-chat.mjs
[main-agent]: ../../src/backend/modules/agent
[main-migrations]: ../../migrations
[h-entry]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/run_agent.py
[h-loop]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/conversation_loop.py
[h-signals]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/review_signals.py
[h-finalizer]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/turn_finalizer.py
[h-review]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/background_review.py
[h-memory]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/tools/memory_tool.py
[h-skill]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/tools/skill_manager_tool.py
[h-prompt]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/prompt_builder.py
[h-context]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/turn_context.py
[h-curator]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/agent/curator.py
[h-delegate]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/tools/delegate_tool.py
[h-license]: https://github.com/NousResearch/hermes-agent/blob/32877ea71abce01d3145342eb7c71716952061ac/LICENSE
[oc-handler]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/gateway/server-methods/agent-run-handler.ts
[oc-route]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/routing/resolve-route.ts
[oc-run]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/embedded-agent-runner/run-orchestrator.ts
[oc-loop]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/packages/agent-core/src/agent-loop.ts
[oc-session]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/sessions/session-manager.ts
[oc-spawn]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/subagents/spawn/subagent-spawn.ts
[oc-spawn-tool]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/tools/sessions-spawn-tool.ts
[oc-registry]: https://github.com/openclaw/openclaw/tree/e769c8ba051b21832d54ae7249c816f496a897d9/src/agents/subagents/registry
[oc-license]: https://github.com/openclaw/openclaw/blob/e769c8ba051b21832d54ae7249c816f496a897d9/LICENSE
