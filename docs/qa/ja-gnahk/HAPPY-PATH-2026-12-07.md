# Happy path trên ứng dụng thật — 07/12/2026

Checkout: `4.12.26/se358-bida-flow`, branch `feat/bf-ready-03-04-08`, source HEAD `0c17e6586daf3edc767a539cf4e9c750a7858442`. Working tree có bổ sung test báo cáo và chế độ Chrome có cửa sổ trong `scripts/ready-browser.mjs`; không thay đổi code ứng dụng. Worker build + D1 local cô lập trên cổng 8790, Chrome thật có cửa sổ, 5 context đăng nhập độc lập. Không mock API/DB trong các ca nghiệp vụ. Tài khoản/dữ liệu của người dùng trên cổng 5174 không được dùng cho test này.

GitHub: cả 5 issue vẫn được giao cho `ja-gnahk`, body rỗng tại thời điểm kiểm tra. Không thể coi các ca dưới đây là toàn bộ AC chính thức.

## Kết quả theo task

| Task | Thao tác và oracle | Kết quả thực tế | Kết luận |
| --- | --- | --- | --- |
| #41 đối chiếu chức năng | Đăng nhập 5 vai trò, đi qua bàn/order/kho/ca/hóa đơn/báo cáo/logout, kiểm tra UI và D1 | 9/9 browser cases, 0 page error; 8/8 nghiệm thu D1 gồm backup/restore 36 bảng, 0 lỗi FK | Các luồng đã chạy PASS; chưa kết luận đủ 47 UC/AC |
| #44 E2E D1 | Request qua Worker build tới D1 local, auth/RBAC/danh mục/đặt bàn/phiên/order/thanh toán/cleanup/logout | Lượt `QA-E2E-MXDADEF5`: 8/8 PASS | Local PASS; remote staging chưa chạy |
| #47 báo cáo | Quản lý mở Báo cáo, bấm Hôm nay, kiểm tra request và hai input ngày, cộng độc lập hóa đơn PAID theo ngày Việt Nam | 2026-12-07, 3 hóa đơn PAID, 432.000 VND trên UI và API; bảng tiền bàn 142.000 + dịch vụ 290.000 = 432.000 | Happy path PASS; công thức nghiệp vụ vẫn chờ duyệt |
| #50 live dashboard | Hai context mở cùng bàn; phục vụ mở thành công, thu ngân nhận 409 khi thử mở trùng; sau kết thúc bàn quan sát thu ngân tự thấy trạng thái mới | Refresh khi conflict trong giới hạn 5s; đồng bộ thụ động sau kết thúc 9.157ms; không tạo phiên trùng | Happy path PASS, thời gian đo local chưa phải SLA |
| #54 đồng thời | Burst mở bàn/đặt bàn, kho, lập hóa đơn và thanh toán; kiểm tra invariant dữ liệu | Mở bàn 4 request: 1x200 + 3x409; đặt bàn 3 request: 1x200 + 2x409; benchmark riêng kiểm tra 1 invoice và 1 payment, stock cuối 18 | Tính đúng đồng thời PASS; chưa chốt ngưỡng hiệu năng |

## Chuỗi UI đã thực thi

1. ADMIN, MANAGER, CASHIER, SERVICE, WAREHOUSE đăng nhập từ trang web. ADMIN/MANAGER có Báo cáo; ba vai trò còn lại không có. WAREHOUSE không có Sơ đồ bàn.
2. SERVICE và CASHIER mở dialog cùng bàn; SERVICE bắt đầu phiên. CASHIER nhận 409 và thấy bàn chuyển trạng thái sau refresh.
3. WAREHOUSE nhập 2 sản phẩm; SERVICE thêm 2 món, đổi PREPARING rồi SERVED. Kho cuối còn 1, sổ kho khớp.
4. CASHIER tạm dừng/tiếp tục; SERVICE kết thúc bàn. CASHIER tự thấy bàn trở lại có thể mở, không reload.
5. CASHIER mở ca với 100.000, tạo hóa đơn 31.000 và thanh toán tiền mặt. Hóa đơn PAID; chốt ca 131.000, lệch 0.
6. MANAGER mở báo cáo và áp dụng Hôm nay: tổng thực thu 432.000 từ 3 hóa đơn PAID. Screenshot có thời gian lọc, timezone và bảng dữ liệu.
7. Cả 5 vai trò logout; API tiếp theo 401 và UI quay về đăng nhập.

Fixture API còn kiểm tra tiền bàn có oracle cố định: 20 phút × 60.000/giờ = 20.000; 60 phút × 120.000/giờ = 120.000; tổng 140.000 sau loại thời gian tạm dừng. Chuỗi UI dùng đồng hồ thật nên tiền bàn được đối chiếu với hóa đơn/D1, không ép timestamp để làm UI PASS.

## Chạy lại và bằng chứng

```powershell
$env:BIDAFLOW_LOCAL_PORT='8790'
$env:BIDAFLOW_BROWSER_HEADED='1'
node scripts/with-local-wrangler.mjs scripts/ready-acceptance.mjs
```

Lượt nghiệm thu `READY-MXDAAIJY`. [Browser JSON](../evidence/ja-gnahk-happy-path/browser.json), [nghiệm thu D1](../evidence/ja-gnahk-happy-path/acceptance.json), [báo cáo Hôm nay](../evidence/ja-gnahk-happy-path/reports-today.png), [bàn cập nhật](../evidence/ja-gnahk-happy-path/live-table.png), [sổ kho](../evidence/ja-gnahk-happy-path/warehouse.png). Không publish fixture tài khoản, trace cookie hoặc SQL backup dữ liệu xác thực.

Baseline riêng, chạy sau E2E, fixture 12 bàn/4 phiên/6 hóa đơn PAID, Node 24.20.0 và Wrangler local D1: [JSON](../evidence/ja-gnahk-happy-path/perf.json).

| Concurrency | Requests | p95 ms | Throughput req/s | Lỗi |
| --- | --- | --- | --- | --- |
| 1 | 20 | 257,49 | 4,42 | 0% |
| 5 | 40 | 1.512,15 | 4,08 | 0% |
| 15 | 60 | 7.479,98 | 3,69 | 0% |

Các invariant đều PASS: mở phiên 8 lần chỉ 1 thành công; nhập kho 8 lần ra đúng tồn 140; xuất kho 5 lần có đúng 3 thành công, tồn 18; tạo hóa đơn 6 lần chỉ 1 hóa đơn; thanh toán 6 lần chỉ 1 thu 41.000. Độ trễ c15 cao; chưa thể kết luận đạt hiệu năng chỉ từ việc không có lỗi HTTP. Không so trực tiếp baseline này với lần trước để tuyên bố regression hoặc cải thiện vì điều kiện máy/dataset/source khác nhau.

Đây là kết quả local. Không tuyên bố remote D1 PASS, đủ 47 use case, SLA được duyệt hay CI trên commit sau báo cáo đã PASS. ESLint cho script browser đã PASS, git diff --check PASS; không sửa runtime ứng dụng trong lượt này.
