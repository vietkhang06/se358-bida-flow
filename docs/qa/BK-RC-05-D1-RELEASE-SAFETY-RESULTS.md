# [BK-RC-05] D1 Migration / Backup / Restore & Payment Release Safety — Deliverables & Evidence

- **Owner:** Bùi Vạn Khải (`Zikenic`) · **Epic:** `SG1B-112` · **Priority:** `P0` · **Due:** `2026-12-18 (GMT+7)`
- **Liên quan / Phụ thuộc:** `SG1B-101`, `SG1B-110`, `BK-RC-02/03/04`, `VK-RC-04`
- **Branch:** `feat/bk-rc-05-d1-release-safety` (base `main` @ `7c79bbf`)
- **Trạng thái Staging / Production:**
  - `UNIT/MOCK`, `D1 LOCAL`, và **`REMOTE CLOUDFLARE D1 (cô lập trên tài khoản Zikenic)`**: **PASS** *(số đo thời gian thao tác trong diễn tập cô lập quy mô thử nghiệm: Time Travel Rollback **`2.856s`**, Two-Stage SQL Restore **`7.547s`**; không suy rộng thành Production RTO/SLA)*.
  - `TEAM STAGING` (`bidaflow-staging-db` thuộc tài khoản Cloudflare `vietkhang06`) & `UAT` / Production: **`BLOCKED` / `NOT_RUN`** — không tự đụng vào staging chung khi chưa được chủ môi trường cấp quyền/duyệt và chưa merge RC SHA cuối; **không coi diễn tập cô lập là production-ready**.

---

## 1. Deliverables đã hoàn thiện
1. **D1 Migration Plan, Checksums & Enhanced Rehearsal (`scripts/rehearse-d1.mjs`):**
   - Diễn tập nâng cấp từ snapshot dữ liệu cũ (`0000..0003`) -> schema payment mới (`0004_payment_request_intent.sql`, `0005_sepay_payment_requests.sql`, và tự động bao phủ mọi file `0006+` khi merge).
   - Xác minh tương thích ngược (`payments.requested_amount IS NULL` trên giao dịch cũ không mất/sai dữ liệu), bảo toàn tổng tiền (`invoices`, `payments`, `shift_cash_movements`, `memberships.points`), kiểm tra ràng buộc `UNIQUE` & `CHECK` sau phục hồi, và quét kiểm tra 0 rò rỉ secret trong bản backup SQL.
   - Manifest JSON Pre-Migration / Pre-Backup / Post-Restore kèm SHA-256 checksum từng migration: [`docs/qa/evidence/BK-RC-05/sqlite-rehearsal-manifest.json`](evidence/BK-RC-05/sqlite-rehearsal-manifest.json).
2. **Real Local Wrangler D1 Backup/Restore Rehearsal (`scripts/rehearse-wrangler-d1.mjs`):**
   - Thực thi thật `wrangler d1 execute --local` (`0000..0003` -> seed dữ liệu cũ -> `0004..0005` -> seed `payment_requests` `PENDING`) -> `wrangler d1 export --local --no-data` + `--no-schema` -> restore vào thư mục D1 cô lập -> đối chiếu 100% bảng, dòng, tổng tiền, FK mồ côi = 0, `PRAGMA integrity_check = ok`, `PRAGMA foreign_key_check = 0`.
   - Phát hiện & khắc phục 2 điểm thực nghiệm quan trọng trên Wrangler 4.92 / Cloudflare D1 trong Runbook:
     * `wrangler d1 export --local` dùng `--cwd` (không nhận `--persist-to`) và cần tách 2 pha `--no-data` + `--no-schema` để tránh lỗi `no such table: main.users` khi khôi phục vào DB rỗng.
     * Cloudflare D1 SQLite authorizer chặn `PRAGMA integrity_check` qua API (`SQLITE_AUTH`), nên kiểm tra integrity phải chạy trên bản SQLite cục bộ/export kết hợp đối chiếu manifest SQL trên remote D1.
   - Evidence JSON: [`docs/qa/evidence/BK-RC-05/wrangler-local-d1-rehearsal.json`](evidence/BK-RC-05/wrangler-local-d1-rehearsal.json).
3. **Post-Restore Webhook Replay & Crash-Recovery Test (`tests/bk-rc-05-d1-release-safety.test.mjs`):**
   - Mount thẳng database **đã phục hồi** vào handler `POST /api/payments/sepay/ipn`:
     * Replay IPN của giao dịch đã `PAID` trước backup (`BF-REHEARSE-PAID`, `tx-paid-before-backup`) -> trả `200 deduplicated: true`, **0** payment/loyalty/cash movement trùng.
     * Tất toán IPN cho yêu cầu `PENDING` tồn tại xuyên qua backup/restore (`BF-REHEARSE-PENDING`, `80.000 ₫`) -> ghi đúng **1** payment + cộng đúng **1** lần điểm (`+8`), retry tiếp theo trả `200 deduplicated: true`.
