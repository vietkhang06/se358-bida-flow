# Nghiệm thu màn đăng nhập theo mockup được chọn

## Kết quả giao diện

- [Desktop 1440×900](login-desktop.png): hai cột, nền kem/sage, logo thật, tiêu đề, mô tả, ba thẻ thông tin và form đăng nhập. Có bi số 9 CSS với ba dư ảnh mờ, chạy một lần 820 ms.
- [Mobile 390×844](login-mobile.png): form một cột, logo trên form; ẩn phần giới thiệu và bi để ưu tiên thao tác.
- Form đăng nhập vừa màn hình ở 1440×900, 1366×768, 1024×768, 390×844 và 390×667; form đăng ký dài vẫn được cuộn khi cần. Biểu tượng tab và manifest dùng `public/brand-logo.webp` cùng logo của giao diện.
- Khối thông báo xanh ở cuối form đã xóa hoàn toàn. Ba số `12 / 47 / 5` của mẫu không có nguồn dữ liệu được xác minh, nên đổi thành ba nhóm chức năng thật: bàn/đặt chỗ, order/hóa đơn, kho/báo cáo.
- Form dùng API login/register hiện có; lỗi xác thực ở gần nút gửi với `role="alert"`, lỗi mạng bằng tiếng Việt, nút bị khóa khi đang xử lý; `prefers-reduced-motion` tắt motion trang trí.

## Kiểm tra đã chạy

| Lệnh / case | Kết quả |
| --- | --- |
| `pnpm exec tsc --noEmit --incremental false` | PASS |
| `pnpm lint` | PASS |
| `pnpm build` | PASS |
| `PLAYWRIGHT_SKIP_SERVER=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:8174 pnpm test:ux` | 22/22 PASS trên Chromium local sau khi bổ sung case vừa chiều cao màn hình và favicon. |
| Browser tests `auth-redesign.spec.ts` và `sg1b-103-104-roles-brand.spec.ts` sau chỉnh viewport/favicon | 11/11 PASS, gồm năm kích thước màn hình và manifest/favicon mới. |
| `node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs` | 10/10 PASS trên Worker+D1 local, gồm admin login/sai mật khẩu, invitation một lần, RBAC và logout. |
| E2E avatar sau tăng giới hạn | PASS: ảnh PNG hợp lệ trên 256 KiB upload và đọc lại đúng byte từ D1; ảnh trên 1 MiB nhận 413. |
| Impeccable `detect --json --changed` | 5 cảnh báo: ba viền trạng thái card thuộc board đã có, một đường cong bi CSS và bảng màu đã được chọn; kiểm tra theo ngữ cảnh, không phải lỗi chức năng của form. |

## Điểm khác mockup và giới hạn

- Mockup có sẵn email mẫu và viền focus ở ô email; ứng dụng thật để ô trống, focus chỉ xuất hiện khi người dùng chuyển đến ô, tránh gợi ý tài khoản thật.
- Mockup có thẻ số `12 / 47 / 5` và khối bảo mật xanh. Theo yêu cầu, cả hai đã được thay đổi/xóa.
- Bi số 9 được dựng CSS thay vì ảnh 3D; hình khối và bóng có khác biệt nhỏ. Không dùng ảnh mockup làm nền.
- Kiểm thử trình duyệt dùng Chromium local; E2E D1 là môi trường local tách riêng. Chưa xác nhận trên D1 remote hoặc thiết bị vật lý.
- Ảnh đại diện hồ sơ hiển thị 112 px thay vì 96 px, giới hạn file tăng từ 256 KiB lên 1 MiB ở cả UI và API. Giới hạn này tránh vượt trần 2 MB cho một giá trị/hàng D1 sau khi mã hóa base64; xem [Cloudflare D1 limits](https://developers.cloudflare.com/d1/platform/limits/).
