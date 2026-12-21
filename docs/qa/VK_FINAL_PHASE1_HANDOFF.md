# VK FINAL — Phase 1 backend checkpoint

## Git và phạm vi

- Branch: `feat/vk-final-payment-billing-security`.
- BASE_SHA: `12ba833a186d0067f7110189fc9fd63d032e2aa2`.
- Resume checkpoint được giữ nguyên: `c3161d24b5be677bfa4adf7312d5dbba043936c0`.
- HEAD_SHA của implementation đã kiểm thử: `2bea129d004653238c1644b604e0f8e6c834f19f`. Commit kế tiếp chỉ đóng gói tài liệu này; HEAD cuối cùng lấy bằng `git rev-parse HEAD` hoặc `git log -1 --format=%H -- docs/qa/VK_FINAL_PHASE1_HANDOFF.md` và được ghi trong execution report.
- Focused commits mới: `f510469` (settings mã hóa, IPN/checkout integration, manual shift và split/merge guards), `2bea129` (billing handoff, display, images/thumbnails, regression tests).
- Đã xác minh GitHub identity `vietkhang06` bằng API; author email `109060462+vietkhang06@users.noreply.github.com`.
- Sau fetch, origin/main là `cb701002e3c7a15e3a1a4a7948df98c9442a46b7`. PR #77 đã MERGED từ `fix/mobile-table-board-auth-e2e`; không có PR mở tại lúc kiểm tra. Không merge/rebase/push theo yêu cầu resume. Các thay đổi main sau BASE thuộc UI/browser tests, không có backend overlap. Nhánh cũ `feat/sepay-ipn-billing` được giữ nguyên.

## Backend đã thực hiện

- Xác minh `.dev.vars` qua Wrangler loader + request workerd, chỉ xuất boolean: Sandbox có nạp; Merchant ID, Merchant Secret và IPN Secret đều thiếu giá trị. Không phải Tunnel bổ sung credentials. Vẫn giữ `SEPAY_NOT_CONFIGURED`/`SEPAY_RECONCILIATION_REQUIRED`, idempotency và fail-closed production approval gate.
- Server-side payment settings: chỉ ADMIN, secret write-only, masked output; AES-256-GCM toàn payload, nonce ngẫu nhiên, AAD gắn key/config version, CAS expectedVersion, audit atomic không chứa secrets. DB hỏng/sai key không fallback env. Có local bootstrap script nhưng không chạy trên secrets của người dùng.
- Env gateway credentials có precedence theo nhóm nguyên tử, không hybrid với DB; IPN-only legacy vẫn hoạt động. Chặn cập nhật khi còn PENDING/REVIEW hoặc live display để bảo vệ in-flight. Checkout kiểm tra config version/số dư tại INSERT; concurrent cùng key nhận cùng request.
- Provider verification read-only, hostname cố định, no redirects, timeout, phân biệt missing/rejected/network/provider/rate-limit; tách configured/provider/IPN/readiness. Không fake kết quả provider hoặc bật SEPAY_AUTO_VERIFIED_APPROVED.
- CASHIER manual external confirmation bắt buộc own OPEN shift, kể cả kiểm tra lại trong atomic INSERT. Giữ amount/reference/externalConfirmed/idempotency/duplicate-reference guards, partial payments và dữ liệu CARD/EWALLET. Audit bổ sung shift/invoice/actor; bank transfer không cộng cash drawer.
- Billing handoff idempotent `{sessionId,invoiceId}`, tái dùng session.end/invoice.create, recovery sau response mất hoặc CLOSED chưa có invoice; không sửa table-board.
- Customer display read-only theo invoice-scoped opaque token 256-bit, hash-only, TTL/revoke, response tối giản, QR scope riêng, không quyền mutate/admin.
- Product/QR image services: signature/MIME/structure/dimensions/byte bounds, quyền riêng cho QR, D1 BLOB fallback khi R2 null, R2 adapter + durable orphan cleanup, safe replacement/delete, optional thumbnail persistence/serving và metadata endpoint riêng. Sửa offset SOF của validator JPEG cũ, có JPEG fixture thật. D1 BLOB number[] được xử lý đúng sau restart.
- Split/merge có adjustment hoặc PENDING/REVIEW bị chặn thay vì làm mất discount/fee allocations. Không tự đặt cut-bill policy.

Ảnh hưởng chính: `app/api/action/route.ts`, `app/api/payments/sepay/checkout/route.ts`, `lib/sepay-ipn.ts`, `db/schema.ts`, `cloudflare-env.d.ts`; API/module mới ở `app/api/payments/settings`, `app/api/payments/display`, `app/api/billing/checkout`, `app/api/images`, `lib/payment-settings.ts`, `lib/payment-api.ts`, `lib/image-assets.ts`; scripts và tests tương ứng trong focused commits.

