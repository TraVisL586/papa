# Quy chuẩn thiết kế MCP tool

Áp dụng cho mọi luồng trong PAPA khi thêm, sửa hoặc cấp một MCP tool cho lượt AI. Dùng contract Hồ sơ → AI để xác định dữ kiện thuộc phiên và quyền đọc từng nguồn. [Contract Hồ sơ → AI](SPEC-TRIEN-KHAI.md#hồ-sơ--ai)

## Ví dụ triển khai trong luồng mua sắm Abby

| Tool | Gọi khi | Đầu vào và dữ kiện trả về |
|---|---|---|
| `search_abby_catalog` | Người dùng nêu tên hoặc nhóm hàng, chưa xác định sản phẩm | `query` dài 1–80 ký tự sau khi bỏ khoảng trắng thừa. Trả tối đa 5 sản phẩm để chọn. |
| `get_product_offers` | Đã có ID và cần đọc giá hoặc tình trạng bán online | 1–20 ID nguyên dương, lọc trùng trước khi đọc. Trả giá VND, tồn online và URL Abby. |
| `get_abby_branch_stock` | Đã có ID và cần đọc bảng tồn chi nhánh | 1–5 ID nguyên dương. `branch` tùy chọn, bỏ khi cần tìm các điểm có hàng. Trả trạng thái công bố theo SKU, chi nhánh, số lượng nếu có và thời điểm nguồn cập nhật nếu xác minh được. |

Luồng mẫu là **tìm sản phẩm → dùng ID đã xác nhận → đọc giá online hoặc tồn chi nhánh theo câu hỏi**. Giữ SKU người dùng đã chọn qua các lượt tiếp theo. Tồn online và tồn chi nhánh mang nhãn nguồn riêng. [Code MCP Abby](../src/backend/modules/agent/mcp/abby.mjs)

## Cách thiết kế và bàn giao một tool

1. **Chọn việc đọc.** Viết một câu người dùng thực sự hỏi và một dữ kiện cần tra để trả lời. Nếu bộ đọc hồ sơ đã cấp đủ dữ kiện, dùng dữ kiện đó. Viết một tool khi model cần tự chọn truy vấn đọc tiếp, như chuyển từ tên sản phẩm sang tra tồn theo ID.
2. **Đặt tên và giới hạn đầu vào.** Dùng tên `snake_case` với động từ và đối tượng. Mô tả nêu mục đích, dữ kiện trả về và khác biệt giữa những lựa chọn dễ nhầm. Dùng Zod để giới hạn kiểu, độ dài, số phần tử và giá trị nhận được. Mô tả rõ ý nghĩa của trường tùy chọn như `branch` trong Abby.
3. **Giữ quyền và truy vấn trong backend.** Đăng ký tool và hướng dẫn sử dụng trong `modules/agent/mcp/`. Đặt phần đọc nguồn và xác nhận nghiệp vụ trong module sở hữu dữ liệu. Backend lấy định danh phiên từ cookie hoặc hồ sơ đã kiểm quyền. Với nguồn riêng tư, bộ đọc kiểm lại phiên, hồ sơ và quyền nguồn tại lúc truy vấn. Tool chỉ đọc có `readOnlyHint: true`, còn quyền được thực thi bằng code. Hành động thay đổi hồ sơ đi qua API nghiệp vụ và bước duyệt hiện hành.
4. **Trả dữ kiện có thể kiểm.** Trả các trường cần cho lượt tiếp theo như ID, nhãn dễ đọc, giá trị, đơn vị, trạng thái và mốc nguồn nếu có. Giữ `null` cho số lượng chưa biết và `0` khi nguồn thật sự báo hết. Mẫu Abby trả JSON trong MCP `content`. SKU chưa tìm được có thể trả `status: unknown` với lý do `SKU_UNAVAILABLE`. Lỗi khiến tool không đọc được nguồn trả `isError: true` với thông báo ngắn. Nội dung bên ngoài được xử lý như dữ liệu nguồn.
5. **Nối vào lượt AI.** Lấy danh sách tool được phép từ khai báo của module, theo mẫu `ABBY_TOOL_NAMES`. Runtime cấp đúng danh sách đó cho lượt xử lý. Viết hướng dẫn ngắn về lúc gọi và cách diễn giải nguồn, theo mẫu `ABBY_MCP_INSTRUCTIONS` được dùng trong MCP server và lượt Abby. Hướng dẫn ở đây phục vụ chọn và đọc tool. Quy tắc kiểm quyền, thông báo và duyệt vẫn do backend thực hiện. [Cách runtime cấp tool](../src/backend/modules/agent/vercel.mjs)
6. **Kiểm qua interface thật.** Chạy một ca gọi đúng tool với dữ kiện biết trước, một ca dữ kiện thiếu hoặc nguồn lỗi, và ca sai phiên hoặc mất quyền nếu nguồn có dữ liệu riêng. Kiểm một câu người dùng có thể khiến model nhầm hai tool. Ghi tool đã gọi, dữ liệu thật/thử và phản hồi quan sát được. Có thể dùng [ca MCP Abby với model mô phỏng](../test/vercel-abby.local.mjs) để kiểm kết nối và đối chiếu chất lượng bước tiếp theo với model thật.

Tên, schema, annotation và lỗi theo contract MCP. Cách chọn công cụ, giới hạn dữ kiện và ca kiểm theo yêu cầu của từng luồng PAPA. [Đặc tả MCP Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [Hướng dẫn thiết kế tool của Anthropic](https://www.anthropic.com/research/writing-tools-for-agents)
