# Kết quả GK-RC — 13/12/2026

## Kết luận nghiệm thu

**Chưa đủ căn cứ đánh dấu 4 task DONE toàn bộ.** Đã áp dụng [prompt triển khai](GK-RC-IMPLEMENTATION-PROMPT.md), dùng [prompt chất lượng](GK-RC-QUALITY-PROMPT.md) để kiểm chứng, sửa lỗi thực tế IPN và chạy UI/API/D1 local sau tích hợp. **Đã đọc đủ [Jira SG1B-118..121](GK-RC-JIRA-REQUIREMENTS.md)** ngày13/12/2026, assignee Phạm Ngọc Gia Khang, In Progress. Không còn blocker thiếu mô tả. Jira yêu cầu phân biệt local PASS với UAT và owner phê duyệt quy tắc nghiệp vụ.

| Task | Kết quả thực thi | Trạng thái toàn task / điều kiện còn lại |
| --- | --- | --- |
| GK-RC-01 / SG1B-118 | Regression D1 start/booking race, pause/resume/transfer, tiền qua ranh giới ngày140k; hai browser409/refresh; bổ sung maintenance/cancelled/stale end/concurrent pause | PARTIAL: owner chưa duyệt oracle pause/làm tròn/chuyển bàn và giá qua khung giờ; SG1B-105/110, VK-RC-02 |
| GK-RC-02 / SG1B-119 | UI375 gọi2 món, snapshot15k sau catalog21k, PREPARING→SERVED; retry tồn10→8 và1 SALE; rollback/race; bổ sung notes, shortage/inactive/quantity/role/offline/submit trùng, order dài và invoice lock | PARTIAL: cần review ma trận trạng thái/negative cases và phối hợp BK-RC-04; hiện cấm thay món SERVED, không tự triển khai hoàn kho chưa duyệt |
| GK-RC-03 / SG1B-120 | Bill25k gồm tiền bàn1k, món30k, VIP3.100 và voucher2.900; VietQR pending→controlled IPN→PAID;2 IPN đúng chỉ1 payment; cash không đổi, đóng ca lệch0, report khớp D1. Cash/manual ở acceptance và desktop chain | PARTIAL: GK-RC-02, BK-RC-02/03, SG1B-109/PR#67; cần candidate/policy chốt và UAT; staging nếu được cung cấp |
| GK-RC-04 / SG1B-121 | Mở rộng 5role×320/375/768/1024/1440, keyboard/dialog, order dài, booking dày, empty/offline/error; testcase và hướng dẫn vận hành | PARTIAL: manual UAT và ánh xạ UC chính thức NOT_RUN; matrix board/kho/profile không tự thay thế mọi màn hình/nghiệp vụ. Dependency GK-RC-01..03, VK-RC-04, SG1B-110 |

## Phiên bản và môi trường

