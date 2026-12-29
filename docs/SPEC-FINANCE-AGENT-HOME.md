# FinanceAgent tích hợp Agent Home

bản hiện hành · Nền Agent Home dbfb06b · Mở rộng SPEC tài chính 25/11, giữ TH03–TH08. Đặc tả từ quyết định trong chat, không phỏng vấn lại.

## Problem Statement

Người dùng hỏi tài chính trong Home nhưng chỉ nhận số dư, dù muốn kiểm hóa đơn sắp tới hoặc giải thích tiền ứng. Người dùng còn phải mở nhiều màn để biết có thể mua giỏ không, khoản về nào đã được tính và khi nào cần xem lại. Tính chủ động cần chuẩn bị dữ kiện/phương án trước khi nhắn, không tự suy người nợ, hạn hoàn hoặc tiền khả dụng từ memo.

## Solution

Một FinanceAgent dùng harness Home hiện có, công cụ đọc theo chủ dữ liệu và các engine nghiệp vụ. Agent giải thích câu hỏi theo ngữ cảnh, dùng snapshot/forecast/hồ sơ có căn cứ và trả đường mở đúng việc. Worker chạy độc lập chat để chuẩn bị cảnh báo dòng tiền sau khi người dùng bật theo dõi; worker đối soát hiện có tiếp tục xử lý ứng nhóm/cọc. LLM không ghi sổ, ghép tiền, gửi người khác hoặc thanh toán.

## User Stories

1. Là người dùng, tôi muốn hỏi số dư tại Home để không phải đổi màn.
2. Là người dùng, tôi muốn biết hóa đơn sắp tới và số tiền cần giữ để quyết định trước khi mua.
3. Là người dùng, tôi muốn xem tác động của một khoản chi giả định và giỏ hiện tại để so sánh phương án.
4. Là người dùng, tôi muốn tiền pending và khoản chờ hoàn được hiện riêng để không nhầm với tiền tiêu được.
5. Là người dùng, tôi muốn tìm giao dịch theo nội dung, thời gian hoặc trạng thái để truy được căn cứ.
6. Là người ứng tiền nhóm, tôi muốn xem phần đã xác nhận của từng người và khoản đã về để biết còn thiếu bao nhiêu.
7. Là người dùng, tôi muốn hỏi tiếp “khoản đó” trong đúng hội thoại để tiếp tục hồ sơ.
8. Là người dùng, tôi muốn mở hồ sơ từ câu trả lời và tin Hộp thư để xem bằng chứng, xác nhận hoặc nhắc sau.
9. Là người dùng, tôi muốn giao dịch trùng tiền không bị tự ghép nếu thiếu tham chiếu.
10. Là người dùng, tôi muốn câu trả lời cũ bị loại khi ví/hồ sơ/giỏ thay đổi trong lúc AI chạy.
11. Là người dùng, tôi muốn kết quả miền khác vẫn được giữ khi Finance không đọc được nguồn.
12. Là người dùng, tôi muốn model lỗi vẫn có thông tin tài chính đã tính được với giới hạn rõ ràng.
13. Là người dùng, tôi muốn bật/tắt theo dõi dòng tiền để quyết định có nhận cảnh báo nền.
14. Là người dùng đã bật theo dõi, tôi muốn khi số dư/hóa đơn thay đổi hệ thống chuẩn bị dự báo trước khi nhắn.
15. Là người dùng, tôi muốn không bị nhắc trùng, nhắc khi đã đủ tiền hoặc đã dừng theo dõi.
16. Là người dùng, tôi muốn chỉ chủ dữ liệu xem và thay đổi được ví, hồ sơ, theo dõi và tin.
17. Là người dùng thử, tôi muốn nạp dữ liệu thử, sửa đầu vào và thấy agent/worker xử lý thay đổi thực sự.
18. Là người mua, tôi muốn Checkout ghi chi đúng một lần và hủy không đổi ví; giữ UC TH05 hiện hành.
19. Là người đã chuyển cọc, tôi muốn giữ UC theo dõi hoàn cọc và hỏi có căn cứ; memo không tự xác lập hạn hoàn.
20. Là người cần hoàn ứng, tôi muốn giữ UC gom hóa đơn, bản kê và dừng nhắc khi đã nộp/hoàn; không thay UC bằng cảnh báo ngân sách.
21. Là người dùng, tôi muốn dữ liệu mô phỏng luôn được gọi đúng là mô phỏng.

## Implementation Decisions