4. **Real Remote Cloudflare D1 Isolated Drill (`scripts/rehearse-cloudflare-remote.mjs`):**
   - Thực thi trực tiếp trên **Cloudflare Remote D1 thực tế** (2 DB cô lập trên tài khoản `Zikenic`, không chạm `bidaflow-staging-db` của `vietkhang06`):
     * Nâng cấp từ snapshot cũ (`0000..0003`) sang `0004..0005` trên Remote D1 -> 0 mất dữ liệu, `legacy_req_amt = null`.
     * Xuất backup 2 pha `--remote --no-data` + `--no-schema` (`8.736 ms`, có SHA-256 checksum).
     * Phát hiện & khắc phục lỗi thực tế **chỉ xảy ra trên Remote Cloudflare D1**: `wrangler d1 execute --remote --file` từ chối thứ tự bảng chữ cái trong file `--no-schema` với `SQLITE_CONSTRAINT_FOREIGNKEY`; xây dựng tiện ích fail-closed theo đồ thị FK trực tiếp từ schema (`scripts/d1-restore-order.mjs`, kiểm tra cú pháp đa dòng, chặn bảng/câu lệnh lạ) và đồng bộ hướng dẫn copy-chạy trực tiếp trong `docs/D1_MIGRATION_BACKUP_RECOVERY.md` §4.2 -> phục hồi sang Remote Recovery D1 thành công (`7.547 ms` trong diễn tập cô lập), khớp 100% 38 bảng / 260.000 ₫ / 26 điểm / 0 FK mồ côi.
     * Diễn tập **Cloudflare D1 Time Travel Rollback thực tế**: ghi lỗi giả lập `points = 999999` -> chạy `wrangler d1 time-travel restore --bookmark=...` -> quay lại chuẩn `points = 26` với **RTO `2.856 ms`**.
     * Xác minh trực tiếp các ràng buộc `UNIQUE` (`payments.idempotency_key` & `payment_requests.provider_transaction_id`) trên Remote Recovery D1 đều chặn trùng, và chạy `PRAGMA integrity_check = ok` / `foreign_key_check = 0` trên đúng bản dump xuất từ Remote D1; dọn sạch toàn bộ DB tạm sau khi hoàn tất.
   - Evidence JSON: [`docs/qa/evidence/BK-RC-05/cloudflare-remote-d1-rehearsal.json`](evidence/BK-RC-05/cloudflare-remote-d1-rehearsal.json).
5. **Operational Runbook, DR Checklist & Redacted Secret Inventory:**
   - [`docs/RUNBOOK_PAYMENT_RELEASE_SAFETY.md`](../RUNBOOK_PAYMENT_RELEASE_SAFETY.md)
   - [`docs/D1_MIGRATION_BACKUP_RECOVERY.md`](../D1_MIGRATION_BACKUP_RECOVERY.md) (cập nhật quy trình 2 pha & lưu ý Wrangler 4.92)

---

## 2. Báo cáo kiểm thử theo môi trường

| Môi trường | Trạng thái | Lệnh kiểm thử | Kết quả (Pass / Fail / Skip) | Đường dẫn Evidence |
| --- | :---: | --- | --- | --- |
| `UNIT/MOCK` (SQLite + Post-restore IPN replay) | **PASS** | `pnpm test`, `pnpm lint`, `pnpm exec tsc --noEmit --incremental false`, `node scripts/verify-pm-platform.mjs --strict`, `pnpm build` | **255 pass / 0 fail / 0 skip** | `tests/bk-rc-05-d1-release-safety.test.mjs`, `tests/db-lifecycle.test.mjs` |
| `D1 LOCAL` (SQLite legacy upgrade + manifest) | **PASS** | `node scripts/rehearse-d1.mjs --manifest-out docs/qa/evidence/BK-RC-05/sqlite-rehearsal-manifest.json` | **PASS** (37 bảng, 48 index, 0 FK errors, `integrity_check=ok`, `secretScanClean=true`) | [`sqlite-rehearsal-manifest.json`](evidence/BK-RC-05/sqlite-rehearsal-manifest.json) |
| `D1 LOCAL` (Wrangler D1 execute + 2-stage export + isolated restore) | **PASS** | `node scripts/rehearse-wrangler-d1.mjs` | **PASS** (38 bảng gồm metadata D1, 0 FK violations, `integrity_check=ok`, 100% pre/post parity) | [`wrangler-local-d1-rehearsal.json`](evidence/BK-RC-05/wrangler-local-d1-rehearsal.json) |
| `REMOTE CLOUDFLARE D1` (Isolated drill trên tài khoản `Zikenic`) | **PASS** | `node scripts/rehearse-cloudflare-remote.mjs` | **PASS** (38 bảng, 0 FK mồ côi, Time Travel RTO `2.9s`, Two-stage SQL Restore RTO `7.5s`, remote UNIQUE checks PASS, offline dump `integrity_check=ok`) | [`cloudflare-remote-d1-rehearsal.json`](evidence/BK-RC-05/cloudflare-remote-d1-rehearsal.json) |
| `TEAM REMOTE STAGING` (`bidaflow-staging-db` tài khoản `vietkhang06`) | **BLOCKED** | N/A | `NOT_RUN` (`BLOCKED`) | `bidaflow-staging-db` và Worker `bidaflow-staging` thuộc tài khoản Cloudflare của `vietkhang06`; cần phối hợp chạy sau khi merge các PR vào RC SHA cuối |
| `UAT` / Production Release Sign-off | **NOT_RUN** | N/A | `NOT_RUN` | Chờ staging rehearsal, đo RPO/RTO thực tế và phê duyệt chính thức của chủ môi trường / stakeholder |