- Folder: `4.12.26/se358-bida-flow`; branch `feat/table-order-vietqr-uat`.
- Baseline main `bf00e5d`, tích hợp PR#67 tại `fe2db1a` qua `a43750c`. Không sửa nhánh đồng đội hoặc merge production.
- Lượt E2E cuối chạy trên `e5a32e27fcbe61ae6aa385927d0c02b0287fbe0b`, working tree sạch. CI đúng SHA này [SUCCESS](https://github.com/vietkhang06/se358-bida-flow/actions/runs/49115221887). Bộ full local gate trước đó chạy trên `d22e71e`; thay đổi sau đó chỉ ở script điều hướng browser và đã chạy lại E2E trên HEAD.
- Windows, Node24.20.0, pnpm11.25.0, Wrangler4.92.0, Playwright Chromium1.65.2. Worker build + D1 tạm ở port8790; đủ migration0000–0005.
- Provider: merchant/secret synthetic chỉ trong harness. Browser chặn hosted SePay; callback gửi có kiểm soát vào endpoint ứng dụng thật. Không mock API/D1; không có giao dịch ngân hàng hay hosted sandbox thực được thực hiện.

## Thay đổi và red/green

Lượt đầu thực thi FE: mobile/stock PASS nhưng chuỗi IPN sai secret401→callback hợp lệ có503 từ proxy. Regression mới chứng minh body request bị từ chối chưa được drain. Dùng helper streaming `discardRequestBody` trong finally của POST IPN/checkout/cancel/resolve. Không thay status code/validation/số tiền, không nới assertion.

- Trước sửa: regression drain FAIL (`false !== true`), browserGK-RC-03 FAIL.
- Sau sửa: tests SePay13/13 PASS; browserGK-RC-03 PASS trên Worker/D1 thật, cả2 callback hợp lệ200 và chỉ1 payment.

Lượt mở rộng theo Jira phát hiện **GK-002 / P2**: Escape đóng shared form nhưng không trả focus về nút mở; browser real-D1 FAIL `toBeFocused`. Sửa bằng cách ghi nhớ phần tử mở form và `onCloseAutoFocus`, fallback main nếu nút đã bị gỡ; Việt hóa nút đóng dialog. Test lại Tab/Shift+Tab/Escape trên5role×5viewport, PASS trên lượt E2E e5a32e2.

**GK-003 / P2:** ở768px, sidebar desktop và các bộ lọc ép vùng tiêu đề về gần0px, chữ xuống từng ký tự; browser không tìm được heading visible. SectionHeader nay wrap theo bề rộng khả dụng, dành flex basis cho tiêu đề; không dùng overflow hidden để che lỗi. Regression đo heading và document trên5viewport.

Chuỗi GK-RC-03 dùng fixture clock trên **D1 tạm riêng**:60giây×60k/h=1k, sau đó pause;2món×15k=30k; VIP10%=3.100; voucher2.900; **expected phải trả25.000**. UI CASHIER chọn khách VIP, lập bill, điều chỉnh voucher, thanh toán, đóng ca100k không lệch; SERVICE gọi/phục vụ, WAREHOUSE nhập hàng. Fixture chỉ sửa timestamps của phiên test, không ghi giả invoice/payment/stock hoặc dùng output ứng dụng làm expected. Case này PASS trên SHA e5a32e2.

E2E HEAD e5a32e2: `node scripts/with-local-wrangler.mjs scripts/ready-acceptance.mjs` exit0, acceptance10/10, browser desktop10/10, GK browser30/30, page errors0, restore37bảng/0FKerror. Full local gate trên d22e71e exit0: unit238/238, lint/tsc/build/platform strict, API E2E8/8 và UX mock13/13. CI đúng HEAD e5a32e2 SUCCESS.

## Bằng chứng hành vi và oracle

1. Cả ADMIN/MANAGER/CASHIER/SERVICE/WAREHOUSE đăng nhập qua UI và vào màn nghiệp vụ ở320/375/768/1024/1440. 25 case kiểm overflow, focus/Tab/Escape và có ảnh private.
2. CASHIER mobile375 mở bàn cho khách VIP qua dialog; SERVICE context khác thử start nhận409. Query D1 có đúng1 ACTIVE/PAUSED.
3. SERVICE order2 sản phẩm15.000; sau sửa catalog21.000, unit_price cũ vẫn15.000. UI chuyển chuẩn bị/phục vụ và retry: kho10→8, chỉ1 SALE.
4. UI kết thúc bàn, CASHIER lập bill: bàn1.000 + dịch vụ30.000 − VIP3.100 − voucher2.900 =25.000. Chọn VietQR, API trả pending25.000; D1 chưa có payment. Tiền bàn dựa trên clock fixture 60 giây tại60k/h, sau đó pause.
5. IPN sai secret401 không ghi dữ liệu. Hai callback đúng đồng thời đều200, D1 có1 payment25.000, invoicePAID; tiền mặt ca không thay đổi, đóng ca lệch0. UI polling xác nhận thành công.
6. MANAGER bấm Hôm nay, UI tổng457.000 khớp query D1 độc lập (432.000 từ fixture trước +25.000 của chuỗi mobile). Fixture timezone riêng kiểm tra2 PAID/33.000, loại partial/unpaid/cancelled và ngoài kỳ.

[JSON GK-RC](evidence/GK-RC/browser.json) · [Order mobile](evidence/GK-RC/mobile-served.png) · [VietQR pending](evidence/GK-RC/mobile-vietqr-pending.png) · [VietQR PAID](evidence/GK-RC/mobile-vietqr-paid.png) · [Báo cáo](evidence/GK-RC/paid-report.png).

Không upload fixture tài khoản, trace cookie hay SQL backup. Các ảnh25 role/viewport và report chi tiết vẫn nằm ở `outputs/gk-rc` và `outputs/bf-ready` trên máy.

## Chạy lại

```powershell
.\scripts\test-gk-rc-local.cmd
```

[Testcase từng bước và expected](GK-RC-TESTCASES.md). Evidence công khai từ lượt e5a32e2, `dirty=false`; backup/restore đối chiếu37 bảng,0 lỗi FK. Gate local và CI được cập nhật trong PR#68.

## Để gỡ phần chưa DONE

- Đã có đủ nội dung Jira. Đối chiếu [AC gốc](GK-RC-JIRA-REQUIREMENTS.md), [testcase](GK-RC-TESTCASES.md), bổ sung evidence trên candidate thống nhất; owner duyệt oracle/policy còn chờ.
- Review dependency PR#67/BK-RC-02/03 và thứ tự merge theo nhóm. SG1B-120 nói không ép provider khi chưa duyệt, staging nếu được cung cấp: hosted SePay/bank transaction **NOT_RUN**, không tự thêm nó làm điều kiện bắt buộc của mọi phương án local.
- UAT thực/chữ ký và ánh xạ UC chính thức NOT_RUN. [Hướng dẫn SERVICE/CASHIER](GK-RC-OPERATIONS-GUIDE.md) đã bàn giao; kỹ sư không ký thay người dùng. PR chỉ chuyển sang ready để review code; chưa merge hoặc đóng Jira.
