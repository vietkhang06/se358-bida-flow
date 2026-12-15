# Bàn giao testcase GK-RC

## Nguồn và dependency

Nguồn: [Jira SG1B-118..121](GK-RC-JIRA-REQUIREMENTS.md), đọc trực tiếp ngày 13/12/2026; owner Phạm Ngọc Gia Khang. Bản khảo sát đầu dựa trên ảnh bị cắt đã được cập nhật theo AC gốc. Main baseline `bf00e5d`; tích hợp cục bộ PR #67 tại `fe2db1a` để có VietQR (PR này còn mở lúc bắt đầu). Không tự merge PR #67 vào main/production.

## Ma trận khảo sát trước kết luận

| Task | Hiện trạng khi bắt đầu | Việc thực hiện | Dependency để DONE |
| --- | --- | --- | --- |
| GK-RC-01 / SG1B-118 | Có regression bàn/đặt chỗ/timing từ các PR trước, chưa xác minh sau tích hợp mới | Invariant D1, hai context, maintenance/cancelled/stale end, concurrent pause; UI mở/kết thúc bàn | Owner phê duyệt oracle pause/làm tròn/chuyển bàn; SG1B-105/110, VK-RC-02 |
| GK-RC-02 / SG1B-119 | Có order/stock atomic, giá snapshot và test rollback | D1/mobile lifecycle, shortage, inactive, quantity, notes, offline/retry, submit trùng, order dài; ledger/khóa invoice | Owner xác nhận ma trận trừ/hoàn kho; SG1B-106/105, BK-RC-04 |
| GK-RC-03 / SG1B-120 | Main chưa có VietQR, provider nằm trong PR #67 | Checkout UI + controlled IPN + report; sửa unread body gây proxy 503; cash/manual và chốt ca trong ready acceptance | GK-RC-02, BK-RC-02/03, SG1B-109; phương án thanh toán được duyệt; staging nếu cung cấp |
| GK-RC-04 / SG1B-121 | UX mock và browser nghiệp vụ desktop có sẵn | 5 vai trò × 320/375/768/1024/1440 trên app/D1 thật, focus/Escape, chuỗi mobile và testcase | GK-RC-01..03, VK-RC-04, SG1B-110; manual UAT/đối chiếu mã UC chính thức |

## Lệnh chạy

```powershell
cd 'D:\UIT-2026_2027_HK1\QLDA_PM\DoAnCuoiKy\4.12.26\se358-bida-flow'
.\scripts\test-gk-rc-local.cmd
```

Cần Node/pnpm theo package.json. Dừng server đang giữ `dist` trước build. Script cài dependency theo lockfile, chạy CI gates, cài Chromium, E2E D1, nghiệm thu D1/browser và UX. Nghiệp vụ dùng D1 mới trong thư mục tạm, local port 8790, đủ migration 0000–0005; không dùng D1 thường trực của người dùng. Kết quả private ở `outputs/bf-ready/run-*/`, thư mục con `gk-rc/` và stdout; giữ fixture tài khoản, cookie traces và backup SQL local.

Nếu chỉ chạy nghiệp vụ sau khi build:

```powershell
$env:BIDAFLOW_GK_RC_UAT='1'
$env:BIDAFLOW_LOCAL_PORT='8790'
node scripts/with-local-wrangler.mjs scripts/ready-acceptance.mjs
```

## Case kỹ thuật bàn giao

