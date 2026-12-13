# Bàn giao testcase GK-RC

## Nguồn và dependency

Nguồn: ảnh 4 task do người dùng gửi ngày 13/12/2026. Phần nội dung chi tiết/AC bị cắt, đã yêu cầu bổ sung; các bước dưới đây là phạm vi kỹ thuật có thể xác minh, chưa phải AC được duyệt. Main baseline `bf00e5d`; tích hợp cục bộ PR #67 tại `fe2db1a` để có VietQR (PR này còn mở lúc bắt đầu). Không tự merge PR #67 vào main/production.

## Ma trận khảo sát trước kết luận

| Task | Hiện trạng khi bắt đầu | Việc thực hiện | Dependency để DONE |
| --- | --- | --- | --- |
| GK-RC-01 | Có regression bàn/đặt chỗ/timing từ các PR trước, chưa xác minh sau tích hợp mới | Chạy lại invariant D1 và hai context; thao tác mở/kết thúc bàn trên mobile | Mô tả task/AC đầy đủ và xác nhận nghiệp vụ timing |
| GK-RC-02 | Có order/stock atomic, giá snapshot và test rollback | Regression D1 và mobile add/prepare/serve, đổi giá catalog, retry không trừ kho trùng | Mô tả task/AC đầy đủ; chính sách trả hàng nếu có |
| GK-RC-03 | Main chưa có VietQR, provider nằm trong PR #67 | Tích hợp PR #67 cục bộ, test checkout UI + IPN có kiểm soát + report; sửa lỗi unread body làm proxy 503 | Merge/review provider; sandbox credential và URL được phép; AC đầy đủ |
| GK-RC-04 | UX mock và browser nghiệp vụ desktop có sẵn | Thêm 5 vai trò × 320/375/1440 qua app API/D1 thật; chuỗi operations mobile và ảnh | AC đầy đủ; người dùng ký nghiệm thu UAT |

## Lệnh chạy

```powershell
cd 'D:\UIT-2026_2027_HK1\QLDA_PM\DoAnCuoiKy\4.12.26\se358-bida-flow'
.\scripts\test-gk-rc-local.cmd
```

Cần Node/pnpm theo package.json. Dừng server đang giữ `dist` trước build. Script cài dependency theo lockfile, chạy CI gates, cài Chromium, E2E D1, nghiệm thu D1/browser và UX. Nghiệp vụ dùng D1 mới trong thư mục tạm, local port 8790, đủ migration 0000–0005; không dùng D1 thường trực của người dùng. Kết quả private ở `outputs/gk-rc`, `outputs/bf-ready` và stdout; giữ fixture tài khoản, cookie traces và backup SQL local.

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
| GK-RC-04-{role}-{width} / 04 | 5 tài khoản role, Chromium thật | Login và vào board/kho ở 320,375,1440 | Trang nghiệp vụ đúng role, document không tràn ngang, không page error | 15 ảnh role-width + browser.json |
| GK-RC-01-mobile-start-and-two-context-conflict / 01 | Bàn test, SERVICE 375px | Mở bàn từ UI; CASHIER API thử mở trùng | 1 phiên ACTIVE; request thứ hai 409 | mobile-start.png + D1 |
| GK-RC-02-mobile-order-price-snapshot-and-stock / 02 | Sản phẩm 15k, tồn 10 | UI gọi 2 món; đổi catalog thành 21k; PREPARING→SERVED; retry SERVED | Order unit_price giữ 15k; tổng món 30k; tồn 8; đúng 1 SALE | mobile-served.png + D1 |
| GK-RC-03-invoice-vietqr-controlled-ipn-report / 03 | Session kết thúc; tiền bàn đọc từ đoạn đã chốt, 30k dịch vụ | UI lập bill, chọn VietQR và tạo request, IPN sai secret rồi 2 IPN đúng đồng thời | Pending không có payment; sai secret401 không ghi; IPN đúng chỉ1 payment, invoice PAID; tiền mặt ca không đổi; UI poll thành công, KPI khớp query D1 độc lập | mobile-vietqr-pending/paid.png, paid-report.png, browser.json |
| R47-report-independent-fixture / 03 | 7 hóa đơn status/ngày khác nhau | UI lọc ngày Việt Nam 2026-11-01 | Chỉ 2 PAID trong kỳ, 33k; loại partial/unpaid/cancelled và ngoài kỳ | reports-independent-boundary.png |
| Browser desktop chain / 01–04 | 5 context độc lập | Kho→order→bàn→cash→ca→report→logout | Invariant D1, ca không lệch, quyền role đúng | bf-ready/browser-results.json |

## Điều không được đánh tráo

- `BIDAFLOW_GK_RC_UAT=1` cấp merchant/secret synthetic chỉ cho Worker local. Browser chặn host SePay để không gửi form với merchant synthetic. IPN test gửi vào endpoint ứng dụng thật; không mock `/api/app`, `/api/action`, checkout/status/IPN hay D1.
- PASS ở đây chứng minh tích hợp ứng dụng local và xác thực/idempotency của callback. Chưa chứng minh ngân hàng/SePay hosted sandbox đã thực hiện giao dịch; ghi BLOCKED phần provider thực nếu chưa có môi trường.
- UX mock bổ sung không phải real-D1 UAT; PASS kỹ thuật không phải người dùng phê duyệt UAT hoặc đủ toàn bộ AC chưa nhận được.

## Regression phát hiện trong lượt này

IPN sai secret trả 401 khi body chưa được đọc hết, làm proxy Wrangler lỗi stream ở request kế tiếp (503). Test mới tái hiện `bodyUsed=false` trước sửa. Cả POST IPN/checkout/cancel/resolve nay drain body trong finally bằng helper streaming sẵn có; không thay validation, status code hay xử lý số tiền. Test browser giữ yêu cầu hai callback hợp lệ đều 200 và đúng một payment, không nới assertion để bỏ qua 503.
