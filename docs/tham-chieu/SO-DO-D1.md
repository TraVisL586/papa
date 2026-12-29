# D1 · Hội thoại, giỏ và theo dõi Abby

Chạy app theo [README ứng dụng](../../README.md#theo-dõi-giỏ-abby-trên-local). Để thử liền mạch, nhắn `SKU B12453`, hỏi chi nhánh ở Quận 7, rồi gửi “Làm 2 mẻ brownie mini, nhà có sẵn trứng. Mình muốn ghé Abby Quận 7.” Đặt một gói B12191 ở Phan Huy Thực và ba gói ở Nơ Trang Long để thấy đề xuất đổi điểm mua.

Hai đường dưới đây đã chạy trên app local. Khối vàng dùng tồn thử theo phiên để tái hiện thiếu và có hàng lại. Khối hồng đánh dấu các lượt cần nghiệm thu trên VM. Kết quả từng ca nằm trong biên bản.

## Trong app

```mermaid
flowchart LR
  UI["Chat, giỏ và nút trong tin<br/>src/frontend/src/app/App.tsx"] --> API["API Shopping · phiên, lịch sử, phiên bản<br/>src/backend/modules/shopping/routes.mjs"]
  API --> AI["Codex và few-shot<br/>src/backend/modules/agent/agent.mjs"]
  AI --> MCP["MCP · danh mục, offer, tồn chi nhánh<br/>src/backend/modules/agent/abby-mcp.mjs"]
  MCP --> Abby["Danh mục và bảng tồn Abby<br/>src/backend/modules/shopping/abby.mjs"]
  API --> Follow["Giữ SKU khi hỏi khu vực, mời kiểm tra<br/>src/backend/modules/shopping/branch-chat.mjs"]
  Follow --> Stock
  API --> Cart["Tính số gói, giá và phương án đủ cả giỏ<br/>src/backend/modules/shopping/journey.mjs"]
  Cart --> Stock["Đủ, thiếu, chưa rõ hoặc lỗi theo SKU và chi nhánh<br/>src/backend/modules/shopping/stock.mjs"]
  Stock --> Abby
  Stock -.-> Fixture["Tồn thử theo phiên<br/>stock.mjs và POST /api/shopping/test-stock"]
  Cart -->|"Tên, số gói thiếu, phương án"| UI
  UI -->|"Chọn phương án"| Approve["Kiểm tra lại phiên bản, giá, SKU và số gói<br/>routes.mjs · POST /api/shopping/proposals/apply"]
  Approve --> Stock
  Approve -->|"Lưu giỏ sau khi duyệt"| PG[("PostgreSQL · shopping_conversations")]
  classDef fixture fill:#fff3cd,stroke:#946608,color:#302300
  class Fixture fixture
```

## Sau khi rời app

```mermaid
flowchart LR
  UI["Theo dõi giỏ này<br/>src/frontend/src/app/App.tsx"] --> Watch["Gắn người nhận, SKU, số gói và chi nhánh<br/>src/backend/modules/shopping/watches.mjs"]
  Watch --> PG[("PostgreSQL · shopping_watches")]
  PG --> Boss["pg-boss · kiểm tra theo lịch<br/>watches.mjs"]
  Boss --> Stock["Kiểm tra lại đúng SKU và chi nhánh<br/>src/backend/modules/shopping/stock.mjs"]
  Stock --> Source["Abby hoặc tồn thử<br/>abby.mjs và stock.mjs"]
  Stock -->|"Đủ ↔ thiếu đã xác nhận"| Inbox["Lưu hộp thư, xếp job push<br/>src/backend/modules/notifications/routes.mjs"]
  Inbox --> UI2["Bấm tin hộp thư /hop-thu<br/>App.tsx"]
  Inbox --> Push["Web Push · service worker<br/>src/frontend/public/sw.js"]
  UI2 --> Detail["/gio-theo-doi/:id · kiểm tra người nhận<br/>watches.mjs và App.tsx"]
  Push --> Detail
  VM["Nghiệm thu deploy · HTTPS, tồn Abby thật,<br/>bấm thông báo hệ điều hành"] -.-> Push
  VM -.-> Source
  classDef pending fill:#f6e8ec,stroke:#9c4163,color:#341326
  class VM pending
```

## Luồng bấm local

1. Mở app với `D1_STOCK_TEST=1`. Nhắn **SKU B12453** để thấy set nguyên liệu flan trong danh mục Abby. Nhắn **Ủa tôi ở Quận 7 có chi nhánh nào ko**.
2. Bấm **Kiểm tra Phan Huy Thực** hoặc nhắn **Ừ, kiểm tra giúp mình**. Kết quả giữ đúng SKU và tách tồn online khỏi bảng tồn chi nhánh. Chọn **Rà thêm chi nhánh** để xem thêm các điểm được cấu hình tại TP.HCM. App chưa xếp hạng theo khoảng cách.
3. Trong **Công cụ tồn thử D1**, đặt B12191 tại Thủ Đức còn một gói, tại Nơ Trang Long còn ba gói. Lên giỏ hai mẻ brownie với trứng có sẵn và chọn Thủ Đức. Dòng B12191 hiện cần hai, còn một, thiếu một. Bấm **Rà thêm chi nhánh cho giỏ**, xem giá và chọn Nơ Trang Long nếu muốn chuyển.
4. Để thử chờ đúng điểm mua, giữ giỏ tại Thủ Đức và bấm **Theo dõi giỏ này**. Đóng tab giỏ và dùng cùng phiên để đổi tồn thử lên hai. Mở hộp thư và bấm tin có hàng lại để quay về đúng giỏ.

Quy ước nguồn và kết quả kiểm thử xem trong [biên bản D1](../tham-chieu/SO-DO-D1.md). Địa chỉ 74 Phan Huy Thực, phường Tân Hưng, lấy từ [danh bạ Abby](https://abby.vn/dia-chi/).
