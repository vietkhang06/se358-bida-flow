# Quy Trình Di Chuyển (Migration), Sao Lưu (Backup) & Phục Hồi (Recovery) Cơ Sở Dữ Liệu Cloudflare D1

Tài liệu này mô tả quy trình vận hành và vòng đời cơ sở dữ liệu D1 cho hệ thống **BidaFlow** (cập nhật theo `[BK-RC-05]` cho schema thanh toán `payments` / `payment_requests` / webhook), đáp ứng chuẩn kiểm soát dữ liệu và phân tách an toàn môi trường.

---

## 1. Cấu Hình Cơ Sở Dữ Liệu & Nguyên Tắc An Toàn

- **Hệ quản trị CSDL:** SQLite (Cloudflare D1 / Drizzle ORM).
- **Quy tắc tuyệt đối:** Không bao giờ chạy thao tác phá hủy (`DROP`, reset, restore thử nghiệm) hoặc dữ liệu thử nghiệm trực tiếp trên Production.
- **Thư mục Migration:** `drizzle/` chứa các file SQL đánh số tăng dần (`^\d+_.*\.sql$`). Không sửa đổi nội dung migration đã chạy lên staging/production; mọi thay đổi schema phải tạo migration mới.
- **Khóa migration (Migration Lock):** Chỉ một operator được phân quyền chạy migration tại một thời điểm sau khi xác nhận không có bản deploy/migration khác đang chạy, đã lưu D1 Time Travel bookmark và đã xuất backup hai phần (`--no-data` + `--no-schema`).

---

## 2. Quy Trình Khởi Tạo & Áp Dụng Migration

### 2.1. Kiểm tra checksum & sinh migration mới (`db/schema.ts`)
```bash
pnpm run db:generate
# Kiểm tra SHA-256 từng file migration và chạy diễn tập nâng cấp từ snapshot cũ
pnpm run db:rehearse
```

### 2.2. Khởi tạo cơ sở dữ liệu cục bộ (Local D1 Dev)
```bash
pnpm run build
for migration in ./drizzle/[0-9]*_*.sql; do
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file "$migration"
done
```

### 2.3. Áp dụng migration lên Remote D1 (Staging / Production)
> Chỉ thực hiện sau khi **đã tạo Time Travel bookmark + backup SQL**, đã kiểm tra SHA-256 file migration khớp commit ứng viên, và có phê duyệt chủ môi trường.
```bash
# 1. Lưu mốc Time Travel trước khi migrate
npx wrangler d1 time-travel info <DATABASE_NAME> --config wrangler.staging.jsonc

# 2. Áp dụng migration theo thứ tự tăng dần
npx wrangler d1 execute <DATABASE_NAME> --remote --config wrangler.staging.jsonc --file=./drizzle/<migration_file>.sql
```

---

## 3. Quy Trình Sao Lưu (Backup & Export)

### 3.1. Sao lưu tự động (Cloudflare Time Travel — 30 ngày)
```bash
npx wrangler d1 time-travel info <DATABASE_NAME>
```

### 3.2. Sao lưu thủ công hai pha (Schema + Data) — BẮT BUỘC cho phục hồi sạch
> **Lưu ý thực nghiệm Wrangler 4.92 & Remote Cloudflare D1 (`BK-RC-05`):**
> 1. `wrangler d1 export --local` sử dụng thư mục `<cwd>/.wrangler/state` (không nhận cờ `--persist-to`; dùng `--cwd <dir>` khi cần cô lập).
> 2. File export gộp (schema + data trong 1 file) xuất `CREATE TABLE` + `INSERT` theo thứ tự chữ cái bảng, có thể lỗi `no such table: main.users` khi khôi phục vào D1 rỗng do khóa ngoại tham chiếu bảng đứng sau theo bảng chữ cái.
> 3. Trên **Remote Cloudflare D1**, `wrangler d1 execute --remote --file` kiểm tra `FOREIGN KEY` theo từng batch câu lệnh và có thể từ chối `backup_data.sql` nếu thứ tự bảng chữ cái chèn `audit_logs`/`invoices` trước `roles`/`users` (`SQLITE_CONSTRAINT_FOREIGNKEY`). Do đó khi phục hồi vào Remote D1 rỗng: **xuất tách 2 pha (`--no-data` + `--no-schema`)**, dùng `scripts/d1-restore-order.mjs` (đọc trực tiếp đồ thị FK từ `backup_schema.sql`, fail-closed nếu gặp bảng/câu lệnh lạ) để sinh `backup_*_data_ordered.sql`, nạp schema trước rồi nạp `backup_*_data_ordered.sql`!

```bash
# Xuất từ Remote D1 (Staging / Production)
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
npx wrangler d1 export <DATABASE_NAME> --remote --no-data --output=./backup_${STAMP}_schema.sql
npx wrangler d1 export <DATABASE_NAME> --remote --no-schema --output=./backup_${STAMP}_data.sql
sha256sum ./backup_${STAMP}_schema.sql ./backup_${STAMP}_data.sql > ./backup_${STAMP}.sha256

# Xuất từ Local D1 (từ thư mục chứa .wrangler/state)
npx wrangler d1 export DB --local --no-data --output=./backup_local_schema.sql
npx wrangler d1 export DB --local --no-schema --output=./backup_local_data.sql
```

