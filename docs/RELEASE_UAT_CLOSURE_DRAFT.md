# Chuẩn bị phát hành, UAT và bàn giao M9 — SG1B-116/117

Tình trạng ngày 14/12/2026. Chưa đóng băng RC, chưa chạy UAT và chưa có chữ ký nghiệm thu. Mốc kế hoạch 17/12 UAT, 18/12 tài liệu và 20/12 bàn giao. Mọi kết quả UAT bên dưới là NOT_RUN.

## Cổng RC và quyết định Go/No-Go

- [ ] #67 được reviewer độc lập duyệt và maintainer hợp nhất. Gia Khang đồng bộ #68 với main sau đó, xác nhận diff GK-RC, xử lý review drain và đối chiếu AC. Chạy lại CI, D1 và browser rồi xin review độc lập #68.
- [ ] Chốt một SHA sau khi phụ thuộc được tích hợp. Ghi phiên bản lockfile, bản Worker, D1 binding/migration, URL staging, timezone báo cáo, phiên bản SRS và bộ dữ liệu đã được duyệt.
- [ ] CI, regression D1/Worker, backup/restore tách biệt và browser đạt trên SHA đó. Kiểm thử tích hợp được đặt lịch với dữ liệu staging và quy tắc tiền/đặt bàn/tồn kho đã được owner duyệt.
- [ ] Có năm tài khoản thử, mỗi vai trò một người hoặc phiên được ghi nhận. Có người ký UAT, chủ môi trường, đầu mối xử lý sự cố và phương án rollback có phê duyệt.

**Go** khi hoàn thành các cổng trên, không còn lỗi nghiêm trọng hoặc sai lệch tiền/tồn/RBAC, và người có thẩm quyền ký dựa trên evidence. **No-Go** khi còn dependency, sai lệch giao dịch, quyền truy cập sai, thiếu backup có thể khôi phục, thiếu oracle nghiệp vụ hoặc thiếu quyết định nghiệm thu. Ngoại lệ thấp hơn cần phạm vi, owner, hạn và chấp thuận có dẫn chứng.

## Năm vai trò và ca nghiệm thu

Ma trận là cấu hình mặc định từ lib/server.ts, cần xác nhận lại trên staging với quyền thực tế. A là cho phép, D là từ chối. Thử giao diện và gọi thao tác phía server; quyền xem không cấp quyền ghi.

| Thao tác | ADMIN | MANAGER | CASHIER | SERVICE | WAREHOUSE |
| --- | --- | --- | --- | --- | --- |
| Xem bàn và vận hành phiên, ghi order | A | A | A | A | D |
| Quản lý đặt bàn | A | A | A | D | D |
| Xem hóa đơn | A | A | A | A | D |
| Ghi hóa đơn, thu tiền, thao tác QR nội bộ | A | A | A | D | D |
| Mở/đóng ca | A | A | A | D | D |
| Danh mục sản phẩm và nghiệp vụ kho | A | A | D | D | A |
| Báo cáo và cấu hình tài khoản | A | A | D | D | D |

| Ca | Vai trò, thao tác và kỳ vọng | Kết quả |
| --- | --- | --- |
| M9-01 Phiên và RBAC | Năm vai trò đăng nhập, refresh, logout rồi gọi lại endpoint bảo vệ. Phiên hết hạn được từ chối, Bảng quyền đối chiếu cả A/D; thử gọi từ Origin khác. | NOT_RUN |
| M9-02 Bàn/đặt chỗ | CASHIER đặt, xác nhận và nhận bàn; thử trùng lịch, bàn bảo trì và hai client mở cùng phiên. Chỉ có một phiên hoạt động, client thua nhận conflict rồi refresh. | NOT_RUN |
| M9-03 Phiên và bảng giá | SERVICE/CASHIER tạm dừng, tiếp tục, chuyển và kết thúc qua ranh giới giá; so từng đoạn với bảng giá và quy tắc làm tròn được duyệt. | NOT_RUN |
| M9-04 Order và tồn | WAREHOUSE nhập tồn; SERVICE tạo món, cập nhật và thử phục vụ đồng thời. Tồn trừ một lần, giá snapshot giữ nguyên, món hủy không vào hóa đơn. | NOT_RUN |
| M9-05 Hóa đơn và thu | CASHIER lập hóa đơn, trả một phần CASH rồi QR Sandbox; kiểm tra PENDING, callback, reload, retry và cancel race trên hai browser. Đối chiếu sổ, số dư và điểm trực tiếp. | NOT_RUN |
| M9-06 Ca và báo cáo | CASHIER mở/chốt ca; MANAGER kiểm KPI theo timezone và phạm vi ngày. Ca phản ánh tiền mặt; QR chỉ vào sổ. So tổng theo dữ liệu đầu vào đã chốt. | NOT_RUN |
| M9-07 Mobile và hỗ trợ | Năm vai trò, viewport 320/375/768/1024/1440, Tab, Escape, focus, phản hồi lỗi và retry. Ghi trường hợp tác vụ bị che/tắc và ảnh đã che dữ liệu. | NOT_RUN |

