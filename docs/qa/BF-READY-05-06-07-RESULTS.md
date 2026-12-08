# BF-READY-05 / BF-READY-06 / BF-READY-07 — Kết quả kiểm thử & đối soát

- **Nhánh PR:** `feat/bf-ready-05-06-07` (base `main` tại `b9fa66f`)
- **Môi trường kiểm thử thực tế:** Cloudflare Worker build cục bộ + Cloudflare D1 local (Miniflare/Wrangler `4.92.0`) + Playwright (`1.65.2`) trên trình duyệt Chromium thực, không mock `/api/app`, `/api/action` hoặc cơ sở dữ liệu.
- **Lưu ý phạm vi môi trường & cổng thanh toán:**
  - **Cổng thanh toán (`BF-READY-06`):** Phạm vi repo hiện tại áp dụng chế độ **xác nhận thủ công giao dịch bên ngoài** (`MANUAL_EXTERNAL`) cho `BANK_TRANSFER`, `CARD` và `EWALLET`; chưa cấu hình provider cổng thanh toán trực tuyến hay thông số sandbox. Không công bố tự động xác nhận qua webhook/cổng.
  - **Remote D1:** Không thực hiện chạy trên remote Cloudflare staging D1 trong lượt này do chưa có URL/credentials staging; toàn bộ bằng chứng E2E dưới đây được xác thực trên Worker + D1 local.

---

## 1. BF-READY-05 — Idempotency từ màn thu ngân đến hóa đơn & ca tiền

### Thay đổi đã triển khai
- **Client state machine (`lib/payment-intent.ts`):** Sinh `idempotencyKey` duy nhất theo lần thanh toán (`pay-${invoiceId}-${uuid}`), giữ nguyên khóa khi retry cùng payload hoặc khi kết quả trước chưa rõ (`uncertain = true`), và chỉ xoay khóa mới nếu thu ngân thay đổi phương thức/số tiền/tham chiếu sau một lỗi validation 4xx xác định.
- **UI màn thu ngân (`components/invoice-payment-dialog.tsx` & `components/bidaflow-app.tsx`):**
  - Khóa nút submit và input đồng bộ (`inFlightRef` + `busy`) khi đang gửi `invoice.pay` để ngăn double-click.
  - Khi gặp lỗi mạng/abort/5xx (`isUncertainPaymentError`), giữ nguyên `idempotencyKey`, đồng bộ lại dữ liệu từ `/api/app`, và **giữ nguyên trạng thái `uncertain`** cùng khóa input cho tới khi tìm thấy bản ghi `payments` khớp `idempotency_key` (bấm **Đồng bộ** sẽ không xóa `uncertain` nếu chưa xác minh được kết quả trên máy chủ; nếu hóa đơn chuyển `PAID` mà chưa khớp khóa, UI chặn tạo payment intent mới):
    - Nếu giao dịch đã commit trên D1: thông báo đã ghi nhận thành công kèm số tiền và hậu tố khóa, không cho gửi trùng.
    - Nếu chưa commit: giữ nguyên khóa để bấm **Thử lại thanh toán** an toàn.
