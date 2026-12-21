# VK Phase 1 — checkpoint chưa hoàn tất

- Branch: `feat/vk-final-payment-billing-security`.
- BASE_SHA: `12ba833a186d0067f7110189fc9fd63d032e2aa2`.
- HEAD_SHA trước commit checkpoint: `12ba833a186d0067f7110189fc9fd63d032e2aa2`. SHA commit chứa tài liệu được xác định bằng `git log -1 --format=%H -- docs/qa/VK_FINAL_PHASE1_HANDOFF.md`.
- Repository gốc sạch trước khi bắt đầu; đã fetch origin --prune, fast-forward từ 5ef5391 lên origin/main (README only), tạo branch Phase 1. Không thay đổi feat/sepay-ipn-billing, không push/merge.

## Đã thực hiện

- Xác nhận `.dev.vars` có Merchant ID, Merchant Secret, IPN Secret rỗng bằng kiểm tra boolean, không xuất giá trị bí mật. Chưa chứng minh đường nạp biến runtime bằng request thực tế.
- POST `/api/payments/sepay/checkout` trả HTTP 503 `{error:string,code:"SEPAY_NOT_CONFIGURED"}` chỉ khi không có credentials và không có payment request cùng idempotency key. Mọi thao tác trước nhánh này là đọc dữ liệu; không tạo payment request/payment và không gọi provider.
- Nếu request cùng khóa đã tồn tại, trả 503 `SEPAY_RECONCILIATION_REQUIRED`; giữ khóa và không cho đổi phương thức do chưa biết kết quả provider.
- Dialog truyền code vào ApiRequestError. Chỉ lỗi cấu hình xác định trên mới không bị xem là kết quả không chắc chắn. Network/timeout/503 khác tiếp tục giữ idempotency.
- Files: `app/api/payments/sepay/checkout/route.ts`, `components/invoice-payment-dialog.tsx`, `lib/payment-intent.ts`, `tests/payment-intent.test.mjs`, `tests/sepay-ipn.test.mjs`.

## Phối hợp

- PR #77 OPEN: `fix/mobile-table-board-auth-e2e`, sửa bidaflow-app.tsx, globals.css và browser tests/scripts. Chưa sửa các file này.
- Chưa liên hệ teammate hay đạt đồng thuận contract. CheckoutTarget `{sessionId:string,invoiceId:string}` mới là đề xuất; chưa triển khai contract mới.
- Các file shared liệt kê trong yêu cầu chưa được sửa. Chưa chọn migration identifier.

## Kiểm thử

- PASS: `node scripts/verify-pm-platform.mjs --strict` (46 actions).
- PASS: `node --experimental-strip-types --import ./tests/helpers/register-loader.mjs --test tests/sepay-ipn.test.mjs tests/payment-intent.test.mjs` (32 tests; controlled fixtures, không chứng minh Sandbox E2E).
- PASS trước tài liệu: `git diff --check`.
- Lint scoped và typecheck: xem báo cáo thực thi cuối cùng.
- NOT_RUN: full lint, full unit/integration, build, D1 migration rehearsal, real D1 E2E, persistence/restart, actual provider connectivity, invalid credentials at provider.

## Chưa hoàn tất

- Secure configuration APIs, AES-GCM persistence/versioning, key bootstrap, credential replacement/in-flight configuration snapshots, precedence policy: NOT_IMPLEMENTED. Hiện chỉ dùng env như code gốc; chưa phê duyệt precedence mới.
- Manual bank transfer shift enforcement và toàn bộ invariants: chưa audit đầy đủ/chưa sửa.
- Customer display scoped tokens/endpoints: NOT_IMPLEMENTED.
- Image upload/storage, signature/dimension validation, replacement/orphan handling: NOT_IMPLEMENTED. Hosting xác nhận `r2:null`; chưa chọn persistent fallback.
- Transition matrix, toàn bộ RBAC/security review, checkout concurrency/recovery audit: NOT_COMPLETED.
- Migration/rehearsal: NOT_RUN; không migrate hay thay đổi D1 local, không xóa state hoặc backup. Schema 0000–0008 là ngữ cảnh người dùng cung cấp, chưa xác minh trực tiếp.
- Split/merge allocation và cut-bill-on-transfer: BLOCKED chờ policy của owner nếu cần thay đổi; chưa tự đặt policy.

## Bootstrap và khôi phục

- Cần Merchant credentials và IPN Secret hợp lệ từ provider, cấu hình server-only. Không fake credentials hay bật SEPAY_AUTO_VERIFIED_APPROVED. Không có secret values trong tài liệu.
- Chưa có encryption key API mới; không coi payment settings backend đã sẵn sàng.
- Khi thiếu cấu hình mà request cũ đã tồn tại: khôi phục cấu hình đúng, giữ idempotency key, đối soát request/IPN trước khi thu bằng phương thức khác.
- Các tác vụ frontend Phase 2 chưa bắt đầu. Backend còn thiếu phải hoàn tất trước khi coi đây là checkpoint nghiệm thu Phase 1.
- Không mở final PR, không merge, không tuyên bố Phase 1 hoàn tất.
