# Thao tác nhanh SERVICE / CASHIER — chuẩn bị UAT

Đối chiếu [SG1B-121](https://doanvietkhang06.atlassian.net/jira/browse/SG1B-121). Tài liệu đào tạo/thực hành, không phải biên bản người dùng đã ký UAT. Chỉ thao tác bằng tài khoản và dữ liệu test trong môi trường được phép.

## SERVICE

1. Đăng nhập, chọn **Sơ đồ bàn**. Mobile dùng nút mở thanh điều hướng. Tìm bàn test ở trạng thái sẵn sàng.
2. **Mở bàn → Bắt đầu tính giờ**. Kiểm tra tên bàn/khách và trạng thái đang chơi. Nếu báo xung đột, đóng dialog và xem trạng thái được tải lại; không tạo lại phiên ở bàn khác để né lỗi.
3. **Thêm món**: chọn hàng, nhập số lượng, ghi chú (ví dụ ít đá). Nếu thiếu tồn, giữ nguyên dữ liệu, chờ WAREHOUSE nhập hàng hoặc sửa số lượng phù hợp.
4. **Order & phục vụ**: kiểm tra món/số lượng/ghi chú/giá; sửa hoặc hủy khi còn Mới gọi/Đang làm. Chuyển **Đang làm → Đã phục vụ** khi thực tế giao món. Kho chỉ giảm khi phục vụ.
5. Món đã phục vụ không tự hủy để hoàn kho. Báo quản lý nếu cần xử lý trả hàng; không tạo bút toán nhập kho giả để sửa số liệu.
6. Nếu mất mạng, xem thông báo và dữ liệu gần nhất. Kết nối lại, kiểm tra trạng thái trước retry. Nếu request có thể đã ghi nhận, tải lại và đối chiếu item để tránh thêm order lần hai.
7. **Kết thúc** bàn. Nếu còn món pending, dialog yêu cầu xác nhận; phải phục vụ/hủy các món còn lại trước khi CASHIER lập hóa đơn.

SERVICE không được nhập kho, tự thanh toán, chốt ca hoặc xem báo cáo ngoài quyền. Tạm dừng/tiếp tục/chuyển bàn do CASHIER hoặc quản lý thực hiện.

## CASHIER

1. **Ca làm việc → Mở ca**; nhập tiền mặt đầu ca thực tế.
2. Kiểm tra bàn, phiên, món. Với **Tạm dừng/Tiếp tục/Chuyển bàn**, xác nhận lý do và bàn đích; kiểm tra hai màn hình sau thao tác. Không lấy tiền live trên dashboard làm số tiền bill cuối khi chưa kết thúc phiên.
3. **Hóa đơn → Tạo hóa đơn**, chọn phiên đã kết thúc. Nếu còn món chưa xử lý, quay lại phối hợp SERVICE.
4. Đối chiếu tiền bàn + món, thông tin snapshot, quyền lợi hội viên/voucher/phụ thu theo chính sách được duyệt. Món hủy không vào bill. Khi hóa đơn đã khóa, không sửa order để thay số tiền bill.
5. **Thanh toán** theo phương án nhóm đã duyệt:
   - CASH: nhập số tiền nhận; kiểm tra số dư và bút toán tiền mặt ca. Thanh toán từng phần vẫn chưa phải PAID.
   - MANUAL_EXTERNAL: đối chiếu giao dịch bên ngoài, nhập mã tham chiếu và xác nhận theo quyền; khoản này không làm tăng tiền mặt két.
   - SePay VietQR nếu được cấu hình/duyệt: tạo yêu cầu, vẫn PENDING trước khi IPN xác thực. Chỉ coi hoàn tất khi app hiển thị đã xác nhận, hóa đơn PAID và số dư0. Redirect thành công một mình không chứng minh đã thu tiền.
6. Khi mạng lỗi lúc thu tiền, kiểm tra lịch sử thanh toán/trạng thái trước thao tác tiếp; không đổi idempotency key để cố thu lại giao dịch đang chưa rõ kết quả.
7. **Ca làm việc → Chốt ca**, nhập tiền mặt thực đếm, đối chiếu kỳ vọng và giải trình chênh lệch; không cộng chuyển khoản vào tiền mặt.
8. MANAGER đối chiếu **Báo cáo** đúng kỳ và timezone nghiệp vụ. PAID revenue hiện dựa trên hóa đơn PAID trong kỳ paid_at; chưa thanh toán/partial/cancelled không được tính như PAID.

## Ghi nhận UAT

Với mỗi bước ghi mã UC chính thức khi có, tài khoản role, viewport, input, expected tính trước, actual, giờ, SHA và ảnh. Giữ FAIL/BLOCKED/NOT_RUN đúng thực tế. Ghi người thực hiện/người duyệt; kỹ sư không tự ký thay owner.

Chạy bộ kiểm thử kỹ thuật local: `.\scripts\test-gk-rc-local.cmd`. Script tự tạo Worker/D1 tạm, test rồi dừng server; nó không mở một server thường trực để đăng nhập sau khi kết thúc. Xem [testcase](GK-RC-TESTCASES.md) và [kết quả](GK-RC-RESULTS.md).
