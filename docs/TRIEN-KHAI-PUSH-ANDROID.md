# PAPA · nhận thông báo trên Android khi deploy

## Kiến trúc chạy

```text
PostgreSQL: sổ thử + hồ sơ ứng trước + inbox + đăng ký thiết bị
      ↑                                ↓
Fastify / pg-boss luôn chạy → kiểm mốc → đối soát → tin cần hỏi
                                      ↓
                             hàng đợi Web Push
                                      ↓ VAPID + HTTPS, outbound tới dịch vụ push
                             dịch vụ push của Chrome
                                      ↓ điện thoại có mạng
                      service worker /sw.js được đánh thức
                                      ↓ kiểm lại đúng phiên + trạng thái
                      thông báo hệ thống Android, mở đúng hồ sơ
```

Không cần giữ tab hoặc UI React chạy để nhận Web Push. PWA hỗ trợ cài ra màn hình chính; Chrome Android có thể cấp push cho website HTTPS kể cả chưa cài PWA. Server phải luôn bật, không scale về 0 khi chờ việc nền. Tắt nguồn điện thoại không hiện ngay. Sau khi có mạng lại, dịch vụ push có thể chuyển tin trong TTL; không bảo đảm đúng giờ khi Android giới hạn nền hoặc bị người dùng force-stop.

Nguồn: [Push API — MDN](https://developer.mozilla.org/en-US/docs/Web/API/Push_API), [Chrome Android — quyền thông báo](https://support.google.com/chrome/answer/3220216?co=GENIE.Platform%3DAndroid&hl=en), [PWA install criteria — web.dev](https://web.dev/articles/install-criteria).

## Chuẩn bị triển khai

1. Chạy image từ Dockerfile trên dịch vụ container luôn hoạt động, HTTPS công khai và PostgreSQL lưu bền. Frontend và API cùng origin. Cần outbound HTTPS tới dịch vụ push (FCM/Google cho Chrome) và provider AI. Không dùng laptop localhost làm máy chủ bản triển khai.
2. Chạy migration hiện hành bằng `node migrations/migrate.mjs` trước khi bật traffic; tài khoản migration có quyền DDL, tài khoản app theo biến môi trường.
3. Cấp secret qua cấu hình dịch vụ, không commit khóa. Dùng bộ VAPID ổn định giữa các lần deploy; giữ SESSION_SECRET ổn định để phiên và inbox không mất sau restart. Không dùng endpoint subscription làm log vì nó là capability URL.

```dotenv
NODE_ENV=production
HOST=0.0.0.0
PORT=3000
APP_PUBLIC_URL=https://<your-papa-domain>
COOKIE_SECURE=1
SESSION_COOKIE_NAME=papa_guest
SESSION_SECRET=<secret-on-dinh>
DATABASE_URL=<postgresql-tu-secret-store>
VAPID_PUBLIC_KEY=<public-key>
VAPID_PRIVATE_KEY=<private-key>
VAPID_SUBJECT=mailto:<dia-chi-lien-he-cua-doi>
# Bản demo demo reviewer dùng dữ liệu giả lập theo phiên:
PAPA_DEMO_MODE=1
# Không bật PAPA_DEMO_MODE=1 trong production: cờ đó chỉ dành loopback local.
```

Cấu hình AI/Decision dùng biến riêng đang có trong `.env.example`. VAPID không phải key LLM, không mất phí theo token. Đã xác nhận local có đủ VAPID; không in hoặc chép key vào tài liệu này. Nếu đổi VAPID thì thiết bị cần đăng ký lại; nút bật sẽ xử lý subscription có key cũ.

4. HTTPS phải phục vụ được `/manifest.webmanifest`, `/icons/app-192.png`, `/icons/app-512.png`, `/sw.js`, `/api/inbox` và `/api/inbox/subscriptions`. Không cache API dữ liệu tài chính; service worker này không lưu ví offline. Không đưa tài chính vào static-cache.
5. PWA start_url là `/`; tất cả đường dẫn cùng domain để giữ cookie phiên. Điện thoại là phiên riêng với laptop. Phải kích hoạt lịch sử mẫu trên điện thoại sau khi mở URL deploy; không kỳ vọng thấy ví laptop tự đồng bộ khi chưa có đăng nhập tài khoản.

## Trải nghiệm Android

Mở URL HTTPS bằng Chrome (không dùng trình duyệt nhúng trong Zalo/Facebook), vào Hộp thư → Nhận trên điện thoại → Bật thông báo điện thoại → Cho phép. App tạo subscription, POST tới server đúng phiên rồi GET `/api/inbox/push-status` để xác nhận đã lưu. Cho phép trên Android nhưng server lưu lỗi phải hiển thị chưa đăng ký được, không báo thành công.

Có thể bấm Cài PAPA khi Chrome cung cấp prompt, hoặc Chrome ⋮ → Cài ứng dụng / Thêm vào màn hình chính. Chrome/Android vẫn có cài đặt thông báo riêng. Nếu bị chặn, bật lại trong Cài đặt trang web của Chrome; âm thanh phụ thuộc chế độ im lặng/Không làm phiền. Âm trong app là tùy chọn riêng, không thay thế Web Push.

## Nghiệm thu thiết bị thật sau deploy

1. Từ Android, đăng ký và quan sát app xác nhận máy chủ đã ghi nhận thiết bị.
2. Kích hoạt tình huống chưa tới mốc: không có thông báo hỏi. Khi tới mốc có căn cứ thiếu/không rõ đủ thì chỉ một tin. Tiền vào đơn lẻ không tạo việc mới.
3. Giữ giao diện mở: banner gọn + âm nếu bật, không phát lặp khi polling.
4. Đóng giao diện / khóa màn hình, giữ Chrome được phép nhận: tin nghiệp vụ mới phải hiện ở khay thông báo Android. Bấm mở đúng hồ sơ/ví của phiên điện thoại.
5. Trước lúc tin đến, xác nhận đã nhận đủ hoặc ghi sổ tiền hoàn: hàng đợi và service worker bỏ tin hỏi cũ. Hai khoản về cùng mã chỉ tổng hợp cho một khoản ứng, không mỗi khoản một tin.
6. Khởi động lại container: phiên, đăng ký, job và inbox còn. Rút mạng rồi nối lại trong TTL: kiểm kết quả thực tế, không suy diễn từ API gửi thành công.
7. Đổi phiên / trình duyệt: không đọc hồ sơ người khác; quyền Chrome không có nghĩa subscription đã gắn với ví mới. Màn setup đồng bộ subscription đã được cấp quyền về đúng phiên khi mở lại.

TTL thông thường hiện là 24 giờ (trước đây 5 phút); thông báo có expiresAt vẫn bị giới hạn theo hạn. Worker kiểm lại trạng thái trước gửi và service worker kiểm lúc nhận để không hiện lời hỏi đã đóng. Inbox giữ lịch sử dài hơn TTL push.

## Trạng thái tích hợp

Đã có PWA manifest/icons, metadata cài đặt, UI đăng ký/kiểm tra phía server, worker kiểm lại hồ sơ và bộ test. Chưa có URL deploy theo xác nhận của chủ sản phẩm; chưa thử hệ điều hành Android nhận FCM thật. Test trình duyệt mô phỏng quyền/subscription chỉ kiểm flow UI, không chứng minh điện thoại đã nhận push.
