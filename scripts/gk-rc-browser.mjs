// Runs only inside the disposable local Worker/D1 harness. No provider payment is sent.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";

const fixture = JSON.parse(fs.readFileSync(process.env.BIDAFLOW_BROWSER_FIXTURE, "utf8"));
const state = process.env.BIDAFLOW_LOCAL_D1_STATE;
assert.ok(state && path.basename(path.dirname(state)).startsWith("bidaflow-wrangler-"));
assert.ok(["127.0.0.1", "localhost"].includes(new URL(fixture.base).hostname));
assert.ok(process.env.BIDAFLOW_TEST_IPN_SECRET);
const files = fs.readdirSync(state, { recursive: true }).filter((p) => p.endsWith(".sqlite") && p.split(path.sep).includes("d1") && path.basename(p) !== "metadata.sqlite");
assert.equal(files.length, 1);
const db = new DatabaseSync(path.join(state, files[0]), { readOnly: true });
const one = (sql, ...args) => db.prepare(sql).get(...args);
const out = path.resolve("outputs/gk-rc");
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: process.env.BIDAFLOW_BROWSER_HEADED !== "1" });
const pages = {}, contexts = {}, cases = [], pageErrors = [];
const tag = `${fixture.tag}-GK`;
async function check(id, fn) {
  try { const detail = await fn(); cases.push({ id, status: "PASS", ...detail }); console.log(`PASS ${id}`); }
  catch (error) { cases.push({ id, status: "FAIL", error: error.message }); throw error; }
}
async function action(name, payload, role = "ADMIN", expected = 200) {
  const response = await contexts[role].request.post(`${fixture.base}/api/action`, { headers: { origin: fixture.base }, data: { action: name, payload } });
  const json = await response.json();
  assert.equal(response.status(), expected, `${name}: ${JSON.stringify(json)}`);
  return json.data;
}
async function nav(page, name) {
  const button = page.getByRole("button", { name, exact: true });
  if (!(await button.isVisible())) await page.getByRole("button", { name: "Mở hoặc đóng thanh điều hướng" }).click();
  await button.click();
}
async function submit(page, label) {
  await page.getByRole("dialog").getByRole("button", { name: label, exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15000 });
}
async function screenshot(page, name) { await page.screenshot({ path: path.join(out, name), fullPage: true }); }
try {
  for (const [role, credentials] of Object.entries(fixture.credentials)) {
    const context = contexts[role] = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = pages[role] = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => pageErrors.push({ role, message: error.message }));
    // Never contact a hosted provider with synthetic merchant credentials.
    await context.route(/https:\/\/.*sepay\.vn\/.*/, (route) => route.abort());
    await page.goto(fixture.base);
    await page.getByLabel("Email hoặc tên đăng nhập").fill(credentials.email);
    await page.getByLabel("Mật khẩu", { exact: true }).fill(credentials.password);
    await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
    await expect(page.getByRole("button", { name: "Hồ sơ", exact: true })).toBeAttached();
    for (const width of [320, 375, 1440]) await check(`GK-RC-04-${role}-${width}`, async () => {
      await page.setViewportSize({ width, height: 1000 });
      await nav(page, role === "WAREHOUSE" ? "Kho hàng" : "Sơ đồ bàn");
      await page.getByRole("heading", { name: role === "WAREHOUSE" ? "Kho & hàng hóa" : "Sơ đồ bàn trực tiếp", exact: true }).waitFor();
      const metrics = await page.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
      assert.ok(metrics.scroll <= metrics.viewport + 1, `${role}/${width} overflows: ${JSON.stringify(metrics)}`);
      await screenshot(page, `${role}-${width}.png`);
      return { viewport: width, ...metrics, actualApi: true };
    });
  }
  const area = await action("area.save", { code: tag, name: tag });
  const type = await action("tableType.save", { code: tag, name: tag, baseHourlyRate: 60000 });
  const table = await action("table.save", { code: tag, name: `${tag} Table`, areaId: area.id, tableTypeId: type.id });
  const product = await action("product.save", { code: tag, name: `${tag} Drink`, salePrice: 15000 });
  await action("inventory.move", { productId: product.id, type: "IN", quantity: 10, reason: tag }, "WAREHOUSE");
  const service = pages.SERVICE, cashier = pages.CASHIER;
  let sessionId, invoiceId, total;
  const card = (page) => page.locator('[data-slot="card"]').filter({ hasText: `${tag} Table` });
  await check("GK-RC-01-mobile-start-and-two-context-conflict", async () => {
    await service.setViewportSize({ width: 375, height: 1000 });
    await service.reload(); await nav(service, "Sơ đồ bàn");
    await card(service).getByRole("button", { name: "Mở bàn", exact: true }).click();
    await submit(service, "Bắt đầu tính giờ");
    sessionId = one("SELECT id FROM play_sessions WHERE table_id=? AND status='ACTIVE'", table.id).id;
    await action("session.start", { tableId: table.id }, "CASHIER", 409);
    assert.equal(one("SELECT COUNT(*) n FROM play_sessions WHERE table_id=? AND status IN ('ACTIVE','PAUSED')", table.id).n, 1);
    await screenshot(service, "mobile-start.png");
    return { sessionId, activeSessions: 1, conflictingStart: 409 };
  });
  await check("GK-RC-02-mobile-order-price-snapshot-and-stock", async () => {
    await card(service).getByRole("button", { name: "Thêm món", exact: true }).click();
    await service.getByLabel("Sản phẩm / dịch vụ", { exact: true }).selectOption(product.id);
    await service.getByLabel("Số lượng", { exact: true }).fill("2");
    await submit(service, "Thêm vào order");
    const item = one("SELECT oi.id, oi.unit_price FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.session_id=?", sessionId);
    assert.equal(item.unit_price, 15000);
    await action("product.save", { id: product.id, code: tag, name: `${tag} Drink`, salePrice: 21000 });
    assert.equal(one("SELECT unit_price FROM order_items WHERE id=?", item.id).unit_price, 15000);
    await nav(service, "Order & phục vụ");
    const status = card(service).getByRole("combobox", { name: `Trạng thái ${tag} Drink`, exact: true });
    await status.selectOption("PREPARING");
    await expect(status).toHaveValue("PREPARING");
    await status.selectOption("SERVED"); await expect(status).toHaveValue("SERVED");
    await action("order.item.status", { itemId: item.id, status: "SERVED" }, "SERVICE");
    assert.equal(one("SELECT stock_quantity FROM products WHERE id=?", product.id).stock_quantity, 8);
    assert.equal(one("SELECT COUNT(*) n FROM inventory_transactions WHERE reference_id=? AND type='SALE'", item.id).n, 1);
    await screenshot(service, "mobile-served.png");
    return { quantity: 2, snapshotPrice: 15000, catalogPrice: 21000, finalStock: 8, saleEntries: 1 };
  });
  await check("GK-RC-03-invoice-vietqr-controlled-ipn-report", async () => {
    await nav(service, "Sơ đồ bàn");
    await card(service).getByRole("button", { name: "Kết thúc", exact: true }).click();
    await submit(service, "Xác nhận kết thúc");
    const tableAmount = one("SELECT table_amount FROM play_sessions WHERE id=?", sessionId).table_amount;
    total = tableAmount + 30000;
    await cashier.setViewportSize({ width: 375, height: 1000 });
    await cashier.reload(); await nav(cashier, "Hóa đơn");
    await cashier.getByRole("button", { name: "Tạo hóa đơn", exact: true }).click();
    await cashier.getByLabel("Phiên đã kết thúc", { exact: true }).selectOption(sessionId);
    await submit(cashier, "Lưu");
    const invoice = one("SELECT id, code, total_amount FROM invoices WHERE session_id=? AND status='ISSUED'", sessionId);
    invoiceId = invoice.id; assert.equal(invoice.total_amount, total);
    const cashBefore = one("SELECT COALESCE(SUM(amount),0) total FROM shift_cash_movements WHERE type='PAYMENT'").total;
    await cashier.getByRole("row").filter({ hasText: invoice.code }).getByRole("button", { name: "Thanh toán", exact: true }).click();
    await cashier.getByLabel("Phương thức thanh toán", { exact: true }).selectOption("SEPAY_VIETQR");
    const checkout = cashier.waitForResponse((r) => new URL(r.url()).pathname === "/api/payments/sepay/checkout" && r.request().method() === "POST");
    await cashier.getByRole("button", { name: "Tạo yêu cầu SePay VietQR", exact: true }).click();
    const response = await checkout; assert.equal(response.status(), 200);
    const data = (await response.json()).data;
    assert.equal(Number(data.checkout.fields.order_amount), total);
    assert.equal(new URL(data.checkout.checkoutUrl).hostname, "pay-sandbox.sepay.vn");
    assert.equal(one("SELECT status FROM invoices WHERE id=?", invoiceId).status, "ISSUED");
    assert.equal(one("SELECT COUNT(*) n FROM payments WHERE invoice_id=?", invoiceId).n, 0);
    await screenshot(cashier, "mobile-vietqr-pending.png");
    const body = { notification_type: "ORDER_PAID", timestamp: Math.floor(Date.now()/1000), order: { id: `${tag}-order`, order_id: `${tag}-order`, order_status: "CAPTURED", order_currency: "VND", order_amount: String(total), order_invoice_number: data.paymentRequest.orderCode }, transaction: { id: `${tag}-txn`, payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: String(total) } };
    const ipn = (secret) => contexts.ADMIN.request.post(`${fixture.base}/api/payments/sepay/ipn`, { headers: { "x-secret-key": secret }, data: body });
    assert.equal((await ipn("wrong-test-secret")).status(), 401);
    assert.equal(one("SELECT COUNT(*) n FROM payments WHERE invoice_id=?", invoiceId).n, 0);
    const received = await Promise.all([ipn(process.env.BIDAFLOW_TEST_IPN_SECRET), ipn(process.env.BIDAFLOW_TEST_IPN_SECRET)]);
    assert.ok(received.every((r) => r.status() === 200));
    assert.equal(one("SELECT COUNT(*) n FROM payments WHERE invoice_id=?", invoiceId).n, 1);
    assert.equal(one("SELECT SUM(amount) total FROM payments WHERE invoice_id=?", invoiceId).total, total);
    assert.equal(one("SELECT status FROM invoices WHERE id=?", invoiceId).status, "PAID");
    assert.equal(one("SELECT COALESCE(SUM(amount),0) total FROM shift_cash_movements WHERE type='PAYMENT'").total, cashBefore);
    await expect(cashier.getByText("Thanh toán SePay đã được IPN xác nhận thành công!", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(cashier.getByRole("button", { name: "Tạo yêu cầu SePay VietQR", exact: true })).toHaveCount(0);
    await screenshot(cashier, "mobile-vietqr-paid.png");
    const manager = pages.MANAGER; await nav(manager, "Báo cáo");
    await manager.getByRole("button", { name: "Hôm nay", exact: true }).click();
    const expected = one("SELECT COALESCE(SUM(total_amount),0) total FROM invoices WHERE status='PAID' AND date(paid_at,'+7 hours')=date('now','+7 hours')").total;
    await expect(manager.getByText(new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(expected), { exact: true })).toBeVisible();
    await screenshot(manager, "paid-report.png");
    return { invoiceId, serviceAmount: 30000, tableAmount, total, finalStock: 8, payments: 1, cashUnchanged: true, reportRevenue: expected, providerScope: "synthetic local IPN; no hosted SePay checkout/bank transfer executed" };
  });
  assert.deepEqual(pageErrors, []);
} catch (error) {
  process.exitCode = 1; console.error(error);
  for (const [role, page] of Object.entries(pages)) await screenshot(page, `failure-${role}.png`).catch(() => {});
} finally {
  await browser.close(); db.close();
  fs.writeFileSync(path.join(out, "browser.json"), JSON.stringify({ sourceSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), dirty: !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(), target: fixture.base, engine: "Playwright Chromium", database: "isolated local D1", providerScope: "controlled IPN only", cases, pageErrors }, null, 2));
}