---

## 4. Quy Trình Phục Hồi (Recovery & Restore)

### 4.1. Phục hồi qua Time Travel (Point-in-time Recovery)
```bash
# Phục hồi về bookmark đã ghi trước khi migrate/deploy
npx wrangler d1 time-travel restore <DATABASE_NAME> --bookmark=<BOOKMARK_ID>

# Hoặc về mốc thời gian ISO UTC xác định
npx wrangler d1 time-travel restore <DATABASE_NAME> --timestamp="2026-12-15T12:00:00Z"
```

### 4.2. Phục hồi từ bản SQL Backup hai pha vào Database Cứu Hộ Cô Lập
> **Bắt buộc:** Không nạp trực tiếp `backup_${STAMP}_data.sql` theo thứ tự bảng chữ cái vào Remote D1 vì sẽ gặp lỗi `SQLITE_CONSTRAINT_FOREIGNKEY`. Luôn tạo file `backup_${STAMP}_data_ordered.sql` bằng công cụ fail-closed theo đồ thị khóa ngoại `scripts/d1-restore-order.mjs`, kiểm tra checksum/manifest, và **chỉ công bố phục hồi thành công sau khi đối chiếu Pre/Post parity & 0 khóa ngoại mồ côi**.

```bash
# 1. Xác minh checksum của bản backup gốc trước khi xử lý
sha256sum -c ./backup_${STAMP}.sha256

# 2. Sắp xếp các lệnh INSERT theo thứ tự cha-trước-con dựa trên đồ thị FK của schema (fail-closed)
node scripts/d1-restore-order.mjs \
  --schema ./backup_${STAMP}_schema.sql \
  --data ./backup_${STAMP}_data.sql \
  --out ./backup_${STAMP}_data_ordered.sql
sha256sum ./backup_${STAMP}_data_ordered.sql > ./backup_${STAMP}_data_ordered.sha256

# 3. Tạo database cứu hộ cô lập (tuyệt đối không chạy trực tiếp lên DB Production đang phục vụ)
npx wrangler d1 create <DATABASE_NAME_RECOVERY>

# 4. Nạp schema trước, sau đó nạp bản dữ liệu đã sắp xếp theo thứ tự khóa ngoại
npx wrangler d1 execute <DATABASE_NAME_RECOVERY> --remote --file=./backup_${STAMP}_schema.sql
npx wrangler d1 execute <DATABASE_NAME_RECOVERY> --remote --file=./backup_${STAMP}_data_ordered.sql

# 5. Đối chiếu manifest số bảng, số dòng, tổng tiền/điểm & khóa ngoại mồ côi trên D1 cứu hộ
# (Lưu ý thực nghiệm: Cloudflare D1 SQLite authorizer chặn PRAGMA integrity_check qua API với SQLITE_AUTH;
#  hãy chạy PRAGMA integrity_check/foreign_key_check trên bản SQLite cục bộ từ đúng 2 file schema + data_ordered,
#  đồng thời đối chiếu manifest & 0 orphan FK trực tiếp trên remote D1 trước khi xác nhận phục hồi thành công.)
npx wrangler d1 execute <DATABASE_NAME_RECOVERY> --remote --command="SELECT
  (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%') AS tables,
  (SELECT COUNT(*) FROM invoices) AS invoices,
  (SELECT COUNT(*) FROM payments) AS payments,
  (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum,
  (SELECT COALESCE(SUM(points),0) FROM memberships) AS loyalty_points,
  (SELECT COUNT(*) FROM payment_requests) AS payment_requests,
  (SELECT COUNT(*) FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id WHERE i.id IS NULL) AS orphan_payments,
  (SELECT COUNT(*) FROM payment_requests pr LEFT JOIN invoices i ON i.id = pr.invoice_id WHERE i.id IS NULL) AS orphan_payment_requests;"
```

---

## 5. Diễn Tập Tự Động (`BK-RC-05` / `BF-DB-01`)

1. **Diễn tập nâng cấp từ snapshot cũ (`0000..0003` -> `0004+`), backup/restore, manifest pre/post & ràng buộc chống trùng:**
   ```bash
   pnpm run db:rehearse
   # Lưu manifest JSON:
   node scripts/rehearse-d1.mjs --manifest-out docs/qa/evidence/BK-RC-05/sqlite-rehearsal-manifest.json
   ```
2. **Diễn tập Wrangler D1 local thực tế (`wrangler d1 execute` + `wrangler d1 export --no-data/--no-schema` + isolated restore):**
   ```bash
   node scripts/rehearse-wrangler-d1.mjs
   ```
3. **Kiểm thử replay webhook / idempotency sau khôi phục (`BK-RC-05`):**
   ```bash
   pnpm test
   ```
