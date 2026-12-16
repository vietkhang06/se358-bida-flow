# [BK-RC-04] Đối soát hóa đơn / ca / hội viên / discount / receipt / KPI — Deliverables & Evidence

- **Owner:** Bùi Vạn Khải (`Zikenic`) · **Epic:** `SG1B-112` · **Priority:** `P0` · **Due:** `2026-12-16 (GMT+7)`
- **Liên quan / Phụ thuộc:** `SG1B-109`, `BK-RC-01..03`, `GK-RC-03`
- **Branch:** `feat/bk-rc-04-financial-reconciliation` (base `main` @ `7c79bbf`)
- **Dataset & Independent Oracle:** [`docs/qa/BK-RC-04-RECONCILIATION-DATASET.json`](BK-RC-04-RECONCILIATION-DATASET.json)

---

## 1. Danh sách lỗi tài chính phát hiện & đã sửa trong PR này

| ID | Vị trí | Mô tả lỗi tài chính phát hiện | Biện pháp khắc phục (`app/api/action/route.ts`) |
| --- | --- | --- | --- |
| **BUG-FIN-01** | `invoice.adjust` (`DISCOUNT`) | Trước đây chỉ chặn giảm giá vượt số dư khi `alreadyPaid > 0`. Khi `alreadyPaid === 0`, giảm giá lớn hơn `total_amount` vẫn được chèn vào `invoice_adjustments`, làm `discount_amount > gross + surcharge` trong khi `total_amount` bị clamp về `0`, phá vỡ phương trình kế toán `table + service - discount + surcharge = total_amount` trên hóa đơn và báo cáo KPI. | Bắt buộc `amount <= invoice.total_amount - alreadyPaid` ở mọi trường hợp (`alreadyPaid >= 0`) cả ở kiểm tra trước lẫn điều kiện SQL nguyên tử trong `db.batch` (không còn dùng `MAX(0, ...)` che dấu số dư âm). Giảm đúng 100% vẫn được phép tạo hóa đơn `0 ₫` chuẩn xác. |
| **BUG-FIN-02** | `invoice.pay` (tích điểm hội viên) | Trước đây cộng điểm (`loyalty_transactions` + `memberships.points`) chạy trong `db.batch` tách rời sau batch ghi `payments` & `invoices = PAID`, có rủi ro hóa đơn đã `PAID` nhưng mất điểm nếu tiến trình lỗi giữa hai batch. | Gộp `INSERT INTO loyalty_transactions` và `UPDATE memberships` vào chung **một** `db.batch` nguyên tử với `payments` và `invoices`, bảo vệ bằng `NOT EXISTS` và `EXISTS (payments.id)` giống `lib/sepay-ipn.ts`. |
| **BUG-FIN-03** | `shift.close` (`expected_cash`) | Nhánh `ELSE -amount` trong `CASE` tính `expected_cash` không tách tường minh `WHEN type = 'CASH_OUT' THEN -amount ELSE 0 END` (nếu có dòng `CLOSING` tồn tại sẽ bị trừ nhầm). | Chuẩn hóa đồng nhất với `app/api/app/route.ts`: chỉ trừ `CASH_OUT`, các loại khác trả `0`. |
| **BUG-FIN-04** | `invoice.pay` (`audit_logs`, cả thu thường & hóa đơn `0 ₫`) | `await audit(..., "INVOICE_PAID", ...)` chạy ngoài `db.batch`; nếu ghi `audit_logs` lỗi thì tiền/điểm/ca đã commit nhưng không có audit và retry `idempotencyKey` trả `200` mà không phục hồi audit. | Đưa `auditStatement` có điều kiện (`EXISTS (payments + invoices.status)` cho thu thường; `changes()>0` cho `0 ₫`) vào chung **một** `db.batch` nguyên tử; nếu ghi audit lỗi sẽ rollback toàn bộ và retry cùng `idempotencyKey` chỉ commit đúng 1 lần (không ghi audit giả khi replay). |

---

