# [BK-RC-03] Webhook xác nhận VietQR, đối soát bảo mật và chống thu trùng — Deliverables & Evidence

- **Owner:** Bùi Vạn Khải (`Zikenic`) · **Epic:** `SG1B-112` · **Priority:** `P0` · **Due:** `2026-12-15 (GMT+7)`
- **Liên quan / Phụ thuộc:** `BK-RC-02`, `VK-RC-03`, `SG1B-108`
- **Branch:** `feat/bk-rc-03-vietqr-webhook-security` (base `main` @ `7c79bbf`)
- **Trạng thái công bố `AUTO_VERIFIED`:** **CHƯA CÔNG BỐ PRODUCTION (`SANDBOX_PENDING_APPROVAL`)** — giữ `SEPAY_AUTO_VERIFIED_APPROVED=false` cho tới khi hoàn tất kiểm thử provider trên staging và có phê duyệt stakeholder. Không thực hiện giao dịch tiền thật.

---

## 1. Kiến trúc bảo mật & Schema chống thu trùng

### 1.1. Xác thực webhook độc lập user session (`lib/sepay.ts`, `lib/sepay-ipn.ts`)
- **Fail-closed:** Trả `503 IPN_NOT_CONFIGURED` nếu chưa cấu hình `SEPAY_IPN_SECRET` hoặc `SEPAY_IPN_HMAC_SECRET`.
- **Constant-time fixed-length digest comparison (`timingSafeEqualDigest`):** So sánh SHA-256 digest 32-byte thay vì vòng lặp theo độ dài chuỗi gốc, xử lý điểm lưu ý còn lại từ `PAYMENT_SECURITY_REVIEW.md`.
- **Zero-downtime Key Rotation:** Hỗ trợ đồng thời `SEPAY_IPN_SECRET` + `SEPAY_IPN_SECRET_PREVIOUS` và `SEPAY_IPN_HMAC_SECRET` + `SEPAY_IPN_HMAC_SECRET_PREVIOUS` (đánh giá toàn bộ slot không short-circuit; chỉ ghi `key_slot` dạng `primary` / `previous`, không bao giờ log giá trị bí mật).
- **Raw-body HMAC-SHA256:** Đọc raw body đúng 1 lần có giới hạn kích thước (`256 KiB`, vượt trả `413`), xác minh chữ ký `X-SePay-Signature` / `X-Signature` (`sha256=<hex>`, `<hex>`, hoặc `<base64>`) trên đúng byte gốc trước khi `JSON.parse`.
- **Anti-replay & Provider Request ID:**
  - Chặn timestamp cũ (`STALE_TIMESTAMP`) hoặc vượt quá đồng hồ tương lai (`FUTURE_TIMESTAMP`, lệch > 300s) khi cấu hình `SEPAY_IPN_MAX_AGE_SECONDS` (mặc định staging `300`) hoặc khi header `X-SePay-Timestamp` được gửi.
  - Khử trùng theo `provider_request_id` (`X-SePay-Request-Id` / `X-Request-Id` / `payload.request_id`) với unique index trên `payment_webhook_events`.
- **Định danh Merchant & Payee Account:** Đối chiếu `SEPAY_MERCHANT_ID`, `SEPAY_PAYEE_ACCOUNT` (chuẩn hóa bỏ khoảng trắng/dấu gạch), và `SEPAY_PAYEE_BANK` — sai lệch chuyển `REVIEW` và không ghi tiền.
- **Không coi redirect/click/QR là settlement:** Chỉ `POST /api/payments/sepay/ipn` đã xác thực mới được ghi `payments` và chuyển `PAID`.

### 1.2. Migration & Uniqueness Indexes (`drizzle/0006_webhook_reconciliation_safety.sql`)
- Bảng `payment_webhook_events`: lưu sổ đối soát webhook đã redaction (`payload_sha256`, `verification_status`, `outcome`, `reason`, `http_status`, `key_slot`; tuyệt đối không lưu raw body, secret, cookie hay PII khách hàng).
- `idx_webhook_events_provider_req`: `UNIQUE (provider, provider_request_id) WHERE provider_request_id IS NOT NULL AND verification_status = 'VERIFIED' AND outcome <> 'REJECTED'` — chỉ bản ghi đã xác thực chiếm khóa khử trùng, ngăn request giả mạo (`REJECTED_AUTH`) làm mất bản ghi `SETTLED` hợp lệ sau đó.
- `idx_payments_external_ref_unique`: `UNIQUE (LOWER(TRIM(reference))) WHERE method IN ('BANK_TRANSFER','CARD','EWALLET') AND reference IS NOT NULL AND TRIM(reference) <> ''`.
- **Preflight trước khi nâng cấp (`scripts/preflight-bk-rc-03-migration.mjs`):** Chạy kiểm tra dữ liệu trùng `LOWER(TRIM(reference))` trên DB hiện hữu trước khi áp dụng `0006_webhook_reconciliation_safety.sql` để tránh fail giữa chừng khi tạo unique expression index.
- **Phối hợp số thứ tự migration với nhánh UC40:** Do `origin/main` hiện đang ở `0005`, PR #71 giữ tạm số `0006`; nếu nhánh UC40 (cũng có migration `0006`) merge trước, PR #71 sẽ rebase & đổi số sang `0007` + cập nhật `drizzle/meta/_journal.json` và chạy lại toàn bộ FRESH / UPGRADE / backup-restore trước khi merge (không bao giờ sửa file migration đã áp dụng lên môi trường thật).
- Bảo toàn các index hiện hữu từ `0002` & `0005`: `idx_payments_idempotency_key`, `payment_requests_order_code_unique`, `payment_requests_idempotency_key_unique`, `idx_payment_requests_provider_tx`.