- Một domain Finance dưới Home, nhận goal, owner, conversation, request, focus và cancellation. Dùng ToolLoopAgent/provider hiện có; model riêng là tùy chọn cấu hình, không thêm orchestrator/Decision trước tool.
- Giới hạn lượt model Finance 12 giây, nhỏ hơn deadline Home 25 giây để còn trả fallback từ engine và kiểm phiên bản. Người dùng hủy hoặc deadline cha đã hết vẫn phải dừng; timeout model riêng không làm mất snapshot đã tính.
- Công cụ đọc snapshot, tìm giao dịch có giới hạn, dự báo, giả lập chi, liệt kê/mở hồ sơ theo quyền. Code tính VND nguyên, kỳ tối đa 30 ngày, timezone Việt Nam, không cộng pending vào số dư. Hóa đơn đã quá hạn chưa trả vẫn là nghĩa vụ; thiếu số tiền/hạn phải nêu chưa đủ dữ kiện.
- Giỏ thật đọc bằng reader thuộc phiên, gắn revision; tiền hàng/phí hiện hành dùng chung phép kiểm Shopping. Khoản chi do người dùng nêu là giả lập, không ghi sổ. Không lấy số tiền model tự bịa thay giá giỏ.
- Trả financeBasis gồm wallet revision, hồ sơ/version và cart revision khi đã dùng. Home kiểm lại trước commit; miền khác vẫn giữ. Không stream con số riêng tư trước bước kiểm cuối. Đọc case bằng scope và phiên bản hiện hành, không tin ID người dùng/LLM.
- Phục hồi focus Finance từ kết quả hội thoại cùng conversation; resetContext không tái dùng focus cũ. Nhiều hồ sơ thì liệt kê thay vì đoán.
- Mở rộng theo dõi dòng tiền với cấu hình bật/tắt của chủ dữ liệu, artifact cảnh báo lưu PostgreSQL trước notice, trigger khi ví/giao dịch đổi và lịch kiểm định kỳ. Dedupe theo bản dữ kiện/mức thiếu; tắt hoặc đủ tiền không phát nhắc. Chạy lặp/restart không nhân bản.
- Giữ worker đối soát/memo 72 giờ và các API quyết định hiện có. Phần chia/đối soát từ backend, pending/needsReview khác matched. Tiền ứng/cọc chưa thu không cộng vào available balance. Không tự suy người tham gia/hạn.
- TH03–TH08 giữ trong ma trận phạm vi. Đợt nâng cấp này nối các năng lực đã có vào Home và bổ sung dòng tiền/worker; không tuyên bố hoàn thiện đọc chứng từ cọc/OCR/bản kê hoàn ứng chỉ bằng preset. Các phần chứng từ mở rộng hoàn ứng chưa có phải được ghi là còn thiếu, không xóa khỏi roadmap.
- Mượn thiết kế Actual (schedules/forecast), Firefly (rules), ERPNext (bằng chứng ghép), Spliit (bảo toàn tổng); đã đọc source gốc. Viết code PAPA, không sao chép runtime upstream.

## Testing Decisions

- Đã thống nhất API Home và worker, người dùng yêu cầu thêm UI end-to-end. Test hành vi công khai, không mirror implementation.
- API: công cụ thực gọi, số tiền từ fixture độc lập, pending/unknown, câu tiếp lời/focus, hai chủ và hai conversation, dữ kiện đổi khi model trả, lỗi nguồn/model và không ghi giỏ/sổ.
- Worker: bật/tắt, trước/tới mốc, đủ/thiếu, lặp sự kiện, restart/dữ liệu PostgreSQL, tin mở đúng chủ/hồ sơ và trạng thái mới.
- Hồi quy ví/Checkout/đối soát/Home/Shopping/Calendar; typecheck thường xuyên, chạy toàn bộ suite phù hợp một lần cuối và ghi rõ live tests cần dịch vụ ngoài.
- UI: mở Home hỏi tài chính, đọc kết quả/link, mở ví, bật theo dõi, thay dữ liệu demo và xem tin; kiểm phản hồi lỗi, không đưa kỹ thuật nội bộ vào nội dung người dùng.

## Out of Scope

Kết nối ngân hàng/ví điện tử thật, đầu tư/tín dụng, tự chuyển tiền/gửi nhắc người khác, clone Firefly/ERPNext, toàn bộ admin DB, tự học tài chính chưa có bằng chứng, OCR chứng từ và nghiệm thu đầy đủ engine hoàn ứng mới. Không bỏ mở rộng hoàn ứng; phần chưa hoàn thành được giữ rõ trong ma trận UC.

## Further Notes

Đã rà nền theo review-agent: chưa có diff code nên No findings về regression; các hạn chế nền là đầu vào để thiết kế. Spec cũ cấm chat Finance từ Tổng quan được mở rộng bởi quyết định Agent Home hiện hành. Repo chưa có cấu hình issue tracker; lưu spec local trước, cần setup-matt-pocock-skills để publish ready-for-agent. Kiểm cuối theo code-review hai trục; chỉ commit file thuộc thay đổi này, không push/merge tự động.
