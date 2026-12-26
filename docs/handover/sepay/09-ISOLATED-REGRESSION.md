# Kiểm thử SePay cô lập · 25/12/2026

Nhánh `feat/vk-final-payment-billing-security`, nền `3e7eebb` cộng diff local. Không phải kết quả CI của HEAD trên GitHub. Báo cáo 07 vẫn là mốc bàn giao trước đó.

## Phạm vi và bằng chứng

Không có D1 v4, cấu hình gốc hoặc quyền Merchant được xác nhận trong checkout này. Không kiểm kê giao dịch thật, không mở hóa đơn sự cố, không gọi status, reconcile, checkout hoặc IPN trên môi trường vận hành. Chỉ dùng handler với dữ liệu thử, fetch thay thế và Playwright chặn API ứng dụng cùng đích ngoài. Không dùng tunnel. Các trạng thái dưới đây chỉ thuộc fixture.

| Trường hợp | Hành vi đã kiểm tra |
|---|---|
| Hai khóa checkout đồng thời | Điều kiện INSERT kiểm tra yêu cầu SePay PENDING của cùng hóa đơn ngay lúc ghi. Hai khóa chỉ để lại một yêu cầu chờ. |
| Đối soát hai capture | Hai đơn giả lập khác mã, mỗi đơn 923.486 VND. Hai lần đối soát đồng thời rồi gọi lại. Đúng một khoản 923.486, hóa đơn PAID, dư 0, một yêu cầu REVIEW, hai tham chiếu, một audit tất toán, 92 điểm. Kiểm tra toàn vẹn trên SQLite fixture đạt, không lỗi khóa ngoại. |
| Xung đột sổ thu | Cùng khóa, cùng số tiền nhưng khác tham chiếu chuyển REVIEW. Chỉ bút toán vừa tạo được ghi audit tất toán trong batch. |
| Chung mã giao dịch | Một bên giữ ID duy nhất, bên còn lại REVIEW. Audit giữ dấu vết, không vi phạm unique index. |
| IPN xen giữa tra cứu | Handler IPN thử ghi trước khi mock trả chi tiết đơn. Không thêm khoản thu, điểm hoặc audit tất toán qua API lần hai. |
| Mạng | 307 bị chặn, không theo Location. 503, JSON lỗi hoặc thiếu trạng thái trả lỗi an toàn, không cộng tiền. Không xác nhận nguyên nhân 503 của Merchant cũ. |
| Chromium | Thu ngân thấy cảnh báo khi đối soát 503, chặn gửi và tự khôi phục yêu cầu chờ ở chu kỳ 15 giây bằng đồng hồ Playwright. Kiểm tra trạng thái lỗi 500 rồi PAID. Màn khách ẩn chỉ dẫn chuyển khoản khi 503, tự cập nhật PAID sau phục hồi. Hai màn dùng fixture riêng. |

## Cách chạy lại

Chỉ dùng checkout độc lập không có cấu hình SePay thật. Cài theo mục 02, dùng Node và pnpm theo lockfile. Không đặt PLAYWRIGHT_BASE_URL hoặc PLAYWRIGHT_SKIP_SERVER. Kiểm tra 5199 đang trống trước khi chạy Chromium. Không chạy với dịch vụ thật.

~~~powershell
node --experimental-strip-types --import ./tests/helpers/register-loader.mjs --test tests/sepay-ipn.test.mjs
pnpm test:ux tests/ux/sepay-payment-dialog.spec.ts
node scripts/verify-pm-platform.mjs --strict
pnpm lint
pnpm exec tsc --noEmit --incremental false
pnpm test
pnpm build
git diff --check
~~~

## Lượt kiểm thử ban đầu trên Windows

| Phép kiểm | Kết quả | Exit |
|---|---|---|
| SePay riêng | 40/40 | 0 |
| Playwright Chromium | 3/3 | 0 |
| PM platform strict, lint, TypeScript | Đạt từng lệnh | 0 |
| pnpm test | 322/322, 43 suite, 0 skip. Đã bao gồm SePay | 0 |
| Build, git diff --check | Đạt từng lệnh | 0 |
| impeccable detect --json --changed | Không có phát hiện tự động | 0 |

Trước khi sửa đã tái hiện phản hồi thiếu trạng thái trả 200, trùng mã giao dịch trả 503 và sai tham chiếu vẫn nhận PAID. Hai lượt Chromium đầu lần lượt lỗi hiển thị cảnh báo và phục hồi sau 503. Lượt cuối đạt sau khi tách vòng đời polling khỏi callback tải lại và kiểm tra chu kỳ bằng đồng hồ giả lập.

