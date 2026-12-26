# Nghiệm thu theo tầng

## 1. Tự động trên bản clone riêng

Cài theo [hướng dẫn](02-SETUP-AND-RUN.md). Không trỏ bộ test vào D1 v4. Chạy từ gốc:

```powershell
node --experimental-strip-types --import ./tests/helpers/register-loader.mjs --test tests/sepay-ipn.test.mjs tests/invoicing-payments.test.mjs tests/auth-rbac.test.mjs tests/auth-edge-cases.test.mjs tests/reservations-sessions.test.mjs tests/vk-phase1-backend.test.mjs
node --experimental-strip-types --import ./tests/helpers/register-loader.mjs --test tests/bk-rc-04-reconciliation.test.mjs tests/payment-intent.test.mjs tests/concurrency-invariants.test.mjs tests/bk-rc-03-webhook-security.test.mjs
pnpm exec tsc --noEmit --pretty false
pnpm lint
git diff --check
pnpm build
```

Yêu cầu mã thoát 0, không bỏ qua ca lỗi. Kiểm tra chữ ký, lỗi 3xx và lỗi cấu hình, quyền, loại tiền, giao dịch muộn, sổ thu, đối soát lặp và khoản thừa. Đây là dữ liệu thử, không xác nhận SePay thật.

## 2. Ma trận tích hợp cô lập

Dùng fixture của tests/sepay-ipn.test.mjs và tests/vk-phase1-backend.test.mjs. Bổ sung ca nếu bộ hiện hành chưa bao phủ. Không gửi fixture đến tunnel.

|Bước|Thao tác|Kết quả bắt buộc|
|---|---|---|
|1|Thử thiếu khóa, sai phiên bản và cấu hình đúng. Gọi settings bằng Admin, Cashier, phiên hết hạn|Lỗi đóng an toàn. Chỉ Admin quản lý. Đọc lại không lộ bí mật|
|2|Thử tài khoản thiếu PAYMENTS_MANAGE, sai origin, cùng khóa checkout đồng thời, mở lại bằng khóa khác|Từ chối sai quyền. Đơn còn dùng được không bị tạo lại. Kiểm riêng hai khóa mới đồng thời|
|3|Dùng fixture IPN sai khóa, chữ ký, thời gian, Merchant, bên nhận, tiền, loại tiền, trạng thái, mã đơn không tồn tại|Không ghi thu. Phân biệt từ chối, UNMATCHED và REVIEW theo nguyên nhân|
|4|Chạy hai reconcile đồng thời, IPN lặp và IPN song song đối soát, thử một mã tham chiếu trùng trên hai đơn|Một khoản hợp lệ, không vượt số dư, không cộng điểm hai lần, dấu vết kiểm toán còn đủ|
|5|Hai capture đủ tiền trên cùng hóa đơn, giao dịch sai ID, thanh toán một phần, hết hạn, hủy, status sau khi trả|Khoản dư REVIEW. Sai ID không thu. Thu một phần còn ISSUED. Không làm hết hạn khoản đã trả hay đơn khác|
|6|Thu tiền mặt và chuyển khoản thủ công với ca đóng, ca người khác, ca mình. Thử thiếu xác nhận hoặc mã tham chiếu|Từ chối sai ca theo chính sách và thiếu bằng chứng. Tiền mặt khớp sổ kể cả chênh làm tròn, chuyển khoản không tăng két. Kiểm số dư từng lần|

## 3. Đơn thật trong Sandbox đã thu

1. Nhận hồ sơ riêng và quyền truy cập. Chụp số liệu chỉ đọc trước mọi polling. Kiểm tra PRAGMA integrity_check trả ok, PRAGMA foreign_key_check không có dòng. Đối chiếu invoices.id, total_amount, status, tổng và số dòng payments, trạng thái và hai mã trên payment_requests. Không gọi GET status để kiểm kê.
2. Xác nhận đúng cơ sở dữ liệu, sao lưu đã kiểm tra, khóa đúng, Sandbox, Admin đọc settings. Chạy kiểm tra kết nối và đối chiếu PAYMENT_PROVIDER_VERIFIED đúng phiên bản sau tải lại. Không sửa cấu hình đang gắn giao dịch. Kiểm tra quyền Cashier và mở ca của mình theo quy trình quầy. Không giả định SePay có kiểm ca giống tiền mặt.
3. Dùng [chi tiết đơn](https://developer.sepay.vn/vi/cong-thanh-toan/API/don-hang/chi-tiet-don-hang) từ phía máy chủ được cấp quyền. Khớp từng mã với D1, Merchant, trạng thái, đơn vị VND, tiền và ID giao dịch. Nếu dữ liệu đã đổi, dừng ghi và báo quản lý. Không tạo đơn mới, không thu lại.
4. Khi được phép ghi, dùng phiên hợp lệ cùng origin POST /api/payments/sepay/reconcile với JSON `{"invoiceId":"<ID_D1>"}`. Phân biệt ID nội bộ với mã hóa đơn. Không dùng hộp thoại nếu chưa đánh giá nguy cơ status làm hết hạn. Nếu hết PENDING, không chỉnh SQL để phục hồi. Chuyển chủ dự án đánh giá luồng xử lý muộn.
5. Đọc lại D1. Yêu cầu một payment đúng 923.486 VND, PAID, dư 0, yêu cầu còn lại REVIEW và đủ cả hai mã giao dịch. Kiểm audit và điểm. Đối soát lại không phát sinh thêm tiền. Nếu 503 giữ nguyên chứng cứ đã che theo HO-06.
6. Với [IPN](https://developer.sepay.vn/vi/cong-thanh-toan/IPN), xem lịch sử giao hàng chính thức và HTTP tại Worker. Chỉ gửi lại bằng chức năng chính thức khi được phép. Kiểm sự kiện VERIFIED có SETTLED hoặc DEDUPLICATED đúng phiên bản, không tăng số thu và trạng thái sẵn sàng của Admin. Đối soát thành công riêng lẻ không thay thế bước này.
7. Quan sát hai phiên thu ngân và khách cùng hóa đơn khi chuyển trạng thái nếu an toàn. Nếu đã quyết toán trước khi quan sát, ghi NOT_VERIFIED cho cập nhật trực tiếp. Tải lại, đăng xuất và đăng nhập lại, khởi động lại Worker có kiểm soát rồi so sánh khóa, trạng thái, lịch sử, số tiền và hai PRAGMA. Không lưu cookie hay nội dung form.
8. Chỉ sau khi đóng sự cố và được người phụ trách cho phép riêng mới thử đơn Sandbox mới biệt lập để đo đồng bộ và callback trực tiếp. Không chuyển tiền thật.
