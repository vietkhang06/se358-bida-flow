# Chạy Sandbox trên Windows

Dùng PowerShell từ gốc bản clone mới. Node >=22.13.0 theo package.json (đã thử 24.15.0), pnpm 11.25.0, Wrangler 4.92.0 từ lockfile. Cần cloudflared.exe trong PATH để chạy Quick Tunnel, dự án không ghim phiên bản. Không build vào dist mà Worker đang dùng.

```powershell
git clone --branch feat/vk-final-payment-billing-security https://github.com/vietkhang06/se358-bida-flow.git
Set-Location se358-bida-flow
node -v
pnpm -v
pnpm install --frozen-lockfile
pnpm exec wrangler --version
cloudflared --version
pnpm build
$env:BIDAFLOW_WORKER_ARTIFACT = 'dist'
```

## Chọn đúng một nguồn dữ liệu

**Sự cố đang mở.** Làm việc trên máy được ủy quyền có D1 gốc. Xác minh bản sao lưu, thư mục v3/d1 và hóa đơn bằng kết nối chỉ đọc trước. Không chạy SQL khởi tạo, seed hay bootstrap khóa. Trên máy cũ đặt:

```powershell
$env:BIDAFLOW_LOCAL_D1_STATE = 'docs/qa/evidence/demo-seed-20261223/disposable-wrangler-state-v4'
```

**Thử mới, không có lịch sử.** Chỉ dùng trên bản clone độc lập. Không thể nghiệm thu sự cố từ D1 này. Lệnh sau từ chối đường dẫn đã tồn tại. Nếu lỗi, giữ nguyên thư mục để kiểm tra.

```powershell
$env:BIDAFLOW_LOCAL_D1_STATE = '.wrangler/team-sandbox'
$state = Join-Path $PWD $env:BIDAFLOW_LOCAL_D1_STATE
if (Test-Path $state) { throw 'Đã có dữ liệu' }
Get-ChildItem drizzle -Filter '*.sql' | Sort-Object Name | ForEach-Object {
  pnpm exec wrangler d1 execute DB --local --config dist/server/wrangler.json --persist-to $state --file $_.FullName
  if ($LASTEXITCODE) { throw 'Dừng khởi tạo' }
}
```

Sau khi chạy Worker cục bộ, đăng ký người đầu tiên để khởi tạo danh mục và ADMIN theo app/api/auth/register/route.ts. Làm trước khi mở tunnel. Mời CASHIER qua giao diện. Dùng dữ liệu giả qua giao diện, không nhập snapshot. `pnpm db:rehearse` chỉ dành cho diễn tập trên môi trường tách biệt.

## Khóa, Worker và tunnel

Nhận tệp cấu hình qua kênh riêng từ người quản lý. Mẫu minh họa .dev.vars ở gốc, không dán đè tệp đang có. Xem [bảng biến](06-SECURITY-AND-CONFIGURATION.md).

```dotenv
PAYMENT_SETTINGS_KEY=<BASE64_32_BYTES>
PAYMENT_SETTINGS_KEY_VERSION=<KEY_VERSION>
SEPAY_ENV=sandbox
SEPAY_PUBLIC_BASE_URL=https://<PUBLIC_HOST>
```

Đặt lại hai biến BIDAFLOW trong mỗi terminal mới. Nếu bỏ qua, script dùng đường dẫn v4 và bản latest-build-reconcile cũ. Khi chưa có host, bỏ dòng URL cho đến khi có tunnel. Chỉ chạy start khi chưa có tiến trình. Giữ cửa sổ PowerShell do script mở.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/local-worker.ps1 status
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/local-worker.ps1 start
curl.exe -I http://127.0.0.1:5190/
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/local-tunnel.ps1 status
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/local-tunnel.ps1 start
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/local-tunnel.ps1 status
```

Chỉ công khai máy demo đã khóa truy cập. Lấy URL HTTPS từ status, cập nhật SEPAY_PUBLIC_BASE_URL trong .dev.vars, kiểm tra URL quay về đã lưu và giữ nguyên khóa. Quick Tunnel có thể đổi tên sau mỗi lần chạy. Trong Merchant Sandbox chọn cấu hình cổng thanh toán, nhập URL IPN bằng URL công khai nối /api/payments/sepay/ipn, chọn application/json và Secret Key trùng IPN Secret, lưu và kiểm tra lịch sử gửi. Không dùng URL quay về làm IPN.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/local-worker.ps1 restart
$public = Read-Host 'URL HTTPS của tunnel đã xác minh, không có dấu / cuối'
curl.exe -I "$public/"
curl.exe -i "$public/api/payments/sepay/ipn"
```

GET IPN có thể trả 405, chỉ chứng minh định tuyến. Đăng nhập Admin tại http://127.0.0.1:5190/payment-settings, kiểm tra giải mã và Sandbox, chỉ nhập thông tin Merchant khi cần tạo cấu hình mới. Lưu rồi kiểm tra kết nối. Với CASHIER kiểm tra quyền, ca của chính mình và [quy trình sự cố](04-KNOWN-ISSUES-AND-NEXT-TASKS.md) trước khi mở hóa đơn.

Chỉ khi kết thúc thử nghiệm và được phép dừng dịch vụ do mình quản lý:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/local-tunnel.ps1 stop
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/local-worker.ps1 stop
```
