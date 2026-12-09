# BF-READY-03 / 04 / 08: kết quả local và hướng dẫn nghiệm thu

Ngày thực hiện: 06/12/2026, Asia/Ho_Chi_Minh. **Kết quả kỹ thuật local đạt; release vẫn BLOCKED vì chưa có staging và xác nhận của owner.**

Đã soạn và áp dụng [prompt thực hiện](BF-READY-03-04-08-AGENT-PROMPT.md). Nguồn nghiệp vụ là SRS 75 trang/47 UC và ba task SG1B-105, SG1B-106, SG1B-110 do người dùng cung cấp. Người dùng xác nhận chỉ chạy local D1, ghi rõ phần chờ duyệt.

## Phiên bản và môi trường

- Đã fetch và tích hợp 22 commit mới từ `origin/main`, base `b9fa66f`. Giữ typed action contract, zero-VND settlement, payment idempotency, audit sanitization và migration của nhóm.
- Review cuối bổ sung sửa race retry thanh toán. Toàn bộ gate bên dưới chạy lại bằng CMD trên `d0a10363c35f2a61cc795c9110d71005d033701f`, Git sạch.
- Bộ nghiệm thu cuối: xem `testedSha` và `dirty` trong [acceptance.json](evidence/BF-READY-03-04-08/acceptance.json). Commit sau đó chỉ cập nhật hồ sơ bằng chứng.
- Windows, Node 24.20.0, pnpm 11.25.0, Wrangler 4.92.0, Playwright 1.65.2. Playwright nghiệp vụ dùng Chrome cài sẵn; UX dùng Chromium.
- Unit dùng D1 mock trên SQLite. Nghiệm thu nghiệp vụ gọi Worker build thật qua HTTP và dùng D1 local do Wrangler quản lý, không mock `/api/app`, `/api/action` hoặc DB.
- Remote Cloudflare D1/staging: **NOT RUN / BLOCKED**, không được tính tương đương local D1.

## Gate đã chạy

| Gate | Kết quả | Bằng chứng |
|---|---|---|
| `pnpm test` | 203/203 PASS | [unit.log](evidence/BF-READY-03-04-08/unit.log) |
| `pnpm lint` | PASS | [lint.log](evidence/BF-READY-03-04-08/lint.log) |
| `pnpm exec tsc --noEmit --incremental false` | PASS | [typecheck.log](evidence/BF-READY-03-04-08/typecheck.log) |
| `pnpm build` | PASS | [build.log](evidence/BF-READY-03-04-08/build.log) |
| `node scripts/verify-pm-platform.mjs --strict` | PASS: 45 action, 47 UC | [platform-strict.log](evidence/BF-READY-03-04-08/platform-strict.log) |
| E2E D1 có sẵn | 8/8 PASS | [e2e-d1.json](evidence/BF-READY-03-04-08/e2e-d1.json) |
| Nghiệm thu mới | 8/8 PASS | [acceptance.json](evidence/BF-READY-03-04-08/acceptance.json) |
| Playwright nghiệp vụ với D1 | 8/8 PASS, 0 page error | [browser.json](evidence/BF-READY-03-04-08/browser.json) |
| Playwright UX có sẵn | 5/5 PASS | [ux.log](evidence/BF-READY-03-04-08/ux.log) |

UX kiểm tra viewport 320/375, skip link, focus/Escape, cuộn bàn phím và bộ lọc desktop với API mock. Đây là bộ kiểm tra giao diện riêng, không được gọi là real-D1 E2E.

Lượt chạy cuối của [script CMD](../../scripts/test-ready-local.cmd) trả exit code 0; xem [log toàn bộ gate](evidence/BF-READY-03-04-08/final-review.log). UX khởi động server mới trên 5199, không dùng lại server cũ; cả 5 bài qua ngay lần đầu.

## Ma trận task, UC và tiêu chí

