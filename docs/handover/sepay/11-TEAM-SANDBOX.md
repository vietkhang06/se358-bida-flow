# Chạy SePay Sandbox trên máy mới

Dùng bản clone riêng của nhánh PR. Không sao chép thư mục .wrangler, khóa, tài khoản admin hoặc tệp bằng chứng từ máy thành viên khác. Chỉ một người điều phối callback cho mỗi Merchant thử nghiệm tại một thời điểm. Việc đổi URL trên Merchant chung sẽ chuyển cả thông báo của thành viên khác.

## 1. Kiểm thử độc lập, không cần Merchant

Node >=22.13 và pnpm theo package.json. Chạy tại gốc repo trong PowerShell.

~~~powershell
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
node scripts/verify-pm-platform.mjs --strict
pnpm lint
pnpm exec tsc --noEmit --incremental false
pnpm test
pnpm build
$env:BIDAFLOW_LOCAL_PORT='8797'
$env:BIDAFLOW_TEST_SETUP_CODE=[guid]::NewGuid().ToString()
node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs
node scripts/with-local-wrangler.mjs scripts/sepay-local-preflight.mjs
pnpm test:ux tests/ux/sepay-payment-dialog.spec.ts
~~~

Dùng máy có desktop cho preflight. E2E dùng state tạm. Playwright dùng API mô phỏng trên cổng 5199. Không để server cũ chiếm cổng này. Không chạy build trên thư mục dist trong lúc Worker đang phục vụ.

## 2. Khởi tạo Worker và D1 riêng

~~~powershell
node scripts/sepay-sandbox.mjs init
node scripts/sepay-sandbox.mjs start
~~~

Chỉ init lần đầu, sau đó chỉ start. Truy cập http://127.0.0.1:5190 và tạo ADMIN với SETUP_CODE trong .wrangler/team-sandbox/.dev.vars trên máy mình. Giữ nguyên PAYMENT_SETTINGS_KEY và phiên bản khóa. Nếu báo schema khác thì dừng, sao lưu state và khóa riêng biệt rồi kiểm tra migration còn thiếu. Không xóa hoặc init lại. Không dùng pnpm dev để truy cập state này.

## 3. Nối Merchant khi được nhóm phân công

- Tại /payment-settings chọn Sandbox, nhập Merchant ID, Merchant Secret, IPN Secret, ngân hàng và tài khoản nhận thử đã được xác nhận. Lưu và kiểm tra kết nối. Không dùng khóa production hoặc đặt khóa vào lệnh shell.
- Mở hai terminal riêng. Terminal thứ nhất chạy `node scripts/sepay-sandbox-proxy.mjs`. Terminal thứ hai dùng cloudflared đã cài từ nguồn chính thức và chạy `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:5191`. Chỉ public proxy 5191, không public Worker 5190.
- Xác nhận GET /health tại URL HTTPS và http://127.0.0.1:5191 trả cùng mã. GET /api/payments/settings qua tunnel phải trả 404. GET /api/payments/sepay/ipn trả 405 chỉ chứng minh định tuyến.
- Thêm hoặc cập nhật duy nhất dòng SEPAY_PUBLIC_BASE_URL trong .wrangler/team-sandbox/.dev.vars bằng origin HTTPS vừa kiểm tra, không có đường dẫn. Dừng Worker bằng Ctrl+C rồi chạy lại start, giữ tunnel và proxy. Quick Tunnel có thể đổi tên khi khởi động lại.
- Trên Merchant đúng Test Mode, đặt IPN URL bằng origin trên nối /api/payments/sepay/ipn, JSON, xác thực Secret Key trùng cấu hình IPN. Xem [tài liệu SePay](https://developer.sepay.vn/vi/cong-thanh-toan/IPN). Không nhập URL quay về vào ô IPN.

## 4. Nghiệm thu

Tạo khu vực, loại bàn, bàn, nhóm hàng và sản phẩm. Nhập kho, mở ca, mở bàn, thêm và phục vụ món, kết thúc phiên, tạo hóa đơn. Ghi trước số tiền và tồn kho kỳ vọng. Chỉ khi đã được phép, chọn SePay VietQR, tạo đúng một yêu cầu và dùng chức năng giả lập của pay-sandbox.sepay.vn. Không chuyển tiền thật.

Kiểm tra Merchant có đúng một PAYMENT APPROVED cùng mã đơn, VND và số tiền. Kiểm tra lịch sử gửi IPN, mã HTTP của proxy, sự kiện VERIFIED trong D1, trạng thái hai màn hình, một khoản thu và audit, doanh thu và tồn kho sau restart. Nếu API đối soát về trước thì IPN đến sau phải không cộng trùng. GET /api/app bổ sung payments[].settlement_source cho sổ thu và biên nhận. PROVIDER_API dựa trên audit tất toán, IPN dựa trên webhook VERIFIED/SETTLED, UNKNOWN khi thiếu bằng chứng và null với phương thức khác.

Nếu có CAPTURED nhưng chưa thấy PAID, 503, REVIEW hoặc nhiều capture, dừng thu và giữ nguyên mã đơn. Ghi lại thời gian, trạng thái cùng HTTP đã che dữ liệu riêng. Không tạo QR khác, không phát lại IPN và không sửa sổ thủ công. Đối soát có ghi cho sự cố cũ cần phê duyệt riêng. Chỉ dừng tunnel sau khi phối hợp với người quản lý Merchant, xử lý hết đơn đang chờ và chuyển callback về đích được nhóm duyệt.

## 5. Khởi động lại và xử lý lỗi

1. Từ đúng thư mục dự án, kiểm tra cổng trước khi mở Worker hoặc proxy. Không tắt tiến trình của người khác.

~~~powershell
Get-NetTCPConnection -LocalPort 5190,5191 -State Listen -ErrorAction SilentlyContinue
~~~

2. Khi đổi commit, chờ hết giao dịch đang xử lý, dừng Worker, chạy `pnpm install --frozen-lockfile`, `pnpm build` rồi `node scripts/sepay-sandbox.mjs start`. Giữ nguyên thư mục state và khóa. Nếu thiếu bảng hoặc mất tài khoản, kiểm tra lại thư mục và cấu hình trước khi tiếp tục.
3. Kiểm tra `Invoke-RestMethod http://127.0.0.1:5190/api/auth/status` và đăng nhập. Nếu proxy và tunnel còn chạy, kiểm tra lại /health theo mục 3. Khi URL đổi, đồng bộ cả URL công khai của ứng dụng và URL IPN trên Merchant trước khi thử.
4. Nếu checkout trả 409 vì có giao dịch REVIEW, hệ thống chặn cả khóa cũ và QR mới. Chuyển cho người phụ trách đối soát. Nếu gặp 503, kiểm tra từng chặng Worker, proxy, tunnel và lịch sử Merchant. Không coi trang quay về hoặc HTTP 200 của /health là bằng chứng đã thu tiền.
