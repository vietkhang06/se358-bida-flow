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
| E2E HTTP đầy đủ và browser theo fixture tất cả roles | FAIL / NOT_RUN | Harness Wrangler không khởi động trong lần chạy. `node scripts/verify-payment-ui-isolated.mjs --e2e` qua auth/Origin rồi workerd Windows trả ECONNRESET ở nhóm avatar. Chưa có bằng chứng E2E toàn chuỗi hoặc browser đủ 5 role. |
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