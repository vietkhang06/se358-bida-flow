# Prompt triển khai GK-RC-01/02/03/04

Bạn là kỹ sư chịu trách nhiệm thực hiện và nghiệm thu công việc của ja-gnahk tại `D:\UIT-2026_2027_HK1\QLDA_PM\DoAnCuoiKy\4.12.26\se358-bida-flow`.

## Nguồn và giới hạn

Đã đọc trực tiếp Jira SG1B-118/119/120/121 ngày 13/12/2026, assignee Phạm Ngọc Gia Khang. Đọc [toàn bộ mục tiêu, đầu ra, AC và dependency](GK-RC-JIRA-REQUIREMENTS.md) trước thực hiện; Jira là nguồn gốc. Không lấy kết quả PR cũ làm nghiệm thu HEAD mới. Các task đòi hỏi owner phê duyệt oracle/chính sách và UAT thực; không tự ký thay họ.

1. GK-RC-01: Regression bàn, đặt chỗ, phiên chơi và tính giờ sau tích hợp.
2. GK-RC-02: Hoàn thiện order đồ ăn, thức uống và nhất quán tồn kho.
3. GK-RC-03: Tích hợp luồng order → hóa đơn → VietQR/thu ngân → báo cáo.
4. GK-RC-04: Playwright UAT operations, mobile/responsive và bàn giao testcase.

## Quy trình bắt buộc

- Xác minh remote, branch, tree sạch; fetch main, đọc dependency/PR. Không reset/clean/ghi đè công việc khác, không merge/deploy production, không đóng issue.
- Nhánh theo chức năng; kế thừa main mới nhất. Nếu VietQR còn PR mở, tích hợp cục bộ để test và ghi rõ SHA/PR dependency trong diff/PR; không tự nhận sở hữu phần provider của đồng đội.
- Lập ma trận Task → tiêu chí quan sát được → hiện trạng → thay đổi → test → bằng chứng → dependency trước sửa code.
- Chạy baseline trước; sửa nguyên nhân lỗi đã tái hiện, không đổi ngưỡng/assertion để xanh. Không refactor hoặc thêm abstraction ngoài nhu cầu test/sửa bug.

## Checklist khảo sát theo task

| Task | Hành vi cần kiểm tra từ phạm vi thấy trong ảnh | Bằng chứng cần có |
| --- | --- | --- |
| GK-RC-01 | Mỗi bàn chỉ một ACTIVE/PAUSED; hai phiên start/edit tranh chấp; đặt chỗ xung đột; pause/resume/transfer/end; giá snapshot và số phút qua nửa đêm | UI hai context + API + invariant D1; giá kỳ vọng tính riêng |
| GK-RC-02 | Category/product active; quantity hợp lệ; giá snapshot; PENDING/PREPARING/SERVED/CANCELLED; serve/cancel/retry không trừ kho trùng, không âm; quyền warehouse/service | Chuỗi UI và ledger D1 trước/sau; rollback khi lỗi |
| GK-RC-03 | Fixture chốt số tiền; order/preparation/service/end/invoice/cash và SePay VietQR; pending không tính paid; retry/IPN xác thực; báo cáo theo ngày/status | Amount oracle cố định, payment/shift/KPI đối chiếu D1; phân biệt IPN gửi có kiểm soát tại local với giao dịch sandbox thực |
| GK-RC-04 | 5 vai trò vào đúng đường nghiệp vụ; viewport 320/375/768/1024/1440; form/modal/bảng/actions, Tab/focus/Escape; order nhiều món, lịch đặt dày, loading/error/empty/no-permission; đào tạo SERVICE/CASHIER | Playwright qua Worker/D1 thật, assertion hành vi và ảnh, page errors, testcase; UX mock chỉ bổ sung; manual UAT ghi riêng |

Không cần dùng provider credential thật cho local regression; cấu hình test phải dùng D1 tạm và secret synthetic, giữ secret khỏi log/commit. Không submit form sang provider với merchant synthetic. Theo SG1B-120, CASH/MANUAL_EXTERNAL/AUTO_VERIFIED tùy phương án được duyệt, không ép provider khi chưa duyệt; staging kiểm tra khi được cung cấp. Phân biệt controlled-IPN PASS với hosted provider NOT_RUN, không tự tạo điều kiện nghiệm thu mới.

## Gate và đầu ra

Đọc `.github/workflows/ci.yml` để chạy đúng install/lint/typecheck/tests/build/platform. Chạy Worker build với đủ migration trên D1 tạm; chạy API E2E và Playwright 5 vai trò, mobile và chuỗi giao dịch có oracle. Giữ log/trace chứa cookie/fixture tài khoản local; chỉ commit evidence đã lọc.

Kết luận từng task DONE chỉ khi đọc đủ AC, đã chạy các ca bắt buộc PASS và required CI trên HEAD cuối PASS. Nếu thiếu nguồn hoặc môi trường: PARTIAL/BLOCKED kèm bằng chứng và điều kiện gỡ. Báo cáo tiếng Việt, SHA/branch/PR, nguồn, lệnh/exit code, matrix case và ảnh. Push nhánh và PR theo quyền đã cấp; không tự tag reviewer.

Prompt này được áp dụng trong lượt hiện tại, không dừng ở việc soạn prompt.
