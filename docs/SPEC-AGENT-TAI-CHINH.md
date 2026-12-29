# Đặc tả Agent Tài chính và ví thử PAPA

Chốt ngày 25/11/2026 · Phạm vi demo local. Tập trung TH03, TH04 và TH06, dùng nền AI TH09–runtime AI. Đã xác nhận Q8A, Q10A và cách nghiệm thu Q11.

## Vấn đề

Sau khi ứng tiền, người dùng phải tự nhớ khoản nào cần theo dõi, tìm khoản tiền về trong sổ và phân biệt các giao dịch giống nhau. Trước khi mua, họ cũng cần biết ví còn đủ cho những hóa đơn sắp tới hay không. Ghi chú chuyển khoản như “ứng cọc” giúp nhận ra việc cần rà nhưng thường thiếu mã đối soát, hạn hoàn và mục tiêu thu.

## Giải pháp

PAPA dùng ví, hóa đơn và sổ VND mô phỏng thuộc cùng phiên. Backend nhận diện giao dịch đi có khả năng cần theo dõi, rà các khoản về và chuẩn bị hồ sơ trước khi nhắn. Người dùng mở tin để xem căn cứ, quyết định bước tiếp theo hoặc hỏi agent giải thích. Ca kiểm chi hiện có dùng cùng ví để giải thích ảnh hưởng của giỏ Abby tới hóa đơn 7 ngày.

Luồng demo chính là **ứng tiền nhóm**. Người dùng ứng 600.000 ₫ cho nhóm ba người chia đều, hai người còn lại mỗi người cần trả 200.000 ₫. Thêm một khoản về khớp hồ sơ và một khoản cùng số tiền thiếu tham chiếu. Trước mốc rà, worker giữ im lặng. Sau mốc, mở đúng một tin để thấy đã ghi nhận 200.000 ₫, còn 200.000 ₫ theo mục tiêu đã xác nhận và giao dịch còn chờ xác nhận. Nếu khoản về đủ được xác minh trước mốc, worker im lặng.

## User stories

1. Là người dùng, tôi muốn thấy số dư ví thử và các hóa đơn sắp đến hạn để biết số tiền đã có và số tiền cần chừa.
2. Là người dùng, tôi muốn xem tiền về đang chờ ghi sổ riêng để biết khoản nào chưa dùng được.
3. Là người dùng, tôi muốn thấy số tiền còn thiếu sau khi tính giỏ Abby để cân nhắc trước khi mua.
4. Là người ứng tiền nhóm, tôi muốn biết phần của từng người để có căn cứ theo dõi khoản cần thu.
5. Là người vừa chuyển khoản có memo “ứng cọc” hoặc “trả trước”, tôi muốn PAPA rà nguồn đã cấp trước khi hỏi tôi.
6. Là người dùng chưa đặt hạn thu, tôi muốn lời nhắc giải thích mốc rà của PAPA để hiểu vì sao nhận tin vào lúc đó.
7. Là người dùng, tôi muốn mở tin vào đúng hồ sơ đã chuẩn bị để xem số cần thu, số đã ghép và bằng chứng.
8. Là người dùng, tôi muốn biết vì sao một khoản tiền về nằm trong **Cần xác nhận** để tự quyết định có thuộc hồ sơ hay không.
9. Là người dùng, tôi muốn có lựa chọn **Đã nhận đủ**, **Còn thiếu** hoặc **Nhắc sau** để cập nhật theo tình huống thực tế.
10. Là người dùng, tôi muốn xem bản nháp hỏi người còn thiếu để tự quyết định gửi.
11. Là người dùng đã nhận đủ, tôi muốn PAPA dừng nhắc về hồ sơ này.
12. Là người dùng thử, tôi muốn nạp lại cùng kịch bản và tự đưa dữ liệu qua mốc rà để thấy kết quả do worker xử lý.
13. Là người dùng thử, tôi muốn chỉnh mục tiêu thu, hạn tùy chọn hoặc thêm giao dịch thử để kiểm các tình huống khác.
14. Là người dùng, tôi muốn chỉ phiên của mình xem được hồ sơ, sổ và tin tương ứng.
15. Là người dùng đang xem hồ sơ đối soát, tôi muốn hỏi PAPA ngay tại đó để biết vì sao một khoản tiền được tính hoặc đang chờ xác nhận.