Contract chi tiết: [VK_PHASE1_BACKEND_CONTRACT.md](VK_PHASE1_BACKEND_CONTRACT.md). Ma trận chuyển trạng thái: [VK_PHASE1_STATE_TRANSITIONS.md](VK_PHASE1_STATE_TRANSITIONS.md).

## Migration và DB người dùng

- Migration mới, chọn theo identifier còn trống lúc fetch: `0009_payment_configuration_media_display.sql`; cần recheck với team trước merge/deploy nếu có migration mới song song. Không tuyên bố đã có sign-off teammate/PM.
- SHA256 file SQL (LF): `fff49ee93ef2b6b1f04debc0b07dfc781692ffd7da40185c315e9158bd2cb62d`.
- Thêm immutable configuration versions, `payment_requests.configuration_version` default 0 (legacy), display sessions, image metadata/BLOB/thumbnail và cleanup queue. Không thêm SQL business triggers, không xóa dữ liệu lịch sử.
- Fresh install thực trên isolated D1, legacy upgrade/rehearsal/SQL backup/restore trên isolated SQLite đều PASS; foreign keys/integrity và historical financial manifests được kiểm tra. Có kiểm tra settings + image bytes sau dispose/restart workerd/D1 persistence.
- **Không migrate DB active**. Exact file đã mở read-only: `.wrangler/state/v3/d1/miniflare-D1DatabaseObject/faaf2b0445ab934c3aac48ddf0cdfade8f9bac050be98993748742cdd2cb05fb.sqlite`.
- Kết quả read-only: integrity `ok`, zero FK violations, chưa có payment_configuration_versions. Migration ledger không có entry được inspector tìm thấy; không suy ra phải chạy lại 0000–0008. Bối cảnh người dùng: schema cũ đã được migrate 0000–0008. Backup `.wrangler/state-backup-before-migrations-20261220` vẫn tồn tại.
- Trước áp 0009 trên active phải đối chiếu schema thực tế, backup dữ liệu hiện tại theo runbook, chỉ apply delta chưa có. Không chạy lại toàn bộ migrations; không đụng remote staging/production. Key backup tách biệt DB backup.

## Verification

`PNPM` trong các lệnh dưới là `node C:\Users\Khang\AppData\Local\node\corepack\v1\pnpm\11.25.0\bin\pnpm.cjs`, cwd repository gốc.

| Trạng thái | Lệnh / bằng chứng |
|---|---|
| PASS | `node scripts/verify-pm-platform.mjs --strict` — 46 actions/permissions, baseline không drift |
| PASS | `PNPM lint` — full lint |
| PASS | `node node_modules/typescript/bin/tsc --noEmit --incremental false` |
| PASS | `PNPM test` — **303/303**, 43 suites, không skip; gồm 32 tests payment/IPN ban đầu và negative tests mới |
| PASS | `PNPM build` — Cloudflare/Vinext build, có đủ settings/verify, billing/checkout, display, images/thumbnail/cleanup routes |
| PASS | `PNPM db:rehearse` — upgrade 0000–0009 trên DB cách ly, historical parity, backup/restore, integrity/FK checks |
| PASS | PowerShell `$env:BIDAFLOW_TEST_SEPAY_D1='1'`; `node --experimental-strip-types --import ./tests/helpers/register-loader.mjs --test tests/sepay-ipn.test.mjs` — **26/26 trên D1 thật**, callback được kiểm soát, không gọi provider |
| PASS | `tests/vk-phase1-backend.test.mjs`: real D1 fresh install và settings/images tồn tại sau restart; included trong 303 |
| PASS | `node scripts/verify-payment-runtime.mjs`: workerd local request, env loader hoạt động, ba credentials presence=false; không xuất secret |
| PASS | Dev server hiện hữu `http://127.0.0.1:5174`: GET `/api/auth/status` 200, GET settings không cookie 401; không sửa session/DB. Thử launch bằng pnpm cached xác nhận server PID 19160 đã chạy, không dừng/restart server của người dùng |
| PASS | `node scripts/inspect-local-d1.mjs`: active DB read-only; integrity ok, FK violations 0, backup tồn tại |
| PASS | `git diff --check` trước commit implementation; kiểm tra lại tài liệu ở commit checkpoint |
| NOT_RUN | Giao dịch Sandbox thật/provider verification thành công bằng Merchant credentials hợp lệ: hiện chưa được cấp cấu hình |
| NOT_RUN | R2 thật: hosting `r2:null`; kiểm thử storage failure dùng adapter kiểm soát, D1 fallback đã kiểm tra thật |
| NOT_RUN | Browser UI Phase 2/PWA UAT; không sửa UI teammate, không chạy lại toàn bộ browser suite không liên quan |
| NOT_APPLIED | Migration 0009 và secret bootstrap trên active DB; remote deployment/migration không được thực hiện |
| BLOCKED | Discount/fee allocation cho split/merge và cut-bill-on-transfer, chờ owner policy |