| ID / task | Tiền điều kiện và dữ liệu | Bước | Expected độc lập | Evidence |
| --- | --- | --- | --- | --- |
| R03-concurrent-start-booking / 01 | Bàn rảnh, tài khoản SERVICE/CASHIER | 4 start cùng bàn, 3 booking trùng | 1 start/booking thành công; còn lại 409; một ACTIVE/PAUSED | acceptance.json |
| R03-pause-transfer-fixed-midnight-money / 01 | Giá 60k/120k, fixture timestamp riêng trên D1 test | Pause/resume, chuyển bàn, chốt đoạn | 20 phút × 60k/h + 60 phút × 120k/h = 140k | acceptance.json |
| R04-service-stock-race-cancel-retry / 02 | Hàng tồn và order test | Serve/cancel/retry cạnh tranh | Không âm tồn, không trừ trùng, SALE ledger khớp | acceptance.json |
| R04-real-d1-ledger-and-audit-rollback / 02 | Trigger lỗi chỉ trên D1 tạm | Serve khi ledger/audit lỗi rồi retry | Không ghi dở, retry đúng một lần | acceptance.json |
| GK-RC-04-{role}-{width} / 04 | 5 tài khoản role, Chromium thật | Login, board/kho; mở hồ sơ, Tab/Shift+Tab/Escape tại 320/375/768/1024/1440 | Đúng role, không tràn ngang; modal trong viewport, focus không thoát, Escape đóng và trả focus | 25 ảnh role-width + browser.json |
| GK-RC-01-maintenance-cancelled-booking-stale-end / 01 | Bàn riêng và 10 booking tương lai không trùng | Maintenance chặn start/booking; canceled chặn seat/edit; 2 staff pause cùng lúc; end phiên cũ sau khi phiên mới mở | 400 cho yêu cầu không hợp lệ; chỉ 1 pause; stale end không giải phóng phiên mới | browser.json / D1 assertions |
| GK-RC-01-mobile-start-and-two-context-conflict / 01 | Bàn test, CASHIER/SERVICE 375px, khách VIP | CASHIER mở bàn/chọn khách từ UI; SERVICE thử mở trùng rồi gọi món | 1 phiên ACTIVE; request thứ hai409; không mở thêm quyền customer cho SERVICE | mobile-start.png + D1 |
| GK-RC-02-mobile-order-price-snapshot-and-stock / 02 | Sản phẩm 15k, tồn 10 | UI gọi 2 món; đổi catalog thành 21k; PREPARING→SERVED; retry SERVED | Order unit_price giữ 15k; tổng món 30k; tồn 8; đúng 1 SALE | mobile-served.png + D1 |
| GK-RC-02 negative / 02 | Cùng fixture | Quantity0/-1, inactive, warehouse gọi món/service nhập kho; UI gọi11 khi tồn10; offline submit rồi online submit lặp; end khi pending; cancel SERVED | 400/403/409 theo contract; lỗi không tạo item, retry thành1 item, giữ notes; không hoàn kho SERVED | mobile-offline.png + browser.json/D1 |
| GK-RC-02-long-order-edit-cancel-no-stock-return / 02,04 | 1 món served +12 pending, sản phẩm tên/notes dài | Sửa quantity3/notes qua dialog; cuộn tới nút cuối ở5 viewport; hủy12 trước phục vụ | Sửa đúng1 item; nút cuối truy cập được, không tràn trang; tồn20 không đổi/0 SALE;12 món hủy không xuất bill | long-order-last-action.png + D1/invoice assertions |
| GK-RC-03-invoice-vietqr-controlled-ipn-report / 03 | Clock fixture D1 tạm60s×60k/h=1k rồi pause;2món×15k=30k; VIP10%=3.100;voucher2.900 | CASHIER chọn khách VIP/mở ca100k/lập bill/áp voucher, VietQR pending, IPN sai rồi2 IPN đúng đồng thời, đóng ca, MANAGER báo cáo | Bill trước voucher27.900, sau25.000;1 dòng món30k,12 món hủy không xuất bill; pending0payment/sai401;2IPN chỉ1payment25k; không tăng tiền mặt, đóng ca100k lệch0; KPI query D1 riêng | mobile-vietqr-pending/paid.png, paid-report.png, browser.json |
| R47-report-independent-fixture / 03 | 7 hóa đơn status/ngày khác nhau | UI lọc ngày Việt Nam 2026-11-01 | Chỉ 2 PAID trong kỳ, 33k; loại partial/unpaid/cancelled và ngoài kỳ | reports-independent-boundary.png |
| Browser desktop chain / 01–04 | 5 context độc lập | Kho→order→bàn→cash→ca→report→logout | Invariant D1, ca không lệch, quyền role đúng | bf-ready/browser-results.json |

## Điều không được đánh tráo

- `BIDAFLOW_GK_RC_UAT=1` cấp merchant/secret synthetic chỉ cho Worker local. Browser chặn host SePay để không gửi form với merchant synthetic. IPN test gửi vào endpoint ứng dụng thật; không mock `/api/app`, `/api/action`, checkout/status/IPN hay D1.
- PASS ở đây chứng minh tích hợp ứng dụng local và xác thực/idempotency của callback. Hosted provider/bank transfer thực là NOT_RUN. SG1B-120 cho phép phương án được duyệt và staging nếu được cung cấp, không tự thêm yêu cầu bắt buộc provider cho mọi phương án.
- UX mock bổ sung không phải real-D1 UAT; PASS kỹ thuật không phải người dùng phê duyệt UAT. File kết quả giữ riêng các AC/policy/UC/manual UAT chưa đủ bằng chứng.

