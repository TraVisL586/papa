# Cơ sở dữ liệu chung và quy trình Migration SQL

Tài liệu chốt hạ tầng PostgreSQL dùng chung cho PAPA, quy ước khóa dữ liệu, schema `pg-boss` và cách vận hành bộ chạy migration SQL có phiên bản (`DB`).

## 1. Hạ tầng và kết nối

| Môi trường | Nơi chạy | Kết nối |
|---|---|---|
| Online (Railway) | Service `Postgres` trong môi trường production | `DATABASE_URL=${{Postgres.DATABASE_URL}}` |
| Dev local | PostgreSQL 16–18 cài máy hoặc chạy bằng Docker (`postgres:17-alpine`) | `DATABASE_URL` trong `.env` (không commit `.env`) |

### Tách tài khoản Migration và App runtime

- `MIGRATION_DATABASE_URL` *(tùy chọn)*: Dùng riêng cho bước chạy migration, cần quyền DDL (`CREATE`, `ALTER`, `DROP` trong schema `public` và ghi bảng `schema_migrations`). Nếu chưa đặt, bộ chạy migration tự fallback về `DATABASE_URL`.
- `DATABASE_URL`: Tài khoản chạy ứng dụng Fastify và worker. Tối thiểu cần quyền DML (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) trên các bảng nghiệp vụ ở `public` và quyền tạo/đọc/ghi bảng trong schema `pgboss`.

## 2. Schema `pg-boss`

- `PgBoss` trong `src/backend/modules/notifications/routes.mjs` dùng schema mặc định `pgboss` và tự khởi tạo bảng hàng đợi khi `boss.start()` chạy.
- **Không** viết file migration SQL trong `migrations/` để tạo hay chỉnh sửa các bảng nội bộ của `pgboss`.
- Với tài khoản riêng, DBA tạo trước schema `pgboss` và đặt tài khoản app làm owner để worker có thể khởi tạo và nâng cấp bảng hàng đợi. Với một tài khoản có quyền tạo schema, app có thể tạo schema nếu chưa có.

## 3. Quy ước khóa phiên, hồ sơ và chống trùng

Mọi bảng nghiệp vụ mới phải tuân theo các quy ước sau để bảo đảm tách biệt phiên và an toàn khi retry:

1. **Khóa phiên (`recipient`)**:
   - Dùng `recipient uuid NOT NULL` lấy từ cookie phiên `papa_guest` phía máy chủ (`guest(request, reply)`).
   - Không dùng ID phiên do trình duyệt tự gửi lên trong body/query làm nguồn xác thực.
2. **Khóa hồ sơ và quyền sở hữu**:
   - Hồ sơ dùng `id uuid PRIMARY KEY`. Mọi câu đọc, cập nhật hoặc mở hồ sơ từ thông báo phải kiểm tra kèm `recipient` (trả `404` hoặc từ chối khi sai phiên).
3. **Chống trùng và xử lý đồng thời**:
   - Ràng buộc duy nhất bằng `UNIQUE` hoặc partial unique index cho trạng thái đang hoạt động (ví dụ `shopping_watch_one_active`, `payment_id UNIQUE`) và `dedupeKey` khi phát thông báo.
   - Các cập nhật trạng thái từ giao diện/API giữ cột `revision` tăng dần hoặc kiểm tra điều kiện khi `UPDATE`; giao dịch cần tuần tự hóa theo phiên dùng `BEGIN ... COMMIT` kết hợp `FOR UPDATE` hoặc advisory lock (`pg_advisory_xact_lock`).

## 4. Quy ước đặt tên và viết file Migration SQL

Toàn bộ file SQL đặt trong `migrations/`. Mỗi module tự giữ và chịu trách nhiệm cho migration nghiệp vụ của mình.

- **Định dạng tên file bắt buộc**: `NNN_module_mo_ta.sql`
  - `NNN`: tối thiểu 3 chữ số tăng dần (`001`, `002`, `003`, ...), **không được trùng số** với file khác.
  - Chỉ dùng chữ thường `a-z`, số `0-9` và dấu gạch dưới `_`, kết thúc bằng `.sql`.
  - Trước khi đặt số mới, hãy lấy `origin/main` mới nhất để tránh trùng số thứ tự giữa các PR.