## 2. Điều kiện Settlement & Ghi nhận Doanh thu (quy tắc nghiệp vụ kiểm chứng)
1. **Doanh thu KPI (`report.revenue` & `today_revenue`):** Chỉ tính hóa đơn `status = 'PAID'` có `paid_at` nằm trong khoảng `[startUtc, endExclusiveUtc)` theo múi giờ báo cáo (`Asia/Ho_Chi_Minh` hoặc `UTC`). Hóa đơn `ISSUED` (kể cả đã thu một phần), `DRAFT` và `CANCELLED` bị loại khỏi doanh thu KPI.
2. **Hóa đơn `0 ₫`:** Được giảm tối đa đúng 100% dư nợ, tất toán `PAID` không sinh dòng `payments` (`amount > 0`), không tăng két tiền mặt, không cộng điểm (`floor(0 / 10000) = 0`), và có mặt trong `invoice_count` với `revenue = 0`, bảo toàn đẳng thức `table + service - discount + surcharge = 0`.
3. **Két tiền mặt ca làm việc (`work_shifts` / `shift_cash_movements`):** Chỉ `CASH` cộng vào két tiền mặt; `BANK_TRANSFER` (thủ công hoặc SePay IPN), `CARD`, `EWALLET` chỉ ghi sổ `payments`, không tác động két tiền mặt.
4. **Thu tiền sau khi đóng ca:** `CASH` bị từ chối `400` khi không có ca `OPEN`; thanh toán ngoài (manual external / SePay IPN) vẫn được phép và không làm thay đổi ca đã chốt; replay idempotent của giao dịch `CASH` cũ vẫn trả `200 deduplicated: true` mà không tạo movement mới.
5. **Làm tròn & điểm hội viên:** Mọi số tiền là số nguyên VND (`Math.round` cho ưu đãi `%` hội viên, từ chối số lẻ thập phân ở `invoice.adjust` / `invoice.pay`); điểm hội viên tính `Math.floor(total_amount / 10000)` duy nhất 1 lần khi hóa đơn chuyển `PAID`.

> *Lưu ý:* Các quy tắc trên khớp hoàn toàn với code hiện hành trên `main`; cần owner nghiệp vụ ký xác nhận chính thức khi UAT trước khi đóng băng RC.

---

## 3. Bảng đối soát Before / After (Pre-locked Oracle vs Kết quả thực tế)

### 3.1. Bộ đối soát 7 kịch bản chuẩn (`tests/bk-rc-04-reconciliation.test.mjs` — SQLite & D1 Local)
| Kịch bản | Trước thu (`ISSUED`) | Giao dịch phát sinh | Sau thu (`D1`) | Khớp Oracle độc lập |
| --- | --- | --- | --- | :---: |
| `INV_WALKIN_CASH` (`2026-12-15T16:59:59Z`) | Bàn `100k` + DV `40k` = `140k` | `140k CASH` (trong ca) | `PAID`, `paid=140k`, ICT `12-15` / UTC `12-15` | PASS |
| `INV_MEMBER_MULTI` (`2026-12-15T17:00:00Z`) | Bàn `133.333` + DV `75k` − VIP 15% (`31.250`) − Voucher (`15k`) + Phụ thu (`12.917`) = `175k` | `50k CASH` + `65k CARD` + `60k SePay IPN` | `PAID`, `paid=175k`, `+17` điểm (1 lần), ICT `12-16` / UTC `12-15` | PASS |
| `INV_ZERO_VND` (`2026-12-16T03:00:00Z`) | Bàn `50k` − Giảm 100% (`50k`) = `0 ₫` (thử giảm `51k` bị chặn `400`) | Tất toán `0 ₫` | `PAID`, `0` dòng `payments`, `0` cash, `0` điểm | PASS |
| `INV_PARTIAL_ISSUED` | Bàn `160k` | `60k CASH` + `40k EWALLET` | `ISSUED`, `paid=100k`, còn `60k`, loại khỏi KPI | PASS |
| `INV_CANCELLED` | Bàn `90k` | Hủy hóa đơn (thử thu bị chặn `400`) | `CANCELLED`, `paid=0`, loại khỏi KPI | PASS |
| `INV_AFTER_SHIFT_CLOSED` (`2026-12-16T10:00:00Z`) | Bàn `80k` | Sau đóng ca: `CASH` bị chặn `400`; `80k BANK_TRANSFER` thành công | `PAID`, ca đã chốt giữ nguyên `expected_cash=750k` | PASS |
| `INV_OUT_OF_RANGE` (`2026-12-14T16:59:59Z`) | Bàn `70k` | `70k BANK_TRANSFER` | `PAID`, loại khỏi kỳ `2026-12-15..2026-12-16` | PASS |
| **Ca thu ngân** | Đầu ca `500.000 ₫` | `CASH` vào ca: `140k + 50k + 60k = 250k` (ngoài két `245k`) | `expected_cash = 750.000`, `actual = 750.000`, `diff = 0` | PASS |
| **KPI & CSV (ICT vs UTC)** | Kỳ `2026-12-15..2026-12-16` | ICT: `12-15 = 140k (1 HĐ)`, `12-16 = 255k (3 HĐ)`; UTC: `12-15 = 315k (2 HĐ)`, `12-16 = 80k (2 HĐ)` | Tổng `395.000 ₫`, CSV khớp từng cột từng ngày | PASS |

