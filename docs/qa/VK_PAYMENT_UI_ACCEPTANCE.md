# Nghiệm thu tích hợp thanh toán BidaFlow

| Hạng mục | Trạng thái | Bằng chứng |
|---|---|---|
| ADMIN, mã hóa, che bí mật, từ chối role khác | PASS | `tests/vk-phase1-backend.test.mjs` |
| MoneyInput, làm tròn VND, overpayment, replay và ca thu ngân | PASS | `tests/money-input.test.mjs`, `tests/invoicing-payments.test.mjs`, `tests/concurrency-invariants.test.mjs` |
| Đúng invoice, pending orders, reservation/session, tồn kho, báo cáo | PASS ở unit/integration | `tests/reservations-sessions.test.mjs`, `tests/invoicing-payments.test.mjs`, `tests/ready-05-06-07-reconciliation.test.mjs` |
| Token, expiry, cross-invoice, ảnh lỗi và D1 fallback | PASS | `tests/vk-phase1-backend.test.mjs`, gồm D1 thật sau restart |
| IPN xác thực, trùng, sai amount/payee | PASS ở bộ kiểm thử kiểm soát | `tests/sepay-ipn.test.mjs`, `tests/bk-rc-03-webhook-security.test.mjs` |
| PR #78 MoneyInput | PASS | Test mục tiêu cùng backend 22/22 |
| Full unit/integration | PASS | `pnpm test` 305/305 sau tích hợp |
| Platform strict và migration rehearsal | PASS | `node scripts/verify-pm-platform.mjs --strict`, `pnpm db:rehearse` |
| Lint, typecheck, build | PASS | `pnpm lint`, `node node_modules/typescript/bin/tsc --noEmit --incremental false`, `pnpm build` |
| Browser regression trên Worker build và D1 tạm | PASS sau retry mục tiêu | `node scripts/verify-payment-ui-isolated.mjs` 23/24, một timeout desktop. Ca đó PASS khi chạy lại `--grep=1440×900`. Checkout đúng invoice PASS với `--grep=opens only the invoice`. |
| Mobile smoke cho hai trang mới | PASS | `node scripts/verify-payment-ui-isolated.mjs --smoke`; màn hình khách không token, visitor bị từ chối cấu hình |
| Sandbox thật | BLOCKED | Thiếu Merchant ID, Merchant Secret và IPN Secret hợp lệ |
| R2 thật | BLOCKED | Hosting chưa có binding BUCKET. D1 fallback đã kiểm thử |
| Phân bổ discount/fee và cut-bill-on-transfer | BLOCKED | Chờ owner phê duyệt chính sách |

RBAC có 5 role và 21 permission code định nghĩa trong `lib/server.ts`. Mặc định ADMIN 21, MANAGER 21, CASHIER 11, SERVICE 6, WAREHOUSE 3. Các role có thể chỉnh theo RBAC hiện hành, riêng quản lý cấu hình yêu cầu ADMIN phía server.

Receipt dùng dữ liệu giao dịch đã lưu và phục vụ thanh toán nội bộ. Việc chứng nhận hóa đơn điện tử nằm ngoài phạm vi này.

## Kích hoạt và phục hồi

1. Xác nhận database đích, schema thực tế, migration ledger, và dừng thao tác ghi trong cửa sổ bảo trì đã duyệt. Tạo backup nhất quán và thử restore trên bản sao.
2. Rehearse fresh install và upgrade trên bản sao cách ly. Trên database đích đã có 0000–0008 chỉ áp 0009 một lần sau khi được phép. Đối chiếu tổng invoice/payment, sổ ca, kiểm tra FK và integrity.
3. Khởi tạo key local bằng `node scripts/bootstrap-payment-key.mjs --local` khi đã được phép. Môi trường triển khai dùng server secret `PAYMENT_SETTINGS_KEY` và version tương ứng. Lưu backup key tách khỏi database.
4. Triển khai ứng dụng, đăng nhập ADMIN, cấu hình Sandbox, kiểm tra provider và callback. Kiểm tra lưu settings, QR, cash, transfer và báo cáo trên môi trường đã duyệt trước khi mở vận hành.
5. Nếu có lỗi, dừng ghi mới và đối soát pending payments. Quay lại bản ứng dụng đã duyệt, giữ schema cộng thêm và key nếu còn cấu hình mã hóa. Chỉ phục hồi backup sau khi xác định cách giữ các giao dịch phát sinh sau backup. Không chạy lại chuỗi migration trên schema hiện hữu.

Server port 5174 và DB active chưa được dùng cho integration tests. Migration 0009 và bootstrap key active chưa được thực hiện.

## Bản nháp PR

**Complete BidaFlow payment configuration and checkout integration**

