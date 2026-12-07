# SG1B-111 (`BF-READY-09`) — Truy vết 47 Use Case & Điều kiện Bàn giao

> **Trạng thái nghiệm thu: `PENDING` (chờ SRS chính thức, dữ liệu Jira chi tiết, môi trường staging & sign-off `SG1B-101`).**
> Tài liệu này tổng hợp truy vết kỹ thuật giữa 47 mã Use Case trong [PM_UC_SOURCE_RECONCILIATION.csv](PM_UC_SOURCE_RECONCILIATION.csv), ma trận quyền 5 vai trò (`ADMIN`, `MANAGER`, `CASHIER`, `SERVICE`, `WAREHOUSE`), bộ test tự động và các điểm còn chờ xác nhận trước UAT (17/12/2026) và bàn giao (20/12/2026).

## 1. Sổ các mục cần xác nhận (Decision / Blocker Register)

| Mục cần xác nhận | Nguồn hiện có | Điểm chưa rõ | Phương án tạm thời | Người / ticket cần xác nhận | Ảnh hưởng nghiệm thu |
|---|---|---|---|---|---|
| Tên chính thức, actor & AC của 47 UC (`UC01`–`UC47`, đặc biệt `UC46`/`UC47`) | [USE_CASE_COVERAGE.md](USE_CASE_COVERAGE.md), [PM_UC_SOURCE_RECONCILIATION.csv](PM_UC_SOURCE_RECONCILIATION.csv) | Chưa có file SRS chính thức & export Jira trong repo | Giữ `Reconciliation_state = PENDING_SRS_AND_TRACKER`, chỉ ánh xạ kỹ thuật tới action/test | PM / Chủ trì SRS (`SG1B-40`, `SG1B-111`) | Chưa thể chuyển trạng thái nguồn sang `VERIFIED` |
| Chính sách retention `audit_logs` production (`retentionDays`, múi giờ, ngoại lệ, sao lưu, lịch Cron) | [RUNBOOK_AUDIT_RETENTION.md](RUNBOOK_AUDIT_RETENTION.md) | Chưa có số ngày và lịch chạy chính thức được duyệt | Mặc định `dryRun: true`, không bật Cron production | PM / Admin hệ thống (`SG1B-6`) | Rollout retention production giữ `BLOCKED` |
| Hạ tầng Staging D1 & URL nghiệm thu | [BF-QA-02-real-d1-e2e.md](qa/ja-gnahk/BF-QA-02-real-d1-e2e.md) | Chưa có Cloudflare staging D1 binding & URL staging | Chạy kiểm thử cục bộ trên D1 mock + Playwright | Nhóm release / UAT (`SG1B-101`, `SG1B-110`) | Chưa đủ điều kiện ký UAT staging |
| Nghiệp vụ & sửa lỗi ngoài phạm vi M01 (hóa đơn/kho/phiên/thanh toán) | Repo `main` (`b9fa66f`) | Theo phân công thuộc Gia Khang (`SG1B-105/106`) & Zikenic (`SG1B-107/108/109`) | Chỉ ghi nhận truy vết, không tự sửa module ngoài phạm vi M01 | Gia Khang (`SG1B-105/106`), Zikenic (`SG1B-107/108/109`) | Cần kiểm tra hợp nhất ở `SG1B-110` |

## 2. Ma trận tổng hợp 47 UC theo phân hệ & bằng chứng thực thi

- **Tổng số dòng UC trong ma trận**: `47` (`UC01`–`UC47`) — chi tiết từng dòng xem [PM_UC_SOURCE_RECONCILIATION.csv](PM_UC_SOURCE_RECONCILIATION.csv).
- **Trạng thái nguồn**: `0 VERIFIED` / `47 PENDING_SRS_AND_TRACKER` (do thiếu tài liệu SRS gốc).
- **Trạng thái thực thi kiểm thử kỹ thuật (`UNIT/MOCK` & `UI_FIXTURE`)**: `47/47` có ánh xạ tới test suite cụ thể đang `PASS` trên `fix/sg1b-104-rbac-session` và `feat/sg1b-103-brand-role-ui`.
- **Trạng thái nghiệm thu chính thức (`SG1B-101` / `SG1B-111`)**: `PENDING` (chờ SRS + Staging D1 + UAT sign-off).

## 3. Điều kiện bàn giao (Release Gate Checklist)

- [x] `node scripts/verify-pm-platform.mjs --strict` — PASS (45 action, 47 UC rows, PR template)
- [x] `pnpm lint` — PASS
- [x] `pnpm exec tsc --noEmit --incremental false` — PASS
- [x] `pnpm test` — PASS (197/197 tests, 34 suites)
- [x] `pnpm build` — PASS
- [x] `pnpm test:ux` — PASS (12/12 Playwright tests, 5 vai trò × 5 viewport `320/375/768/1024/1440px`)
- [ ] Đối chiếu SRS chính thức & Jira AC cho `UC01`–`UC47` — **PENDING**
- [ ] Kiểm thử trên Cloudflare D1 Staging (`D1_REMOTE_STAGING` / `BROWSER_STAGING`) — **BLOCKED** (chưa cấp môi trường staging)
- [ ] Ký biên bản UAT (`SG1B-101`) & duyệt release (`SG1B-110`) — **PENDING**
