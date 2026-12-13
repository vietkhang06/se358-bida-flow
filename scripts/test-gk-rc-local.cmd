@echo off
setlocal
cd /d "%~dp0.."
set "BIDAFLOW_LOCAL_PORT=8790"
set "BIDAFLOW_KEEP_LOCAL_D1="
set "BIDAFLOW_PLAYWRIGHT_MODULE="
set "BIDAFLOW_BROWSER_CHANNEL="
set "PLAYWRIGHT_SKIP_SERVER="
set "PLAYWRIGHT_BASE_URL="
call pnpm install --frozen-lockfile || goto failed
call pnpm test || goto failed
call pnpm lint || goto failed
call pnpm exec tsc --noEmit --incremental false || goto failed
call pnpm build || goto failed
node scripts/verify-pm-platform.mjs --strict || goto failed
call pnpm exec playwright install chromium || goto failed
node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs || goto failed
set "BIDAFLOW_GK_RC_UAT=1"
node scripts/with-local-wrangler.mjs scripts/ready-acceptance.mjs || goto failed
set "BIDAFLOW_GK_RC_UAT="
set "CI=1"
call pnpm test:ux || goto failed
echo PASS: GK-RC local regression and browser checks. Live provider/staging not certified.
echo Private local reports: outputs\gk-rc and outputs\bf-ready
exit /b 0
:failed
echo FAIL: stopped at first failing gate. Do not mark all GK-RC tasks DONE.
exit /b 1
