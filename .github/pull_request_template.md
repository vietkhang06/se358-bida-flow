## Liên kết Issue / Thẻ
- Issue: #
- Task / Thẻ: 

## Tóm tắt thay đổi
- 

## Tác động Contract & Shared Files
Theo [chính sách shared files](docs/PM_SHARED_FILE_GIT_POLICY.md):
- [ ] Không thay đổi API contract / DB schema
- [ ] Có thay đổi API contract (`POST /api/action`, `/api/app`, `/api/auth/*`) — đã cập nhật docs và thông báo provider/consumer
- [ ] Có thay đổi shared files (`app/api/action/route.ts`, `lib/operations.ts`, `lib/server.ts`, `db/schema.ts`, `components/bidaflow-app.tsx`, `package.json`, `pnpm-lock.yaml`, `.github/`)

## Kết quả kiểm tra
- `node scripts/verify-pm-platform.mjs --strict`: 
- `pnpm lint`: 
- `pnpm exec tsc --noEmit --incremental false`: 
- `pnpm test`: 
- `pnpm build`: 
- `node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs` (nếu có): 

## CI & Reviewer
- CI Run URL: 
- Reviewer độc lập (ít nhất 1): @

## Rollout / Rollback (nếu có)
- 
