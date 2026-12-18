# Operational Runbook: Payment Release Safety, D1 Migration & Disaster Recovery (`BK-RC-05`)

- **Owner:** Bùi Vạn Khải (`Zikenic`) · **Epic:** `SG1B-112` · **Priority:** `P0`
- **Phạm vi:** Cloudflare Workers + Cloudflare D1 (`bidaflow-staging-db` / production candidate), Billing Engine (`invoice.pay`), và SePay VietQR (`checkout`, `ipn`, `status`, `cancel`, `resolve`).
- **Trạng thái môi trường & Production Readiness:**
  - `UNIT/MOCK` & `D1 LOCAL`: **PASS**
  - `REMOTE ISOLATED DRILL` (2 D1 cô lập trên tài khoản Cloudflare `Zikenic`): **PASS** *(chỉ đo thao tác trong môi trường diễn tập cô lập với dữ liệu thử nhỏ: Time Travel `2.856s`, Two-Stage SQL Restore `7.547s`; **không suy rộng thành Production RTO/SLA**)*
  - `TEAM SHARED STAGING` (`bidaflow-staging-db` tài khoản `vietkhang06`): **`BLOCKED`** (chờ phối hợp chủ môi trường staging chạy trên RC SHA cuối sau khi merge)
  - `UAT` / Production Go-Live: **`NOT_RUN`** — **không coi diễn tập cục bộ hay cô lập là production-ready.**

---

## 1. Kế Hoạch Migration D1 & Checksum Manifest

Các migration được áp dụng tuần tự theo thứ tự từ điển tăng dần (`^\d+_.*\.sql$`), hoàn toàn **additive / backward-compatible** (không `DROP TABLE`, không xóa cột lịch sử, cột `payments.requested_amount` cho phép `NULL` cho giao dịch cũ):

