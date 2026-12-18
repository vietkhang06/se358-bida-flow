# Nghiệm thu UI/UX theo BidaFlow Preview v8

## Phạm vi và nguồn

- Mẫu chốt: `D:\Personal\Downloads\BidaFlow_UIUX_Handoff_v1.zip` → `reference/BidaFlow_UIUX_Preview_v8.html` và `BidaFlow_UIUX_MASTER_PROMPT.md`.
- Làm trên branch `feat/uiux-handoff-v8` trong thư mục dự án chính. Các thay đổi UI-LIVE-001 đã có trước đó được giữ nguyên.
- Ứng dụng thật vẫn lấy bàn, phiên, giá, KPI và quyền từ API/D1. Không sao chép số liệu và role switch giả từ HTML.

## Màn hình, quyền và cách kiểm tra

| Màn | Điều kiện hiện ở menu | Kiểm tra chức năng |
| --- | --- | --- |
| Sơ đồ bàn | `TABLES_VIEW` | Bốn nhóm trạng thái, lọc/tìm, mở/tạm dừng/chuyển/kết thúc phiên theo quyền |
| Đặt bàn | `RESERVATIONS_MANAGE` hoặc `SESSIONS_MANAGE` | Tạo, xác nhận, nhận bàn, chống trùng |
| Order & phục vụ | `ORDERS_MANAGE` | Thêm món, phục vụ, tồn kho |
| Khách hàng | `CUSTOMERS_MANAGE` hoặc `MEMBERSHIPS_MANAGE` | Hồ sơ và hội viên |
| Hóa đơn | `INVOICES_VIEW` | Lập, thanh toán, phiếu, đối soát/REVIEW |
| Kho hàng | `INVENTORY_MANAGE` | Nhập, xuất, kiểm kê, cảnh báo |
| Ca làm việc | `SHIFTS_MANAGE` hoặc `SHIFTS_HISTORY` | Mở/chốt ca, thu chi tiền mặt |
| Báo cáo | `REPORTS_VIEW` | KPI thực, lọc ngày/timezone, xuất |
| Quản trị | Một trong các quyền quản trị tài khoản, bàn, giá, sản phẩm, hội viên | Tabs và form cấu hình |
| Nhật ký | `AUDIT_VIEW` | Đọc sự kiện, lọc |
| Hồ sơ | Người dùng đã đăng nhập | Sửa tên/số điện thoại, upload ảnh riêng, đổi mật khẩu, đăng xuất có xác nhận |

## Thay đổi

- `app/globals.css`: token nền ngà/sage/coral, typography Manrope/DM Sans, board bốn cột, responsive, reduced motion; giữ CSS in.
- `components/bidaflow-app.tsx`: sidebar 264 px sáng, header, thẻ tài khoản, board theo trạng thái thật, khối tổng quan từ API, hồ sơ theo mẫu, xác nhận đăng xuất. Các action và guard permission hiện có được giữ.
- `components/reports-view.tsx`: cột biểu đồ có bề rộng tối đa để một ngày dữ liệu không phủ kín biểu đồ; màu tiền bàn/dịch vụ theo sage/coral của mẫu.
- `app/api/profile/avatar/route.ts`, `db/schema.ts`, `drizzle/0008_user_avatars.sql`: ảnh đại diện riêng theo `user_id`, PNG/JPEG/WebP, tối đa 1 MB, kiểm tra magic bytes, origin và session; GET private/no-store. Không sửa email/role từ hồ sơ.
- `scripts/e2e-d1.mjs`: xác minh upload/đọc lại ảnh trên D1 và chụp 35 ảnh từ Worker thật. `tests/ux` kiểm tra board responsive, menu mobile, 5 vai trò và đăng xuất lỗi mạng.
- Logo trong kit và `public/brand-logo.webp` đã có cùng SHA-256; giữ ảnh gốc người dùng cung cấp.

## Bằng chứng thị giác

`evidence/` chứa cặp `reference-*` và `app-*` ở 1440×900, 390×844 cho 11 màn, cùng màn đăng nhập. Ảnh sản phẩm được chụp trên Worker + D1 local tách riêng, bằng tài khoản QA và dữ liệu thử được dọn sau test. Bộ 33 ảnh tablet/desktop/mobile đầy đủ nằm trong `.sites-runtime/uiux-handoff-v1/screens/d1/` của máy chạy; tái tạo bằng lệnh dưới đây.

