# BidaFlow SE358 · Bàn giao SePay Sandbox

**Thành viên mới** — [Khởi động Sandbox riêng](11-TEAM-SANDBOX.md) · [Kết quả giao dịch 21.000đ](10-SANDBOX-21000.md) · [Kiểm thử cô lập](09-ISOLATED-REGRESSION.md). Các ghi chú ở dưới mô tả mốc bàn giao trước đó.

**Chưa sẵn sàng phát hành. Không thu lại hóa đơn sự cố.** Trên nhánh `feat/vk-final-payment-billing-security`, mã nguồn đến `83b5ee5` có cấu hình mã hóa, checkout ký số, IPN, đối soát và kiểm thử chống ghi trùng. Hai đơn Sandbox đã được ghi nhận CAPTURED trong bằng chứng cũ nhưng D1 lúc kiểm tra vẫn chưa thu tiền. Chưa xác nhận IPN thật.

1. Đọc [sự cố và thứ tự xử lý](04-KNOWN-ISSUES-AND-NEXT-TASKS.md) rồi nhận hồ sơ riêng từ chủ dự án. Kiểm tra dữ liệu trước khi mở hộp thoại có đối soát tự động.
2. Xem [bảo mật](06-SECURITY-AND-CONFIGURATION.md), [cài đặt Windows](02-SETUP-AND-RUN.md). Trong bản clone riêng chạy `pnpm install --frozen-lockfile` và `pnpm build`. Chỉ khởi động khi xác minh đúng D1, khóa và môi trường Sandbox.
3. Theo [kiến trúc](01-ARCHITECTURE.md) và [bản đồ mã nguồn](03-IMPLEMENTATION-MAP.md) xử lý đối soát và khoản dư trước, sau đó kiểm tra webhook và hai màn hình.
4. Thực hiện [kế hoạch nghiệm thu](05-ACCEPTANCE-TEST-PLAN.md), đối chiếu [báo cáo](07-VERIFICATION-REPORT.md). Có [lệnh giao việc cho AI](08-RESUME-PROMPT.md) dùng độc lập.

Chỉ đóng bàn giao kỹ thuật khi đúng một khoản thu, dư nợ bằng 0, đơn thừa REVIEW, giữ cả hai mã giao dịch, gửi lại không tăng số thu, IPN thật được xác thực, giao diện tự cập nhật và trạng thái bền qua khởi động lại. Phát hành cần phê duyệt riêng.

Xem [kết quả hồi quy cô lập sau bàn giao](09-ISOLATED-REGRESSION.md). Các kết quả này không xác nhận giao dịch Sandbox.
