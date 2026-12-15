# Yêu cầu GK-RC từ Jira — đọc ngày 13/12/2026

Nguồn: board SG1B/34 người dùng cung cấp, đọc trực tiếp trên Chrome đã đăng nhập. Cả bốn issue `In Progress`, assignee **Phạm Ngọc Gia Khang**, epic **SG1B-112**. Đây là bản ghi nội dung mô tả/AC để đối chiếu; Jira là nguồn gốc. Không sửa trạng thái, tick checklist hoặc ký UAT trên Jira.

## [SG1B-118 / GK-RC-01](https://doanvietkhang06.atlassian.net/jira/browse/SG1B-118)

**Regression bàn, đặt chỗ, phiên chơi và tính giờ sau tích hợp**. Priority release P0; hạn 12/12/2026 GMT+7.

Mục tiêu / Nội dung thực hiện:

1. Rà 1 phiên ACTIVE/PAUSED mỗi bàn, hai trình duyệt cùng start hoặc cùng sửa, đặt chỗ trùng thời gian và trạng thái bảo trì/đã hủy.
2. Chạy start, pause, resume, transfer, end; kiểm tra segment đóng/mở, đổi bảng giá khi qua khung giờ/qua ngày và tổng tiền tính theo từng segment.
3. Kiểm tra sync dashboard sau 409 Conflict, stale client, refresh; không giải phóng bàn nếu phiên mới đang chạy.
4. Rà expected amount độc lập với output ứng dụng, xác nhận quy tắc pause, làm tròn, chuyển bàn cùng PM/owner trước khóa UAT.

Đầu ra:

- Bảng testcase bàn/phiên/đặt chỗ: happy, negative, concurrency; input, expected, actual.
- Log D1 local và browser, ảnh ít nhất 2 client, phép tính hóa đơn/segments, danh sách defect.
- PR sửa regression operations nếu có; evidence gắn tested SHA.

Acceptance Criteria:

1. Một bàn không có hai phiên hoạt động; thao tác đồng thời một thành công, bên còn lại nhận conflict rõ ràng.
2. Pause không tính tiền; tiền giờ, segments và tổng hóa đơn khớp oracle **được duyệt**.
3. Reload sau 409 ra đúng trạng thái; booking trùng/bảo trì/phiên đã đóng bị chặn đúng contract; test bằng D1 thật.

Kiểm thử: E2E session/reservation D1, Playwright nhiều context, time boundary/timezone. Phân biệt UNIT/MOCK, D1 LOCAL, REMOTE STAGING, UAT; ghi SHA/môi trường/lệnh/số case/log. Giữ nguyên FAIL/BLOCKED/NOT_RUN, không coi local PASS là đã nghiệm thu.

Phụ thuộc: **SG1B-105, SG1B-110, PR #65, VK-RC-02**.

## [SG1B-119 / GK-RC-02](https://doanvietkhang06.atlassian.net/jira/browse/SG1B-119)

**Hoàn thiện order đồ ăn, thức uống và nhất quán tồn kho**. Priority release P0; hạn 14/12/2026 GMT+7.

Mục tiêu / Nội dung thực hiện:

1. Rà category/product, trạng thái active, tồn kho, đơn giá snapshot, số lượng hợp lệ và ghi chú món cho SERVICE/CASHIER.
2. PENDING → PREPARING → SERVED hoặc CANCELLED; sửa số lượng/hủy trước phục vụ; hoàn kho vật lý sau SERVED chỉ khi có chính sách được duyệt.
3. Hai nhân viên cùng serve không trừ hai lần; lỗi audit/ledger phải rollback toàn bộ; kiểm tra tồn trước/sau, không âm.
4. UI order dài/nhiều món, thiếu hàng, retry khi lỗi mạng, kết thúc phiên còn món pending, order bị khóa theo hóa đơn và quyền thao tác.

Đầu ra:

- Ma trận trạng thái order và trừ/hoàn kho, kèm nguồn hoặc owner phê duyệt.
- E2E SERVICE → WAREHOUSE → CASHIER; assertion ledger/order_items/invoice_items.
- PR bugfix, ảnh lỗi, log và snapshot D1 mẫu.

Acceptance Criteria:

1. Món SERVED trừ tồn đúng một lần, có ledger/audit; concurrent/retry không trừ trùng hoặc âm.
2. Món CANCELLED không tính bill; giá/số lượng snapshot của món đã phục vụ đúng; order bất biến khi đã khóa hóa đơn.
3. Không hoàn kho sau SERVED khi chưa có chính sách được duyệt; mọi negative case có test/evidence.

Kiểm thử: transaction/rollback/concurrency D1 local, browser ít nhất hai role, thiếu hàng/submit trùng, đối soát hóa đơn. Báo nguồn, môi trường, SHA, số case và giữ nguyên lỗi/phần chưa chạy.

Phụ thuộc: **SG1B-106, SG1B-105, BK-RC-04**. Issue này **blocks SG1B-120**.