| Mục | Mẫu | Ứng dụng thật | Nhận xét |
| --- | --- | --- | --- |
| Board desktop | [mẫu](evidence/reference-desktop-tables.png) | [thật](evidence/app-desktop-tables.png) | Sidebar, header, màu, bốn nhóm khớp; card thật có thêm action phiên và giá cấu hình. |
| Board mobile | [mẫu](evidence/reference-mobile-tables.png) | [thật](evidence/app-mobile-tables.png) | Board xuất hiện trong màn đầu; bộ lọc thật chiếm thêm chỗ nhưng không cuộn ngang toàn trang. |
| Hồ sơ desktop | [mẫu](evidence/reference-desktop-profile.png) | [thật](evidence/app-desktop-profile.png) | Thẻ ảnh trái, thông tin/bảo mật phải; ảnh test 1px trong suốt nên nhìn thấy nền fallback. |
| Hồ sơ mobile | [mẫu](evidence/reference-mobile-profile.png) | [thật](evidence/app-mobile-profile.png) | Xếp một cột, điều khiển đủ chạm và không bị panel sidebar che sau điều hướng. |
| Báo cáo desktop | [mẫu](evidence/reference-desktop-reports.png) | [thật](evidence/app-desktop-reports.png) | Biểu đồ sage/coral từ doanh thu PAID thật; chỉ có một cột vì dữ liệu test có một ngày giao dịch. |
| Đăng nhập desktop | [mẫu](evidence/reference-desktop-auth.png) | [thật](evidence/app-desktop-auth.png) | Mẫu chỉ có nút vào bản demo; ứng dụng có form và xác thực thật, nên bố cục khác để phục vụ đăng nhập. |

Khác biệt có chủ đích: biểu đồ “Lượt khách trong tuần” của HTML dùng số giả và API hiện chưa có chuỗi lượt khách theo ngày, nên sản phẩm hiển thị bốn chỉ số thực. Bộ chọn role của mẫu chỉ mô phỏng, sản phẩm dùng tài khoản/permission thật. Giới hạn ảnh 1 MB thấp hơn 2 MB của mẫu để phù hợp lưu base64 trong D1 (giới hạn giá trị/hàng 2 MB). Thẻ bàn thật hiển thị action nghiệp vụ nên cao hơn thẻ minh họa. Không tuyên bố khớp từng pixel.

## Kết quả kiểm tra

| Lệnh/case | Kết quả |
| --- | --- |
| `pnpm exec tsc --noEmit --incremental false` | PASS |
| `pnpm lint` | PASS |
| `pnpm build` | PASS |
| `pnpm test` | 277/277 PASS |
| `pnpm test:ux` qua `PLAYWRIGHT_SKIP_SERVER=1`, `PLAYWRIGHT_BASE_URL=http://127.0.0.1:8174` | 22/22 PASS trên Chromium local, gồm auth, responsive, 5 vai trò và lỗi mạng. |
| `node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs` | 10/10 bước PASS trên Worker + D1 local tách riêng; gồm đăng nhập, quyền, nghiệp vụ, upload ảnh >256 KiB và từ chối >1 MiB, đọc lại ảnh, đăng xuất. Ảnh màn hình đối chiếu nằm trong `evidence/` và `login-redesign/`. |

Không thử remote Cloudflare D1 hoặc production. Chưa có UAT trên thiết bị thật và chưa xác nhận pixel matching tuyệt đối; các mục này cần theo dõi riêng.

## D1 local và cách chạy lại

Đã backup D1 local bằng SQLite backup API vào `.sites-runtime/uiux-handoff-v1/local-d1-before-avatar.sqlite` (file ignored, không đưa tài khoản vào Git), sau đó chạy migration `0008` trên `.wrangler/state`. Migration chỉ thêm bảng `user_avatars`; dữ liệu hiện có giữ nguyên. Trước khi áp dụng ở staging/production, backup D1 đích và chạy migration một lần. Muốn khôi phục dữ liệu cần dùng backup D1 trước migration; `DROP TABLE user_avatars` sẽ làm mất toàn bộ ảnh đã tải, vì vậy không có bước rollback tự động.

```powershell
pnpm dev
# Nếu đã có dev server trong repo, dùng URL nó báo (mặc định 8174).
$env:PLAYWRIGHT_SKIP_SERVER='1'
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8174'
pnpm test:ux
pnpm build
$env:BIDAFLOW_E2E_SCREENSHOTS_DIR='.sites-runtime/uiux-handoff-v1/screens/d1'
node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs
```

Với D1 local đã có sẵn và chưa chạy migration:

```powershell
node node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0008_user_avatars.sql
```
