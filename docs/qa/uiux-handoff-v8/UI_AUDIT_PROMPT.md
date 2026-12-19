# Prompt kiểm thử và hoàn thiện UI/UX BidaFlow v8

Kiểm tra ứng dụng thật trên branch hiện tại theo mẫu `reference/BidaFlow_UIUX_Preview_v8.html` trong handoff. Dùng Impeccable audit/critique/polish làm quy trình chính; dùng UI/UX Pro Max để tra cứu quy tắc cụ thể khi có khoảng trống về responsive, touch hoặc accessibility. Giữ token, nhận diện và chức năng thật của dự án. Không thay dữ liệu API/D1 bằng số minh họa.

1. Xác minh branch, dirty worktree, hướng dẫn dự án và server local. Không ghi đè thay đổi có sẵn. Đọc mẫu, các ảnh đối chiếu trong `evidence/`, token CSS, role/permission và các test UX hiện có.
2. Trên app thật ở 1440×900 và 390×844, đi qua đăng nhập, sơ đồ bàn, đặt bàn, order, khách hàng, hóa đơn, kho, ca, báo cáo, quản trị, nhật ký và hồ sơ. Kiểm tra tải/chưa có dữ liệu/lỗi mạng, keyboard/focus/skip link, tên điều khiển, tương phản WCAG 2.2 AA, phóng chữ, cuộn ngang, touch target, thao tác chính và RBAC. Ghi rõ trường hợp dùng fixture, local D1 hay remote.
3. Chạy Impeccable detector trên UI đã đổi, kiểm chứng từng cảnh báo với mẫu v8 và browser; phân biệt false positive. Ghi lỗi có thể tái hiện theo mức P0–P3, đường dẫn, ảnh hoặc test, ảnh hưởng và cách sửa. So với mẫu theo bố cục, typography, màu, trạng thái; không tuyên bố khớp từng pixel nếu chưa đo.
4. Sửa P0/P1 trước, tiếp đến P2/P3 trong phạm vi hợp lý. Mỗi sửa cần regression test theo hành vi kỳ vọng, rồi chạy lại browser ở cả hai viewport và các gate liên quan (`pnpm lint`, `pnpm exec tsc --noEmit --incremental false`, `pnpm build`, `pnpm test:ux`; E2E Worker+D1 khi thay đổi dữ liệu/API).
5. Tạo báo cáo: phát hiện trước/sau, case PASS/FAIL/BLOCKED, bằng chứng, lệnh và SHA/branch. Không đánh dấu DONE cho phần chưa chạy, remote D1/UAT thiết bị thật hoặc chênh lệch mẫu có chủ đích.

Nếu phát hiện lỗi mới, tiếp tục chu trình **tái hiện → xác định nguyên nhân → sửa → regression test → chạy lại browser → cập nhật báo cáo** cho đến khi không còn lỗi P0/P1 trong phạm vi kiểm thử.
