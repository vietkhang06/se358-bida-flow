# Kiến trúc và ranh giới tin cậy

Admin tại /payment-settings lưu phiên bản cấu hình qua /api/payments/settings. Worker kiểm tra quyền, phiên bản và mã hóa AES-GCM vào payment_configuration_versions. POST /api/payments/settings/verify dùng Merchant phía máy chủ để kiểm tra danh sách đơn. Kết quả kết nối không chứng minh IPN hay thanh toán.

```mermaid
sequenceDiagram
 participant C as Thu ngân
 participant W as Worker
 participant D as D1
 participant S as SePay Sandbox
 participant K as Màn hình khách
 C->>W: POST checkout (invoiceId, idempotencyKey)
 W->>D: Kiểm tra số dư, tìm hoặc tạo yêu cầu
 W-->>C: Form ký HMAC
 C->>S: POST checkout/init
 S-->>C: Trang kết quả
 alt IPN
 S->>W: POST /api/payments/sepay/ipn
 W->>W: Xác thực và kiểm tra giao dịch
 else Đối soát
 C->>W: POST reconcile (invoiceId)
 W->>S: GET chi tiết đơn bằng Basic Auth
 S-->>W: Đơn và giao dịch
 end
 W->>D: Ghi có điều kiện hoặc REVIEW
 C->>W: GET status, tải lại hóa đơn
 K->>W: GET /api/payments/display theo phiên
```

Checkout và reconcile kiểm tra cùng nguồn và PAYMENTS_MANAGE. Checkout dùng https://pay-sandbox.sepay.vn/v1/checkout/init và chữ ký HMAC-SHA256 Base64 theo SEPAY_SIGNED_FIELDS. URL quay về chỉ điều hướng. IPN đối chiếu order_invoice_number với order_code, kiểm tra Merchant, trạng thái, tiền và thông tin nhận khi có. payment_webhook_events lưu bằng chứng xử lý. UNMATCHED và REJECTED là kết quả webhook.

```mermaid
stateDiagram-v2
 [*] --> PENDING
 PENDING --> PAID : IPN hợp lệ hoặc đối soát
 PENDING --> EXPIRED : status quá hạn
 PENDING --> CANCELLED : hủy hoặc ORDER_CANCELLED
 PENDING --> FAILED : ORDER_FAILED hoặc TRANSACTION_VOID
 PENDING --> REVIEW : sai dữ liệu hoặc thu dư
 CANCELLED --> REVIEW : IPN trả tiền muộn
 EXPIRED --> REVIEW : IPN trả tiền muộn
 FAILED --> REVIEW : IPN trả tiền muộn
 PAID --> REVIEW : bằng chứng sổ thu bất nhất
 REVIEW --> FAILED : resolve có ghi chú
```

Sơ đồ mô tả payment_requests. Một invoices có nhiều yêu cầu. Đối soát đọc tối đa 20 PENDING mới nhất, bỏ qua đơn chưa CAPTURED, kiểm tra mã đơn, ID, VND, số tiền và một PAYMENT APPROVED hợp lệ. D1 batch cho từng khoản, điều kiện số dư và trạng thái, khóa payments.idempotency_key dạng sepay-ipn-<requestId>, chỉ mục giao dịch nhà cung cấp và tham chiếu giúp chống trùng. Chỉ đổi ISSUED sang PAID khi tổng payments bằng total_amount. Có ghi audit và điểm khi đủ điều kiện. Khoản vượt dư nợ phải giữ REVIEW. Hai đơn khác mã vẫn có thể cùng được thu bên ngoài.

Hộp thoại thu ngân thăm dò trạng thái đơn mỗi 3 giây và gọi đối soát khi mở rồi mỗi 15 giây theo điều kiện trong component. GET status có thể ghi EXPIRED. Màn hình khách dùng payment_display_sessions, đọc lại sau 2,5 giây, lấy ảnh riêng. COUNTER_CASH ghi sổ ca, tiền làm tròn cuối hóa đơn được tách riêng. MANUAL_EXTERNAL yêu cầu thu ngân xác nhận và tham chiếu, không tự tăng tiền mặt.