### 3.2. Bằng chứng Worker + Local D1 + Playwright (`scripts/verify-bk-rc-04.mjs`)
- **Bản ghi JSON Before/After:** [`docs/qa/evidence/BK-RC-04/reconciliation-before-after.json`](evidence/BK-RC-04/reconciliation-before-after.json)
  - Before: `paymentsCount = 0`, `vipPoints = 0`, `shiftExpectedCash = 500.000 ₫`, `todayRevenue = 0 ₫`.
  - After: `paymentsSum = 380.000 ₫` (`140.000 ₫ CASH` + `240.000 ₫` CARD/SePay IPN/EWALLET/post-close BANK_TRANSFER), `shift.expectedCash = 640.000 ₫`, `shift.difference = 0 ₫`, `vipLoyaltyPoints = 20`, `todayRevenuePaidOnly = 280.000 ₫` (loại trừ hóa đơn `ISSUED` thu một phần `100k` và hóa đơn `CANCELLED` `90k`).
- **Ảnh chụp giao diện thực tế (Local Wrangler Worker + D1):**
  - [Sổ hóa đơn & sổ đối soát giao dịch](evidence/BK-RC-04/billing-ledger-reconciliation.png)
  - [Phiếu in hiển thị phương thức, tham chiếu & thu ngân](evidence/BK-RC-04/receipt-multi-method.png)
  - [Chốt ca tiền mặt lệch 0 ₫](evidence/BK-RC-04/shift-closed-reconciliation.png)
  - [Báo cáo KPI theo múi giờ ICT](evidence/BK-RC-04/report-kpi-ict.png)

---

## 4. Báo cáo kiểm thử theo môi trường

| Môi trường | Trạng thái | Lệnh kiểm thử | Kết quả (Pass / Fail / Skip) | Ghi chú |
| --- | :---: | --- | --- | --- |
| `UNIT/MOCK` (SQLite) | **PASS** | `pnpm test`, `pnpm lint`, `pnpm exec tsc --noEmit --incremental false`, `node scripts/verify-pm-platform.mjs --strict`, `pnpm build` | **256 pass / 0 fail / 0 skip** | Bao gồm 2 suite mới tại `tests/bk-rc-04-reconciliation.test.mjs` |
| `D1 LOCAL` (Miniflare D1) | **PASS** | `$env:BIDAFLOW_TEST_BKRC04_D1="1"; node --experimental-strip-types --import ./tests/helpers/register-loader.mjs --test tests/bk-rc-04-reconciliation.test.mjs` | **2 pass / 0 fail / 0 skip** | Xác minh đầy đủ 7 kịch bản oracle + concurrency trên D1 thật cục bộ |
| `D1 LOCAL` (Worker + Playwright) | **PASS** | `$env:BIDAFLOW_GK_RC_UAT="1"; node scripts/with-local-wrangler.mjs scripts/verify-bk-rc-04.mjs` | **PASS** (`0` page errors, 4 screenshots + JSON before/after) | Bao gồm SePay IPN, 0đ, partial, cancelled, post-close shift, receipt & KPI |
| `REMOTE STAGING` | **BLOCKED** | `npx wrangler whoami` | `NOT_RUN` (`BLOCKED`) | Máy local chưa xác thực Cloudflare staging; chưa chạy trên remote staging D1 |
| `UAT` | **NOT_RUN** | N/A | `NOT_RUN` | Chờ nghiệm thu độc lập và ký xác nhận quy tắc doanh thu/settlement từ owner |