| Task / UC | Case và điều đã xác nhận | Trạng thái |
|---|---|---|
| READY-03 / UC07-11,16-18 | Mở cùng bàn đồng thời chỉ có một ACTIVE/PAUSED; đặt trùng đồng thời chỉ một booking thành công; request thua trả lỗi nghiệp vụ | PASS local D1 |
| READY-03 / UC12-15,19-20 | Tạo bàn thường 60.000 và bàn VIP 120.000 qua API; kiểm tra rate lưu khi chuyển bàn trước khi backdate fixture; pause giữ nguyên khi chuyển | PASS local D1 |
| READY-03 / UC12-15,28-29 | 23:30-00:00 có pause 10 phút: 20 phút × 60.000/giờ = 20.000. Segment 00:00-01:00: 60 phút × 120.000/giờ = 120.000. Tổng 4.800 giây tính phí, hóa đơn 140.000 VND | PASS; oracle kỹ thuật, owner chưa duyệt |
| READY-03 / UC07,10-11 | Hai browser context có tài khoản khác nhau; mở bàn xung đột 409 hiển thị lỗi và tải dữ liệu mới; theo dõi cập nhật thụ động trong chu kỳ poll 10 giây | PASS Playwright |
| READY-04 / UC21-24,34-38,46 | Hủy món có theo dõi tồn trước phục vụ không trừ/hoàn kho, retry không tạo movement; SERVED cùng món nhiều lần chỉ một tác động; hai món tranh tồn không bán âm | PASS local D1 |
| READY-04 / UC22-24,35-38 | SERVICE gọi/sửa/phục vụ; WAREHOUSE bổ sung hàng; món thiếu tồn thử lại thành công; ledger có actor/reference/before/after/quantity; dịch vụ không trừ kho | PASS local D1 + UI |
| READY-04 / UC23,28-29,46 | Inject lỗi ledger và lỗi audit trên DB dùng một lần: item, tồn, ledger và audit rollback; bỏ lỗi rồi thử lại thành công; dòng hủy không vào hóa đơn | PASS local D1 |
| READY-08 / UC01,06,47 | Năm role riêng ADMIN/MANAGER/CASHIER/SERVICE/WAREHOUSE; kiểm UI và API cho phép/từ chối; lọc dữ liệu; logout làm API trả 401 | PASS local D1 + UI |
| READY-08 / UC28-32,39-45 | Bàn -> phiên -> order -> kho -> hóa đơn -> trả tiền -> đóng ca -> báo cáo; invoice đã trả không bị sửa; tiền ca lệch 0; báo cáo khớp hóa đơn PAID | PASS local D1 + UI |
| READY-08 / migration/restore | Áp cả bốn migration; export schema rồi data, restore sang state riêng; đối chiếu mọi bảng nghiệp vụ, schema object/cột/FK, foreign_key_check=0, trigger chặn payment method sai; khởi động Worker phục hồi và đọc dữ liệu qua API | PASS local; xem số bảng thực tế trong JSON |

## Review độc lập, lỗi và kiểm tra lại

Ba AI reviewer làm read-only theo ba góc: nghiệp vụ/UC/tính tiền; code/quyền/transaction/race; QA/oracle/evidence. Có review lại sau sửa và sau merge `main`. Các vòng này không thay thế chữ ký của Khang hoặc Zikenic.

| Finding | Sửa nhỏ nhất | Kiểm tra lại |
|---|---|---|
| Audit order lỗi nhưng status/tồn đã commit; retry không khôi phục audit | Ghi audit thêm/sửa/phục vụ trong cùng batch, chỉ request thắng ghi log; giữ ORDER/order_id và sanitization | Unit fault injection và local-D1 fault injection PASS |
| Duplicate end cũ có thể đổi bàn mới mở thành AVAILABLE | Chỉ giải phóng bàn khi không có ACTIVE/PAUSED khác | Regression điều khiển cùng clock và thứ tự batch PASS |
| Retry cùng khóa thanh toán đôi lúc trả 400/409 sau khi request khác đã thu tiền hoặc đóng ca | Chụp trạng thái hóa đơn/số dư/ca trước tra khóa; recovery so khớp số tiền yêu cầu, giữ amount=0 là trả số dư | Bốn test điều khiển interleaving: partial/full/default và CASH sau đóng ca; 5 request đồng thời mỗi khóa trên local D1, đúng 2 payment/2 cash movement, replay sau đóng ca PASS |
| UI giữ snapshot cũ sau 409 | Typed `run()` tải lại dữ liệu khi 409 và vẫn báo lỗi gốc | Hai context Playwright PASS |
| Tiền VND dạng thập phân còn qua schema | Dùng integer constraint trong schema chung cho pay/adjust/open/close shift | Invalid-input tests PASS; giữ default amount=0 và hóa đơn 0 VND |
| Drain request bị từ chối giữ toàn body trong RAM | Stream sang WritableStream rỗng | Unit streaming + 401 POST -> GET thật PASS |
| Harness không kiểm tra port, thiếu log và metadata chạy | Chặn port đang dùng; xác nhận ready URL của process; bounded diagnostics; chạy child async; dọn đúng process; ghi SHA/Git status thực | E2E và bộ nghiệm thu PASS |
| Fixture tự ghi đè giá có thể che lỗi chọn giá khi chuyển bàn | Tạo loại bàn đích khác giá bằng API, assert snapshot rate, chỉ sửa timestamp | Oracle 140.000 VND PASS |
| Locator chờ option ẩn, ảnh báo cáo có thể chụp dữ liệu cũ | Chờ selected option được attach; chờ poll và tổng PAID đúng trước chụp | Bộ Playwright chạy lại PASS |

