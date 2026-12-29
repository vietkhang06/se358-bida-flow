# Kết quả E2E SePay Sandbox trên localhost và context bàn giao (28/12/2026)

> Thực hiện theo `12-LOCAL-E2E-PROMPT.md`. Đã che dữ liệu nhạy cảm: không ghi secret hay mật khẩu vào file này.
> Kiểm thử chạy trên nhánh `fix/sepay-sandbox-reconciliation-reliability`. Thay đổi được gửi qua PR #82, nhánh `fix/sepay-reconcile-unknown-order-404`.

## 1. Tóm tắt
- **Đạt mục tiêu chính:** thu ngân tạo QR SePay từ app, bấm giả lập thanh toán Sandbox, hóa đơn **tự chuyển PAID**. Có đúng một khoản thu và có audit.
- **Tiền được ghi nhờ đối soát qua API (HO-06), chưa phải nhờ IPN.** `payment_webhook_events` có 0 bản ghi, nên HO-03/04 vẫn mở.
- **Có một sửa code:** khi SePay trả 404 ở order detail, app không còn trả 503 kéo dài.

## 2. Môi trường
- Windows 11, Node 24, pnpm. Chạy bằng Orca terminal.
- **Worker:** `node scripts/sepay-sandbox.mjs start`, cổng 127.0.0.1:5190, state `.wrangler/team-sandbox` (giữ nguyên, không init lại).
- **Proxy:** `node scripts/sepay-sandbox-proxy.mjs`, cổng 5191, chỉ mở IPN và `/health`.
- **Tunnel:** cloudflared, cài bằng winget tại `C:\Program Files (x86)\cloudflared\cloudflared.exe`.
  - Quick tunnel lúc kiểm thử: `https://eleven-chicken-ddr-notify.trycloudflare.com`. **Hostname đổi mỗi lần chạy lại.**
  - URL cũ `testament-amber-picnic-washington…` đã chết (DNS không phân giải).
- **`.dev.vars`:** chỉ đổi dòng `SEPAY_PUBLIC_BASE_URL`.
- **Đăng nhập app:** tài khoản quản trị duy nhất là `admin-sandbox@bidaflow.test`. Credential nằm trong `.wrangler/team-sandbox/admin.xml` (PSCredential DPAPI, dùng `Import-Clixml`). Không có tài khoản `admin@bidaflow.test`.

## 3. Kết quả theo chặng
| Chặng | Kết quả |
|---|---|
| Bước 1: tĩnh | lint OK, tsc OK, test 333/333, sau khi sửa 334/334; build OK; UX `sepay-payment-dialog` 4/4 |
| Tunnel và proxy | `/health` 200, GET `/api/payments/sepay/ipn` 405, GET `/api/payments/settings` 404 (đúng kỳ vọng) |
| Kiểm tra kết nối API SePay | OK |
| Mở cổng từ trình duyệt Orca | **Không được.** Form POST `target=_blank` mở ra `about:blank`, dữ liệu POST bị mất. Đây là giới hạn của trình duyệt nhúng, không phải bug code. **Hãy dùng Chrome hoặc Edge.** |
| Mở cổng từ Chrome | OK. Trang Sandbox hiện ACMEBank, tài khoản ảo `SBPAY…`, Merchant "Trần Bắc Huyền" (bình thường ở Sandbox) |
| Giả lập 1.000 đ, đơn `BF-261228084659-30D6B5` | PAID lúc 08:48:56 UTC. Audit `SEPAY_PROVIDER_RECONCILIATION_SETTLED`. Hóa đơn HD-261228084655-B3D0 PAID, 1 payment, tổng 1.000 |
| IPN tới Worker | **Không có.** Proxy không ghi POST nào, webhook events = 0 |

Ngoài ra trong phiên:
- Đơn `BF-261228084204-5488F8` cũng PAID qua đối soát lúc 08:42:26 (1 payment, 1.000 đ).
- Đơn `BF-261228082950-01B33A` đã CANCELLED. SePay chưa từng nhận đơn này (lỗi popup Orca).