Connect administrator payment settings to encrypted Phase 1 storage, retain PR #78 exact-invoice navigation and MoneyInput, and expose cash, SePay VietQR, and manually confirmed bank transfer. Add invoice-scoped customer display and product image management with thumbnail and D1 fallback.

Migration 0009 adds the Phase 1 tables and configuration version column. Rehearse backup/restore and apply the delta before activation. Roll back the application bundle while retaining the additive schema and encryption key. Reconcile pending payments before any restore or credential change.

Validation includes the local suites above. Live Sandbox and R2 acceptance remain blocked on environment configuration. Discount allocation and transfer billing remain pending owner policy.

## Nghiệm thu cuối trên nhánh tính năng

Checkpoint đầu vào `8abe182cc9822c34cdb0f90ceea3275ee7ea8ae4`. Ref khôi phục `recovery/vk-before-pr78` trỏ đến `7d95ef92f9e59600285698876710c875827f393f`. Fetch xác nhận `origin/main` vẫn ở `306fce79070579b92c28b79298786e0e7d35a18f`, đã là tổ tiên của nhánh. HEAD nghiệm thu được xác định bằng `git rev-parse HEAD`.

HTTP gốc tái hiện ECONNRESET và workerd báo lỗi WSARecv #64. Endpoint avatar có nhánh 403/413 trả sớm khi request còn body. Điều chỉnh đọc bỏ theo luồng, giới hạn 2 MiB và 2 giây, tái sử dụng helper hiện hữu. Mức tối đa lưu ảnh 1 MiB, kiểm MIME/chữ ký/CRC, session, Origin và kiểm tra D1 roundtrip vẫn giữ nguyên. Ảnh 1 MiB tạo khoảng 1,398,104 byte base64. Không thấy lỗi lưu D1 hay hết bộ nhớ trong lần chạy qua, và số đo working set của worker cách ly trong các gate song song khoảng 58–181 MiB, không phải benchmark riêng cho endpoint. WSL từ chối liệt kê distro trong môi trường hiện tại, nên xác minh trên Windows cách ly.

Ma trận thực tế gồm ADMIN, MANAGER, CASHIER, SERVICE, WAREHOUSE. 21 permission codes trong `lib/server.ts` gồm `USERS_MANAGE`, `ROLES_MANAGE`, `TABLES_VIEW`, `TABLES_MANAGE`, `TABLE_STATUS`, `SESSIONS_MANAGE`, `RESERVATIONS_MANAGE`, `PRICES_MANAGE`, `PRODUCTS_MANAGE`, `ORDERS_MANAGE`, `CUSTOMERS_MANAGE`, `MEMBERSHIPS_MANAGE`, `INVOICES_VIEW`, `INVOICES_MANAGE`, `PAYMENTS_MANAGE`, `INVENTORY_MANAGE`, `SHIFTS_MANAGE`, `SHIFTS_HISTORY`, `REPORTS_VIEW`, `AUDIT_VIEW`, `PROFILE_MANAGE`.

### Lệnh kích hoạt sau phê duyệt

Các lệnh sau là runbook local. Dùng thư mục backup hạn chế quyền truy cập và ở ngoài Git. Xác nhận đúng D1 identifier, schema hiện tại và state trước khi chạy. Dừng ghi nghiệp vụ và kiểm tra giao dịch đang xử lý trước migration. Mọi thao tác nghiệm thu ở checkpoint dùng D1 tạm.

```powershell
$wrangler = '.\node_modules\wrangler\bin\wrangler.js'
$config = '.\dist\server\wrangler.json'
$state = '<absolute-approved-d1-state>'
$recoveryState = '<new-empty-isolated-recovery-state>'
$dbFile = '<absolute-verified-active-d1-sqlite-file>'
$backup = '<absolute-restricted-backup-directory>\before-0009.sqlite'
$restoreFile = '<new-sqlite-file-inside-isolated-recovery-state>'
node --input-type=module -e 'import {DatabaseSync,backup} from "node:sqlite"; import {existsSync} from "node:fs"; const [src,dst]=process.argv.slice(1); if(existsSync(dst)) throw Error("Backup destination already exists"); const db=new DatabaseSync(src,{readOnly:true}); try { await backup(db,dst); } finally { db.close(); }' -- $dbFile $backup
Get-FileHash -Algorithm SHA256 $backup
if (Test-Path -LiteralPath $restoreFile) { throw 'Recovery destination already exists' }
Copy-Item -LiteralPath $backup -Destination $restoreFile -ErrorAction Stop
node --input-type=module -e 'import {DatabaseSync} from "node:sqlite";const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(db.prepare("PRAGMA integrity_check").all(),db.prepare("PRAGMA foreign_key_check").all(),db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(amount),0) AS total FROM payments").get(),db.prepare("SELECT COUNT(*) AS count FROM invoices").get());db.close();' -- $restoreFile
node $wrangler d1 execute DB --local --config $config --persist-to $state --command "SELECT name FROM sqlite_master WHERE name='payment_configuration_versions'; PRAGMA table_info(payment_requests);"
# Chỉ chạy delta dưới đây khi backup phục hồi được, schema 0000–0008 đã xác nhận và 0009 chưa có.
node $wrangler d1 execute DB --local --config $config --persist-to $state --file .\drizzle\0009_payment_configuration_media_display.sql
node $wrangler d1 execute DB --local --config $config --persist-to $state --command "PRAGMA foreign_key_check; SELECT COUNT(*) FROM payment_configuration_versions; PRAGMA table_info(payment_requests);"
node scripts/bootstrap-payment-key.mjs --local
node scripts/verify-payment-runtime.mjs
```