Full suite lần đầu chạy trong sandbox bị chặn ghi thư mục rehearsal/spawn worker; lần chạy có quyền môi trường cần thiết đã PASS. Các test cũ được cập nhật fixture theo cashier shift policy mới, không bỏ kiểm tra số tiền/ledger: sau ca đóng, CASHIER bị từ chối, MANAGER có quyền reconcile theo matrix hiện hữu. Negative tests bao gồm missing/invalid config, IPN auth/HMAC/timestamp/payee/amount, replay/concurrency, partial/overpay, shift race, permission/session expiry/Origin, corrupted ciphertext, cross-invoice/token expiry, invalid upload/replacement/storage failure.

## Handoff frontend, limitations và recovery

- Frontend còn nối form settings/masked replacement/provider verify, ba operational methods, màn hình customer display và image/thumbnail upload; chưa triển khai Phase 2. Contract JSON và quyền trong tài liệu riêng.
- Shared files đã báo scope trước sửa: action route (cashier + allocation guards), SePay checkout/IPN và schema. Không sửa `components/bidaflow-app.tsx`, `app/globals.css`, `app/api/app/route.ts`, `lib/action-contract.ts`, `lib/server.ts` trong lượt resume. Payment dialog fix c3161d2 vẫn giữ nguyên.
- Backend nhận originals/thumb đã nén/resized từ client với giới hạn rõ ràng; không transcode native JPEG/WebP hoặc chạy full codec decoder trong Worker. Thumb endpoint hỗ trợ ảnh nhỏ riêng; frontend Phase 2 cần tạo thumbnail bằng canvas/codec. D1 16MiB là fallback có giới hạn, không phù hợp kho ảnh lớn.
- Env secrets/Cloudflare dashboard nằm ngoài khóa ứng dụng: operator không xoay key/credential trong khi còn in-flight. Nếu key sai/hỏng: khôi phục đúng key/version hoặc backup, không xóa DB config để ép env fallback. Config phiên bản có QR phải giữ image FK.
- R2 orphan/delete failure: metadata không phục vụ object mồ côi; ADMIN gọi cleanup retry sau 1 giờ. Product replacement lỗi giữ ảnh cũ; QR thay bằng upload mới + cập nhật settings khi hết giao dịch/display đang dùng.
- Session đã CLOSED nhưng invoice chưa tạo: gọi lại billing checkout; có invoice rồi thì recover ID. Không thu lại bằng method khác khi request cũ còn uncertain/REVIEW; giữ key và đối soát.
- Không push, force-push, mở final PR hoặc merge; dừng tại checkpoint backend này. Không khẳng định production-ready hay Sandbox E2E từ controlled IPN/D1 tests.

## Tích hợp PR #78 và UI thanh toán

- BASE lịch sử `12ba833a186d0067f7110189fc9fd63d032e2aa2`. Checkpoint khôi phục `7d95ef92f9e59600285698876710c875827f393f` tại `recovery/vk-before-pr78`.
- Main đã tích hợp `306fce79070579b92c28b79298786e0e7d35a18f` bằng merge commit `8a7a7dd` trên nhánh tính năng. Commit UI `f16c028`. HEAD chứa bản cập nhật handoff xem bằng `git rev-parse HEAD`.
- UI cấu hình ADMIN, màn hình khách hàng theo bearer token, kiểm tra SePay trước checkout, ba phương thức hoạt động và quản lý ảnh đã nối với API Phase 1. Giữ điều hướng đúng invoice, MoneyInput và dữ liệu CARD/EWALLET lịch sử.
- Thay đổi sau tích hợp nằm ở `app/payment-settings`, `app/customer-payment`, API availability/display, `components/invoice-payment-dialog.tsx`, `components/product-images.tsx`, điểm gắn UI trong `components/bidaflow-app.tsx` và fixture browser SePay.
- Xem [checklist nghiệm thu UI và bản nháp PR](VK_PAYMENT_UI_ACCEPTANCE.md).

## Final acceptance

- CODE_REVIEW_READY. Implementation commits: 0b229d0 (bounded avatar drain) and 19981ec (isolated HTTP and browser acceptance).
- HTTP 13/13, Playwright 25/25, D1 IPN 26/26, unit/integration 305/305. See [final gates, activation and draft PR](VK_PAYMENT_UI_ACCEPTANCE.md#nghi?m-thu-cu?i-tr?n-nh?nh-t?nh-n?ng).
