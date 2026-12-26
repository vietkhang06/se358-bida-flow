# Việc cần xử lý

## Sự cố cần ưu tiên

Bản lưu API Sandbox ghi nhận hai mã đơn khác nhau, mỗi đơn CAPTURED với một PAYMENT APPROVED 923.486 VND. Tổng 1.846.972 VND cho một hóa đơn 923.486 VND. D1 v4 lúc 09:58 ngày 25/12/2026 (UTC+7) vẫn ISSUED, 0 khoản thu, 2 PENDING và 2 EXPIRED cũ. Yêu cầu chủ dự án chuyển riêng incident-private.vi.md. Không đưa định danh vào issue công khai.

Thứ tự đề nghị 01 và 06 → 02 → 04, 03 và 07 → 05, 08 → 09. [Bản đồ](03-IMPLEMENTATION-MAP.md) chỉ rõ tệp theo nhóm. [Báo cáo](07-VERIFICATION-REPORT.md) phân biệt bản ghi cũ và phép đo mới.

|Mã, mức, trạng thái|Triệu chứng và bằng chứng|Nguyên nhân và phần đã có|Phụ thuộc, việc tiếp theo và điều kiện đóng|
|---|---|---|---|
|SEPAY-HO-01 P0 MỞ|Hai capture nhưng hóa đơn chưa thu theo D1|Chưa rõ vì sao chưa ghi sổ. Nhóm D đã có POST reconcile|Cần D1 gốc, Merchant, quyền PAYMENTS_MANAGE. Đọc lại hai đơn trước GET status. Đối soát có xác thực theo ID nội bộ. Đạt khi ISSUED thành PAID, một payments đúng 923.486, còn 0 và có audit|
|SEPAY-HO-02 P0 MỞ|Khoản thứ hai chưa REVIEW|Hai mã khác nhau vượt phạm vi chống lặp theo khóa. Nhóm B/E đã tái dùng đơn và kiểm tra dư nợ. Chưa rõ vì sao tạo hai mã|Cùng 01, kiểm cả hai tham chiếu và thử đồng thời trên dữ liệu tách biệt. Đạt khi một PAID, một REVIEW, cả hai ID còn nguyên và tổng thu không tăng. Chuyển quản lý tài chính quyết định khoản dư|
|SEPAY-HO-03 P0 CHƯA XÁC MINH|Chưa có bằng chứng callback thật được chấp nhận|Chưa phân biệt không gửi, sai tuyến hay từ chối xác thực. Nhóm C đã xử lý IPN|Sau 04 và 07, lấy lịch sử Merchant, so giờ, HTTP, webhook và audit. Chỉ yêu cầu gửi lại chính thức khi đã đánh giá ảnh hưởng. Đạt khi có bằng chứng xác thực thật, trạng thái IPN đã xác minh và không ghi trùng|
|SEPAY-HO-04 P0 BỊ CHẶN|Tunnel quản lý báo STOPPED, chưa kiểm tra portal|URL tạm có thể đã đổi. Nhóm G có script, B kiểm tra URL|Cần người có quyền Merchant. Khởi động môi trường được phép, đối chiếu host, đường dẫn và cổng. Đạt khi Merchant gửi POST đến đúng Worker và có log hai phía|
|SEPAY-HO-05 P1 CHƯA XÁC MINH|Chưa thấy hai giao diện sau quyết toán thật|Chưa kết luận lỗi UI khi D1 chưa thu. Nhóm F đã có polling|Sau 01, dùng phiên thu ngân và màn hình khách cùng hóa đơn. Đạt khi hiển thị đúng tiền, không còn chờ, không cần nạp lại và không lộ hóa đơn khác|
|SEPAY-HO-06 P0 MỞ|Lịch sử có 503 đối soát và phản ánh lỗi hết hạn, chưa tái hiện lượt này|Giả thuyết cần thử trên Worker: providerOrderDetail dùng redirect error khác verify dùng manual. Nhóm D có mã lỗi an toàn, nhóm B giới hạn phạm vi hết hạn|Thu mã lỗi, tuyến, thời gian, HTTP từ Worker và API. Phân biệt cấu hình, mạng, phản hồi sai dạng và D1. Kiểm thử chuyển hướng có kiểm soát. Đạt khi tra cứu được, không chuyển bí mật qua redirect, không hết hạn đơn đã trả hoặc đơn khác|
|SEPAY-HO-07 P0 CHƯA XÁC MINH|Chưa chứng minh payee_account và payee_bank từ IPN thật|Nhóm C kiểm khi trường hiện diện. Chi tiết đơn không đủ xác định hai giá trị|Cần bằng chứng Merchant đã che và hợp đồng IPN. Xác nhận trường nào thực sự có, kiểm ca sai và thiếu. Đạt khi sai bị chặn và chính sách cho trường vắng được duyệt. Không đoán mã|
|SEPAY-HO-08 P1 CHƯA XÁC MINH|Chưa thử restart bản bàn giao|Nhóm G dùng .dev.vars gốc và thư mục xác định, định dạng đúng chưa bảo đảm giải mã đúng|Cần khóa và D1 khớp. So sánh trước sau restart, đăng nhập mới. Đạt khi đọc được cấu hình, lịch sử và số dư không đổi|
|SEPAY-HO-09 P0 CHẶN PHÁT HÀNH|Chưa có chuỗi bằng chứng E2E|Test cục bộ chưa chứng minh dịch vụ thật|Phụ thuộc 01–08. Thực hiện kế hoạch 05, lưu kết quả đã che, kiểm quyền, ca và hai phương thức còn lại. Chỉ đề nghị duyệt khi không còn P0 và có người chịu trách nhiệm khoản dư|
