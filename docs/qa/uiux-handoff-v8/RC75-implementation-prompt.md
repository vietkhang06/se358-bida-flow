# Prompt xử lý Request Changes của PR #75

Đọc toàn bộ review `CHANGES_REQUESTED` trên PR #75 và kiểm tra HEAD hiện tại trước khi sửa. Giữ phạm vi trên branch `feat/ui-ux-newest-update`; không merge hoặc deploy.

1. Tái hiện race giữa polling `/api/app` và bộ lọc báo cáo. Đảm bảo request mới nhất sử dụng khoảng ngày/múi giờ vừa chọn, response cũ không thay dữ liệu mới, và CSV chỉ dùng metadata khớp dữ liệu đang hiển thị. Kiểm tra khi request bị hủy hoặc thất bại.
2. Kiểm tra ảnh đại diện cả MIME, chữ ký, cấu trúc file, kích thước và giới hạn byte trước khi ghi D1. Từ chối ảnh cắt cụt, CRC sai, header giả và kích thước vượt giới hạn; giữ nguyên luồng ảnh PNG/JPEG/WebP hợp lệ và quyền truy cập.
3. Đổi nhãn KPI để thể hiện đúng số bàn `PLAYING / tổng bàn` ở thời điểm hiện tại. Kiểm tra chữ phụ trên nền sáng đạt tương phản WCAG AA, giữ thiết kế v8 và các trạng thái responsive.
4. Viết regression test theo hành vi cho ba điểm trên. Chạy `pnpm lint`, `pnpm exec tsc --noEmit --incremental false`, `pnpm build`, `pnpm test`, Playwright trên app local ở 1440/390, và `node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs`. Ghi đúng kết quả và HEAD SHA; chỉ push khi gate liên quan đạt. Báo rõ remote staging D1 chưa được kiểm nếu thiếu môi trường.

Chỉ reviewer `vietkhang06` có thể thay đổi quyết định review của PR; không tự approve PR.
