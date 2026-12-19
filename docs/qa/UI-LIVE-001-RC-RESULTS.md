# UI-LIVE-001 — đồng bộ trạng thái bàn trên RC

- RC gốc: `e46df654acb07b77be34b6b4d18fb5c0139f9c81` (PR #74). Kết quả dưới đây được ghi khi chạy RC này cộng thay đổi đồng bộ ở `components/bidaflow-app.tsx`, `lib/live-sync.ts` và `tests/live-dashboard.test.mjs`; thay đổi này được đưa vào branch `feat/ui-ux-newest-update`.
- Môi trường: Windows, Playwright Chromium, Worker build chạy bằng Wrangler và D1 local cách ly; tài khoản và dữ liệu test được tạo riêng, D1 tạm được dọn sau chạy.
- Lỗi quan sát trước sửa: sau SERVICE kết thúc phiên, CASHIER có thể vẫn thấy trạng thái bàn cũ quá 15 giây khi `/api/app` chậm và lượt poll kế tiếp bị bỏ qua vì request đang chạy.
- Sửa: poll trang đang hiển thị mỗi 5 giây; nếu một lượt poll bị bỏ qua, lập lịch đúng một lượt cập nhật ngay khi request hiện tại kết thúc. Force refresh và logout hủy lượt chờ; vẫn giữ guard chống phản hồi cũ ghi đè dữ liệu mới.

| Kiểm tra | Kết quả |
| --- | --- |
| `pnpm exec tsc --noEmit --incremental false` | PASS |
| `pnpm lint` | PASS |
| `pnpm build` | PASS |
| `pnpm test` | 277/277 PASS |
| `BIDAFLOW_GK_RC_UAT=1 node scripts/with-local-wrangler.mjs scripts/ready-acceptance.mjs` | 10/10 nghiệp vụ, 10/10 browser chính, 30/30 GK browser PASS; `UI-service-warehouse-cashier-chain` thấy bàn sẵn sàng sau 6.138 giây, 0 page errors |
| `node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs` | 9/9 PASS |
| `pnpm test:ux` | 13/13 PASS trên `pnpm dev` sau khi test chờ phản hồi `/api/app` trước khi kiểm tra UI; một lần chạy trước đó có 12/13 do client chưa nạp xong khi bắt đầu assertion 8 giây |
| `pnpm exec playwright test --config playwright.config.ts -g 'WRAPPER-390'` | 1/1 PASS tại 390px; desktop 1440px đã nằm trong GK UAT và `pnpm test:ux` |

Bằng chứng chạy local: `outputs/bf-ready/run-EKCNZ7/acceptance.json`, `browser-results.json`, `gk-rc/browser.json` (được gitignore vì chứa fixture và đường dẫn cục bộ). Remote staging D1, SePay sandbox thật và phê duyệt nghiệp vụ không thuộc lần chạy này.