- **Backend, Schema & invariants (`app/api/action/route.ts`, `db/schema.ts`, `drizzle/0004_payment_request_intent.sql` & `lib/action-contract.ts`):**
  - `invoice.pay` yêu cầu `amount` nguyên VND; lưu `payments.requested_amount` (`0` cho thanh toán toàn bộ phần còn lại, số nguyên dương cho số tiền cụ thể; tương thích 100% với migration `0004_payment_request_intent.sql` trên PR #65).
  - `resolveIdempotentReplay()` chạy sau kiểm tra method/mode và ở mọi nhánh tranh chấp đồng thời, đối chiếu chặt `invoice_id`, `method`, `requested_amount`, `reference` và `received_by`: trả `200 OK` (`deduplicated: true`) khi retry đúng intent kể cả sau khi hóa đơn đã `PAID` hoặc ca đã `CLOSED`, và trả `409 Conflict` nếu tái sử dụng khóa cho intent khác (bao gồm `amount=0` ↔ explicit `amount`, hoặc payment lịch sử có `requested_amount IS NULL`).
  - Chặn `invoice.cancel`, `invoice.split`, `invoice.merge` (khi hóa đơn nguồn đã có thanh toán một phần) và chặn `invoice.adjust(DISCOUNT)` làm tổng phải thu thấp hơn số tiền đã thu.

### Bằng chứng đã xác minh (Playwright + Worker/D1)
- `READY-05-POST-COMMIT-RESYNC-RECOVERY`: Bắt request `CASH` đầu tiên (140.000 ₫), cho Worker/D1 commit thật rồi abort response về trình duyệt lẫn lượt auto-resync `GET /api/app` đầu tiên -> UI giữ trạng thái `uncertain` với input khóa và đúng `idempotencyKey`; khi bấm **Đồng bộ** thành công, UI xác nhận đã ghi nhận trên máy chủ, ẩn nút submit, và D1 chỉ có **1** payment + **1** bút toán ca tiền mặt.
- `READY-05-PRE-SEND-RESYNC-PRESERVES-UNCERTAIN`: Abort request `BANK_TRANSFER` đầu tiên trước khi chạm Worker, bấm **Đồng bộ** khi D1 chưa có payment -> UI giữ nguyên banner `uncertain`, khóa input và giữ nguyên `idempotencyKey`; bấm **Thử lại thanh toán** gửi lại **cùng chính xác** `idempotencyKey` và D1 chỉ ghi **1** payment.
- `tests/concurrency-invariants.test.mjs` & `tests/invoicing-payments.test.mjs`: 5 request `CASH` cùng `idempotencyKey` chạy song song -> cả 5 trả `200`, D1 chỉ có **1** payment, **1** `shift_cash_movements`, **1** `loyalty_transactions` (+10 điểm); retry song song `amount=0` cùng trả `200` (1 payment), trong khi race `amount=100000` vs `amount=0` cùng khóa trả `200` + `409`; replay sau đóng ca trả `200 deduplicated: true`; mismatch `requested_amount`/method/reference/cashier/legacy `NULL` đều trả `409`.

---

## 2. BF-READY-06 — Phân biệt ghi nhận thủ công với thanh toán qua cổng

### Thay đổi đã triển khai
- **Chế độ ghi nhận tách biệt (`COUNTER_CASH` vs `MANUAL_EXTERNAL`) được cưỡng chế tại server:**
  - `CASH`: hiển thị trạng thái ca mở, cộng trực tiếp vào két tiền mặt trong ca; từ chối `400` nếu gửi `recordingMode="MANUAL_EXTERNAL"`.
  - `BANK_TRANSFER` / `CARD` / `EWALLET`: hiển thị khung chính sách **"Ghi nhận thủ công giao dịch bên ngoài · Chưa kết nối cổng tự động"**, bắt buộc nhập **Mã tham chiếu giao dịch** (3–80 ký tự) và tích checkbox xác nhận đã đối chiếu thực nhận bên ngoài khớp số tiền và mã hóa đơn. Server bắt buộc kiểm tra `externalConfirmed: true` và `reference` (3–80 ký tự) theo `method` (kể cả khi request bỏ qua `recordingMode` để vượt qua validation UI), và từ chối `400` nếu cặp `method`/`recordingMode` sai lệch.
- **Chống thu trùng theo mã tham chiếu:** Server kiểm tra không phân biệt hoa thường/khoảng trắng trùng lặp `reference` trên các kênh ngoài (`BANK_TRANSFER`, `CARD`, `EWALLET`), trả `409 Conflict` ở cả kiểm tra trước và truy vấn nguyên tử trong `INSERT INTO payments`.
- **Sổ đối soát & Phiếu in:** Thêm bảng **"Sổ đối soát giao dịch thanh toán"** tại màn Hóa đơn và hiển thị rõ hình thức ghi nhận + mã tham chiếu + thu ngân trên `InvoiceReceiptDialog`.

### Bằng chứng đã xác minh
- `READY-06-DUPLICATE-REFERENCE-409`: Thanh toán `BANK_TRANSFER` với tham chiếu `FT-MXF8EU0X-001` thành công, sau đó thử nhập lại `FT-MXF8EU0X-001` cho hóa đơn khác -> UI báo lỗi `409` từ server, D1 giữ nguyên `paid_amount = 0` ở hóa đơn thứ hai.
- Ảnh minh họa thực tế từ D1 local:
  - [Màn hình xác nhận thủ công](evidence/BF-READY-05-06-07/payment-manual-external.png)
  - [Sổ đối soát giao dịch](evidence/BF-READY-05-06-07/payment-ledger-reconciliation.png)
  - [Phiếu in có tham chiếu & voucher](evidence/BF-READY-05-06-07/receipt-print-preview.png)

---

## 3. BF-READY-07 — Đối soát doanh thu, hội viên, ca và chứng từ in

### Bảng đối chiếu kỳ vọng chốt trước vs kết quả thực tế

| Hạng mục kiểm tra | Kỳ vọng chốt trước | Kết quả API / D1 (`ready-05-06-07-reconciliation.test.mjs`) | Kết quả UI + D1 thực tế (`verify-ready-05-06-07.mjs`) | Trạng thái |
|---|---|---|---|---|
| Hóa đơn 1 (Khách lẻ, 100k bàn + 40k Sting) | Tổng `140.000 ₫`, thu `CASH` `140.000 ₫`, `PAID` | `140.000 ₫` (`PAID`) | `140.000 ₫` (`PAID`) | PASS |
| Hóa đơn 2 (VIP 10% + Voucher `20.000` + Phụ thu `10.000`) | Giảm `50.000 ₫`, Phụ thu `10.000 ₫`, Thực thu `260.000 ₫` (`CASH` `100k` + `BANK_TRANSFER` `100k` + `EWALLET` `60k`), `26` điểm | `260.000 ₫` (`PAID`), `26` điểm | `260.000 ₫` (`PAID`), `26` điểm | PASS |
| Hóa đơn 3 (Thu một phần, `60k CASH` + `40k CARD`) | `ISSUED`, đã thu `100.000 ₫`, còn `60.000 ₫`, loại khỏi doanh thu KPI | `ISSUED`, `paid = 100.000 ₫`, loại khỏi KPI | `ISSUED`, `paid = 100.000 ₫`, loại khỏi KPI | PASS |
| Hóa đơn 4 (Thử trùng ref `FT-...-001`) | Bị chặn `409`, `paid = 0 ₫` | `409`, `paid = 0 ₫` (`invoicing-payments.test.mjs`) | `409`, `paid = 0 ₫` | PASS |
| Sổ ca thu ngân (đầu ca `500.000 ₫`) | Tiền mặt vào ca: `140k + 100k + 60k = 300k`; Dự kiến chốt ca `800.000 ₫`, chênh lệch `0 ₫` (không cộng CK/Thẻ/Ví) | `expected_cash = 800.000`, `difference = 0` | `expected_cash = 800.000`, `difference = 0` | PASS |
| Ranh giới múi giờ (`16:50Z` vs `17:05Z` ngày `2026-12-07`) | ICT (`+07:00`): `2026-12-07 = 140k`, `2026-12-08 = 260k`; UTC: `2026-12-07 = 400k` (2 HĐ) | Khớp 100% ở `report.revenue` & CSV | `today_revenue = 400.000`, chuyển `Asia/Ho_Chi_Minh` ↔ `UTC` trên UI | PASS |
| Phân quyền đa vai trò (`ADMIN`, `MANAGER`, `CASHIER`, `SERVICE`, `WAREHOUSE`) | `SERVICE` chỉ xem hóa đơn & phiếu in (không có nút Tạo/Sửa/Hủy/Thanh toán); `CASHIER`/`SERVICE`/`WAREHOUSE` không xem báo cáo | Khớp 100% | Khớp 100% trên DOM & API | PASS |

### Ảnh bằng chứng bổ sung
- [Đối soát ca làm việc](evidence/BF-READY-05-06-07/shift-reconciliation.png)
- [Báo cáo KPI theo ICT](evidence/BF-READY-05-06-07/reports-kpi-ict.png)
- [Báo cáo KPI theo UTC](evidence/BF-READY-05-06-07/reports-kpi-utc.png)
- [Màn hình hóa đơn & phiếu in chỉ đọc của vai trò Phục vụ](evidence/BF-READY-05-06-07/service-readonly-receipt.png)
- [Bản ghi JSON chạy thực tế](evidence/BF-READY-05-06-07/verification-summary.json)

---

## 4. Lệnh chạy lại toàn bộ cổng kiểm tra

```powershell
node scripts/verify-pm-platform.mjs --strict
pnpm run db:rehearse
pnpm lint
pnpm exec tsc --noEmit --incremental false
pnpm test
pnpm build
pnpm run test:ux
node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs
node scripts/with-local-wrangler.mjs scripts/verify-ready-05-06-07.mjs
```