### RTM và hồ sơ mỗi ca

Đối chiếu [RTM 47 dòng](PM_UC_SOURCE_RECONCILIATION.csv) và [nhóm UC](USE_CASE_COVERAGE.md). Trên main có UC01–UC47 và cả 47 dòng đang PENDING_SRS_AND_TRACKER. Các nhóm tài khoản, bàn, phiên, đặt bàn, bảng giá, order, hội viên, hóa đơn, kho, ca và báo cáo có ca dự thảo bên trên. UC46–47 mới có nhóm kiểm soát hệ thống. Chưa xác minh từng ID, actor và AC với SRS chính thức. PM cung cấp bản SRS được duyệt và tracker, sau đó liên kết từng dòng với phiên bản/mục SRS, AC, owner, testcase và evidence trước khi tính độ phủ.

Mỗi bằng chứng lưu ID ca/UC/AC, SHA và CI, staging URL, migration, ngày giờ GMT+7, người chạy, vai trò, dữ liệu thử đã che, bước, expected có nguồn, actual, trạng thái, log/ảnh/SQL được phép chia sẻ. Phiếu lỗi ghi ID, severity, SHA, môi trường, bước tái hiện, expected/actual, ảnh/log đã che, owner, hạn, trạng thái, kết quả retest và quyết định. Tách UNIT/D1_MOCK/D1_LOCAL/BROWSER_MOCK/STAGING/SANDBOX_REAL/UAT.

## Bàn giao vận hành và PM

1. Chủ môi trường kiểm tra SHA đang chạy, binding, health, lỗi 401/403/5xx, tỷ lệ IPN REVIEW/FAILED, độ trễ PENDING và sai lệch hóa đơn–sổ–ca. Ngưỡng, chu kỳ và kênh cảnh báo PENDING phê duyệt. Hằng ca, thu ngân/manager đối chiếu CASH, giao dịch ngoài và báo cáo.
2. Khi có bất thường, ghi giờ, môi trường, SHA, mã đơn/hóa đơn đã che, lỗi, ảnh hưởng và owner. Bảo toàn audit/ledger, đối soát trước retry hoặc điều chỉnh. Payment owner quyết định xử lý nghiệp vụ; operator kiểm tra Worker/D1 và gọi người phê duyệt trước rollback. Không chỉnh trực tiếp trạng thái hoặc ghi lại giao dịch để đối phó lỗi.
3. Backup theo [runbook D1](D1_MIGRATION_BACKUP_RECOVERY.md). Xác nhận đúng môi trường, database và migration, lưu mốc và bản xuất trong kho hạn chế quyền, kiểm tra hash và thử restore trên D1 cô lập. Đối chiếu bảng, FK, integrity, số dòng và tổng tiền/tồn; chạy smoke. Ghi thời điểm, người chạy, RPO/RTO đo được, kết quả và phê duyệt. Thông số RPO/RTO, retention, owner có quyền restore và lần diễn tập staging còn PENDING.
4. Chỉ mục evidence PM gồm [#66](https://github.com/vietkhang06/se358-bida-flow/pull/66), [#67](https://github.com/vietkhang06/se358-bida-flow/pull/67), [#68](https://github.com/vietkhang06/se358-bida-flow/pull/68), [đánh giá thanh toán](qa/PAYMENT_SECURITY_REVIEW.md), RTM, ma trận UAT, log backup và change register. Nơi lưu canonical, quyền truy cập, chi phí và giờ thực tế PENDING. PM đối chiếu planned/actual theo bằng chứng và dùng [quy trình WBS/change](PM_WBS_CHANGE_CONTROL.md) nếu đổi mốc/phạm vi. Không sửa baseline lịch sử khi cập nhật actual.

| Risk / Change cần đối chiếu | Đầu mối và điều kiện đóng |
| --- | --- |
| R1 Phụ thuộc #67/#68 làm trễ RC | PM và maintainer theo dõi approval, diff sau đồng bộ, SHA hợp nhất. |
| R2 Staging/hosted Sandbox và sổ chưa xác minh trên RC | Chủ staging và Vạn Khải, theo SG1B-123–126; ghi replay, số dư, receipt và backup evidence. |
| R3 Thiếu SRS/AC được duyệt hoặc chữ ký | PM cung cấp tài liệu; Gia Khang điều phối kiểm thử; người nghiệm thu PENDING. |
| C1 Nếu dời 17/12, 18/12 hoặc 20/12 | Ghi yêu cầu thay đổi, tác động phụ thuộc, giờ/chi phí có nguồn, quyết định và người duyệt. Trạng thái PENDING khi chưa có quyết định. |

**Chữ ký PENDING** gồm reviewer độc lập, chủ staging, người phê duyệt RC, người nghiệm thu UAT, PM bàn giao và người nhận vận hành. Ghi tên, vai trò, quyết định, ngày giờ và link bằng chứng khi có. Chưa thực hiện deploy, UAT hay đóng dự án.
