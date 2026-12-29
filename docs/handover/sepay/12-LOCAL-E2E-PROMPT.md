# Prompt: fix và kiểm thử thật SePay VietQR trên localhost (chạy qua Orca)

Bạn là agent chạy trực tiếp trên máy Windows của chủ dự án, trong worktree nhánh
`fix/sepay-sandbox-reconciliation-reliability`. Mục tiêu: thu ngân tạo QR SePay từ app,
khách thanh toán (giả lập Sandbox), hóa đơn TỰ ĐỘNG chuyển PAID khi SePay nhận đủ tiền.
Trả lời và ghi chú bằng tiếng Việt.

## Bối cảnh bắt buộc đọc trước
- `docs/handover/sepay/01-ARCHITECTURE.md`, `04-KNOWN-ISSUES-AND-NEXT-TASKS.md`,
  `11-TEAM-SANDBOX.md`, `05-ACCEPTANCE-TEST-PLAN.md`.
- Code chính: `lib/sepay.ts` (ký HMAC, URL sandbox), route checkout / ipn / reconcile / status
  trong Worker, `scripts/sepay-sandbox.mjs` (Worker :5190, state `.wrangler/team-sandbox`),
  `scripts/sepay-sandbox-proxy.mjs` (proxy :5191, chỉ mở IPN + /health).

## Hiện trạng (28/12/2026)
1. Checkout POST tới `pay-sandbox.sepay.vn/v1/checkout/init` thành công, nhưng trang chuyển tiếp
   `/v1/checkout?...` bị Cloudflare của SePay chặn ("Sorry, you have been blocked"). Không phải lỗi code;
   do IP/mạng/extension/VPN của người dùng.
2. Hóa đơn `HD-261228063358-895A` (1.000 đ) có yêu cầu PENDING `BF-261228063401-03F789`. Không tạo QR mới
   cho hóa đơn này khi yêu cầu cũ chưa rõ kết quả.
3. Tồn đọng: HO-03/04 chưa có bằng chứng IPN thật tới Worker; HO-06 đối soát từng trả 503
   (nghi providerOrderDetail dùng redirect "error" khác verify dùng "manual"); HO-01/02 sự cố cũ
   hai capture cho một hóa đơn — KHÔNG đụng dữ liệu đó trong phiên này.

## Quy tắc an toàn (không được vi phạm)
- Chỉ Sandbox. Không dùng khóa production, không chuyển tiền thật.
- Không in/commit secret (.dev.vars, Merchant Secret, IPN Secret). Che dữ liệu khi ghi log/báo cáo.
- Không `init` lại state, không xóa `.wrangler/team-sandbox`, không sửa D1 bằng tay, không phát lại IPN.
- Không tạo QR thứ hai cho cùng hóa đơn khi chưa có kết luận. Gặp REVIEW / 409 / nhiều capture: DỪNG, báo cáo.
- Không tắt tiến trình không do mình mở. Không public cổng 5190, chỉ public 5191.
- Hỏi chủ dự án trước khi: thay đổi cấu hình Merchant, bấm giả lập thanh toán, commit/push.

## Các bước

### Bước 1 — Kiểm tra tĩnh
```powershell
pnpm install --frozen-lockfile
pnpm lint; pnpm exec tsc --noEmit --incremental false; pnpm test; pnpm build
pnpm test:ux tests/ux/sepay-payment-dialog.spec.ts
```
Ghi lại test fail (nếu có) trước khi sửa bất cứ gì.

### Bước 2 — Dựng runtime bằng Orca terminal (mỗi tiến trình một terminal)
```powershell
Get-NetTCPConnection -LocalPort 5190,5191 -State Listen -ErrorAction SilentlyContinue
orca terminal create --worktree active --title "sepay-worker" --command "node scripts/sepay-sandbox.mjs start"
orca terminal create --worktree active --title "sepay-proxy"  --command "node scripts/sepay-sandbox-proxy.mjs"
orca terminal create --worktree active --title "sepay-tunnel" --command "cloudflared tunnel --no-autoupdate --url http://127.0.0.1:5191"
```
Đọc log bằng `orca terminal read --terminal <handle>`. Lấy URL `https://*.trycloudflare.com` từ log tunnel.