## Kiểm tra bổ sung sáu điều kiện bàn giao · 25/12/2026

PR #79 ở Draft, HEAD 3e7eebb, chưa có review hay bình luận bổ sung tại thời điểm kiểm tra. Không tìm thấy hồ sơ và state v4 theo đường dẫn tài liệu trong các checkout đã rà. Không thấy cloudflared chạy hoặc cổng 5190 lắng nghe trên máy kiểm thử. Không suy diễn từ máy này sang trạng thái máy chủ dự án.

| Hạng mục | Đã kiểm chứng cô lập | Bằng chứng thực tế còn thiếu |
|---|---|---|
| Hai capture | Một khoản 923.486đ, dư 0, hai tham chiếu, một REVIEW, 92 điểm | Kiểm kê chỉ đọc đúng D1 v4 và hai order detail. Ghi đối soát chỉ sau xác nhận riêng. |
| Merchant | Kiểm tra danh tính, lỗi chuyển hướng, phản hồi sai kiểu và xung đột | Lịch sử Merchant có xác thực, tiền, loại tiền, tham chiếu và bằng chứng bên nhận |
| IPN | Handler cục bộ kiểm quyền, từ chối sai xác thực, kiểm tra xử lý lặp | Log gửi của Merchant khớp Worker và sự kiện VERIFIED, SETTLED hoặc DEDUPLICATED. Không yêu cầu gửi lại. |
| Hai màn hình | Hai trang Chromium cùng mã hóa đơn và mã đơn thử. Cùng quan sát chuyển PENDING sang PAID qua polling, bỏ hướng dẫn chuyển khoản và nút gửi. Không gọi checkout mới. | Giao dịch Sandbox được phép quan sát trực tiếp trên hai máy hoặc phiên, không dùng fixture |
| Khởi động lại | Backup SQLite tạm, đóng kết nối cũ, mở lại, đăng nhập thu ngân bằng phiên mới, kiểm tra lại qua handler. Giữ nguyên tham chiếu, số thu, điểm, toàn vẹn và khóa ngoại. Lần đầu fixture dùng sai tên trường email gây 401, đã sửa thành identity. | Restart Worker gốc có kiểm soát, giải mã đúng phiên bản và xác minh sau đăng nhập lại. Chưa kiểm tra restart tiến trình trong ca SQLite. |
| Phát hành | Không có phê duyệt trên PR tại thời điểm kiểm tra | Đóng các P0, người phụ trách khoản dư và phê duyệt độc lập |

Lượt bổ sung dùng cùng lệnh SePay, Chromium và Node ở trên. SePay 41/41, Playwright 4/4, Node 323/323 (43 suite, không bỏ qua, đã bao gồm 41 ca SePay), exit 0 từng lệnh. Lint, TypeScript, build và git diff --check đều exit 0 trên bản sửa local. Dữ liệu thử không phải bản sao của sự cố.

## Điều kiện tiếp tục

HO-01 đến HO-09 chưa được đóng bằng bằng chứng này. Chỉ xem xét D1 gốc sau khi có quyền và xác nhận bản sao lưu. Kiểm kê chỉ đọc trước mọi polling theo mục 05. Đối soát có ghi cần xác nhận riêng. IPN thật, hai màn cùng giao dịch, restart và đăng nhập lại chưa nghiệm thu. Không yêu cầu thanh toán thêm cho hóa đơn sự cố, không tự hoàn/hủy. Giữ Draft, chưa duyệt phát hành.

## Chạy ứng dụng bằng Chromium và Worker local · 25/12/2026

- [x] Khởi động bản build bằng Wrangler ở 127.0.0.1:8796 với state D1 tạm mới, tách khỏi D1 gốc.
- [x] Kiểm tra 401 trước đăng nhập, khởi tạo admin thử, đăng nhập qua giao diện, mở danh sách hóa đơn trống và trang cấu hình, reload, logout và kiểm tra 401.
- [x] Hai lượt liên tiếp đạt sau khi tách việc chặn CSS Google Fonts và cho phép tác vụ quét lịch đặt bàn cục bộ. Lượt đầu trước điều chỉnh dừng do bộ lọc ghi nhận 4 yêu cầu bị chặn.
- [x] Lượt cuối 10 vòng × 3 GET (settings, availability, app) trả 200, 153–320 ms mỗi vòng chạy song song, không lỗi JS, 3 yêu cầu font bị chặn có chủ đích. Kết quả chỉ là smoke test ngắn.
- [ ] Chưa đạt bước cho phép thanh toán. Worker tạm báo sandbox, MISSING_KEY, providerVerified=false, ipnVerified=false, paymentReady=false. Chưa kiểm tra Merchant thật, không gửi IPN và không phát sinh giao dịch.
- [ ] Chưa duyệt đưa vào vận hành. Dừng Worker thử sau kiểm tra. Không suy rộng cấu hình này sang máy chủ gốc.