### 1.3. Thông báo thu ngân theo `VK-RC-03`
- `BillingView` (`components/bidaflow-app.tsx`): hiển thị banner cảnh báo đỏ (`data-sepay-review-banner="true"`) khi có `payment_requests` ở trạng thái `REVIEW`, kèm nút mở form đối soát gọi `POST /api/payments/sepay/resolve` (chỉ hiển thị cho role có `PAYMENTS_MANAGE`).
- `InvoicePaymentDialog` (`components/invoice-payment-dialog.tsx`): khi polling trạng thái nhận `REVIEW`, `EXPIRED`, `CANCELLED`, hoặc `FAILED`, thông báo rõ cho thu ngân và tự đồng bộ lại `/api/app`.
- `paymentChannelLabel` (`lib/payment-intent.ts`) + `InvoiceReceiptDialog` (`components/invoice-receipt.tsx`): phân tách rõ `Thu tiền mặt tại quầy`, `SePay VietQR (IPN)` và `Xác nhận thủ công bên ngoài`.

---

## 2. Matrix Response ACK / 200 / 4xx / 5xx / Retry Policy

| Tình huống sự kiện | HTTP Status | `retryable` | Trạng thái `payment_requests` | Ghi `payments` / Shift / Points | Audit & `payment_webhook_events` |
| --- | :---: | :---: | --- | --- | --- |
| Chưa cấu hình secret/HMAC | `503` | `true` | Không đổi | Không | Không (fail-closed) |
| Sai/thiếu `X-Secret-Key` | `401` | `false` | Không đổi | Không | `SEPAY_IPN_REJECTED` / `REJECTED_AUTH` |
| Sai/thiếu HMAC hoặc tamper 1 byte raw body | `401` | `false` | Không đổi | Không | `SEPAY_IPN_REJECTED` / `REJECTED_HMAC` |
| Payload > 256 KiB | `413` | `false` | Không đổi | Không | `SEPAY_IPN_REJECTED` / `REJECTED_PAYLOAD` |
| JSON lỗi hoặc thiếu trường bắt buộc | `400` | `false` | Không đổi | Không | `SEPAY_IPN_REJECTED` / `REJECTED_PAYLOAD` |
| Timestamp quá hạn / tương lai / thiếu | `401` | `false` | Không đổi | Không | `SEPAY_IPN_REJECTED` / `REJECTED_TIMESTAMP` |
| Mã đơn không tồn tại (`UNMATCHED`) | `200` ACK | `false` | Không có | Không | `SEPAY_IPN_UNMATCHED` / `UNMATCHED` |
| Sai Merchant / Payee Account / Payee Bank | `200` ACK | `false` | `REVIEW` | Không | `SEPAY_IPN_REVIEW` / `REVIEW` |
| Sai tiền tệ (`USD` ≠ `VND`) | `200` ACK | `false` | `REVIEW` | Không | `SEPAY_IPN_REVIEW` / `REVIEW` |
| Thiếu tiền (`UNDERPAY`) / Dư tiền (`OVERPAY`) / Lệch `tx_amount` | `200` ACK | `false` | `REVIEW` (`mismatchType`, `deltaAmount`) | Không | `SEPAY_IPN_REVIEW` / `REVIEW` |
| Callback đến muộn sau `expires_at` (`LATE_AFTER_EXPIRY`) | `200` ACK | `false` | `REVIEW` | Không | `SEPAY_IPN_REVIEW` / `REVIEW` |
| `SEPAY_ENV=production` nhưng `SEPAY_AUTO_VERIFIED_APPROVED !== 'true'` | `200` ACK | `false` | `REVIEW` (`AUTO_VERIFIED_NOT_APPROVED`) | **Không** (fail-closed) | `SEPAY_IPN_REVIEW` / `REVIEW` |
| `ORDER_PAID` sau `CANCELLED` / `EXPIRED` / `FAILED` | `200` ACK | `false` | `REVIEW` (`IPN_AFTER_*`) | Không | `SEPAY_IPN_REVIEW` / `REVIEW` |
| `ORDER_PAID` khi hóa đơn đã `PAID` / `CANCELLED` | `200` ACK | `false` | `REVIEW` | Không | `SEPAY_IPN_REVIEW` / `REVIEW` |
| `ORDER_CANCELLED` / `ORDER_FAILED` đến muộn sau `PAID` (out-of-order) | `200` ACK | `false` | Giữ nguyên `PAID` (`outOfOrder: true`) | Không đổi | `SEPAY_IPN_OUT_OF_ORDER` / `OUT_OF_ORDER` |
| Hợp lệ (`ORDER_PAID`, primary hoặc previous key slot) | `200` ACK | `false` | `PAID` | Tạo **1** `payments` (`BANK_TRANSFER`), **0** cash drawer, **1** loyalty khi tất toán | `SEPAY_IPN_INVOICE_PAID` (hoặc `PARTIAL_PAID`) + `SETTLED` chung 1 D1 batch |
| Replay / Duplicate (cùng `provider_request_id` hoặc cùng `provider_transaction_id` & `order_code`) | `200` ACK (`deduplicated: true`) | `false` | Giữ `PAID` | **0** bản ghi mới | `DEDUPLICATED` (khôi phục audit nếu thiếu) |
| Lỗi D1 nội bộ khi ghi transaction batch | `500` | `true` | Rollback nguyên tử về `PENDING` | **0** bản ghi | Không tạo audit thành công giả; provider retry an toàn |