## Regression phát hiện trong lượt này

IPN sai secret trả 401 khi body chưa được đọc hết, làm proxy Wrangler lỗi stream ở request kế tiếp (503). Test mới tái hiện `bodyUsed=false` trước sửa. Cả POST IPN/checkout/cancel/resolve nay drain body trong finally bằng helper streaming sẵn có; không thay validation, status code hay xử lý số tiền. Test browser giữ yêu cầu hai callback hợp lệ đều 200 và đúng một payment, không nới assertion để bỏ qua 503.

## Đối chiếu review #68 trên main đã tích hợp #67

Kết quả gốc giữ nguyên theo [báo cáo GK-RC](GK-RC-RESULTS.md). Với mỗi lượt mới, dùng SHA, target và kết quả trong acceptance.json, browser-results.json và gk-rc/browser.json của cùng thư mục run. Không lưu cookie, fixture đăng nhập hoặc SQL backup vào Git.

| AC | Expected / ca kiểm | Actual có bằng chứng và giới hạn |
| --- | --- | --- |
| SG1B-118 AC1 | R03 concurrent start/booking và GK-RC-01 two-context | Một phiên hoạt động, phía thua 409, không có phiên trùng trong bằng chứng local. |
| SG1B-118 AC2 | R03 pause/transfer/midnight fixture | Tổng local 140.000₫, kiểm đoạn pause. PARTIAL vì oracle làm tròn/chuyển bàn chờ duyệt. |
| SG1B-118 AC3 | GK-RC-01 guard và two-context reload | Local chặn maintenance, booking đã hủy, stale end; refresh phản ánh phiên mới. |
| SG1B-119 AC1 | R04 stock race và rollback, GK-RC-02 mobile | Local tồn 10→8, một SALE, retry không trừ lại, lỗi ledger/audit không ghi dở. |
| SG1B-119 AC2 | GK-RC-02 giá snapshot, order dài, khóa invoice | Local đơn giá 15.000₫ giữ nguyên, món hủy không vào bill, thao tác bị khóa sau khi lập hóa đơn. |
| SG1B-119 AC3 | GK-RC-02 negative và xử lý SERVED | Local chặn hoàn kho tự động với món đã phục vụ. PARTIAL cho chính sách hoàn kho hoặc ngoại lệ chưa duyệt. |
| SG1B-120 AC1 | GK-RC-03 và bảng test xuyên module | Local tổng 25.000₫ theo fixture độc lập, pending rồi paid, một transfer. PARTIAL cho bộ dữ liệu ứng viên đã duyệt và hosted Sandbox. |
| SG1B-120 AC2 | R04, GK-RC-02/03 và R47 báo cáo | Local khớp order, tồn, bill, retry, sổ, ca tiền mặt và báo cáo. |
| SG1B-120 AC3 | GK-RC-02 negative, desktop năm role, R47 | Local có từ chối quyền chéo và luồng được phép. Staging NOT_RUN. |
| SG1B-121 AC1 | GK-RC-04 năm vai trò × năm viewport | Local có 25 ca role/viewport và kiểm màn trọng yếu. PARTIAL cho phạm vi UAT thực. |
| SG1B-121 AC2 | GK-RC-04 focus, Escape, dialog và order dài | Local kiểm focus bằng assertion, kích thước dialog và hành vi thao tác. |
| SG1B-121 AC3 | Biên bản UAT và quyết định của owner | NOT_RUN. Thiếu SHA ứng viên, điều kiện staging và người ký. |

Giới hạn đọc bỏ body bị từ chối thuộc #69. Để đóng P2, xác nhận #69 hoặc bản hardening chung tương đương đã vào main rồi đồng bộ #68 và chạy lại. #68 giữ kiểm tra đọc hết body lỗi nhỏ để tránh hồi quy proxy. Lỗi audit tất toán đã được ghi nhận riêng cho luồng IPN từ #67.