## Quyết định triển khai

- **Một runtime.** Agent Tài chính dùng Vercel AI SDK và bộ cấp ngữ cảnh hiện có. Tool MCP ưu tiên là `get_repayment_context`. Backend tính phần chia, đối soát và số dư. Agent giải thích từ căn cứ đã cấp. Quyết định ghi nhận và gửi nhắc do API nghiệp vụ và worker kiểm soát.
- **Điểm vào Agent Tài chính (Q10A).** Đặt nút hỏi PAPA ngay trong hồ sơ đối soát đã mở. Câu hỏi dùng hồ sơ hiện tại và dữ kiện của đúng phiên. Giữ cảnh báo chi tiêu trong chat Abby. Chat Tài chính độc lập từ Tổng quan nằm ngoài phạm vi demo.
- **Dữ liệu theo phiên.** Kịch bản VND mô phỏng có ID giao dịch ổn định, thời điểm, trạng thái ghi sổ, số tiền và tham chiếu nếu có. Ví và hồ sơ đối soát cùng đọc dữ kiện thử. Khoản đã ghi sổ nhưng chưa đủ căn cứ ghép có thể hiện trong ví trong khi số đã thu của hồ sơ giữ nguyên.
- **Mốc nhắc.** Dùng hạn có căn cứ khi hồ sơ đã có hạn. Khoản ứng nhóm thiếu hạn rà sau 72 giờ. Cọc thuê đồ ưu tiên mốc trả đồ khi có xác nhận. Nếu chỉ có memo, backend rà rồi dùng lời hỏi thăm trung tính, không khẳng định quá hạn hay số tiền chưa được xác minh. Memo đủ để tạo ứng viên theo dõi.
- **Tần suất.** Tối đa một tin cho mỗi mốc. Sau đó tiếp tục rà âm thầm. Người dùng chọn **Nhắc sau** hoặc dữ kiện mới làm thay đổi kết luận thì xét lại. Đã hoàn đủ hoặc người dùng xác nhận kết thúc thì dừng nhắc.
- **Ghép tiền về (Q8A).** Tự ghi nhận tiền về đã ghi sổ khi tham chiếu xác định đúng một hồ sơ và các dữ kiện liên quan nhất quán. Cùng tiền, người chuyển hoặc ngày gần chỉ là căn cứ gợi ý. Chống xử lý lại cùng ID nguồn và chống phân bổ một giao dịch vào nhiều hồ sơ.
- **Kiểm chi.** Dùng luồng hiện có để hiện cảnh báo trong chat khi có căn cứ. Ví 500.000 ₫, hóa đơn 350.000 ₫ và tiền hàng 200.000 ₫ cho kết quả thiếu 50.000 ₫ trước phí. Phí chưa biết và mục tiêu thu chưa biết có trạng thái riêng.
- **Tích hợp.** Đưa phần đối soát từ nhánh tài chính lên nền tích hợp hiện hành và xử lý hai migration trùng số 002. Giữ liên kết mở đúng hồ sơ và cách ly dữ liệu giữa các phiên.

## Quyết định kiểm thử (Q11)

Kiểm chính qua API từ nạp kịch bản và đọc ví, qua worker và Hộp thư, đến mở hồ sơ và lưu quyết định. Dùng đồng hồ thử kiểm soát được. Sau đó người dùng tự chạy lại trên giao diện local để kiểm nội dung tin, nhãn **Mô phỏng**, đường mở hồ sơ và nút hỏi PAPA. Dùng các bài kiểm ví, kiểm chi và đối soát hiện có làm mẫu.