---

## 3. Redacted Provider Test Evidence & Kết quả theo môi trường

Tất cả fixture sử dụng bộ tạo chữ ký giả lập an toàn tại `lib/sepay-fixtures.ts` (`buildSignedSePayWebhookRequest`, `createSePayOrderPaidPayload`, `redactProviderEvidence`); không có bí mật hoặc số tài khoản thật trong mã nguồn hay log.

| Môi trường | Trạng thái | Lệnh kiểm thử | Kết quả (Pass / Fail / Skip) | Ghi chú & Đường dẫn |
| --- | :---: | --- | --- | --- |
| `UNIT/MOCK` (Node SQLite + mock env) | **PASS** | `pnpm test` | **262 pass / 0 fail / 0 skip** (bao gồm 8 case mới tại `tests/bk-rc-03-webhook-security.test.mjs` và 25 case tại `tests/sepay-ipn.test.mjs`) | Toàn bộ CI gate (`verify-pm-platform --strict`, `lint`, `tsc`, `build`) PASS |
| `D1 LOCAL` (Wrangler / Miniflare D1 thực) | **PASS** | `$env:BIDAFLOW_TEST_SEPAY_D1="1"; node --experimental-strip-types --import ./tests/helpers/register-loader.mjs --test tests/sepay-ipn.test.mjs tests/bk-rc-03-webhook-security.test.mjs` | **33 pass / 0 fail / 0 skip** | Chạy thật trên D1 local đủ migration `0000`–`0006` |
| `D1 LOCAL` (Playwright UX) | **PASS** | `pnpm run test:ux` | **13 pass / 0 fail / 0 skip** | Xác minh `InvoicePaymentDialog` & responsive/accessibility |
| `REMOTE STAGING` (Cloudflare Staging D1 + Hosted SePay Sandbox) | **BLOCKED** | `npx wrangler whoami` | `NOT_RUN` (`BLOCKED`) | Máy local chưa đăng nhập tài khoản Cloudflare staging (`You are not authenticated`), chưa có credentials SePay Sandbox/payee live và chưa có lịch staging owner |
| `UAT` (Nghiệm thu stakeholder & công bố `AUTO_VERIFIED`) | **NOT_RUN** | N/A | `NOT_RUN` | Chờ hoàn tất kiểm thử trên staging với provider thật (sandbox) và phê duyệt chính thức của stakeholder; không tự ký UAT |

---

## 4. Rủi ro mở & Điều kiện nghiệm thu tiếp theo
1. Cần chủ môi trường staging áp dụng `drizzle/0006_webhook_reconciliation_safety.sql` lên `bidaflow-staging-db`, cấu hình `SEPAY_IPN_SECRET` (và `SEPAY_IPN_SECRET_PREVIOUS` khi xoay khóa), `SEPAY_IPN_HMAC_SECRET` (nếu bật ký raw-body), `SEPAY_PAYEE_ACCOUNT`, `SEPAY_PAYEE_BANK`.
2. Chỉ bật `SEPAY_AUTO_VERIFIED_APPROVED=true` sau khi chạy thành công test provider trên staging và có biên bản chấp thuận stakeholder.