- **Không sửa file đã áp dụng (append-only)**:
  - Bộ chạy lưu mã băm SHA-256 (chuẩn hóa xuống dòng LF) vào bảng `schema_migrations (version, checksum, applied_at)`.
  - Nếu file đã chạy bị chỉnh sửa nội dung, bộ chạy sẽ báo lỗi lệch checksum và dừng lại. Khi cần đổi cấu trúc, hãy tạo file số tiếp theo (`ALTER TABLE ...`).
- **Transaction**:
  - Mặc định mỗi file SQL chạy trọn vẹn trong một transaction (`BEGIN ... COMMIT`); nếu lỗi giữa chừng sẽ `ROLLBACK` toàn bộ và giữ nguyên lịch sử.
  - Chỉ khi cần lệnh PostgreSQL không chạy được trong transaction (ví dụ `CREATE INDEX CONCURRENTLY`), đặt dòng `-- no-transaction` ở đầu file.
- **An toàn chạy lặp**: Ưu tiên `IF NOT EXISTS` / `IF EXISTS` hợp lý để tương thích với DB đã chạy script khởi tạo trước đó.

### Ranh giới bảng hiện có theo module

| Nguồn tạo bảng | Bảng / Index | Module phụ trách |
|---|---|---|
| `migrations/001_wallet_demo_sessions.sql` | `wallet_demo_sessions` | `wallet` |
| `migrations/002_shopping_watch_preparation.sql` | `shopping_watches` (`shopping_watch_one_active`, `preparation`) | `shopping` |
| `migrations/003_test_payments.sql` | `test_payments` (`test_payments_recipient_created_idx`) | `payments` |
| `migrations/004_appointment_calendars.sql` | Kết nối Google Calendar và trạng thái OAuth | `appointments` |
| `migrations/005_appointment_cases.sql` | `actionable_inbox`, khóa chống trùng thông báo và bảng hồ sơ cuộc hẹn | `appointments` |
| `migrations/006_wallet_demo_ledger.sql` | Phiên bản số dư và `wallet_demo_transactions` | `wallet` |
| `migrations/007_finance_repayment_cases.sql` | Hồ sơ đối soát tài chính và quyết định theo hồ sơ | `repayments` |
| `migrations/008_shopping_checkout_confirmation.sql` | `test_payments.checkout_url` để khôi phục phiên Checkout | `payments` |
| `migrations/009_inbox_runtime_tables.sql` | `demo_cases`, `inbox_messages`, `push_subscriptions`, index đọc Hộp thư và bảng `shopping_conversations` | `notifications`, `shopping` |
| `migrations/010_workshop_registrations.sql` | `workshop_registrations` (`workshop_registrations_recipient_created_idx`, `workshop_registrations_recipient_idempotency_idx`, `workshop_registrations_event_order_idx`) | `workshop` |
| `migrations/migrate.mjs` | `schema_migrations` | Hạ tầng chung (`DB`) |

## 5. Cách chạy Migration

### Trên máy local (từ gốc repo)

```sh
# Áp dụng các migration chưa chạy (đọc .env nếu có)
pnpm migrate

# Xem danh sách file đã áp dụng / đang chờ
pnpm migrate --status
```

Bộ chạy dùng PostgreSQL advisory lock (`papa:schema_migrations`) nên chống chạy chồng chéo giữa nhiều tiến trình, chạy lại nhiều lần không lỗi (idempotent) và ưu tiên `MIGRATION_DATABASE_URL` trước `DATABASE_URL`.

Quy trình chuẩn dùng `pnpm migrate`. Hai lệnh cũ của ví và đối soát vẫn chạy được và gọi cùng runner, áp dụng toàn bộ migration theo thứ tự.

### Trong container Docker & Railway

- `Dockerfile` đã đóng gói sẵn thư mục `migrations/` vào image production (`/app/migrations`).
- Đã cấu hình `preDeployCommand` (`node migrations/migrate.mjs`) và `healthcheckPath` (`/api/health`) ở cả `railway.json` và trực tiếp trên service `papa-app` của Railway để chạy migration trước mỗi lần khởi động bản deploy mới (và có thể cấu hình đồng thời trên dashboard Railway).
- Khi cần chạy tay trong container hoặc qua môi trường có biến DB:

```sh
node migrations/migrate.mjs
```
