// Uses the installed Playwright package; point BIDAFLOW_PLAYWRIGHT_MODULE at it if it is not local.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
const { chromium } = await import(process.env.BIDAFLOW_PLAYWRIGHT_MODULE ?? "@playwright/test");
const fixture = JSON.parse(fs.readFileSync(process.env.BIDAFLOW_BROWSER_FIXTURE, "utf8"));
assert.equal(fixture.base, process.env.BIDAFLOW_E2E_URL, "Browser fixture must target the current Worker");
assert.ok(["127.0.0.1", "localhost"].includes(new URL(fixture.base).hostname));
const out = path.dirname(path.resolve(process.env.BIDAFLOW_BROWSER_FIXTURE));
const channel = process.env.BIDAFLOW_BROWSER_CHANNEL;
const browser = await chromium.launch({ ...(channel ? { channel } : {}), headless: process.env.BIDAFLOW_BROWSER_HEADED !== "1" });
// Read the isolated D1 directly; never derive expected revenue from /api/app.
const state = process.env.BIDAFLOW_LOCAL_D1_STATE;
assert.ok(state && path.basename(path.dirname(state)).startsWith("bidaflow-wrangler-"));
const files = fs.readdirSync(state, { recursive: true }).filter((name) => name.endsWith(".sqlite") && name.split(path.sep).includes("d1") && path.basename(name) !== "metadata.sqlite");
assert.equal(files.length, 1);
const oracleDb = new DatabaseSync(path.join(state, files[0]), { readOnly: true });
function revenueOracle(day) {
  const start = new Date(`${day}T00:00:00+07:00`);
  const end = new Date(start.getTime() + 86400000);
  return oracleDb.prepare("SELECT COALESCE(SUM(total_amount),0) total, COUNT(*) count FROM invoices WHERE status='PAID' AND datetime(paid_at)>=datetime(?) AND datetime(paid_at)<datetime(?)").get(start.toISOString(), end.toISOString());
}
const contexts = {}, pages = {}, results = [], errors = [];
async function check(id, fn) {
  const start = Date.now();
  try { const detail = await fn(); results.push({ id, status: "PASS", durationMs: Date.now() - start, ...detail }); }
  catch (error) { results.push({ id, status: "FAIL", error: error.message }); throw error; }
}
const nav = (page, name) => page.getByRole("button", { name, exact: true }).click();
const card = (page) => page.locator('[data-slot="card"]').filter({ hasText: `${fixture.tag} Bàn 3` });
const details = async (page) => {
  const panel = page.locator('[data-slot="sheet-content"]').filter({ hasText: `${fixture.tag} Bàn 3` });
  if (!await panel.isVisible()) await page.locator("[data-table-id]").filter({ hasText: `${fixture.tag} Bàn 3` }).click();
  await panel.waitFor();
  return panel;
};
const submit = async (page, label = "Lưu") => {
  await page.getByRole("dialog").getByRole("button", { name: label, exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15000 });
};
const snapshot = async (role) => {
  const response = await contexts[role].request.get(`${fixture.base}/api/app`);
  assert.equal(response.status(), 200);
  return response.json();
};
try {
  for (const [role, credentials] of Object.entries(fixture.credentials)) {
    await check(`UI-role-${role}`, async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      context.setDefaultTimeout(15000);
      context.setDefaultNavigationTimeout(30000);
      contexts[role] = context;
      const page = pages[role] = await context.newPage();
      page.on("pageerror", (error) => errors.push({ role, error: error.message }));
      await page.goto(fixture.base);
      await page.getByLabel("Email hoặc tên đăng nhập").fill(credentials.email);
      await page.getByLabel("Mật khẩu", { exact: true }).fill(credentials.password);
      const loginResponse = page.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/auth/login" && response.request().method() === "POST"
      );
      await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
      assert.equal((await loginResponse).status(), 200, role + " login failed");
      await page.getByRole("button", { name: "Hồ sơ", exact: true }).waitFor();
      // Authentication is complete before tracing so passwords are not captured.
      await context.tracing.start({ screenshots: true, snapshots: true });
      assert.equal((await snapshot(role)).user.roleCode, role);
      const reports = ["ADMIN", "MANAGER"].includes(role);
      assert.equal(await page.getByRole("button", { name: "Báo cáo", exact: true }).count(), reports ? 1 : 0);
      if (role === "WAREHOUSE") {
        assert.equal(await page.getByRole("button", { name: "Sơ đồ bàn", exact: true }).count(), 0);
        await nav(page, "Kho hàng");
        await page.getByRole("heading", { name: "Kho & hàng hóa" }).waitFor();
      } else {
        await nav(page, "Sơ đồ bàn");
        await page.getByRole("heading", { name: "Sơ đồ bàn trực tiếp" }).waitFor();
      }
      await page.screenshot({ path: path.join(out, `role-${role.toLowerCase()}.png`), fullPage: true });
      return { screenshot: `role-${role.toLowerCase()}.png`, reportsAllowed: reports };
    });
  }
  const cashier = pages.CASHIER, service = pages.SERVICE, warehouse = pages.WAREHOUSE;
  await check("UI-two-context-conflict-refresh", async () => {
    await (await details(cashier)).getByRole("button", { name: "Mở bàn", exact: true }).click();
    await (await details(service)).getByRole("button", { name: "Mở bàn", exact: true }).click();
    await submit(service, "Bắt đầu tính giờ");
    const conflict = cashier.waitForResponse((r) => r.url().endsWith("/api/action") && r.status() === 409);
    await cashier.getByRole("dialog").getByRole("button", { name: "Bắt đầu tính giờ", exact: true }).click();
    await conflict;
    await cashier.getByRole("dialog").getByRole("button", { name: "Hủy", exact: true }).click();
    await (await details(cashier)).getByRole("button", { name: "Tạm dừng", exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await (await details(service)).getByRole("button", { name: "Tạm dừng", exact: true }).count(), 0);
    await cashier.screenshot({ path: path.join(out, "conflict-refreshed.png"), fullPage: true });
    return { independentContexts: true, conflictStatus: 409, refreshedWithinMs: 5000 };
  });
  await check("UI-service-warehouse-cashier-chain", async () => {
    await nav(warehouse, "Kho hàng");
    await warehouse.getByRole("button", { name: "Nhập kho", exact: true }).click();
    await warehouse.getByLabel("Hàng hóa", { exact: true }).selectOption(fixture.productId);
    await warehouse.getByLabel("Số lượng", { exact: true }).fill("2");
    await warehouse.getByLabel("Lý do / chứng từ").fill("READY browser receipt");
    await submit(warehouse);
    await (await details(service)).getByRole("button", { name: "Thêm món", exact: true }).click();
    await service.getByLabel("Sản phẩm / dịch vụ").selectOption(fixture.productId);
    await service.getByLabel("Số lượng", { exact: true }).fill("2");
    await submit(service, "Thêm vào order");
    await nav(service, "Order & phục vụ");
    const itemStatus = card(service).getByRole("combobox", { name: `Trạng thái ${fixture.tag} Nước`, exact: true });
    await itemStatus.selectOption("PREPARING");
    await itemStatus.locator('option[value="PREPARING"]:checked').waitFor({ state: "attached" });
    await itemStatus.selectOption("SERVED");
    await itemStatus.locator('option[value="SERVED"]:checked').waitFor({ state: "attached" });
    const after = await snapshot("WAREHOUSE");
    assert.equal(after.products.find((p) => p.id === fixture.productId).stock_quantity, 1);
    await warehouse.reload();
    await nav(warehouse, "Kho hàng");
    await warehouse.screenshot({ path: path.join(out, "warehouse-ledger.png"), fullPage: true });
    await (await details(cashier)).getByRole("button", { name: "Tạm dừng", exact: true }).click();
    await cashier.getByLabel("Lý do", { exact: true }).fill("READY browser pause");
    await submit(cashier);
    await (await details(cashier)).getByRole("button", { name: "Tiếp tục", exact: true }).click();
    await nav(service, "Sơ đồ bàn");
    await (await details(service)).getByRole("button", { name: "Kết thúc", exact: true }).click();
    await submit(service, "Xác nhận kết thúc");
    const syncStarted = Date.now();
    await (await details(cashier)).getByRole("button", { name: "Mở bàn", exact: true }).waitFor();
    const passiveSyncMs = Date.now() - syncStarted;
    await cashier.keyboard.press("Escape");
    await nav(cashier, "Ca làm việc");
    await cashier.getByRole("button", { name: "Mở ca", exact: true }).click();
    await cashier.getByLabel("Tiền đầu ca (nghìn đồng)", { exact: true }).fill("100");
    await submit(cashier);
    const sessions = (await snapshot("CASHIER")).sessions;
    const sessionId = sessions.find((s) => s.table_id === fixture.tableIds[2] && s.status === "CLOSED").id;
    await nav(cashier, "Hóa đơn");
    await cashier.getByRole("button", { name: "Tạo hóa đơn", exact: true }).click();
    await cashier.getByLabel("Phiên đã kết thúc").selectOption(sessionId);
    await submit(cashier);
    const invoice = (await snapshot("CASHIER")).invoices.find((i) => i.session_id === sessionId);
    const row = cashier.getByRole("row").filter({ hasText: invoice.code });
    await row.getByRole("button", { name: "Thanh toán", exact: true }).click();
    await submit(cashier, "Ghi nhận thanh toán");
    assert.equal((await snapshot("CASHIER")).invoices.find((i) => i.id === invoice.id).status, "PAID");
    await nav(cashier, "Ca làm việc");
    await cashier.getByRole("button", { name: "Chốt ca", exact: true }).click();
    await cashier.getByLabel("Tiền mặt thực tế (nghìn đồng)", { exact: true }).fill(String((100000 + invoice.total_amount) / 1000));
    await submit(cashier);
    const shift = (await snapshot("CASHIER")).shifts.find((s) => s.expected_cash === 100000 + invoice.total_amount);
    assert.equal(shift.difference, 0);
    await nav(pages.MANAGER, "Báo cáo");
    const expectedRevenue = oracleDb.prepare("SELECT SUM(total_amount) total FROM invoices WHERE status='PAID' AND date(paid_at, '+7 hours') >= date('now', '+7 hours', '-29 days') AND date(paid_at, '+7 hours') <= date('now', '+7 hours')").get().total;
    const revenueLabel = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(expectedRevenue);
    await pages.MANAGER.getByText(revenueLabel, { exact: true }).waitFor();
    await pages.MANAGER.screenshot({ path: path.join(out, "reports-after-payment.png"), fullPage: true });
    return { invoiceId: invoice.id, invoiceTotal: invoice.total_amount, finalStock: 1, shiftDifference: shift.difference, passiveSyncMs, reportRevenue: expectedRevenue };
  });
  await check("UI-report-today-paid-revenue", async () => {
    const page = pages.MANAGER;
    await nav(page, "Báo cáo");
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const responsePromise = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return url.pathname === "/api/app" && url.searchParams.get("reportFrom") === today && url.searchParams.get("reportTo") === today && r.status() === 200;
    });
    await page.getByRole("button", { name: "Hôm nay", exact: true }).click();
    const response = await responsePromise;
    const data = await response.json();
    const expected = revenueOracle(today).total;
    assert.ok(revenueOracle(today).count > 0, "Fixture must have paid invoices today");
    assert.equal(data.report.revenue.reduce((sum, row) => sum + Number(row.revenue), 0), expected);
    assert.equal(await page.getByLabel("Từ ngày", { exact: true }).inputValue(), today);
    assert.equal(await page.getByLabel("Đến ngày", { exact: true }).inputValue(), today);
    await page.getByText(new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(expected), { exact: true }).waitFor();
    await page.screenshot({ path: path.join(out, "reports-today-filter.png"), fullPage: true });
    return { today, paidInvoices: revenueOracle(today).count, expectedRevenue: expected, screenshot: "reports-today-filter.png" };
  });
  await check("UI-report-independent-status-timezone-boundary", async () => {
    const page = pages.MANAGER;
    await page.getByLabel("Từ ngày", { exact: true }).fill("2026-11-01");
    await page.getByLabel("Đến ngày", { exact: true }).fill("2026-11-01");
    const responsePromise = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/app" && new URL(r.url()).searchParams.get("reportFrom") === "2026-11-01" && r.status() === 200);
    await page.getByRole("button", { name: "Áp dụng", exact: true }).click();
    const data = await (await responsePromise).json();
    assert.deepEqual({ ...revenueOracle("2026-11-01") }, { total: 33000, count: 2 });
    assert.equal(data.report.revenue.reduce((sum, row) => sum + Number(row.revenue), 0), 33000);
    assert.equal(data.report.revenue.reduce((sum, row) => sum + Number(row.invoice_count), 0), 2);
    await page.getByText(new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(33000), { exact: true }).waitFor();
    await page.screenshot({ path: path.join(out, "reports-independent-boundary.png"), fullPage: true });
    return { day: "2026-11-01", expectedRevenue: 33000, expectedInvoices: 2, statuses: ["PAID", "ISSUED unpaid", "ISSUED partial", "CANCELLED"], boundary: "[2026-10-31T17:00:00Z,2026-11-01T17:00:00Z)" };
  });
  await check("UI-checkout-exact-session-no-auto-charge", async () => {
    await nav(cashier, "Sơ đồ bàn");
    await (await details(cashier)).getByRole("button", { name: "Mở bàn", exact: true }).click();
    await submit(cashier, "Bắt đầu tính giờ");
    const session = (await snapshot("CASHIER")).sessions.find(s => s.table_id === fixture.tableIds[2] && s.status === "ACTIVE");
    assert.ok(session);
    await (await details(cashier)).getByRole("button", { name: "Kết thúc", exact: true }).click();
    await cashier.getByRole("button", { name: "Xác nhận kết thúc", exact: true }).click();
    const payment = cashier.locator("[data-payment-dialog]");
    await payment.waitFor();
    const rows = (await snapshot("CASHIER")).invoices.filter(i => i.session_id === session.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "ISSUED");
    assert.equal(Number(rows[0].paid_amount), 0);
    await payment.getByRole("heading", { name: `Thanh toán ${rows[0].code}`, exact: true }).waitFor();
    await cashier.keyboard.press("Escape");
    await payment.waitFor({ state: "hidden" });
    return { sessionId: session.id, invoiceId: rows[0].id };
  });
  await check("UI-five-role-logout-invalidates-session", async () => {
    for (const [role, page] of Object.entries(pages)) {
      await contexts[role].tracing.stop({ path: path.join(out, `${role.toLowerCase()}-trace.zip`) });
      const response = await contexts[role].request.post(`${fixture.base}/api/auth/logout`, { headers: { origin: fixture.base }, data: {} });
      assert.equal(response.status(), 200);
      assert.equal((await contexts[role].request.get(`${fixture.base}/api/app`)).status(), 401);
      await page.reload();
      await page.getByRole("button", { name: "Đăng nhập", exact: true }).waitFor();
    }
  });
  assert.deepEqual(errors, [], "Browser page errors");
} catch (error) {
  console.error(error);
  for (const [role, page] of Object.entries(pages)) {
    await page.screenshot({ path: path.join(out, `failure-${role.toLowerCase()}.png`) }).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  for (const [role, context] of Object.entries(contexts)) {
    await context.tracing.stop({ path: path.join(out, `${role.toLowerCase()}-trace.zip`) }).catch(() => {});
    await context.close();
  }
  oracleDb.close();
  await browser.close();
  fs.writeFileSync(path.join(out, "browser-results.json"), JSON.stringify({ target: fixture.base, engine: channel ?? "Playwright Chromium", results, pageErrors: errors }, null, 2));
  console.log(JSON.stringify({ browserResults: results, pageErrors: errors }, null, 2));
}
