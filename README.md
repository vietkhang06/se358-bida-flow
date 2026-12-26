[Bàn giao SePay Sandbox và kế hoạch nghiệm thu](docs/handover/sepay/README.md)

<div align="center">

# 🎱 BidaFlow

### Billiards Club Operations & Management Platform

**Nền tảng quản lý quán bida: đặt bàn, tính giờ, order, hóa đơn, thanh toán, kho, ca làm việc và báo cáo.**

[![Status](https://img.shields.io/badge/STATUS-ACTIVE%20DEVELOPMENT-2563eb?style=for-the-badge)](https://github.com/vietkhang06/se358-bida-flow)
[![Next.js](https://img.shields.io/badge/NEXT.JS-16.3.4-black?style=for-the-badge&logo=nextdotjs)](https://nextjs.org/)
[![React](https://img.shields.io/badge/REACT-19.2.6-149eca?style=for-the-badge&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TYPESCRIPT-5.9.3-3178c6?style=for-the-badge&logo=typescript)](https://www.typescriptlang.org/)
[![Tailwind CSS](https://img.shields.io/badge/TAILWIND%20CSS-4.2.1-06b6d4?style=for-the-badge&logo=tailwindcss)](https://tailwindcss.com/)

[![Workers](https://img.shields.io/badge/CLOUDFLARE-WORKERS-f38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![D1](https://img.shields.io/badge/CLOUDFLARE-D1%20%2F%20SQLITE-f38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/d1/)
[![Drizzle](https://img.shields.io/badge/DRIZZLE%20ORM-0.45.2-c5f74f?style=for-the-badge)](https://orm.drizzle.team/)
[![Vinext](https://img.shields.io/badge/VINEXT-1.0.0--beta.5-333333?style=for-the-badge)](https://github.com/cloudflare/vinext)
[![SePay](https://img.shields.io/badge/SEPAY-VIETQR%20SANDBOX-16a34a?style=for-the-badge)](https://sepay.vn/)

[Giới thiệu](#-giới-thiệu) · [Tính năng](#-tính-năng) · [Cài đặt](#-cài-đặt-và-chạy-local) · [Kiểm thử](#-kiểm-thử) · [Triển khai](#-triển-khai-và-sepay)

</div>

---

## 📖 Giới thiệu

**BidaFlow** là ứng dụng Web/PWA quản lý vận hành quán bida, kết nối chuỗi nghiệp vụ **Bàn → Phiên chơi → Order → Hóa đơn → Thanh toán → Ca thu ngân → Báo cáo**. Ứng dụng triển khai trên Cloudflare Workers, lưu trữ dữ liệu trong Cloudflare D1 (SQLite), hỗ trợ phân quyền theo vai trò và tích hợp SePay Sandbox/VietQR.

> **Trạng thái dự án:** đang phát triển và nghiệm thu. Repository theo dõi 47 mã Use Case, tuy nhiên [ma trận bao phủ](docs/USE_CASE_COVERAGE.md) ghi rõ việc đối chiếu SRS chính thức vẫn *provisional*. Các bài test local không tương đương nghiệm thu toàn bộ môi trường staging/production.

## ✨ Tính năng

| Phân hệ | Chức năng |
| --- | --- |
| **Bàn & khu vực** | Cấu hình khu vực, loại bàn, trạng thái, tìm kiếm và lọc sơ đồ bàn. |
| **Phiên chơi** | Mở/tạm dừng/tiếp tục/chuyển bàn/kết thúc phiên, tính giờ và tiền bàn. |
| **Đặt bàn** | Đặt chỗ, xác nhận, kiểm tra trùng lịch, hủy và nhận bàn. |
| **Order & phục vụ** | Thêm món, cập nhật số lượng, trạng thái chế biến và phục vụ. |
| **Khách hàng & hội viên** | Hồ sơ, hạng, điểm và ưu đãi. |
| **Hóa đơn & thanh toán** | Lập phiếu, điều chỉnh, tách/gộp, biên nhận, thu tiền mặt và SePay VietQR/IPN. |
| **Kho & hàng hóa** | Nhập/xuất, kiểm kê, cảnh báo sắp hết và yêu cầu bổ sung. |
| **Ca làm việc** | Mở ca, thu/chi ngoài hóa đơn, đối soát két tiền và chốt ca. |
| **Báo cáo & nhật ký** | Doanh thu, hiệu suất bàn, hàng hóa, xuất CSV/in, audit log. |
| **Tài khoản** | Đăng nhập, mã mời nhân viên, RBAC, hồ sơ, đổi mật khẩu. |

**Vai trò nghiệp vụ:** ADMIN, MANAGER, CASHIER, SERVICE, WAREHOUSE. Quyền được kiểm tra ở API/backend, không chỉ ở giao diện.

## 🧰 Tech stack

| Thành phần | Công nghệ được xác nhận từ `package.json` |
| --- | --- |
| Framework | Next.js **16.3.4**, React **19.2.6** |
| Ngôn ngữ | TypeScript **5.9.3** |
| Build / Runtime | Vinext **1.0.0-beta.5**, Vite **8.0.13**, Wrangler **4.92.0** |
| UI | Tailwind CSS **4.2.1**, shadcn components, Radix UI, Lucide React |
| Database / ORM | Cloudflare D1 (SQLite), Drizzle ORM **0.45.2**, Drizzle Kit **0.31.10** |
| Validation / Chart | Zod **3.25.76**, Recharts **3.8.0** |
| Testing | Node.js Test Runner, Playwright **1.65.2**, ESLint |
| Thanh toán | SePay Sandbox, VietQR, IPN và đối soát |
| Package manager | pnpm **11.25.0** |

Web Crypto PBKDF2-SHA-256 được dùng cho mật khẩu; session token được băm trước khi lưu. Cookie phiên dùng các thuộc tính bảo vệ như `HttpOnly`, `Secure`, `SameSite=Lax`. Không đưa secret vào biến `NEXT_PUBLIC_*`.

## 🏗️ Kiến trúc

```mermaid
flowchart LR
  A[Trình duyệt / PWA] --> B[Next.js / React]
  B --> C[API / Cloudflare Workers]
  C --> D[(Cloudflare D1 / SQLite)]
  C --> E[Auth + RBAC]
  C --> F[Billing / Order / Inventory]
  F --> G[SePay Sandbox / VietQR]
  G -->|IPN| C
```

```text
se358-bida-flow/
├── app/                   # Trang, route handlers, CSS
├── components/            # UI và màn hình nghiệp vụ
├── lib/                   # Domain logic, validation, auth, API
├── db/                    # Cơ sở dữ liệu, schema
├── drizzle/               # Migrations SQL
├── scripts/               # Build, chạy local, rehearsal, E2E
├── tests/                 # Unit, integration, UX
├── docs/                  # Runbooks, QA, quản lý dự án
├── public/                # Tài nguyên tĩnh
├── .env.example           # Mẫu cấu hình môi trường
└── package.json
```

## 💻 Yêu cầu

- **Node.js >= 22.13.0**; **pnpm 11.25.0** theo `packageManager`.
- Git và trình duyệt hiện đại; Windows PowerShell, macOS hoặc Linux.
- Local dùng Wrangler + D1 local: **không cần Docker**.
- Tài khoản Cloudflare chỉ cần khi thao tác tài nguyên remote.

```bash
node --version
corepack enable
corepack prepare pnpm@11.25.0 --activate
pnpm --version
```

## 🚀 Cài đặt và chạy local

### 1. Clone và cài dependencies

```bash
git clone https://github.com/vietkhang06/se358-bida-flow.git
cd se358-bida-flow
git checkout main
pnpm install --frozen-lockfile
```

### 2. Cấu hình `.dev.vars`

Tạo file `.dev.vars` ở thư mục gốc từ [`.env.example`](.env.example) và thay `SETUP_CODE` bằng chuỗi ngẫu nhiên đủ mạnh. **Không commit file này hoặc secret thật.** Trong PowerShell có thể chạy `Copy-Item .env.example .dev.vars` rồi sửa nội dung.

```dotenv
# Cần cho tài khoản ADMIN đầu tiên
SETUP_CODE=replace-with-a-long-random-secret

# Chỉ cấu hình các giá trị bên dưới khi thực sự tích hợp Sandbox
SEPAY_ENV=sandbox
SEPAY_AUTO_VERIFIED_APPROVED=false
SEPAY_MERCHANT_ID=
SEPAY_MERCHANT_SECRET=
SEPAY_IPN_SECRET=
SEPAY_IPN_HMAC_SECRET=
SEPAY_IPN_MAX_AGE_SECONDS=300
SEPAY_PAYEE_ACCOUNT=
SEPAY_PAYEE_BANK=
SEPAY_RETURN_URL=
SEPAY_CANCEL_URL=
```

File mẫu còn khai báo `SEPAY_IPN_SECRET_PREVIOUS` và `SEPAY_IPN_HMAC_SECRET_PREVIOUS` phục vụ cấu hình xoay khóa. Không cần thiết lập SePay để sử dụng nghiệp vụ bàn/order/thanh toán tiền mặt. Không tự bật `SEPAY_AUTO_VERIFIED_APPROVED=true` trước khi hoàn tất kiểm thử và xác nhận cấu hình sandbox.

### 3. Build và khởi tạo D1 local **mới**

```bash
pnpm build
```

Build tạo `dist/server/wrangler.json`, được dùng khi thực hiện migration D1. Lệnh `pnpm db:generate` dùng để **sinh migration khi thay đổi schema**, không thay thế việc áp dụng các file SQL sẵn có trong `drizzle/`.

**Windows PowerShell:**

```powershell
Get-ChildItem -LiteralPath drizzle -Filter '*.sql' | Sort-Object Name | ForEach-Object {
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file $_.FullName
  if ($LASTEXITCODE -ne 0) { throw "Migration failed: $($_.Name)" }
}
```

**macOS / Linux (bash):**

```bash
set -e
for migration in ./drizzle/[0-9]*_*.sql; do
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js \
    d1 execute DB --local --config dist/server/wrangler.json \
    --persist-to .wrangler/state --file "$migration"
done
```

> ⚠️ **Chỉ chạy trọn bộ migration trên database local mới.** Với D1 đã có dữ liệu, sao lưu trước và chỉ áp dụng migration còn thiếu theo [runbook D1](docs/D1_MIGRATION_BACKUP_RECOVERY.md). Tuyệt đối không reset database chỉ để khắc phục lỗi setup.

### 4. Khởi chạy

```bash
pnpm dev
```

**Mở: http://localhost:8174**. Cổng `8174` được đặt trong `scripts/run-framework.mjs`; có thể đổi bằng `pnpm dev -- --port 5199`.

Chạy Worker từ bản build (nếu cần):

```bash
pnpm start
```

`pnpm start` sử dụng Wrangler local; truy cập địa chỉ được hiển thị trong terminal (không mặc định là cổng 8174).

### 5. Thiết lập tài khoản và dữ liệu ban đầu

1. Mở ứng dụng và chọn **Thiết lập hệ thống**.
2. Nhập thông tin quản trị đầu tiên, mật khẩu mạnh và mã `SETUP_CODE` từ `.dev.vars`.
3. Đăng nhập rồi vào **Quản trị → Bàn & giá** để tạo khu vực, loại bàn, bàn và khung giá.
4. Vào **Quản trị → Danh mục** tạo sản phẩm, dịch vụ, hội viên; sau đó nhập tồn đầu kỳ ở **Kho hàng**.
5. Vào **Quản trị → Tài khoản** tạo mã mời nhân viên (thời hạn **72 giờ**).
6. Thu ngân mở ca trước khi ghi nhận tiền mặt; sau đó có thể thử luồng mở bàn → order → kết thúc phiên → hóa đơn → thanh toán → chốt ca.

## 🧪 Kiểm thử

Các lệnh kiểm tra chính:

```bash
pnpm lint
pnpm exec tsc --noEmit --incremental false
pnpm test
pnpm build
pnpm db:rehearse
```

**Browser UX (Chromium):**

```bash
pnpm exec playwright install chromium
pnpm test:ux
```

Theo `playwright.config.ts`, suite tự chạy dev server trên **5199** nếu chưa có server; có thể điều chỉnh `PLAYWRIGHT_BASE_URL` và `PLAYWRIGHT_SKIP_SERVER=1` khi sử dụng server sẵn có.

**D1 E2E cách ly:**

```bash
pnpm build
node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs
```

Script E2E dựng Worker/D1 tạm, áp dụng migration, chạy test rồi dọn trạng thái. **Tài khoản từ E2E không thuộc D1 local thường trực.** Test local PASS không thay thế UAT trên staging, nghiệm thu trên thiết bị thật và kiểm thử SePay Sandbox thực tế.

## ☁️ Triển khai và SePay

### Cloudflare Workers / D1

Repository có [`wrangler.staging.jsonc`](wrangler.staging.jsonc) khai báo Worker và D1 **staging**. Trước khi deploy remote, người phụ trách cần:

1. Đăng nhập đúng Cloudflare account bằng `pnpm exec wrangler login`; xác nhận database/binding của môi trường đích.
2. Đặt secret chỉ ở server/Cloudflare, kiểm tra quyền truy cập và URL triển khai.
3. Sao lưu D1, kiểm tra checksum và áp dụng **chỉ các migration chưa chạy**.
4. Build/deploy theo runbook; kiểm tra URL HTTPS, health, authentication, RBAC và nghiệp vụ quan trọng.
5. Hoàn tất smoke test và UAT trước khi cân nhắc production.

**Không chạy lệnh deploy hoặc migration production từ README khi chưa hoàn thành backup, approval và kế hoạch rollback.** Xem [D1 Backup/Recovery](docs/D1_MIGRATION_BACKUP_RECOVERY.md) và [Payment Release Safety](docs/RUNBOOK_PAYMENT_RELEASE_SAFETY.md).

### SePay Sandbox / VietQR

Luồng thanh toán sử dụng checkout/payment request, QR, IPN và đối soát. Để kiểm thử sandbox thật, cần cấu hình merchant, tài khoản nhận tiền, secret và **HTTPS IPN URL công khai** trên SePay Sandbox. Kiểm tra các trường hợp `PENDING`, thành công, callback trùng, mã đơn/số tiền sai lệch, quá hạn và `REVIEW`; đối chiếu hóa đơn, ledger và ca thu ngân. **Không coi sandbox đã triển khai thành công chỉ vì unit/local E2E PASS.**

## 🛠️ Khắc phục lỗi thường gặp

| Hiện tượng | Hướng xử lý |
| --- | --- |
| `pnpm` không nhận lệnh | Xác nhận Node >= 22.13, bật Corepack và pnpm 11.25.0. |
| Thiếu `dist/server/wrangler.json` | Chạy `pnpm build` trước khi dùng Wrangler local. |
| `no such table: users` hoặc `/api/auth/status` 500 | Kiểm tra D1 local và trạng thái áp dụng migration. |
| `initialized: false` | Chưa tạo ADMIN đầu tiên; kiểm tra `SETUP_CODE` trong `.dev.vars`. |
| Không đăng nhập được bằng tài khoản E2E | D1 trong test là database tạm, không phải database phát triển. |
| Cổng 8174 đã được dùng | Chạy `pnpm dev -- --port <PORT>`. |
| SePay không tự cập nhật trạng thái | Kiểm tra merchant, IPN HTTPS, secret, webhook log và đối soát; không tự gán `PAID`. |
| Database đã có dữ liệu | Backup và chỉ chạy migration còn thiếu; không reset dữ liệu. |

## 📚 Tài liệu

- [Use Case Coverage](docs/USE_CASE_COVERAGE.md)
- [D1 Migration / Backup / Recovery](docs/D1_MIGRATION_BACKUP_RECOVERY.md)
- [Payment Release Safety](docs/RUNBOOK_PAYMENT_RELEASE_SAFETY.md)
- [Audit Retention](docs/RUNBOOK_AUDIT_RETENTION.md)
- [QA & kiểm thử](docs/qa)
- [Issues](https://github.com/vietkhang06/se358-bida-flow/issues) · [Pull Requests](https://github.com/vietkhang06/se358-bida-flow/pulls)

## 🤝 Đóng góp

Phát triển trên nhánh riêng từ `main`, kiểm tra lint/typecheck/test/build và mở Pull Request có mô tả phạm vi, bằng chứng kiểm thử, thay đổi schema/bảo mật (nếu có). Không commit secret, backup nhạy cảm, dữ liệu thanh toán thật hoặc `.dev.vars`.

---

<div align="center">

**BidaFlow — Quản lý bàn rõ ràng, vận hành liền mạch.**

*SE358 · Software Project Management*

</div>
