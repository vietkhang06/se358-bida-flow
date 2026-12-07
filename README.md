# BidaFlow

Web app/PWA quản lý quán bida theo SRS gồm 47 Use Case: bàn và phòng, phiên chơi, đặt bàn, bảng giá, order, khách hàng/hội viên, hóa đơn, kho, ca, báo cáo, tài khoản và audit log.

## Công nghệ

- Next.js 16 + TypeScript + Vinext/Cloudflare Workers
- Tailwind CSS 4 + Shadcn UI + Lucide
- Cloudflare D1 (SQLite) + Drizzle ORM/migration
- Web Crypto PBKDF2-SHA-256 cho mật khẩu; session token được băm trước khi lưu
- Cookie `HttpOnly`, `Secure`, `SameSite=Lax`; RBAC kiểm tra ở backend

Ứng dụng không dùng tài khoản ChatGPT để đăng nhập nghiệp vụ. Tài khoản đầu tiên cần `SETUP_CODE`; nhân viên tiếp theo đăng ký bằng mã mời 72 giờ do quản lý tạo.

## Chạy cục bộ

Yêu cầu Node.js 22.13+ và `pnpm@11.25.0` (theo `packageManager` trong `package.json`).

```bash
pnpm install --frozen-lockfile
pnpm db:generate
pnpm build
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0000_natural_silvermane.sql
SETUP_CODE='your-long-random-secret' pnpm dev
```

Sau khi mở ứng dụng, chọn **Thiết lập hệ thống**, nhập mã `SETUP_CODE` và tạo tài khoản quản trị đầu tiên. Không commit mã thật vào source.

### Windows PowerShell: chạy ứng dụng để đăng nhập

`pnpm build` chỉ tạo bản build; các lệnh E2E dùng D1 tạm và tự dừng sau khi chạy. Với **D1 local mới, chưa có bảng**, áp dụng tất cả migration vào D1 thường trực, tạo `.dev.vars` ở thư mục gốc với `SETUP_CODE=<mã của bạn>` (file này được Git bỏ qua), rồi chạy `pnpm dev -- --port 5174`. Giữ terminal này mở và truy cập `http://127.0.0.1:5174/`.

```powershell
Get-ChildItem -LiteralPath drizzle -Filter '*.sql' | Sort-Object Name | ForEach-Object {
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file $_.FullName
  if ($LASTEXITCODE -ne 0) { throw "Migration failed: $($_.Name)" }
}
pnpm dev -- --port 5174
```

Với database đã có dữ liệu, chỉ chạy migration chưa áp dụng sau khi kiểm tra và sao lưu theo `docs/D1_MIGRATION_BACKUP_RECOVERY.md`. Nếu `/api/auth/status` trả 500 và log ghi `no such table: users`, D1 local chưa được migration. Nếu trả `{"initialized":false}`, hãy tạo quản trị đầu tiên bằng mã trong `.dev.vars`. Tài khoản của E2E nằm trong D1 tạm nên không đăng nhập được vào database này.

## Luồng cấu hình ban đầu

1. Quản trị > Bàn & giá: tạo khu vực, loại bàn, bàn và khung giá.
2. Quản trị > Danh mục: tạo nhóm, sản phẩm/dịch vụ và hạng hội viên.
3. Kho hàng: nhập tồn đầu kỳ bằng giao dịch nhập kho.
4. Quản trị > Tài khoản: tạo mã mời cho quản lý, thu ngân, phục vụ và nhân viên kho.
5. Thu ngân mở ca trước khi nhận thanh toán tiền mặt.

## Kiểm thử đã thực hiện

- Build production thành công.
- Đăng ký quản trị và đăng nhập bằng session thật.
- Tạo khu vực, loại bàn, bàn, sản phẩm, khách hàng và hội viên.
- Nhập kho, mở ca, mở/tạm dừng/tiếp tục/kết thúc phiên, phục vụ order, lập và thanh toán hóa đơn, đặt bàn, chốt ca.
- Kiểm tra từ chối lịch đặt trùng, xuất kho âm và sửa hóa đơn đã thanh toán.

Xem [ma trận bao phủ Use Case](docs/USE_CASE_COVERAGE.md).