Bootstrap chỉ dành cho lần thiết lập mới có phê duyệt, khi key chưa tồn tại. Sau backup và migration, đối chiếu tổng invoice/payment/ledger trước và sau, cấu hình ADMIN và kiểm nghiệm trên môi trường đã duyệt. Với rollback ứng dụng, triển khai lại bundle đã duyệt trước đó và giữ schema cộng thêm cùng key. Với phục hồi dữ liệu, dùng bản SQLite đã sao chép vào state mới, kiểm tra FK, số bản ghi và tổng tiền trước khi chuyển runtime sang bản phục hồi. Đối soát và giữ giao dịch phát sinh sau backup trước bất kỳ chuyển đổi nào. Xem [Cloudflare D1 CLI](https://developers.cloudflare.com/d1/cli-commands/).

Sandbox cần `SEPAY_ENV=sandbox` cùng `SEPAY_MERCHANT_ID`, `SEPAY_MERCHANT_SECRET` và `SEPAY_IPN_SECRET` hợp lệ. Cấu hình thêm `SEPAY_PAYEE_ACCOUNT`, `SEPAY_PAYEE_BANK` và URL IPN được nhà cung cấp truy cập để nghiệm thu đối soát. R2 cần bucket riêng với binding `BUCKET` và hosting r2 trỏ đúng binding; D1 fallback dùng được khi hosting r2 là null. Giữ Sandbox thật, R2 thật, phân bổ discount/fee và cut-bill-on-transfer ở trạng thái BLOCKED.

| Gate | Kết quả | Lệnh |
|---|---|---|
| Lint và typecheck | PASS | `pnpm lint`, `node node_modules/typescript/bin/tsc --noEmit --incremental false` |
| Platform guard | PASS, 46 actions | `node scripts/verify-pm-platform.mjs --strict` |
| Unit/integration | PASS, 305/305 | `pnpm test` |
| HTTP E2E và browser role | PASS_AFTER_RETRY, 13/13 sau sửa drain | `$env:BIDAFLOW_ROLE_BROWSER='1'; node scripts/verify-payment-ui-isolated.mjs --e2e` |
| Browser PR #78 và regression | PASS, 25/25 | `node scripts/verify-payment-ui-isolated.mjs` |
| IPN trên D1 cách ly | PASS, 26/26, callback kiểm soát | `$env:BIDAFLOW_TEST_SEPAY_D1='1'; node --experimental-strip-types --import ./tests/helpers/register-loader.mjs --test tests/sepay-ipn.test.mjs` |
| Rehearsal 0009 và build | PASS | `pnpm db:rehearse`, `pnpm build` |
| Sandbox/R2 thật và policy phân bổ | BLOCKED | Thiếu cấu hình hoặc phê duyệt nghiệp vụ |
| Kích hoạt active/remote | NOT_RUN | Ngoài phạm vi nghiệm thu |

Ca desktop 1440×900 từng timeout ở checkpoint trước. Lần chạy đủ 25 ca này qua ngay, riêng ca desktop mất 1,0 giây. Kiểm tra role thật qua mười browser context, đối chiếu hiển thị Sơ đồ bàn/Báo cáo và truy cập trực tiếp settings/availability. HTTP bổ sung xác nhận bytes ảnh/QR từ D1, retry SePay vắng cấu hình, phục hồi đúng invoice, đồng bộ trạng thái sau cash/chuyển khoản và thu hồi token. Những ca hết hạn token, chữ ký IPN, replay và cạnh tranh settlement nằm trong các suite tích hợp tương ứng.

**Bản PR cập nhật** — Complete BidaFlow payment integration and isolated acceptance

Integrates PR #78 checkout navigation with encrypted payment settings, scoped customer display and product images. Drains rejected avatar request bodies with bounded streaming and verifies real D1 HTTP workflows and five-role browser access. Migration 0009 is additive. Review the activation steps above for backup, key bootstrap and application rollback. Local evidence covers 305 unit/integration tests, 13 HTTP acceptance steps, 25 Playwright tests and 26 controlled IPN tests. Live Sandbox and R2 remain blocked on environment setup. Discount allocation and transfer billing require an approved policy.
