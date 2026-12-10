# PR #65 — xử lý Request Changes

## P1: payment intent

`payments.requested_amount` lưu amount gốc đã normalize: bỏ trống và 0 đều là yêu cầu thanh toán số dư; số dương là số tiền cụ thể. Không suy diễn intent từ số tiền thực thu. Cả existing lookup, UNIQUE race và conditional insert failure dùng chung predicate so invoice, method, requested_amount, reference đã trim và người thu. Thay payload cùng key trả 409; cùng payload replay kết quả cũ kể cả sau đóng ca. Giữ amount=0 và zero-VND settlement theo contract hiện có.

Migration cộng thêm `drizzle/0004_payment_request_intent.sql`, không sửa/xóa/backfill payment lịch sử. Trước khi chạy app mới trên DB hiện có: backup theo runbook rồi áp dụng riêng migration 0004 đúng một lần. Payment cũ có requested_amount=NULL: key cũ trả 409 vì không biết intent, kể cả khi amount trùng. Người vận hành phải đối chiếu khoản thu trước khi quyết định giao dịch mới; không tự retry bằng key mới để tránh thu thêm.

Rollback: dừng app mới, quay về bản ứng dụng trước; có thể giữ cột nullable bổ sung vì code cũ bỏ qua cột đó. Không xóa payment, không DROP cột có dữ liệu. Sau rollback, bảo đảm không cho ghi tiếp nếu cần giữ cam kết payload mới; khôi phục backup vào DB test để rehearsal trước khi thao tác dữ liệu thật.

Regression gồm explicit↔zero, reference/method mismatch, historical unknown, same payload, concurrent retries, interleaving UNIQUE/conditional insert và CASH replay sau đóng ca.

## P2: oracle độc lập cho KPI

Browser mở trực tiếp SQLite của D1 local cô lập ở chế độ readOnly; không lấy expected từ danh sách invoices của response API. Hôm nay được so với tổng PAID trong D1 theo khoảng UTC tương ứng ngày Việt Nam.

Fixture có 7 hóa đơn độc lập tại ngày 2026-11-01: PAID 11.000 tại đầu ngày, PAID 22.000 tại giây cuối ngày; PAID 44.000 trước đầu ngày và 88.000 đúng đầu ngày sau bị loại; ISSUED chưa thu 55.000, ISSUED thu một phần 66.000 (payment 10.000) và CANCELLED 77.000 đều bị loại. Oracle cố định: 2 hóa đơn, tổng 33.000 VND. UI chọn ngày và áp dụng, đối chiếu input/API/UI và D1.

Doanh thu ghi nhận toàn bộ total_amount của hóa đơn PAID theo paid_at, không phải tổng payment từng phần hay tổng mọi hóa đơn. Khoảng ngày Việt Nam dùng [00:00 ngày bắt đầu, 00:00 ngày tiếp theo), tương ứng UTC [2026-10-31T17:00:00Z, 2026-11-01T17:00:00Z).

## P2: browser tái hiện trên Windows

Mặc định Playwright Chromium; runner CMD cài Chromium trước khi chạy nghiệm thu nghiệp vụ. Tùy chọn `BIDAFLOW_BROWSER_CHANNEL=chrome` chỉ dùng khi người chạy chủ động chọn Chrome đã cài. Headed vẫn có thể bật qua `BIDAFLOW_BROWSER_HEADED=1`. Không có fallback âm thầm sang Chrome.

Kết quả kiểm thử và SHA/CI của lượt cập nhật được ghi trong PR description. Staging remote, phê duyệt nghiệp vụ và UAT theo dõi riêng.
