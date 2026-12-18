# Chuẩn bị phát hành, UAT và bàn giao M9 — SG1B-116/117

Tình trạng cập nhật 18/12/2026. Chưa đóng băng RC, chưa chạy UAT chính thức và chưa có chữ ký nghiệm thu. Mốc kế hoạch 17/12 UAT, 18/12 tài liệu và 20/12 bàn giao. Kết quả kỹ thuật local được tách riêng khỏi staging/UAT; không dùng thay thế phê duyệt.

## Bằng chứng kỹ thuật hiện tại — candidate local

- Nhánh `feat/sg1b-final-release-hardening`; upstream `origin/main` tại `d8fcd9e9e6e7423d9d930baf4c091817dad3239e`; candidate tích hợp đã kiểm tra tại `0e82ce8c7227fa01f26f549882b116dce9a9910b` (Node v24.15.0, pnpm 11.25.0; dependency tree có sẵn). Merge thường đưa PR #71–#73 vào nhánh; xung đột duy nhất là Drizzle journal. Giữ `0006_webhook_reconciliation_safety.sql` nguyên trạng và chuyển migration UC40 thành `0007_shift_cash_movement_idempotency.sql`; migration rehearsal xác nhận thứ tự 0000–0007.
- `scripts/verify-pm-platform.mjs --strict`: PASS, 46 action/permission, 47 hàng UC provisional. Hàng UC vẫn chưa đối soát SRS/tracker có thẩm quyền.
- Lint, TypeScript (`tsc --noEmit --incremental false`) và build: PASS trên candidate SHA nêu trên.
- Unit: 277/277 PASS, 43 suite. UC40 bao gồm RBAC/owner/open-shift/input, replay đồng thời, hai khoản chi cạnh tranh, chốt ca cạnh tranh và rollback khi audit lỗi.
- D1 HTTP E2E: 9/9 PASS trên Worker/D1 local disposable, có UC40; SQLite migration/backup/restore PASS; Workerd/D1 upgrade và restore PASS qua 0000–0007 (39 bảng, 0 orphan FK, `integrity_check=ok`).
- Playwright Chromium: 13/13 PASS; acceptance D1 năm vai trò và UI: tất cả case báo PASS, gồm role matrix, hai client, order/kho/ca/hóa đơn/báo cáo và backup/restore local. Report của harness ghi `dirty=true` vì file JSON evidence rehearsal được cập nhật trong lần chạy; source code giữ nguyên SHA candidate. Đây không phải UAT chính thức.
- `git diff --check`: PASS. Không có kết quả staging, hosted SePay Sandbox hoặc formal UAT trong phiên này. Không suy ra các gate ấy từ mô phỏng local.
- Evidence Workerd/D1 được cập nhật tại [`wrangler-local-d1-rehearsal.json`](qa/evidence/BK-RC-05/wrangler-local-d1-rehearsal.json). Evidence acceptance tạm chỉ nằm trong `%TEMP%` và đã được harness dọn sau chạy.

**Đánh giá kỹ thuật:** CONDITIONAL GO cho review/CI của PR UC40; NO-GO cho phát hành hoặc tuyên bố UAT đến khi staging theo đúng SHA, Hosted SePay Sandbox (nếu nằm trong scope), owner quyết định chính sách nghiệp vụ còn PENDING và người nghiệm thu ký. PR chưa được tạo/push do GitHub CLI không xác thực được tài khoản `vietkhang06`; Jira chưa cập nhật vì cùng blocker truy cập. Bản mô tả PR/Jira cần đính kèm sau khi khôi phục xác thực, không đánh dấu ticket DONE từ bằng chứng này.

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
