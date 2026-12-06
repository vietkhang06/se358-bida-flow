@echo off
setlocal
cd /d "%~dp0.."

rem All business E2E runs use disposable local D1; the demo app on 5173 is separate.
rem Stop apps using this checkout's dist before running: Windows may lock the build output.
set "BIDAFLOW_LOCAL_PORT=8790"
set "BIDAFLOW_KEEP_LOCAL_D1="
set "BIDAFLOW_PLAYWRIGHT_MODULE="
set "PLAYWRIGHT_SKIP_SERVER="
set "PLAYWRIGHT_BASE_URL="

call pnpm install --frozen-lockfile || goto failed
call pnpm test || goto failed
call pnpm lint || goto failed
call pnpm exec tsc --noEmit --incremental false || goto failed
call pnpm build || goto failed
node scripts/verify-pm-platform.mjs --strict || goto failed
node scripts/with-local-wrangler.mjs scripts/e2e-d1.mjs || goto failed
node scripts/with-local-wrangler.mjs scripts/ready-acceptance.mjs || goto failed
call pnpm exec playwright install chromium || goto failed
set "CI=1"
call pnpm test:ux || goto failed

echo PASS: local gates, D1, browser, restore and UX checks completed.
echo Reports and private browser traces: outputs\bf-ready
exit /b 0

:failed
echo FAIL: stopped at the first failing command. Read the error above.
exit /b 1
