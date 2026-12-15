# Prompt kiểm thử và đánh giá chất lượng GK-RC

Đọc GK-RC-IMPLEMENTATION-PROMPT.md và GK-RC-JIRA-REQUIREMENTS.md (SG1B-118..121 đã đọc trên Jira), diff với main và dependency VietQR. Kiểm tra hiện trạng mà không tin kết luận từ tên file, test chưa chạy hoặc PR cũ.

1. Ghi checkout, SHA, dirty flag, runtime, browser, D1 binding và migration. Chỉ chạy trên D1 test cô lập; xác minh không phải production.
2. Với mỗi case ghi: ID/task/tiền điều kiện/dữ liệu/bước/expected tính độc lập/actual/PASS-FAIL-BLOCKED/evidence. Phân biệt seed qua API, thao tác UI, query D1 và callback provider có kiểm soát.
3. Test table/reservation/session: race cùng bàn, conflict edit, pause/resume/transfer/end, snapshot giá, ranh giới thời gian; kiểm tra số phiên/segment và tiền sau thao tác.
4. Test order/stock: product inactive, quantity sai, snapshot giá sau đổi catalog, lifecycle, simultaneous serve/cancel/retry; kho và ledger/audit phải khớp, không âm/không trừ trùng.
5. Test billing: tiền bàn + dịch vụ - discount + surcharge = tổng; partial/pending không vào PAID revenue; same-key retry không thu trùng; cash vào đúng ca; chuyển khoản tự xác thực không vào tiền mặt ca.
6. Test VietQR: UI tạo checkout đúng amount/invoice, vẫn pending trước IPN; IPN sai secret/amount không ghi payment; đúng IPN chỉ một payment khi replay/concurrent; UI tự nhận PAID và report khớp. Callback synthetic chỉ chứng minh local integration, không chứng minh SePay sandbox ngân hàng thực đã trả tiền.
7. Test FE với ADMIN/MANAGER/CASHIER/SERVICE/WAREHOUSE qua trang login thật. Tại 320/375/768/1024/1440 kiểm tra không mất nút thao tác, form/modal không tràn viewport, Tab/Shift+Tab giữ focus, Escape đóng và khôi phục focus; cuộn bảng truy cập được, không có page errors. Thử order dài, lịch đặt dày, loading/error/empty/no-permission, mất mạng/phục hồi và submit lặp. UX mock riêng không thay thế luồng D1 thật.
8. Chạy các gate CI thực, đọc exit code và kiểm tra HEAD remote. Không skip, giảm assertion hoặc sửa expected theo actual.
9. Kết luận trung thực: mỗi task DONE/PARTIAL/BLOCKED và finding cụ thể theo severity, tái hiện, tác động và dependency. Đối chiếu toàn bộ AC, không chỉ tên task. SG1B-120 không ép provider khi chưa duyệt, staging nếu được cung cấp; ghi phần thực tế chưa chạy thay vì mặc định thiếu provider chặn mọi phương án. Không approve nghiệp vụ hoặc UAT thay người dùng; không tự đóng issue/merge/deploy/tag reviewer.

Đầu ra: báo cáo tiếng Việt + testcase bàn giao + ảnh đã lọc + JSON có source SHA/dirty/environment + lệnh tái hiện. Nếu phát hiện bug, dùng prompt triển khai để sửa rồi chạy lại phạm vi bị tác động và gate bắt buộc.
