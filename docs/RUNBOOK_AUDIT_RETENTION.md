# Runbook: Audit Log Retention (`BF-SEC-01` / SG1B-6)

> **Trạng thái triển khai production: `BLOCKED` (chờ phê duyệt chính sách).**
> Các thông số chính sách chưa được phê duyệt chính thức: số ngày lưu giữ (`retentionDays`), múi giờ/thời điểm đánh giá, danh sách sự kiện miễn xóa (`exemptActions`), yêu cầu sao lưu/xuất lưu trữ trước khi xóa, và lịch Cron trên Cloudflare Workers.

## 1. Phạm vi (Scope)
- Chỉ áp dụng cho bảng `audit_logs` trong Cloudflare D1.
- Không xóa hoặc chỉnh sửa các bảng nghiệp vụ (`users`, `invoices`, `payments`, `work_shifts`, `play_sessions`, `orders`, `inventory_transactions`).
- Không có HTTP endpoint công khai để kích hoạt xóa audit; tác vụ chạy nội bộ qua `runAuditRetention(policy)` trong [lib/audit-retention.ts](../lib/audit-retention.ts) (hoặc script cục bộ [scripts/audit-retention.mjs](../scripts/audit-retention.mjs) ở chế độ `--fixture`).

## 2. Cơ chế cutoff & an toàn
- **Cutoff**: `cutoffIso = now - retentionDays * 86_400_000`. Chỉ các dòng thỏa điều kiện `julianday(created_at) < julianday(cutoffIso)` (trước cutoff nghiêm ngặt; dòng đúng thời điểm cutoff và sau cutoff được giữ lại) mới khớp.
- **Dry-run mặc định**: `dryRun` mặc định là `true`. Khi chạy dry-run, tác vụ chỉ đếm số bản ghi khớp `cutoffIso` (`matchedCount`) và trả về `hasMore: matchedCount > 0`, `deletedCount: 0`, `status: "completed"`. Để xóa thật bắt buộc truyền đồng thời `dryRun: false` và `confirmDelete: true`.
- **Phân trang, giới hạn D1 & khóa gia hạn (fencing lease)**: Quét keyset ổn định `(created_at ASC, id ASC)` với `batchSize` mặc định 200 (tối đa 1000) và `maxBatches` (mặc định 50, tối đa 1000). Mọi truy vấn sử dụng `json_each(?)` nên số bound parameters trên mỗi câu lệnh SQL tối đa là **8** (dưới giới hạn **100** của Cloudflare D1). Khóa `audit_retention_run_lock` trong `app_settings` mang `runId` và `expiresAt` (TTL mặc định 5 phút), được gia hạn nguyên tử trước mỗi batch và kiểm tra trực tiếp trong câu lệnh `DELETE` (`EXISTS (...)`).
- **Xử lý backlog (`partial` vs `completed` vs `lock_lost`)**:
  - `status: "completed", hasMore: false`: đã xóa hết toàn bộ bản ghi đủ điều kiện của lượt `cutoffIso`.
  - `status: "partial", hasMore: true`: đã chạm `maxBatches` và vẫn còn bản ghi đủ điều kiện. Chạy lại `runAuditRetention` (hoặc CLI `--days ... --max-batches ...`) để xử lý tiếp phần còn lại.
  - `status: "lock_lost", hasMore: true`: lease đã hết hạn hoặc bị tiến trình khác tiếp quản; tiến trình cũ dừng ngay và không giải phóng nhầm khóa mới.

## 3. Sao lưu trước khi kích hoạt xóa thật
Khi chính sách chính thức yêu cầu lưu trữ dài hạn trước khi xóa:
1. Export bảng `audit_logs` (hoặc snapshot D1 `wrangler d1 export`) trước thời điểm bật `confirmDelete: true`.
2. Xác nhận bản sao lưu đọc được và lưu ở kho lưu trữ được phân quyền.

## 4. Giám sát & dừng khẩn cấp
- Mỗi lần chạy trả về cấu trúc tổng hợp: `status`, `hasMore`, `dryRun`, `cutoffIso`, `matchedCount`, `deletedCount`, `batchesProcessed`, `maxBindCount`, `durationMs`, `exemptActions`, `errors`.
- Để dừng tác vụ định kỳ khi được bật sau này: tắt trigger Cron / đặt biến môi trường `AUDIT_RETENTION_ENABLED=false` (mặc định không bật Cron trong `vite.config.ts` / `build/sites-worker.ts`).
- **Giới hạn phục hồi**: Dữ liệu `audit_logs` đã xóa khỏi D1 **không thể hoàn tác** bằng script; chỉ có thể đối chiếu từ bản sao lưu D1 đã tạo trước đó.
