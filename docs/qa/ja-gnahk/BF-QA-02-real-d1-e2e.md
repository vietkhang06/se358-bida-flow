# BF-QA-02 (#44): D1 end-to-end verification

## Update: 2026-12-07 local application run

Started the actual Vite/Cloudflare Worker application with `pnpm dev -- --port 5174` after applying `drizzle/0000_natural_silvermane.sql` to `.wrangler/state`. The local Worker reads and writes the local Cloudflare D1 binding. With `BIDAFLOW_E2E_URL=http://127.0.0.1:5174`, `node scripts/e2e-d1.mjs` completed **8/8 PASS** (run tag `QA-E2E-MXD1YP6E`): registration and auth rejection, RBAC, catalog/inventory, reservation/session/order, invoice/payment/shift, invalid report filter, fixture deactivation/lock, and logout. This is an actual application and D1 run, but it is **local D1**, so the remote D1 acceptance condition remains BLOCKED.

The isolated built-Worker command `node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs` still fails intermittently with a Wrangler `503 Your worker restarted mid-request` or a status request timeout. It now captures Worker logs and bounds its readiness request. Use the running `pnpm dev` application for local E2E until the built-Worker harness is stable. Do not treat the built-Worker command as passed. The local E2E script's bootstrap step now precedes unauthenticated guard requests to reduce avoidable first-request restarts.

`pnpm exec wrangler whoami` now confirms an authenticated Cloudflare session, but the built Worker config still binds `DB` to the placeholder ID `00000000-0000-4000-8000-000000000000`. Read-only `pnpm exec wrangler d1 list --json` showed only a database named `workbrain-staging`, unrelated to BidaFlow. No BidaFlow staging D1 binding or staging application URL is configured. No remote data was modified. Remote E2E remains BLOCKED until a dedicated BidaFlow staging database, deployed Worker binding, URL, and approved test credentials are provided.

Status: **BLOCKED for remote D1**. The issue has no body or comments; its title requires a real remote Cloudflare D1 run. A dedicated BidaFlow remote D1 binding and staging URL are unavailable. Local D1 results do not satisfy that requirement.

## Test design

`scripts/with-local-wrangler.mjs` creates a temporary Wrangler state directory, applies `drizzle/0000_natural_silvermane.sql`, runs `scripts/e2e-d1.mjs` through the built Worker, then removes the temporary state. The E2E uses a unique `QA-E2E-*` tag, validates auth and RBAC, catalog and inventory, reservation/session/order, invoice/payment/shift, D1 reads after mutations, and logout. It deactivates created catalog records and locks invited test staff. On a persistent remote staging database, its audit and transaction history remain by design; use a dedicated disposable staging database. The script refuses a non-loopback URL unless `BIDAFLOW_E2E_ALLOW_REMOTE=1` and `BIDAFLOW_E2E_ENV=staging` are both set. Never point it at production.

## Executed on local Worker and D1

| Case | Preconditions/data | Steps and expected result | Actual result | Status |
| --- | --- | --- | --- | --- |
| E2E-01 | Isolated migrated local D1 | Unauthenticated `/api/app` and `/api/action` return 401 | Both returned 401 in a run that reached `membership.save` | PASS in that run |
| E2E-02 | Fresh local D1 | Wrong setup code returns 403; admin registration returns 201 | Both passed in the first run, which later stopped at a test-role mismatch | PASS in that run |
| E2E-03 | Fresh local D1 | Staff invite, RBAC, and catalog mutations persist | First run reached `membership.save`; fixture had incorrectly used CASHIER, which lacks `MEMBERSHIPS_MANAGE`; corrected to ADMIN | PARTIAL |
| E2E-04–08 | Fresh local D1 | Reservation through payment, cleanup, and logout | Reruns failed before completion: Wrangler returned `503 Your worker restarted mid-request`, or the following `GET /api/auth/status` timed out after 15 seconds | BLOCKED |
| Remote-D1 | Dedicated Cloudflare staging D1 | Run E2E through staging Worker and verify persistence | No Wrangler login, remote binding/database ID, or staging URL | BLOCKED |

Commands run: `pnpm build` PASS; `pnpm exec tsc --noEmit --incremental false` PASS; `pnpm lint` PASS; `pnpm test` 137/138 PASS (baseline `tests/pm-platform-guard.test.mjs` fails because `.github/pull_request_template.md` is missing); `node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs` FAIL as above. These results are local only; no remote CI result exists.

To continue: resolve the local Wrangler restart/timeout, then rerun the local E2E to completion. For the required remote run, supply an isolated Cloudflare staging D1 and Worker URL, verify the deployed binding and migration, and set staging-only credentials through the environment. Record returned IDs and D1 readback without secrets, then check cleanup and all invariants. Do not mark #44 DONE until the full remote run and required CI pass.