| Ca | Kết quả cần thấy |
|---|---|
| Một khoản đúng mã và một khoản cùng số tiền thiếu mã | Khoản đúng mã được tự tính khi đủ căn cứ. Khoản kia hiện **Cần xác nhận**. |
| Chờ ghi sổ rồi chuyển sang đã ghi sổ | Không cộng trước khi ghi sổ. Bản cập nhật hoặc sự kiện lặp không cộng lại. |
| Trước mốc, tới mốc khi còn thiếu, và chạy lặp | Hộp thư lần lượt không có tin, có đúng một tin và giữ nguyên số tin. |
| Đủ tiền trước mốc hoặc người dùng xác nhận kết thúc | Worker im lặng ở các mốc sau. |
| Memo “ứng cọc” không có hạn hoặc mục tiêu thu | Sàng lọc âm thầm. Sau mốc rà, khi đủ điều kiện để hỏi, chỉ trình bày giao dịch và phạm vi đã rà. |
| Mở đúng hồ sơ từ tin, rồi thử phiên khác và phiên bản cũ | Phiên sở hữu xem được căn cứ. Phiên khác bị từ chối. Quyết định dựa trên dữ kiện cũ yêu cầu xem lại. |
| Hỏi trong hồ sơ “Sao khoản 200.000 ₫ này chưa được tính?” | PAPA giải thích khoản tiền đã về nhưng thiếu tham chiếu để ghép và giữ nguyên số đã thu. |
| Ví 500.000 ₫, hóa đơn 350.000 ₫, giỏ 200.000 ₫ | Cảnh báo thiếu 50.000 ₫ trước phí. Khi đủ tiền, cảnh báo tự mất. |

## Ngoài phạm vi demo local trong ngày

Stripe Checkout end-to-end, nhập sao kê, kết nối ngân hàng hoặc ví điện tử thật, dự báo chủ động khi chưa mở giỏ, phần chia nhóm tùy biến đầy đủ, và nghiệm thu toàn bộ ca hoàn cọc hoặc hoàn ứng. Bản demo dùng một mẫu ứng nhóm cố định và chế độ chỉnh dữ liệu gọn.

## Trình tự triển khai

1. Đồng bộ nhánh triển khai với nền tích hợp, xử lý số migration và ghép lại luồng đối soát hiện có.
2. Nối sổ mô phỏng vào ví và hồ sơ, triển khai Q8A rồi kiểm luồng worker và Hộp thư.
3. Nối câu hỏi trong hồ sơ vào Agent Tài chính, chạy hồi quy API và chuẩn bị kịch bản tự thử local.

[Phạm vi I1 của bản triển khai](../README.md#interactive-demo-mode-papa_demo_mode1) · [Kịch bản và nguồn mô phỏng](SPEC-AGENT-TAI-CHINH.md) · [Căn cứ ghép tiền Q8](SPEC-AGENT-TAI-CHINH.md)

## Tích hợp trên bản triển khai · TH03, TH06 và TH05

- Người dùng thử nạp một kịch bản ứng nhóm cố định theo phiên trên URL demo. Hai thao tác thử ở mốc 71 và 72 giờ chuyển đồng hồ của hồ sơ. Worker đối soát và phát tin qua Hộp thư theo contract dùng chung. Nhập giao dịch tùy ý và sửa dữ liệu mẫu chỉ mở trên local.
- Người mua xem tổng giỏ Abby và xác nhận trước khi mở Stripe Checkout Test Mode. Backend kiểm phiên bản giỏ, giá và số dư ví tại checkout. Nếu số dư đã biết và thấp hơn tiền giỏ, dừng checkout. Cảnh báo hóa đơn và dữ kiện chưa đủ được hiển thị để người dùng quyết định.
- Webhook xác minh Stripe trước khi ghi sổ. Ví ghi một dòng chi theo mã thanh toán cùng transaction, dùng chung cách tính số dư với TH03. Retry trả lại giao dịch đã áp dụng. Hủy, sai căn cứ hoặc chưa trả giữ nguyên ví.
- Nghiệm thu qua API và UI. Chạy migration từ DB sạch, kiểm hai phiên, worker phát một tin, checkout cũ bị từ chối, ví thiếu bị chặn, và checkout 120.000 ₫ đưa ví 500.000 ₫ xuống 380.000 ₫ đúng một lần. Kiểm webhook lặp và hủy trên Stripe Test Mode.