| Thứ tự | File migration | Nội dung chính | SHA-256 (xác minh từ `rehearse-d1.mjs`) |
| :---: | --- | --- | --- |
| 0 | `drizzle/0000_natural_silvermane.sql` | Schema nền BidaFlow (34 bảng cốt lõi) | `6a0f079abf4eb01703696657654929cd13feffba3372467f03df8a6273d34361` |
| 1 | `drizzle/0001_login_rate_limits.sql` | Bảng giới hạn đăng nhập `login_rate_limits` | `77cc45ce03c96af8bcf162045e24fe3845e25e901df802bb3452c6430898fb43` |
| 2 | `drizzle/0002_payment_integrity.sql` | Khóa duy nhất `idx_payments_idempotency_key` & ràng buộc tiền | `8db9c5e29de890df717560466a32b597161fc68294368174edb149df4b668fe5` |
| 3 | `drizzle/0003_replenishment_requests.sql` | Bảng bổ sung kho `replenishment_requests` | `45ee551f633f67f3b137f95a5564a3b753db6f9f37b202f46e0023572eefaf42` |
| 4 | `drizzle/0004_payment_request_intent.sql` | Cột `payments.requested_amount` (nullable cho dữ liệu cũ) | `352975aa6dcb2eae72aee0a65c4de8113390e77c4988d50d8486cc1be7a0789e` |
| 5 | `drizzle/0005_sepay_payment_requests.sql` | Bảng `payment_requests` + unique index `order_code`, `idempotency_key`, `provider_transaction_id` | `c0a189d54bbdabb79c404a6ba02d5f843bc3d65c5b54000fa035cbf2405ff92c` |
| *(6)* | *(PR #71 `BK-RC-03`: `0006_webhook_reconciliation_safety.sql`)* | *Bảng `payment_webhook_events` + unique index tham chiếu ngoài (áp dụng khi PR #71 merge)* | *Kiểm tra qua `rehearse-d1.mjs` sau khi merge* |

### Quy trình Khóa Migration (Migration Lock Protocol)
1. **Đóng băng deploy:** Thông báo trên kênh vận hành, xác nhận không có PR/workflow deploy song song vào cùng Worker/D1.
2. **Ghi nhận khóa vận hành:** Ghi `migration_lock` (operator, SHA, timestamp UTC) trước khi thực thi và chỉ giải phóng sau khi smoke test PASS.
3. **Tạo điểm phục hồi trước khi chạy SQL:**
   - Chạy `wrangler d1 time-travel info <DB>` và lưu `<BOOKMARK_ID>` vào nhật ký release.
   - Chạy backup 2 pha `--no-data` và `--no-schema` + lưu `.sha256` vào kho lưu trữ phân quyền hạn chế (tuyệt đối không commit vào git).
4. **Thực thi forward-only:** Chạy đúng các file migration mới chưa có trên DB đích, xác minh đối chiếu manifest Pre/Post (tổng tiền `invoices`, `payments`, `shift_cash_movements`, `memberships.points` không sai lệch).

---

## 2. Secret Inventory (Redacted) & Phân Quyền Hạ Tầng

> **Cấm tuyệt đối:** Không đưa bất kỳ secret nào vào biến `NEXT_PUBLIC_*`, file `wrangler*.jsonc`, git commit, ảnh chụp màn hình hoặc log QA. Cấu hình qua `wrangler secret put <NAME> --config <CONFIG>`.

| Tên biến / Secret | Loại | Phạm vi môi trường | Mục đích & Chính sách xoay khóa | Giá trị (Redacted) |
| --- | --- | --- | --- | --- |
| `SETUP_CODE` | Secret | Staging / Prod | Bootstrap tài khoản ADMIN đầu tiên; gỡ hoặc xoay ngay sau khởi tạo | `[REDACTED]` |
| `SEPAY_ENV` | Plain Var | `sandbox` (Staging) / `production` (Prod chỉ khi duyệt) | Chọn URL gateway SePay | `sandbox` |
| `SEPAY_MERCHANT_ID` | Secret / Var | Staging / Prod | Định danh merchant khi ký checkout và đối chiếu IPN | `[REDACTED]` |
| `SEPAY_MERCHANT_SECRET` | Secret | Staging / Prod | Khóa HMAC-SHA256 ký form checkout phía server | `[REDACTED]` |
| `SEPAY_IPN_SECRET` | Secret | Staging / Prod | Khóa chính xác thực header `X-Secret-Key` của webhook IPN | `[REDACTED]` |
| `SEPAY_IPN_SECRET_PREVIOUS` | Secret (tùy chọn) | Staging / Prod | Khóa cũ trong cửa sổ zero-downtime key rotation (xóa sau khi xoay xong) | `[REDACTED]` |
| `SEPAY_IPN_HMAC_SECRET` | Secret (tùy chọn) | Staging / Prod | Khóa chính xác thực chữ ký HMAC-SHA256 trên raw body IPN | `[REDACTED]` |
| `SEPAY_IPN_HMAC_SECRET_PREVIOUS` | Secret (tùy chọn) | Staging / Prod | Khóa HMAC cũ trong cửa sổ xoay khóa | `[REDACTED]` |
| `SEPAY_PAYEE_ACCOUNT` / `SEPAY_PAYEE_BANK` | Secret / Var | Staging / Prod | Số tài khoản & ngân hàng thụ hưởng VietQR bắt buộc khớp khi nhận IPN | `[REDACTED]` |
| `SEPAY_IPN_MAX_AGE_SECONDS` | Plain Var | Staging / Prod | Cửa sổ chống replay timestamp (khuyến nghị `300` giây) | `300` |
| `SEPAY_AUTO_VERIFIED_APPROVED` | Plain Var | Staging / Prod | Chỉ đặt `true` sau khi test provider thành công & stakeholder phê duyệt | `false` |

### Quyền DB & Bảo mật Log / Retention
- **Cloudflare RBAC:** Nguyên tắc least-privilege — chỉ tài khoản chủ hạ tầng/Release Operator có quyền `D1 Edit` & `Workers Secrets`; tài khoản dev/QA chỉ đọc staging theo phân quyền.
- **Redaction:** `lib/server.ts` (`sanitizeAuditMetadata`, `sanitizeAuditSummary`) và `lib/sepay.ts` (`parseSePayIpnPayload`) loại bỏ PII khách hàng, cookie, token và secret trước khi ghi `audit_logs` / `payment_webhook_events`.
- **Audit Retention:** Tuân thủ [`docs/RUNBOOK_AUDIT_RETENTION.md`](RUNBOOK_AUDIT_RETENTION.md) — `dryRun: true` mặc định, chưa kích hoạt Cron xóa thật cho tới khi chính sách retention được phê duyệt; sao lưu `audit_logs` trước mọi đợt dọn dẹp.

---

## 3. Quy Trình Deploy & Post-Deploy Smoke Verification

1. **Pre-deploy gate (trên đúng candidate SHA):**
   - `node scripts/verify-pm-platform.mjs --strict` -> PASS
   - `pnpm lint && pnpm exec tsc --noEmit --incremental false && pnpm test && pnpm build` -> PASS
   - `pnpm run db:rehearse && node scripts/rehearse-wrangler-d1.mjs` -> PASS
2. **Backup + Migration:** Lưu Time Travel bookmark + export 2 pha -> áp dụng migration -> kiểm tra manifest Pre/Post.
3. **Deploy Worker:** `npx wrangler deploy --config wrangler.staging.jsonc` (ghi lại Worker version ID & SHA).
4. **Post-deploy Smoke Checks (không dùng tiền thật):**
   - `GET /api/auth/status` -> `200 OK`
   - `GET /api/payments/sepay/ipn` -> `405 Method Not Allowed` (`Allow: POST`)
   - `POST /api/payments/sepay/ipn` với sai `X-Secret-Key` -> `401 UNAUTHORIZED` (không tạo payment, không lộ secret)
   - Đăng nhập 5 vai trò thử nghiệm -> kiểm tra RBAC & tải `/api/app` không lỗi `5xx`
   - Kiểm tra 1 vòng hóa đơn test + SePay Sandbox (nếu được cấp quyền staging) + đối chiếu sổ `payments` & `work_shifts`
   - Kiểm tra log observability: `0` lỗi `500`, `0` secret leak.

---

## 4. Giám Sát (Monitoring) & Phản Ứng Sự Cố (Incident Response)

### Chỉ số cần giám sát (Cloudflare Workers Observability + D1)
- Tỷ lệ `5xx` trên `/api/action` và `/api/payments/sepay/*` (ngưỡng cảnh báo: > 0 trên endpoint IPN).
- Số lượng đột biến `401 UNAUTHORIZED` / `INVALID_SIGNATURE` / `STALE_TIMESTAMP` trên `/api/payments/sepay/ipn` (dấu hiệu sai key rotation hoặc tấn công giả mạo).
- Số `payment_requests` rơi vào trạng thái `REVIEW` (lệch số tiền, lệch tiền tệ, lệch payee, đến muộn sau `expires_at` hoặc sau `CANCELLED`).
- Số `payment_requests` kẹt `PENDING` quá `expires_at` (15 phút).
- Sai lệch đối soát cuối ca (`work_shifts.difference != 0`) hoặc `SUM(payments)` lệch hóa đơn `PAID`.

### Quy Trình Xử Lý Sự Cố Thanh Toán (P0/P1)
1. **Khoanh vùng (Contain):** Ghi nhận timestamp (UTC & GMT+7), môi trường, Worker SHA, mã đơn đã redaction. Không chỉnh tay trạng thái hóa đơn hay xóa bản ghi `payments` / `audit_logs` trên DB!
2. **Bảo toàn bằng chứng:** Lưu bookmark Time Travel + export 2 pha hiện trạng trước khi thực hiện bất kỳ thao tác khắc phục nào.
3. **Phân loại & Khắc phục:**
   - *Sai key sau xoay khóa:* Cập nhật lại `SEPAY_IPN_SECRET_PREVIOUS` qua `wrangler secret put`; yêu cầu provider retry (idempotency bảo vệ không thu trùng).
   - *Lỗi logic Worker trên code mới:* Rollback Worker version qua `npx wrangler rollback --config <CONFIG>` (giữ nguyên schema additive nếu không hỏng dữ liệu).
   - *Hỏng dữ liệu nghiêm trọng (cần phê duyệt chủ môi trường + owner):* Dùng `wrangler d1 time-travel restore` về bookmark trước sự cố (hoặc phục hồi bản backup 2 pha vào DB cứu hộ rồi kiểm chứng manifest trước khi cắt lưu lượng).
4. **Sau phục hồi (Post-Restore Safety):** Xác minh các giao dịch `PENDING` và `PAID` bằng truy vấn đối soát; mọi webhook retry cho giao dịch đã `PAID` sẽ tự khử trùng (`deduplicated: true`) nhờ unique index `idx_payments_idempotency_key` & `idx_payment_requests_provider_tx`.

---

## 5. Checklist Diễn Tập DR (Disaster Recovery)

- [x] **Local SQLite Legacy Upgrade (`0000..0003` -> `0004..0005`):** PASS (`scripts/rehearse-d1.mjs`) — 0 mất dữ liệu, `requested_amount IS NULL` tương thích ngược, 0 lỗi FK, `PRAGMA integrity_check = ok`.
- [x] **Local Wrangler D1 Two-Stage Export & Isolated Restore:** PASS (`scripts/rehearse-wrangler-d1.mjs`) — `wrangler d1 export --no-data` + `--no-schema` -> restore vào DB cô lập -> khớp 100% bảng/dòng/tổng tiền/trạng thái `PENDING`, `integrity_check = ok`, `0` FK violations.
- [x] **Post-Restore Replay & Idempotency Verification:** PASS (`tests/bk-rc-05-d1-release-safety.test.mjs`) — replay `PAID` IPN trả `200 deduplicated: true` (0 payment/point/cash trùng); settle `PENDING` IPN sau restore đúng 1 lần rồi retry khử trùng; 0 rò rỉ secret.
- [x] **Isolated Remote Cloudflare D1 Drill (Zikenic Cloudflare account):** PASS (`scripts/rehearse-cloudflare-remote.mjs`, `docs/qa/evidence/BK-RC-05/cloudflare-remote-d1-rehearsal.json`) — nâng cấp thực tế trên Remote Cloudflare D1 (`0000..0003` -> `0004..0005`), xuất 2 pha `--remote` (`8.7s`), sinh `data_ordered.sql` qua công cụ fail-closed `scripts/d1-restore-order.mjs` và phục hồi sang Remote D1 cô lập (thời gian đo trong diễn tập cô lập: **`7.547s`**), diễn tập **Time Travel Rollback** thực tế từ lỗi giả lập `points=999999` về bookmark trước đó `points=26` (thời gian đo trong diễn tập cô lập: **`2.856s`**; chỉ là số đo thao tác cô lập, **không phải Production RTO/SLA**), xác minh unique constraints ngay trên Remote Recovery D1, và dọn sạch DB tạm.
- [ ] **Team Shared Staging (`bidaflow-staging-db` / `bidaflow-staging` trên tài khoản `vietkhang06`) & Live SePay Sandbox:** **`BLOCKED`** — DB staging chung nằm trên tài khoản Cloudflare của `vietkhang06`; cần phối hợp chủ môi trường staging chạy trên SHA RC cuối cùng sau khi các PR được duyệt & merge.
- [ ] **Production Go-Live Approval:** **`NOT_RUN`** — Chờ hoàn tất team staging rehearsal, UAT sign-off và phê duyệt chính thức từ owner/stakeholder.

---

## 6. Rủi Ro Mở & Đầu Mối (Open Risks / Owners)

| Rủi ro | Mức độ | Trạng thái | Đầu mối & Hành động đóng |
| --- | :---: | :---: | --- |
| Chưa chạy rehearsal backup/restore & rollback trên **Team Staging D1 chung** (`bidaflow-staging-db`, tài khoản `vietkhang06`) | P0 | `BLOCKED` | Đã hoàn tất diễn tập thực tế trên Remote Cloudflare D1 cô lập (tài khoản `Zikenic`, RTO Time Travel `2.9s` / SQL Restore `7.5s`); cần phối hợp `vietkhang06` chạy lại trên `bidaflow-staging-db` tại RC SHA cuối |
| Chưa chốt chính sách retention `audit_logs` & Production RTO/RPO SLA chính thức | P1 | `OPEN` | Chủ hạ tầng + PM: phê duyệt chính sách retention trong `RUNBOOK_AUDIT_RETENTION.md` và xác định SLA mục tiêu (số đo `2.856s`/`7.547s` chỉ thuộc diễn tập cô lập quy mô nhỏ, không phải SLA production) |
| Chưa thử nghiệm xoay khóa (`SEPAY_IPN_SECRET_PREVIOUS`) với webhook SePay Sandbox thật trên staging | P1 | `BLOCKED` | Chủ staging + `Zikenic`: chạy sau khi staging secrets & URL callback được cấu hình |
