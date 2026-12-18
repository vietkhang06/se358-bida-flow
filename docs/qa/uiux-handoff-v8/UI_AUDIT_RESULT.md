# Kết quả rà soát bổ sung UI/UX v8

## Phạm vi và phương pháp

Rà UI hiện có bằng Impeccable audit/polish, dùng tìm kiếm cục bộ UI/UX Pro Max cho quy tắc touch và responsive web. Nguồn thiết kế là mẫu v8 và token `app/globals.css`; repo không có `DESIGN.md`/`PRODUCT.md`. Đã xem ảnh browser app thật tại 390 px và chạy Playwright trên server local ở 1440/390 px. Kiểm thử API trong Playwright dùng fixture; bộ Worker+D1 local ở báo cáo v8 trước đó là bằng chứng riêng.

## Phát hiện và xử lý

| Mức | Phát hiện | Bằng chứng | Xử lý |
| --- | --- | --- | --- |
| P1 | Chữ phụ `--bf-secondary-text: #748078` chỉ đạt 3,94:1 trên canvas và 4,08:1 trên surface, dưới WCAG AA 4,5:1. | Tính độ chói sRGB theo token trước sửa; chữ phụ xuất hiện trên board mobile. | Đổi token thành `#65736a`, đạt 4,77:1 và 4,94:1; thêm test browser ở 1440/390. |
| Không phải lỗi | Detector gắn 3 cảnh báo `side-tab` cho viền card trạng thái và 1 `ai-color-palette`. | Đối chiếu mẫu v8 và CSS: viền trạng thái, màu sage/coral là chủ ý của handoff. | Giữ thiết kế đã chốt; không đổi bảng màu chỉ để làm detector hết cảnh báo. |

Kiểm tra chức năng liên quan: board bốn trạng thái, lọc, menu mobile, skip link, Escape trả focus, vùng cuộn ngang keyboard và nút cuối bảng. Các trường hợp này có browser tests tại 320/375/390/1440 px. Chưa kiểm UAT trên thiết bị vật lý, remote D1 và toàn bộ 11 màn sau thay đổi màu token; các ảnh đối chiếu trước đó nằm trong `evidence/`.

## Lệnh và trạng thái

- `impeccable detect --json --changed`: chạy, 4 cảnh báo đã phân loại ở trên.
- `PLAYWRIGHT_SKIP_SERVER=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:5174 pnpm exec playwright test tests/ux/responsive-accessibility.spec.ts --config playwright.config.ts`: 10/10 PASS, gồm test contrast mới.
- `pnpm lint`: PASS.
- `pnpm exec tsc --noEmit --incremental false`: PASS.
- `pnpm build`: PASS.
- `PLAYWRIGHT_SKIP_SERVER=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:5174 pnpm test:ux`: 18/18 PASS trên Chromium local. Bao phủ 5 role, 5 viewport, board, lọc, keyboard, menu mobile, logout lỗi mạng và hộp thoại SePay với fixture.

Trạng thái: **PARTIAL** cho nghiệm thu UI toàn hệ thống; lỗi tương phản P1 tìm được trong lần rà này đã sửa và có regression PASS. Không coi fixture Playwright là bằng chứng D1 remote.
