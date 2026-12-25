# Bản đồ triển khai

Mốc 83b5ee5. S = tests/sepay-ipn.test.mjs, V = tests/vk-phase1-backend.test.mjs, I = tests/invoicing-payments.test.mjs, R = tests/reservations-sessions.test.mjs. Cột kiểm thử chỉ bộ liên quan, không ngụ ý đã chạy trình duyệt.

|Nhóm|Tệp và điểm vào|Trách nhiệm và dữ liệu|Kiểm thử|Mức xác minh|
|---|---|---|---|---|
|A|lib/payment-settings.ts · effectiveSettings, sealSettings, requirePaymentAdmin · app/api/payments/settings/route.ts GET/PUT|AES-GCM, nguồn cấu hình, giữ URL đã lưu, payment_configuration_versions|V, S|IMPLEMENTED_TESTED_ONLY|
|A|app/api/payments/settings/verify/route.ts POST|Merchant GET, redirect manual, từ chối 3xx để không chuyển tiếp thông tin đăng nhập, audit PAYMENT_PROVIDER_VERIFIED|V|IMPLEMENTED_TESTED_ONLY|
|A|app/payment-settings/page.tsx · app/api/payments/settings/qr/route.ts|Cấu hình Admin, ảnh QR, image_assets|V, cần UI|IMPLEMENTED_RUNTIME_UNVERIFIED|
|B|lib/sepay.ts · signSePayCheckoutFields, SePayPaymentGateway|Thứ tự trường, chữ ký, form gắn order_code|S|IMPLEMENTED_TESTED_ONLY|
|B|app/api/payments/sepay/checkout/route.ts POST|Chặn callback cục bộ và không HTTPS, tái sử dụng payment_requests, đối soát trước khi tạo lại|S, V|IMPLEMENTED_TESTED_ONLY|
|B|app/api/payments/sepay/status/route.ts GET|Hết hạn theo orderCode hoặc invoiceId, chỉ PENDING, kiểm tra payments|S|IMPLEMENTED_TESTED_ONLY|
|B|app/api/payments/sepay/cancel/route.ts và app/api/payments/sepay/resolve/route.ts POST|Hủy cục bộ hoặc đóng REVIEW thành FAILED, không hoàn tiền|S|IMPLEMENTED_TESTED_ONLY|
|C|app/api/payments/sepay/ipn/route.ts POST · lib/sepay-ipn.ts processSePayIpnRequest|Xác thực, đối chiếu, payment_webhook_events và sổ thu|S|IMPLEMENTED_TESTED_ONLY|
|D|app/api/payments/sepay/reconcile/route.ts POST · lib/sepay-reconciliation.ts reconcileSePayInvoice, providerOrderDetail|Tra cứu có xác thực, payment_requests. HTTP 503 cũ chưa chốt nguyên nhân|S|PARTIAL|
|D|lib/sepay-reconciliation.ts · validateCapturedOrder|Kiểm tra đơn, giao dịch, số tiền và tiền tệ, không xác nhận bên nhận qua API này|S|IMPLEMENTED_TESTED_ONLY|
|E|lib/sepay-reconciliation.ts · settleCapturedOrder, markReview|Batch D1, payments, invoices, điểm, audit, chuyển khoản thu dư sang REVIEW|S, I|IMPLEMENTED_TESTED_ONLY|
|F|components/invoice-payment-dialog.tsx · reconcile · app/api/app/route.ts GET|Thăm dò, nạp hóa đơn và yêu cầu cùng tập 150 hóa đơn|S, cần UI|IMPLEMENTED_RUNTIME_UNVERIFIED|
|F|app/customer-payment/page.tsx · app/api/payments/display/route.ts GET|Đọc phiên payment_display_sessions theo hóa đơn|V, cần UI|IMPLEMENTED_RUNTIME_UNVERIFIED|
|F|app/api/action/route.ts POST · lib/action-contract.ts|Thu tiền mặt, chênh lệch cuối hóa đơn vào shift_cash_movements, chuyển khoản ngoài|I, V|PARTIAL|
|G|scripts/local-worker.ps1 · Test-OriginalEncryptionConfig, run · scripts/local-tunnel.ps1 status|Kiểm tra định dạng khóa, giữ D1, quản lý tiến trình|status, cần restart|IMPLEMENTED_RUNTIME_UNVERIFIED|
|H|components/bidaflow-app.tsx · requestReservationExpirySweep · app/api/reservations/expire/route.ts POST|Chia sẻ một yêu cầu quét reservations trong cùng ngữ cảnh JS, không khóa giữa các máy|R, cần UI|IMPLEMENTED_RUNTIME_UNVERIFIED|

Không thêm migration ở hai commit đóng gói. Xem drizzle/0002_payment_integrity.sql, drizzle/0004_payment_request_intent.sql, drizzle/0005_sepay_payment_requests.sql (mã đơn, khóa lặp và giao dịch), drizzle/0006_webhook_reconciliation_safety.sql (tham chiếu và webhook), drizzle/0007_shift_cash_movement_idempotency.sql và drizzle/0009_payment_configuration_media_display.sql. Không coi khóa chống lặp của một yêu cầu là ràng buộc duy nhất cho mọi đơn trên cùng hóa đơn.