Chạy lại từ repo cô lập sau pnpm build, không dùng cấu hình Merchant hay database gốc:

~~~powershell
$env:BIDAFLOW_LOCAL_PORT='8796'
$env:BIDAFLOW_TEST_SETUP_CODE=[guid]::NewGuid().ToString()
$env:SEPAY_ENV='sandbox'
node scripts/with-local-wrangler.mjs scripts/sepay-local-preflight.mjs
~~~

Exit 0 chỉ xác nhận kiểm tra khởi động và trạng thái vô hiệu hóa an toàn. Bằng chứng local trong outputs/sepay-local-preflight gồm result.json, invoices.png và settings.png.

## 25/12/2026 — Kiểm tra điều kiện mở checkout

Bản làm việc chưa commit trên 3e7eebb. Availability và checkout cùng kiểm tra quyền mở Production, cấu hình Merchant, IPN và callback. Production cần SEPAY_PUBLIC_BASE_URL HTTPS công khai đã kiểm chứng. Kiểm tra URL trong mã không chứng minh khả năng truy cập mạng. Không ký lại yêu cầu ngoài PENDING, hết hạn hoặc khác phiên bản cấu hình. Với hóa đơn không có yêu cầu đang chờ, đối soát trả requestCount=0 trước khi kiểm tra quyền gọi nhà cung cấp.

- pnpm test đạt 326/326, trong đó bộ IPN chạy riêng đạt 41/41. pnpm lint, pnpm exec tsc --noEmit --incremental false, pnpm build và git diff --check đạt khi chạy lại.
- pnpm test:ux tests/ux/sepay-payment-dialog.spec.ts đạt 4/4 trên Chromium với API mô phỏng, gồm 503 và hai màn hình.
- Worker cục bộ dùng D1 tạm qua lệnh trên. Đăng nhập thành công, 10 vòng đọc 3 API, 165–540 ms/vòng, 0 lỗi trang, 3 yêu cầu font ngoài bị chặn. MISSING_KEY, providerVerified=false, ipnVerified=false, paymentReady=false chỉ phản ánh môi trường tạm.
- BLOCKED phát hành. Trước khi mở phải đối chiếu hai capture với sổ và Merchant gốc theo quyền được cấp, xác minh IPN qua endpoint HTTPS và hai màn hình cùng giao dịch, kiểm tra lại sau restart, xác nhận cấu hình khóa và phê duyệt vận hành. Không tự phát lại IPN hay tạo giao dịch để xử lý chênh lệch.

## Sandbox local lưu dữ liệu qua các lần khởi động trên Windows

Từ repo có dist đã build, chạy node scripts/sepay-sandbox.mjs init đúng một lần trên máy mới, rồi node scripts/sepay-sandbox.mjs start. Không init lại khi restart. Dữ liệu riêng ở .wrangler/team-sandbox/state, biến riêng ở .wrangler/team-sandbox/.dev.vars. Không chia sẻ thư mục này, sao lưu khóa riêng khỏi DB. Tạo admin trước khi mở mạng. Không dùng script này cho dữ liệu sự cố hoặc production.

Ngày 25/12/2026 tại workspace barb đã áp dụng 10 migration local, tạo ADMIN thử, đăng nhập Chromium trước và sau restart, GET /api/payments/settings trả 200, schemaReady=true, masterKeyStatus=READY. GET IPN local trả 405. Chưa xác minh POST từ nhà cung cấp.

Để nối Sandbox, dùng /payment-settings với Merchant Sandbox riêng và thông tin tài khoản nhận, ngân hàng, secret IPN đúng Merchant. Dùng host HTTPS được phép, giới hạn truy cập, đặt SEPAY_PUBLIC_BASE_URL trong tệp biến riêng, restart cùng state. Cấu hình Merchant gửi JSON tới /api/payments/sepay/ipn trên host đó. Chỉ chạy một checkout khi đã được phép. Kiểm tra lịch sử gửi, số tiền, đồng tiền, mã đơn, ID giao dịch, một bút toán và một audit, hai màn hình sau restart. Nếu Merchant đã capture nhưng app chưa xác nhận, dừng thu, giữ bằng chứng và đối chiếu chỉ đọc.
