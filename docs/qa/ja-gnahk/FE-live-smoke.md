# FE smoke test on the real local app

Run after `pnpm install --frozen-lockfile` and `pnpm build`:

```powershell
pnpm exec playwright install chromium
pnpm test:fe
```

The command starts the Cloudflare Vite Worker with a **new temporary D1**, applies the migration, seeds one tagged admin and table through application APIs, and uses Chromium to test the actual UI. It checks page startup and login, opens a table, verifies that a second independent browser session sees the playing state, ends the session, and opens the report with the Today filter. The temporary D1 is removed after the run. Stop another `pnpm dev` from this checkout first because vinext allows one dev server per checkout. No staging or production data is touched.

Observed on 2026-12-07: `QA-FE-MXD67R9Y`, **3/3 PASS** through the Vite Worker and local D1. One earlier attempt against the built Wrangler Worker stalled while loading the login page; FE browser PASS on that separate path is not claimed. API E2E through the built Worker passed 8/8 separately. This smoke test covers selected critical flows, not all 47 use cases.