## Chạy lại trên Windows

Chạy một lệnh trong PowerShell tại thư mục repo:

```powershell
.\scripts\test-ready-local.cmd
```

Script tự về thư mục repo, cài dependency theo lockfile và dừng ở gate đầu tiên lỗi. D1 nghiệp vụ dùng state tạm riêng trên cổng 8790 rồi được dọn; server UX mới dùng 5199. Cần Node theo `package.json`, pnpm và Chrome cài sẵn; script cài Chromium cho UX. Dừng app khác đang dùng `dist` trước khi build vì Windows có thể khóa thư mục này. App demo 5173 hiện dùng snapshot build riêng nên không giữ `dist`.

Nếu muốn chạy từng gate hoặc giữ DB test để điều tra:

```powershell
pnpm install --frozen-lockfile
pnpm test
pnpm lint
pnpm exec tsc --noEmit --incremental false
pnpm build
node scripts/verify-pm-platform.mjs --strict
node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs
$env:BIDAFLOW_LOCAL_PORT = '8790'
$env:BIDAFLOW_KEEP_LOCAL_D1 = '1'
node scripts/with-local-wrangler.mjs scripts/ready-acceptance.mjs
```

`KEEP_LOCAL_D1` giữ DB test để mở lại app; bỏ biến này nếu muốn harness dọn state sau chạy. Không trỏ script nghiệm thu vào DB người dùng hoặc production. Bộ Playwright nghiệp vụ cần Chrome cục bộ; package Playwright đã có trong dependency của `main`.

Khi app local đang chạy, có thể chạy lại UX bằng `PLAYWRIGHT_SKIP_SERVER=1`, `PLAYWRIGHT_BASE_URL` trỏ đúng URL local rồi `pnpm test:ux`; đặt biến bằng cú pháp PowerShell hoặc CMD tương ứng.

Log đầy đủ nằm ở `outputs/bf-ready/`. Các trace ZIP có thể chứa cookie; SQL backup có dữ liệu xác thực test. Giữ chúng và `.sites-runtime/bf-ready-test-accounts.json` riêng trên máy, không commit/upload. Evidence trong repo chỉ gồm report đã lọc, log gate và ảnh giao diện không có credential.

## App đã khởi động lại bằng CMD

App đang phục vụ tại **http://127.0.0.1:5173**. Đã chạy `cmd.exe /d /c .sites-runtime\bf-ready-start.cmd` trên DB test riêng được sao chép sau nghiệm thu, rồi đăng nhập và đọc lại 3 hóa đơn PAID, doanh thu 432.000 VND. Lượt mở lại cuối dùng snapshot build `d0a1036` trong `.sites-runtime/bf-ready-demo-d0a1036` để không khóa thư mục build của repo. Đây là kiểm tra persistence trên một process mới; xem [app-startup.json](evidence/BF-READY-03-04-08/app-startup.json).

Lệnh mở lại trên máy hiện tại: `.sites-runtime\bf-ready-start.cmd`. File này và state test nằm trong các thư mục Git ignore. Tài khoản demo năm role ở `.sites-runtime/bf-ready-test-accounts.json`; không đưa file này lên PR. App không dùng `.wrangler/state` hiện có của người dùng.

## Các điều kiện release còn chờ

- **Owner duyệt giá:** fixture trên chứng minh thuật toán hiện hành, chưa phải bảng tiền được owner ký duyệt. Giá snapshot theo segment qua khung giờ/qua ngày vẫn là chính sách hiện hữu; chưa tự đổi sang chia giá động.
- **Zikenic xác nhận kho/hóa đơn/migration:** trừ kho ở SERVED; hủy trước phục vụ không hoàn; SERVED terminal; hủy hóa đơn không tự suy ra hoàn hàng vật lý. Quy tắc hoàn hàng sau phục vụ còn chờ thống nhất.
- **UC13:** actor tổng quan và chi tiết mâu thuẫn; giữ quyền pause/resume hẹp theo implementation hiện hành, chờ quyết định.
- **Staging và remote D1:** chưa có URL/binding/credentials riêng; chưa diễn tập trên staging hoặc production.
- **Khang duyệt QA, Zikenic xác nhận số liệu/migration:** chưa có xác nhận con người. Draft PR và kết quả AI review không phải release approval.
