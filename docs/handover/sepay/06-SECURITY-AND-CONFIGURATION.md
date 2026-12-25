# Cấu hình và an toàn

|Biến hoặc binding|Mức bảo vệ|Nguồn và mục đích|
|---|---|---|
|DB|Hạn chế|Wrangler D1 local. Dùng đúng state đã duyệt|
|BUCKET|Hạn chế|Kho ảnh QR theo cấu hình Worker|
|PAYMENT_SETTINGS_KEY|Bí mật|Kho bí mật của nhóm, Base64 giải mã thành 32 byte AES-GCM|
|PAYMENT_SETTINGS_KEY_VERSION|Nội bộ|Đi cùng khóa gốc, 1–40 ký tự chữ số ASCII, gạch ngang hoặc gạch dưới|
|SEPAY_ENV|Cấu hình|sandbox. Kiểm tra cả môi trường lưu trong D1|
|SEPAY_MERCHANT_ID, SEPAY_MERCHANT_SECRET|Hạn chế, bí mật|Merchant Sandbox, xác thực Basic phía máy chủ và ký checkout|
|SEPAY_IPN_SECRET, SEPAY_IPN_SECRET_PREVIOUS|Bí mật|Secret Key webhook, khóa trước chỉ khi đang chuyển tiếp có phê duyệt|
|SEPAY_IPN_HMAC_SECRET, SEPAY_IPN_HMAC_SECRET_PREVIOUS|Bí mật|Chỉ cấu hình nếu Merchant gửi chữ ký HMAC tương ứng|
|SEPAY_IPN_MAX_AGE_SECONDS|Cấu hình|Cửa sổ chống phát lại, theo chính sách đã duyệt|
|SEPAY_PAYEE_ACCOUNT, SEPAY_PAYEE_BANK|Hạn chế|Định danh bên nhận từ bằng chứng Merchant, không suy từ tên hiển thị|
|SEPAY_PUBLIC_BASE_URL|Cấu hình nội bộ|Origin HTTPS công khai hiện hành cho checkout|
|SEPAY_RETURN_URL, SEPAY_CANCEL_URL|Cấu hình|URL tùy chọn khi thành công và hủy, rà soát host khi đổi tunnel|
|SEPAY_AUTO_VERIFIED_APPROVED|Kiểm soát phát hành|Cờ duyệt Production, không bật để thử Sandbox|
|BIDAFLOW_WORKER_ARTIFACT, BIDAFLOW_LOCAL_D1_STATE|Cục bộ|Thư mục tương đối so với gốc repo, xem hướng dẫn chạy|
|WRANGLER_LOG_PATH, XDG_CONFIG_HOME, WRANGLER_SEND_METRICS|Cục bộ|Script tự đặt cho log, cấu hình và tắt telemetry Wrangler|

Ưu tiên cấu hình Merchant qua Admin. effectiveSettings xác thực bản mã cũ ngay cả khi dùng biến môi trường. Chỉ cần một thông tin Merchant hoặc khóa IPN từ môi trường là nhóm cấu hình môi trường có thể lấn át D1. Tránh điền nửa bộ. URL return và cancel trống trong môi trường giữ giá trị đã lưu. Kiểm tra key version, nonce và quyền giải mã khi đổi máy. Không tự sinh lại, không ghi đè khóa hay sao chép .dev.vars vào build. D1 mới cần bộ khóa được cấp riêng.

IPN yêu cầu X-Secret-Key khi có secret tương ứng. Nếu có cấu hình HMAC hoặc có header X-SePay-Signature/X-Signature, kiểm chữ ký trên thân thô. Không cấu hình HMAC cho chế độ chỉ gửi Secret Key. Giữ kiểm tra thời gian, danh tính, tiền và chống trùng. Không dùng trang thành công để duyệt.

Chuyển riêng khóa, phiên bản, quyền Merchant, thông tin nhận, hồ sơ hai giao dịch và quyền truy cập D1. Chỉ ghi thời điểm, mã HTTP, mã lỗi và định danh đã che. Không chia sẻ header, cookie, QR, URL ký, payload hay ảnh chụp chứa dữ liệu khách. Không sửa SQL để thu tiền, xóa lịch sử, thử lại thanh toán, hoàn hoặc hủy đơn đã thu. Production cần môi trường và khóa riêng, host ổn định, kiểm toán quyền, quy trình phục hồi, xử lý khoản dư và nghiệm thu webhook thật được chủ hệ thống duyệt.
