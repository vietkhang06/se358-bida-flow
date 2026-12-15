# Rà soát bảo mật thanh toán — SG1B-115

Phạm vi là Billing Engine trên main tại bf00e5da7ae0685cc59e5da511d0efd91a3c12c9 và đối chiếu chỉ đọc PR #67 tại b22c096e1d746089b78a0a50d102021c870c7b0e. Nhánh tài liệu và bản sửa dùng chung không tích hợp mã SePay chưa merge.

## Mô hình đe dọa

Bảo vệ quyền thu tiền, tính toàn vẹn hóa đơn và sổ thanh toán, ca tiền mặt, điểm hội viên, dữ liệu hội viên, cookie và bí mật IPN. Biên tin cậy đi từ trình duyệt có phiên qua Worker tới D1 và từ SePay qua callback xác thực. Xem xét tài khoản thiếu quyền, trang khác origin, client lỗi hoặc ngắt upload, callback sai/thử lại và hai giao dịch cùng đọc số dư cũ. Redirect sau checkout và kết quả polling chỉ hiển thị trạng thái, không phải chứng từ thanh toán.

| Bề mặt | Quyền và bảo vệ | Ca kiểm thử / bằng chứng |
| --- | --- | --- |
| Main `POST /api/action` → `invoice.pay` | ADMIN, MANAGER, CASHIER có PAYMENTS_MANAGE. Kiểm tra Origin khi header có mặt, phiên còn hiệu lực và quyền phía server. Cookie HttpOnly/Secure/SameSite=Lax, token lưu dạng băm. | Không phiên 401, sai quyền hoặc Origin 403, dữ liệu sai bị từ chối, xác nhận ngoài bắt buộc, cùng khóa khác intent xung đột. |
| #67 checkout, cancel, resolve | PAYMENTS_MANAGE và guard Origin. Checkout ký phía server. Resolve yêu cầu REVIEW và ghi chú. | Từ chối SERVICE/WAREHOUSE; kiểm tra khóa retry và thao tác hủy/đối soát không tạo bút toán sai. |
| #67 status | INVOICES_VIEW hoặc PAYMENTS_MANAGE. SERVICE có quyền xem theo cấu hình; WAREHOUSE bị từ chối. | So sánh hai client với D1; thử refresh/timeout; kiểm tra dữ liệu định danh và payload trả về theo chính sách được duyệt. |
| #67 IPN | Xác thực bằng header bí mật; thiếu cấu hình 503, thiếu/sai khóa 401. So sánh byte không thoát sớm theo giá trị, chiều dài vẫn ảnh hưởng số vòng lặp. Kiểm tra notification, hóa đơn/mã đơn, VND, số tiền và tham chiếu. | Sai secret/non-JSON/mismatch; retry trùng và hai yêu cầu cạnh tranh; callback sau hủy; kiểm chứng sổ bằng SQL. |

## Kết luận và bằng chứng

| Mức / phạm vi | Phát hiện | Bằng chứng và hành động |
| --- | --- | --- |
| P1 lịch sử, #67 | PAID thiếu bút toán và CANCELLED/audit hủy sai khi IPN thắng | Đã sửa tại b22c096. IPN chỉ xác nhận từ ID bút toán mới trong giao dịch D1 và replay đối chiếu bút toán bền vững. Hủy đọc lại trạng thái khi UPDATE không đổi dòng và audit có điều kiện trong batch. SQLite 22/22 và Workerd/D1 tạm 22/22 trên b22c096; [CI #67](https://github.com/vietkhang06/se358-bida-flow/actions/runs/49181357132). PR #67 đã vào main tại ac3c8ac. |
| P2, helper dùng chung trên main | Đọc bỏ body bị từ chối không giới hạn số byte/thời gian và không dùng tín hiệu ngắt request. | Hai test RED trên bf00e5d tái hiện upload vượt ngưỡng và client abort. Bản sửa dừng sau chunk chạm ngưỡng 1 MiB hoặc khi hết 2 giây, tùy điều kiện đến trước, và hủy stream khi client ngắt. Đây là giới hạn đọc bỏ sau khi từ chối, không áp hạn mức chung cho JSON được chấp nhận. |
| P2, phạm vi #68 | Các route SePay bổ sung drain cần xác minh lại hành vi proxy trên request bị ngắt hoặc quá lớn. | Đã có finding trong [review #68](https://github.com/vietkhang06/se358-bida-flow/pull/68). Gia Khang đối chiếu helper sau khi tích hợp rồi chạy Worker/browser; chưa xác minh ở staging. |
| Kiểm soát bổ sung | Rà log, audit và cảnh báo. | Kiểm tra log tiền và mã đối soát chỉ chứa dữ liệu cần thiết; không đưa secret, cookie, thông tin ngân hàng hoặc payload cá nhân vào bản ghi QA. Xác nhận chính sách lưu giữ và quyền đọc audit trên staging. |

Bằng chứng hồi quy cần ghi nhận CASH điều chỉnh két đúng một lần, BANK_TRANSFER không tăng két, tổng tiền không vượt số dư, điểm chỉ cộng khi tất toán, mismatch đi vào REVIEW, lỗi và retry không tạo audit thành công sai. Kiểm tra bảo toàn partial CASH + SePay, mã giao dịch trùng giữa hai yêu cầu và replay thiếu bút toán. Đối chiếu tổng sổ, ca và audit độc lập với UI.

## Chưa chạy trên staging

Cần cùng SHA và fixture được duyệt để kiểm tra hai trình duyệt từ PENDING tới PAID, backoff sau lỗi mạng, retry callback, sai hoặc thiếu secret, CANCELLED/REVIEW, upload bị ngắt/quá lớn qua proxy và kiểm tra dữ liệu nhạy cảm trong log. Hosted Sandbox và D1 staging trên SHA ứng viên vẫn NOT_RUN. Phối hợp Gia Khang cho #68 và chủ môi trường staging xác nhận tài khoản, dữ liệu, lịch chạy và người ký. Không dùng giao dịch thật.

## INT-01 — audit bền vững khi SePay tất toán

Audit thành công nằm cùng batch với sổ thanh toán, yêu cầu, hóa đơn và điểm. Nếu audit lỗi, batch rollback và callback trả 500 để thử lại. Khi replay đã khớp sổ nhưng thiếu audit lịch sử, bản ghi SEPAY_IPN_AUDIT_RECOVERED được thêm có điều kiện trong một lệnh ghi SQLite. Loại audit này xác nhận bút toán hiện hữu, không suy diễn giao dịch cũ từng tất toán toàn bộ hóa đơn. Nếu audit phục hồi lỗi, callback vẫn trả 500. Không tự quét hoặc ghi bù các giao dịch không có callback thử lại. Nếu log cũ đã hết thời gian lưu, replay hợp lệ có thể tạo một bản ghi phục hồi mới.

Staging cần xác minh kết nối và cấu hình sandbox trước khi chạy smoke. Thiếu bằng chứng remote cho secret rotation, payee, hành vi proxy và nghiệm thu hai client trên môi trường triển khai. Không dùng PASS local cho các mục này.
