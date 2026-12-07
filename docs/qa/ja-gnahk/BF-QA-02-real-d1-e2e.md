# BF-QA-02 (#44): D1 end-to-end verification

Status: **local PASS; remote BLOCKED**. Issue #44 has no body or comments. The local application and Cloudflare D1 binding were tested; a dedicated remote BidaFlow D1 and staging URL are not configured.

## Local Worker and D1

`node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs` creates a unique temporary D1 state, applies `drizzle/0000_natural_silvermane.sql`, starts the application's Cloudflare Vite Worker, runs the test, and removes its temporary state. Stop any other `pnpm dev` process for this checkout before running it: vinext allows one dev server per checkout.

The built-Worker `wrangler dev` proxy previously failed on Windows after a rejected POST. Its debug log showed `TypeError: Can't read from request stream after response has been sent`, followed by a 503 or timeout on the next request. `/api/action` and `/api/auth/logout` now consume the POST body before returning an early response. Run the built path with `$env:BIDAFLOW_BUILT_WORKER='1'; node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs` in PowerShell. Two fresh built-Worker runs passed **8/8** (`QA-E2E-MXD3D0BJ`, `QA-E2E-MXD3DLWX`). The normal harness also supports the Cloudflare Vite Worker path with `persistState.path` pointing at its isolated D1.

Three fresh runs passed **8/8**: `QA-E2E-MXD2JAFQ`, `QA-E2E-MXD2KC3U`, and `QA-E2E-MXD2SDGG`. The third used an alternate setup code while a different `.dev.vars` existed in the checkout, confirming the isolated harness uses its own test configuration. A previous run against the interactive `pnpm dev` app also passed 8/8 (`QA-E2E-MXD1YP6E`).

| Case | Preconditions | Steps and expected result | Actual result | Status |
| --- | --- | --- | --- | --- |
| E2E-01 | Fresh migrated local D1 | Unauthenticated app/action requests return 401 | Both returned 401 | PASS |
| E2E-02 | Fresh local D1 | Bad setup 403; admin registration 201; bad login 401; bad origin 403 | Expected responses observed | PASS |
| E2E-03 | Admin and invited staff | Single-use invite and RBAC | Authorization and D1 reads matched | PASS |
| E2E-04 | Test catalog | Pricing, duplicate and inventory guards | Mutations and D1 reads matched | PASS |
| E2E-05 | Test reservation and session | Order, invoice, payment, shift, stock invariants | Expected outcomes observed | PASS |
| E2E-06 | Test invoice | Timezone report and invalid date range | Query passed; invalid range returned 400 | PASS |
| E2E-07 | Tagged fixtures | Deactivate/lock test fixtures | Absent from active catalog | PASS |
| E2E-08 | Authenticated session | Logout and retry app API | Session invalidated; API returned 401 | PASS |
| Remote-D1 | Dedicated staging Worker and D1 | Full E2E and remote readback | Environment unavailable | BLOCKED |

The test script uses a unique `QA-E2E-*` tag. It deactivates catalog fixtures and locks invited test staff. Historical audit and transaction rows remain by design, so remote testing requires a dedicated disposable staging database. The script refuses a non-loopback URL unless `BIDAFLOW_E2E_ALLOW_REMOTE=1` and `BIDAFLOW_E2E_ENV=staging` are set. Never run it against production.

## Remote dependency

`pnpm exec wrangler whoami` confirms an authenticated Cloudflare session, but the Worker config binds `DB` to placeholder ID `00000000-0000-4000-8000-000000000000`. Read-only `pnpm exec wrangler d1 list --json` showed only `workbrain-staging`, unrelated to BidaFlow. No remote data was modified. Supply a dedicated BidaFlow staging D1, deployed Worker binding and URL, and approved test credentials before remote acceptance. Required remote CI checks must pass on the final HEAD before #44 is DONE.