## [SG1B-120 / GK-RC-03](https://doanvietkhang06.atlassian.net/jira/browse/SG1B-120)

**Tích hợp luồng order → hóa đơn → VietQR/thu ngân → báo cáo**. Priority release P0; hạn 15/12/2026 GMT+7.

Mục tiêu / Nội dung thực hiện:

1. Một bộ dữ liệu mẫu chốt trước: mở bàn/đặt chỗ → gọi món → prepare/serve → tồn kho → kết thúc → hóa đơn → thanh toán → đóng ca → báo cáo.
2. Giá/giờ, voucher/quyền lợi, tổng tiền; CASH/MANUAL_EXTERNAL/AUTO_VERIFIED theo phương án nghiệp vụ. **Không ép provider nếu chưa được duyệt.**
3. Guard món pending/preparing; đồng bộ hai trình duyệt; 409/retry lỗi mạng an toàn.
4. Phối hợp Khải về payment/ledger, Gia Khang về order/operations, Khang về API/RBAC/UX.

Đầu ra:

- Script/fixture E2E xuyên module, expected tiền/tồn/ca độc lập và một log xuyên suốt.
- Ảnh/screencast luồng, kết quả D1 local/staging, bug xuyên module có owner.
- Bảng đối soát order/item → invoice_lines → payment → shift/report.

Acceptance Criteria:

1. 100% bước chính và negative case quan trọng có expected/actual/evidence trên SHA ứng viên merge.
2. Tồn kho/tiền nhất quán sau retry, lỗi, kết thúc phiên; không mất thông tin sản phẩm khi tạo hóa đơn.
3. SERVICE/WAREHOUSE/CASHIER không đọc/ghi ngoài quyền; staging **nếu được cung cấp**.

Kiểm thử: browser E2E Worker/D1, fixture deterministic, expected so actual, đối soát, chuẩn bị UAT; báo SHA/môi trường/số case và trạng thái trung thực.

Phụ thuộc mô tả: **GK-RC-02, BK-RC-02, BK-RC-03, SG1B-109**. Linked work khi đọc: blocked by **SG1B-119**, **SG1B-123 / BK-RC-02** (To Do, Zikenic); blocks **SG1B-116 / VK-RC-04** (To Do, Khang Đoàn).

Không mặc định giao dịch ngân hàng thật là điều kiện của mọi phương án local. Controlled IPN chứng minh tích hợp ứng dụng; không chứng minh giao dịch ngân hàng/hosted sandbox thực.

## [SG1B-121 / GK-RC-04](https://doanvietkhang06.atlassian.net/jira/browse/SG1B-121)

**Playwright UAT operations, mobile/responsive và bàn giao testcase**. Priority release P1; hạn 17/12/2026 GMT+7.

Mục tiêu / Nội dung thực hiện:

1. Chạy UX/functional browser với 5 role theo tập đường đi trọng yếu và viewport **320, 375, 768, 1024, 1440**.
2. Rà order nhiều món, lịch đặt dày, loading/error/empty/no-permission, bàn phím focus dialog, Escape, form submit lặp.
3. Tham gia UAT thực với test data sạch; ghi screenshot/trace, mã UC, expected/actual và phân loại bug.
4. Re-test bug operations sau merge, đánh dấu phần chưa chạy do staging/SRS.

Đầu ra:

- Ma trận role × viewport × scenario; script/evidence Playwright, QA report gắn SHA.
- Ảnh/trace, bug có bước tái hiện, owner và severity.
- Hướng dẫn vận hành/đào tạo nhanh SERVICE/CASHIER.

Acceptance Criteria:

1. Không còn Blocker/Critical trên operations; các màn hình trọng yếu không mất thao tác ở cả 5 viewport trên.
2. Tab/focus/overlay/dialog và thông báo Việt hóa kiểm chứng được; test không chỉ là screenshot.
3. Evidence UAT ghi thực tế, không tự ký/đánh dấu PASS khi chưa chạy.

Kiểm thử: `pnpm test:ux`, browser E2E local/staging và manual UAT theo checklist. Báo tested SHA, UNIT/MOCK, D1 LOCAL, REMOTE STAGING, UAT, lệnh/pass/fail/skip/log/ảnh. Giữ nguyên FAIL/BLOCKED/NOT_RUN; không tự tuyên bố nghiệm thu chỉ vì local PASS.

Phụ thuộc: **GK-RC-01..03, VK-RC-04, SG1B-110**.

## Quy tắc chung trong Jira

Các task thuộc epic SG1B-112, không trùng ticket BF-READY đã Done. PR tách theo module; review độc lập; không tự merge và không tự ký UAT. PR #68 hiện tích hợp dependency PR #67 để kiểm thử local; cần phối hợp thứ tự merge và tách phần sửa provider khi nhóm yêu cầu, tránh nhận công của dependency thành phần triển khai của GK.
