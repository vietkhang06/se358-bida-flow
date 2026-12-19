# PR #75 — xử lý Request Changes

Nguồn: review `CHANGES_REQUESTED` của `vietkhang06` trên [PR #75](https://github.com/vietkhang06/se358-bida-flow/pull/75), ngày 18/12/2026. Branch: `feat/ui-ux-newest-update`.

| Mức | Nhận xét | Cách xử lý | Bằng chứng |
| --- | --- | --- | --- |
| P1 | Polling ghi đè khoảng ngày báo cáo; CSV có thể sai | Ghi bộ lọc đang yêu cầu trước khi fetch, hủy response cũ, xác nhận `reportMeta` khớp bộ lọc, giữ dữ liệu và bộ lọc cùng một lần cập nhật; khóa xuất CSV lúc áp dụng bộ lọc | `RC75-REPORT` trong `tests/ux/responsive-accessibility.spec.ts`: delay response cũ, đổi ngày, kiểm tra badge và nội dung CSV |
| P2 | Ảnh đại diện mới chỉ dựa trên MIME/magic bytes | Kiểm tra cấu trúc PNG/JPEG/WebP, CRC PNG, kích thước, các chunk/segment cuối và byte limit trước khi ghi D1 | `tests/avatar-validation.test.mjs`; `E2E-AVATAR` tải ảnh thật, từ chối ảnh hỏng và xác nhận D1 không bị ghi đè |
| P2 | Tên KPI bàn và tương phản | Đổi thành “Tỷ lệ bàn đang chơi”, mô tả `PLAYING / tổng bàn` tại thời điểm hiện tại; nhãn bảng báo cáo thành “Phiên chơi theo bàn”; tăng tương phản chữ phụ | Playwright `UIUX-V8-CONTRAST` ở 1440/390 và bộ UI/UX responsive |

## Kết quả local

- `pnpm lint`: PASS.
- `pnpm exec tsc --noEmit --incremental false`: PASS.
- `pnpm build`: PASS.
- `pnpm test`: 280/280 PASS.
- `PLAYWRIGHT_SKIP_SERVER=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:8174 pnpm test:ux`: 23/23 PASS trên app khởi động bằng `pnpm dev`, Chromium, gồm 1440 và 390 px.
- `node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs`: 10/10 PASS trên Worker + D1 local cách ly, lần chạy sau cùng có case PNG CRC sai và xác nhận ảnh D1 không đổi.
- Impeccable detector trên UI đổi: một cảnh báo palette ở badge SePay hiện hữu, ngoài phạm vi ba nhận xét RC; không có cảnh báo mới ở KPI/chữ phụ.

Remote staging D1 và thiết bị vật lý chưa được kiểm trong đợt này. Việc approve và merge PR vẫn thuộc reviewer/chủ repository.