### Bước 3 — Kiểm tra đường đi (dừng ở chặng hỏng đầu tiên)
- `GET <tunnel>/health` = `GET http://127.0.0.1:5191/health`.
- `GET <tunnel>/api/payments/sepay/ipn` → 405; `GET <tunnel>/api/payments/settings` → 404.
- Cập nhật DUY NHẤT dòng `SEPAY_PUBLIC_BASE_URL=<tunnel>` trong `.wrangler/team-sandbox/.dev.vars`
  (không in nội dung file), restart riêng terminal worker.
- Nhờ chủ dự án đặt IPN URL trên Merchant Test Mode = `<tunnel>/api/payments/sepay/ipn`, JSON, Secret Key khớp.
- Trong app `/payment-settings` → "Kiểm tra kết nối" phải OK (chứng minh đường đối soát API).

### Bước 4 — Giao dịch thật trên trình duyệt Orca
Dùng `orca tab create --url http://127.0.0.1:5190`, `orca snapshot`, `click`, `fill`, `screenshot`:
1. Đăng nhập (chủ dự án nhập mật khẩu nếu cần), mở ca, tạo hóa đơn nhỏ mới (vd 2.000 đ).
2. Thanh toán → SePay VietQR → tạo đúng MỘT yêu cầu → "Mở cổng thanh toán SePay".
3. Nếu cổng bị Cloudflare chặn: chụp màn hình, lấy Ray ID, báo chủ dự án đổi mạng (4G)/tắt VPN,
   rồi mở lại CHÍNH yêu cầu đó. Không coi đây là bug code.
4. Khi vào được cổng: xin phép rồi bấm giả lập thanh toán đúng số tiền.
5. Giữ hộp thoại mở, chờ ≤ 60 giây. Kỳ vọng: PAID, một khoản thu, audit, màn hình khách báo đã thu.

### Bước 5 — Nếu chưa PAID: chẩn đoán theo chặng
| Chặng | Bằng chứng | Kết luận |
|---|---|---|
| Merchant | có PAYMENT APPROVED? | chưa → giả lập chưa xong |
| Lịch sử IPN Merchant | HTTP code | không gửi: sai URL; 4xx: secret/dữ liệu; 5xx: Worker |
| Log proxy | có POST /ipn? | không → tunnel/URL |
| D1 `payment_webhook_events` | VERIFIED / REJECTED + lý do | REJECTED → so chữ ký, merchant, số tiền, order_invoice_number |
| Đối soát | log worker, mã lỗi | 503 → xử lý HO-06 |
Đọc D1 chỉ bằng truy vấn SELECT qua wrangler trên state `.wrangler/team-sandbox`.

### Bước 6 — Sửa code (chỉ khi có bằng chứng ở bước 5)
- Sửa nhỏ nhất đúng nguyên nhân; thêm test tái hiện trong `tests/` (vd `tests/sepay-ipn.test.mjs`).
- Ứng viên đã biết: HO-06 — thống nhất xử lý redirect khi gọi `pgapi-sandbox.sepay.vn`
  (không gửi Basic Auth qua redirect), trả mã lỗi an toàn thay vì 503 mơ hồ.
- Không đổi luồng chống trùng (idempotency `sepay-ipn-<requestId>`, điều kiện số dư) trừ khi có bằng chứng lỗi.
- Chạy lại Bước 1, `pnpm build`, restart worker (giữ state), lặp lại Bước 4 với hóa đơn mới.

### Bước 7 — Nghiệm thu bổ sung
- IPN đến sau khi đối soát đã ghi → không cộng trùng.
- Restart worker → cấu hình, lịch sử, số dư giữ nguyên, đăng nhập lại được.
- Doanh thu ca và tồn kho đúng.

## Báo cáo cuối
Viết `docs/handover/sepay/13-LOCAL-E2E-RESULT.md` (đã che dữ liệu): môi trường, thời gian, từng chặng
đạt/không, HTTP code, ảnh chụp, thay đổi code + test, việc còn lại. Không commit/push khi chưa được phép.