## 4. Thay đổi code (chưa commit)
- **`lib/sepay-reconciliation.ts`:** `providerOrderDetail` trả `null` khi SePay trả 404. `reconcileSePayInvoice` bỏ qua đơn đó: giữ PENDING, không ghi tiền, trả 200.
  - Trước đây 404 thành `SEPAY_PROVIDER_REJECTED_404`, route trả 503 mãi, và hộp thoại khóa với thông báo "Chưa thể đối soát với SePay".
  - 401/403/5xx, redirect và phản hồi sai dạng vẫn chặn như cũ. Không đổi idempotency `sepay-ipn-<requestId>` hay điều kiện số dư.
- **`tests/sepay-ipn.test.mjs`:** thêm test "order unknown to SePay (404) keeps the request pending without a 503 or a payment". Test còn kiểm tra checkout lần hai mở lại đúng order cũ, không tạo order thứ hai. Thêm test một hóa đơn có hai yêu cầu PENDING: yêu cầu 404 được bỏ qua, yêu cầu CAPTURED vẫn ghi sổ đúng một lần.

## 5. Thao tác ngoài quy tắc, đã được chủ dự án cho phép
- **Mật khẩu admin:** agent ghi đè nhầm `admin.xml` sau khi lệnh đổi mật khẩu qua app lỗi 401, làm mất bản lưu mật khẩu cũ. Theo cho phép, agent đã `UPDATE` đúng một dòng `users` (PBKDF2 giống app) và ghi lại `admin.xml` bằng mật khẩu mới.
  - Bản sao state trước khi sửa: `%LOCALAPPDATA%\Temp\team-sandbox-state-backup-152650`.
- **Cấu hình thanh toán:** đã nhập Merchant ID, Merchant Secret và IPN Secret Sandbox do chủ dự án cung cấp.
- **Nên đổi Merchant Secret và IPN Secret Sandbox:** hai khóa này đã bị dán vào chat.

## 6. Việc còn lại
1. **HO-03/04 (IPN):** đặt IPN URL trên Merchant Test Mode = `<tunnel hiện tại>/api/payments/sepay/ipn`, kiểu JSON. Sau đó giả lập lại với hóa đơn mới. Kiểm tra theo thứ tự: log proxy có POST chưa, rồi `payment_webhook_events` VERIFIED hay REJECTED, rồi lịch sử IPN trên Merchant.
2. **HO-07 (tài khoản nhận):** Sandbox luôn thu vào ngân hàng giả lập ACMEBank (tài khoản ảo `SBPAY…`). Giao thức checkout SePay không có trường người nhận, nên app không đổi được tài khoản trên QR. Khi chạy Sandbox, để trống hai ô "Tài khoản nhận SePay / Mã ngân hàng SePay" để tránh REVIEW oan.
3. **Bước 7, nghiệm thu bổ sung:**
   - IPN đến sau khi đối soát đã ghi thì không cộng trùng.
   - Restart worker vẫn giữ cấu hình, lịch sử, số dư.
   - Doanh thu ca và tồn kho đúng.
4. **HO-01/02:** không đụng tới trong phiên này.
5. **UX (tùy chọn):** form `target=_blank` không chạy trong trình duyệt nhúng. Có thể thêm hướng dẫn "mở bằng Chrome", hoặc fallback mở cùng tab.
6. **Review:** PR #82 chờ review. Rủi ro cần cân nhắc: 404 không còn báo lỗi, nên cấu hình sai đường dẫn API hoặc merchant sẽ làm đơn nằm PENDING im lặng tới khi hết hạn.

## 7. Lệnh hữu ích
```powershell
# Đọc D1 (chỉ SELECT)
node node_modules/wrangler/bin/wrangler.js d1 execute DB --local --persist-to .wrangler/team-sandbox/state --config dist/server/wrangler.json --json --command "SELECT order_code,status,mismatch_reason FROM payment_requests ORDER BY created_at DESC LIMIT 5"
# Build cần dừng worker trước (dist bị khóa, lỗi EPERM), sau đó start lại
```
