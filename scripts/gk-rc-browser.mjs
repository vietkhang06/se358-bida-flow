// Runs only inside the disposable local Worker/D1 harness. No provider payment is sent.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";

const fixture = JSON.parse(fs.readFileSync(process.env.BIDAFLOW_BROWSER_FIXTURE, "utf8"));
assert.equal(fixture.base, process.env.BIDAFLOW_E2E_URL, "Browser fixture must target the current Worker");
const state = process.env.BIDAFLOW_LOCAL_D1_STATE;
assert.ok(state && path.basename(path.dirname(state)).startsWith("bidaflow-wrangler-"));
assert.ok(["127.0.0.1", "localhost"].includes(new URL(fixture.base).hostname));
assert.ok(process.env.BIDAFLOW_TEST_IPN_SECRET);
const files = fs.readdirSync(state, { recursive: true }).filter((p) => p.endsWith(".sqlite") && p.split(path.sep).includes("d1") && path.basename(p) !== "metadata.sqlite");
assert.equal(files.length, 1);
const db = new DatabaseSync(path.join(state, files[0]), { readOnly: true });
const one = (sql, ...args) => db.prepare(sql).get(...args);
const out = path.join(path.dirname(path.resolve(process.env.BIDAFLOW_BROWSER_FIXTURE)), "gk-rc");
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
  const trigger = page.getByRole("button", { name: "Mở hoặc đóng thanh điều hướng" });
  // After reload or a breakpoint change, wait for the authenticated shell and
  // the media-query hook before choosing mobile sheet or desktop sidebar.
  await page.getByRole("button", { name: "Làm mới", exact: true }).waitFor({ state: "visible" });
  if (await trigger.isVisible()) await trigger.click();
  await expect(button).toBeVisible();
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
    for (const width of [320, 375, 768, 1024, 1440]) await check(`GK-RC-04-${role}-${width}`, async () => {
      await page.setViewportSize({ width, height: 1000 });
      await nav(page, role === "WAREHOUSE" ? "Kho hàng" : "Sơ đồ bàn");
      await page.getByRole("heading", { name: role === "WAREHOUSE" ? "Kho & hàng hóa" : "Sơ đồ bàn trực tiếp", exact: true }).waitFor();
      const heading = await page.getByRole("heading", { name: role === "WAREHOUSE" ? "Kho & hàng hóa" : "Sơ đồ bàn trực tiếp", exact: true }).boundingBox();
      assert.ok(heading && heading.width >= 200 && heading.height <= 100, "Section title squeezed by its action toolbar");
      const metrics = await page.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
      assert.ok(metrics.scroll <= metrics.viewport + 1, `${role}/${width} overflows: ${JSON.stringify(metrics)}`);
      await screenshot(page, `${role}-${width}.png`);
      // Exercise a real dialog, keyboard focus trap and Escape at every viewport/role.
      await nav(page, "Hồ sơ");
      const opener = page.getByRole("button", { name: "Chỉnh sửa", exact: true });
      await opener.click();
      const dialog = page.getByRole("dialog", { name: "Cập nhật hồ sơ", exact: true });
      await expect(dialog).toBeVisible();
      const bounds = await dialog.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      await dialog.getByLabel("Họ tên", { exact: true }).focus();
      for (const key of ["Shift+Tab", ...Array(9).fill("Tab")]) {
        await page.keyboard.press(key);
        assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)), "Focus escaped the modal");
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(opener).toBeFocused();
      return { viewport: width, ...metrics, actualApi: true, keyboard: "Tab/Shift+Tab trapped; Escape closes and restores focus", dialogWithinViewport: true };
    });
    // Keep API sessions, but stop polling from tabs with no remaining UI steps.
    if (role === "ADMIN" || role === "WAREHOUSE") await page.close();
  }
  const area = await action("area.save", { code: tag, name: tag });
  const type = await action("tableType.save", { code: tag, name: tag, baseHourlyRate: 60000 });
  await check("GK-RC-01-maintenance-cancelled-booking-stale-end", async () => {
    const guard = await action("table.save", { code: `${tag}-G`, name: `${tag} Guards`, areaId: area.id, tableTypeId: type.id });
    const booking = { tableId: guard.id, customerName: tag, customerPhone: "0900000000", startsAt: new Date(Date.now() + 3600000).toISOString(), endsAt: new Date(Date.now() + 7200000).toISOString() };
    await action("table.status", { id: guard.id, status: "MAINTENANCE" });
    await action("session.start", { tableId: guard.id }, "CASHIER", 400);
    await action("reservation.save", booking, "CASHIER", 400);
    await action("table.status", { id: guard.id, status: "AVAILABLE" });
    const reservation = await action("reservation.save", booking, "CASHIER");
    await action("reservation.status", { id: reservation.reservationId, status: "CANCELLED" }, "CASHIER");
    await action("reservation.seat", { reservationId: reservation.reservationId }, "CASHIER", 400);
    await action("reservation.save", { ...booking, id: reservation.reservationId }, "CASHIER", 400);
    // Dense but non-overlapping future bookings exercise the actual reservation list.
    for (let i = 0; i < 10; i++) await action("reservation.save", { ...booking, startsAt: new Date(Date.now() + (24 + i) * 3600000).toISOString(), endsAt: new Date(Date.now() + (25 + i) * 3600000 - 1000).toISOString() }, "CASHIER");
    const old = await action("session.start", { tableId: guard.id }, "CASHIER");
    // Both staff try to pause the same live session: only one mutation is accepted.
    const pause = await Promise.all(["ADMIN", "CASHIER"].map((role) => contexts[role].request.post(`${fixture.base}/api/action`, { headers: { origin: fixture.base }, data: { action: "session.pause", payload: { sessionId: old.sessionId } } })));
    assert.equal(pause.filter((r) => r.status() === 200).length, 1);
    assert.ok(pause.every((r) => [200, 400, 409].includes(r.status())));
    assert.equal(one("SELECT COUNT(*) n FROM session_pauses WHERE session_id=? AND ended_at IS NULL", old.sessionId).n, 1);
    await action("session.resume", { sessionId: old.sessionId }, "CASHIER");
    await action("session.end", { sessionId: old.sessionId }, "CASHIER");
    const fresh = await action("session.start", { tableId: guard.id }, "CASHIER");
    await action("session.end", { sessionId: old.sessionId }, "CASHIER", 400);
    assert.equal(one("SELECT status FROM billiard_tables WHERE id=?", guard.id).status, "PLAYING");
    assert.equal(one("SELECT status FROM play_sessions WHERE id=?", fresh.sessionId).status, "ACTIVE");
    await action("session.end", { sessionId: fresh.sessionId }, "CASHIER");
    const bookingPage = pages.CASHIER;
    await bookingPage.setViewportSize({ width: 375, height: 1000 });
    await bookingPage.reload();
    await expect(bookingPage.getByRole("button", { name: "Mở hoặc đóng thanh điều hướng" })).toBeVisible();
    await nav(bookingPage, "Đặt bàn");
    await bookingPage.getByLabel("Lọc ngày đặt", { exact: true }).fill("");
    await bookingPage.getByLabel("Lọc bàn đặt", { exact: true }).selectOption(guard.id);
    await expect(bookingPage.getByRole("row")).toHaveCount(12); // header + cancelled + ten active
    for (const width of [320, 375, 768, 1024, 1440]) {
      await bookingPage.setViewportSize({ width, height: 1000 });
      const lastEdit = bookingPage.getByRole("button", { name: "Chỉnh sửa lịch đặt", exact: true }).last();
      const region = bookingPage.getByRole("region", { name: "Bảng dữ liệu cuộn ngang" });
      await region.focus();
      await expect(region).toBeFocused();
      await region.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
      await lastEdit.scrollIntoViewIfNeeded();
      await lastEdit.focus(); await expect(lastEdit).toBeInViewport();
      await bookingPage.keyboard.press("Enter");
      await expect(bookingPage.getByRole("dialog", { name: "Cập nhật lịch đặt", exact: true })).toBeVisible();
      await bookingPage.keyboard.press("Escape");
      await expect(bookingPage.getByRole("dialog")).toBeHidden();
      await expect(lastEdit).toBeFocused();
      assert.ok(await bookingPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await screenshot(bookingPage, "dense-bookings-keyboard.png");
    await bookingPage.getByLabel("Lọc ngày đặt", { exact: true }).fill("2030-01-01");
    await expect(bookingPage.getByText("Không có lịch đặt phù hợp", { exact: true })).toBeVisible();
    return { maintenance: [400, 400], cancelledSeatAndEdit: [400, 400], pauseStatuses: pause.map((r) => r.status()), staleEnd: 400, preservedFreshSession: true, futureBookings: 10, bookingKeyboardViewports: [320, 375, 768, 1024, 1440], emptyFilter: true };
  });
  const table = await action("table.save", { code: tag, name: `${tag} Table`, areaId: area.id, tableTypeId: type.id });
  const product = await action("product.save", { code: tag, name: `${tag} Drink`, salePrice: 15000 });
  await action("inventory.move", { productId: product.id, type: "IN", quantity: 10, reason: tag }, "WAREHOUSE");
  await action("customer.save", { fullName: `${tag} VIP`, phone: "0900000001" }, "CASHIER");
  await action("tier.save", { code: `${tag}-VIP`, name: `${tag} VIP 10%`, discountPercent: 10 }, "MANAGER");
  const customerId = one("SELECT id FROM customers WHERE full_name=?", `${tag} VIP`).id;
  const tierId = one("SELECT id FROM membership_tiers WHERE code=?", `${tag}-VIP`).id;
  await action("membership.save", { customerId, tierId }, "MANAGER");
  const service = pages.SERVICE, cashier = pages.CASHIER;
  let sessionId, invoiceId, total;
  const card = (page) => page.locator('[data-slot="card"]').filter({ hasText: `${tag} Table` });
  const details = async (page) => {
    const panel = page.locator('[data-slot="sheet-content"]').filter({ hasText: `${tag} Table` });
    if (!await panel.isVisible()) await page.locator("[data-table-id]").filter({ hasText: `${tag} Table` }).click();
    await panel.waitFor();
    return panel;
  };
  await check("GK-RC-01-mobile-start-and-two-context-conflict", async () => {
    await service.setViewportSize({ width: 375, height: 1000 });
    await cashier.setViewportSize({ width: 375, height: 1000 });
    await cashier.reload(); await nav(cashier, "Sơ đồ bàn");
    await (await details(cashier)).getByRole("button", { name: "Mở bàn", exact: true }).click();
    await cashier.getByLabel("Khách hàng (không bắt buộc)", { exact: true }).selectOption(customerId);
    await submit(cashier, "Bắt đầu tính giờ");
    await service.reload(); await nav(service, "Sơ đồ bàn");
    sessionId = one("SELECT id FROM play_sessions WHERE table_id=? AND status='ACTIVE'", table.id).id;
    await action("session.start", { tableId: table.id }, "SERVICE", 409);
    assert.equal(one("SELECT COUNT(*) n FROM play_sessions WHERE table_id=? AND status IN ('ACTIVE','PAUSED')", table.id).n, 1);
    await screenshot(service, "mobile-start.png");
    return { sessionId, activeSessions: 1, conflictingStart: 409 };
  });
  await check("GK-RC-02-mobile-order-price-snapshot-and-stock", async () => {
    for (const quantity of [0, -1]) await action("order.add", { sessionId, productId: product.id, quantity }, "SERVICE", 400);
    const inactive = await action("product.save", { code: `${tag}-INACTIVE`, name: `${tag} Inactive`, salePrice: 1000 });
    await action("product.delete", { id: inactive.id });
    await action("order.add", { sessionId, productId: inactive.id, quantity: 1 }, "SERVICE", 400);
    await action("order.add", { sessionId, productId: product.id, quantity: 1 }, "WAREHOUSE", 403);
    await action("inventory.move", { productId: product.id, type: "IN", quantity: 1 }, "SERVICE", 403);
    await (await details(service)).getByRole("button", { name: "Thêm món", exact: true }).click();
    await service.getByLabel("Sản phẩm / dịch vụ", { exact: true }).selectOption(product.id);
    await service.getByLabel("Số lượng", { exact: true }).fill("11");
    const shortage = service.waitForResponse((r) => r.url().endsWith("/api/action") && r.status() === 400);
    await service.getByRole("dialog").getByRole("button", { name: "Thêm vào order", exact: true }).click();
    await shortage;
    await expect(service.getByText("Tồn kho không đủ.", { exact: true }).first()).toBeVisible();
    assert.equal(one("SELECT COUNT(*) n FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.session_id=?", sessionId).n, 0);
    await service.getByLabel("Số lượng", { exact: true }).fill("2");
    await service.getByLabel("Ghi chú", { exact: true }).fill("Ít đá; giao đủ hai ly");
    await contexts.SERVICE.setOffline(true);
    await expect(service.getByText("Mất kết nối mạng. Đang hiển thị dữ liệu gần nhất.", { exact: true })).toBeVisible();
    await service.getByRole("dialog").getByRole("button", { name: "Thêm vào order", exact: true }).click();
    await expect(service.getByRole("dialog").getByRole("button", { name: "Thêm vào order", exact: true })).toBeEnabled();
    assert.equal(one("SELECT COUNT(*) n FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.session_id=?", sessionId).n, 0);
    await screenshot(service, "mobile-offline.png");
    await contexts.SERVICE.setOffline(false);
    const dialog = service.getByRole("dialog");
    // Simulate two rapid native form submissions; both use the real application handler.
    await dialog.locator("form").evaluate((form) => { form.requestSubmit(); form.requestSubmit(); });
    await dialog.waitFor({ state: "hidden" });
    assert.equal(one("SELECT COUNT(*) n FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.session_id=?", sessionId).n, 1);
    const item = one("SELECT oi.id, oi.unit_price FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.session_id=?", sessionId);
    assert.equal(item.unit_price, 15000);
    assert.equal(one("SELECT notes FROM order_items WHERE id=?", item.id).notes, "Ít đá; giao đủ hai ly");
    await action("session.end", { sessionId }, "SERVICE", 409);
    await action("invoice.create", { sessionId }, "CASHIER", 400);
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
    await action("order.item.status", { itemId: item.id, status: "CANCELLED" }, "SERVICE", 400);
    assert.equal(one("SELECT stock_quantity FROM products WHERE id=?", product.id).stock_quantity, 8);
    await screenshot(service, "mobile-served.png");
    return { quantity: 2, snapshotPrice: 15000, catalogPrice: 21000, finalStock: 8, saleEntries: 1, shortage: 400, invalidQuantity: [400, 400], inactiveProduct: 400, roleDenied: [403, 403], offlineWrites: 0, doubleSubmitItems: 1, notesPreserved: true, pendingEnd: 409, servedCancel: 400 };
  });
  await check("GK-RC-02-long-order-edit-cancel-no-stock-return", async () => {
    const extra = await action("product.save", { code: `${tag}-EXTRA`, name: `${tag} Món có ghi chú rất dài để kiểm tra thao tác trên màn hình điện thoại`, salePrice: 9000 });
    await action("inventory.move", { productId: extra.id, type: "IN", quantity: 20, reason: tag }, "WAREHOUSE");
    const items = [];
    for (let i = 0; i < 12; i++) items.push((await action("order.add", { sessionId, productId: extra.id, quantity: 1, notes: `Món ${i + 1}: không đường, ít đá, giao tại bàn, kiểm tra ghi chú nhiều dòng` }, "SERVICE")).itemId);
    await service.reload(); await nav(service, "Order & phục vụ");
    await expect(card(service).getByRole("combobox", { name: `Trạng thái ${tag} Món có ghi chú rất dài để kiểm tra thao tác trên màn hình điện thoại`, exact: true })).toHaveCount(12);
    const edit = card(service).getByRole("button", { name: `Sửa ${tag} Món có ghi chú rất dài để kiểm tra thao tác trên màn hình điện thoại`, exact: true }).last();
    await edit.click();
    await service.getByLabel("Số lượng", { exact: true }).fill("3");
    await service.getByLabel("Ghi chú", { exact: true }).fill("Đổi thành ba phần; chưa phục vụ");
    await submit(service, "Lưu");
    assert.equal(one("SELECT COUNT(*) n FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id=?) AND quantity=3 AND notes=?", sessionId, "Đổi thành ba phần; chưa phục vụ").n, 1);
    for (const width of [320, 375, 768, 1024, 1440]) {
      await service.setViewportSize({ width, height: 1000 });
      const metrics = await service.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
      assert.ok(metrics.scroll <= metrics.viewport + 1);
      await edit.scrollIntoViewIfNeeded(); await expect(edit).toBeInViewport();
    }
    await screenshot(service, "long-order-last-action.png");
    for (const itemId of items) await action("order.item.status", { itemId, status: "CANCELLED" }, "SERVICE");
    assert.equal(one("SELECT stock_quantity FROM products WHERE id=?", extra.id).stock_quantity, 20);
    assert.equal(one("SELECT COUNT(*) n FROM inventory_transactions WHERE product_id=? AND type='SALE'", extra.id).n, 0);
    return { lines: 13, cancelledLines: 12, editedQuantity: 3, notesPreserved: true, unservedStockUnchanged: 20, viewports: [320, 375, 768, 1024, 1440] };
  });
  await check("GK-RC-03-invoice-vietqr-controlled-ipn-report", async () => {
    // Controlled clock fixture only on this disposable D1, never on a user/staging DB.
    // One minute at 60k/hour, followed by an open pause, fixes table money at 1k.
    // No application response/money/stock/payment rows are fabricated.
    await action("session.pause", { sessionId }, "CASHIER");
    const clock = new DatabaseSync(path.join(state, files[0]));
    try {
      assert.equal(clock.prepare("UPDATE play_sessions SET started_at=? WHERE id=? AND status='PAUSED'").run("2026-01-04T16:59:00.000Z", sessionId).changes, 1);
      assert.equal(clock.prepare("UPDATE session_segments SET started_at=? WHERE session_id=? AND ended_at IS NULL AND hourly_rate=60000").run("2026-01-04T16:59:00.000Z", sessionId).changes, 1);
      assert.equal(clock.prepare("UPDATE session_pauses SET started_at=? WHERE session_id=? AND ended_at IS NULL").run("2026-01-04T17:00:00.000Z", sessionId).changes, 1);
    } finally { clock.close(); }
    await nav(service, "Sơ đồ bàn");
    await (await details(service)).getByRole("button", { name: "Kết thúc", exact: true }).click();
    await submit(service, "Xác nhận kết thúc");
    const tableAmount = one("SELECT table_amount FROM play_sessions WHERE id=?", sessionId).table_amount;
    assert.equal(tableAmount, 1000); // independent fixed-clock oracle
    total = 25000; // (1000 table + 2*15000 items) - 3100 VIP (10%) - 2900 voucher
    await cashier.setViewportSize({ width: 375, height: 1000 });
    await cashier.reload(); await nav(cashier, "Ca làm việc");
    await cashier.getByRole("button", { name: "Mở ca", exact: true }).click();
    await cashier.getByLabel("Tiền đầu ca (nghìn đồng)", { exact: true }).fill("100");
    await submit(cashier, "Lưu");
    const shiftId = one("SELECT ws.id FROM work_shifts ws JOIN users u ON u.id=ws.cashier_id WHERE u.email=? AND ws.status='OPEN'", fixture.credentials.CASHIER.email).id;
    await nav(cashier, "Hóa đơn");
    await cashier.getByRole("button", { name: "Tạo hóa đơn", exact: true }).click();
    await cashier.getByLabel("Phiên đã kết thúc", { exact: true }).selectOption(sessionId);
    await submit(cashier, "Lưu");
    const invoice = one("SELECT id, code, total_amount FROM invoices WHERE session_id=? AND status='ISSUED'", sessionId);
    invoiceId = invoice.id; assert.equal(invoice.total_amount, 27900);
    assert.equal(one("SELECT amount FROM invoice_adjustments WHERE invoice_id=? AND type='MEMBER_BENEFIT'", invoiceId).amount, 3100);
    await cashier.getByRole("row").filter({ hasText: invoice.code }).getByRole("button", { name: "Điều chỉnh", exact: true }).click();
    await cashier.getByLabel("Loại", { exact: true }).selectOption("DISCOUNT");
    await cashier.getByLabel("Số tiền (nghìn đồng)", { exact: true }).fill("2,9");
    await cashier.getByLabel("Lý do / Mã voucher", { exact: true }).fill(`${tag}-VOUCHER`);
    await submit(cashier, "Lưu");
    assert.equal(one("SELECT total_amount FROM invoices WHERE id=?", invoiceId).total_amount, total);
    const line = one("SELECT quantity,unit_price,amount,description FROM invoice_items WHERE invoice_id=? AND source_type='PRODUCT'", invoiceId);
    assert.equal(line.quantity, 2); assert.equal(line.unit_price, 15000); assert.equal(line.amount, 30000); assert.equal(line.description, `${tag} Drink`);
    assert.equal(one("SELECT COUNT(*) n FROM invoice_items WHERE invoice_id=? AND source_type='PRODUCT'", invoiceId).n, 1);
    await action("order.item.update", { itemId: one("SELECT source_id FROM invoice_items WHERE invoice_id=? AND source_type='PRODUCT'", invoiceId).source_id, quantity: 1 }, "SERVICE", 400);
    await action("invoice.pay", { invoiceId, amount: 0, method: "CASH" }, "SERVICE", 403);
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
    const manager = pages.MANAGER;
    await manager.reload();
    await nav(manager, "Hóa đơn");
    const managerInvoice = manager.getByRole("row").filter({ has: manager.getByText(invoice.code, { exact: true }) });
    await expect(managerInvoice.getByText("Chờ thanh toán", { exact: true })).toBeVisible();
    const managerSnapshot = await (await contexts.MANAGER.request.get(`${fixture.base}/api/app`)).json();
    assert.equal(managerSnapshot.paymentRequests.find((row) => row.order_code === data.paymentRequest.orderCode).status, "PENDING");
    await screenshot(manager, "sepay-manager-unpaid.png");
    const body = { notification_type: "ORDER_PAID", timestamp: Math.floor(Date.now()/1000), order: { id: `${tag}-order`, order_id: `${tag}-order`, order_status: "CAPTURED", order_currency: "VND", order_amount: String(total), order_invoice_number: data.paymentRequest.orderCode }, transaction: { id: `${tag}-txn`, payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: String(total) } };
    const ipn = (secret) => contexts.ADMIN.request.post(`${fixture.base}/api/payments/sepay/ipn`, { headers: { "x-secret-key": secret }, data: body });
    assert.equal((await ipn("wrong-test-secret")).status(), 401);
    assert.equal(one("SELECT COUNT(*) n FROM payments WHERE invoice_id=?", invoiceId).n, 0);
    await expect(managerInvoice.getByText("Đã thanh toán", { exact: true })).toHaveCount(0);
    const settlementStarted = performance.now();
    const cashierVisible = expect(cashier.getByText("Thanh toán SePay đã được IPN xác nhận thành công!", { exact: true })).toBeVisible({ timeout: 20000 }).then(() => Math.round(performance.now() - settlementStarted));
    const managerVisible = expect(managerInvoice.getByText("Đã thanh toán", { exact: true })).toBeVisible({ timeout: 20000 }).then(() => Math.round(performance.now() - settlementStarted));
    const settlement = Promise.all([cashierVisible, managerVisible]);
    const received = await Promise.all([ipn(process.env.BIDAFLOW_TEST_IPN_SECRET), ipn(process.env.BIDAFLOW_TEST_IPN_SECRET)]);
    assert.ok(received.every((r) => r.status() === 200));
    assert.equal(one("SELECT COUNT(*) n FROM payments WHERE invoice_id=?", invoiceId).n, 1);
    assert.equal(one("SELECT SUM(amount) total FROM payments WHERE invoice_id=?", invoiceId).total, total);
    assert.equal(one("SELECT status FROM invoices WHERE id=?", invoiceId).status, "PAID");
    assert.equal(one("SELECT COALESCE(SUM(amount),0) total FROM shift_cash_movements WHERE type='PAYMENT'").total, cashBefore);
    const [cashierObservedMs, managerObservedMs] = await settlement;
    await screenshot(manager, "sepay-manager-paid.png");
    await manager.reload();
    await nav(manager, "Hóa đơn");
    await expect(managerInvoice.getByText("Đã thanh toán", { exact: true })).toBeVisible();
    await expect(cashier.getByRole("button", { name: "Tạo yêu cầu SePay VietQR", exact: true })).toHaveCount(0);
    await screenshot(cashier, "mobile-vietqr-paid.png");
    await cashier.keyboard.press("Escape");
    await nav(cashier, "Ca làm việc");
    await cashier.getByRole("button", { name: "Chốt ca", exact: true }).click();
    await cashier.getByLabel("Tiền mặt thực tế (nghìn đồng)", { exact: true }).fill("100");
    await submit(cashier, "Lưu");
    assert.equal(one("SELECT difference FROM work_shifts WHERE id=? AND status='CLOSED'", shiftId).difference, 0);
    assert.equal(one("SELECT COALESCE(SUM(amount),0) total FROM shift_cash_movements WHERE shift_id=? AND type='PAYMENT'", shiftId).total, 0);
    await nav(manager, "Báo cáo");
    await manager.getByRole("button", { name: "Hôm nay", exact: true }).click();
    const expected = one("SELECT COALESCE(SUM(total_amount),0) total FROM invoices WHERE status='PAID' AND date(paid_at,'+7 hours')=date('now','+7 hours')").total;
    await expect(manager.getByText(new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(expected), { exact: true })).toBeVisible();
    await screenshot(manager, "paid-report.png");
    return { invoiceId, serviceAmount: 30000, tableAmount, independentClock: "60s at 60000/h then paused", memberBenefit: 3100, voucher: 2900, total, finalStock: 8, payments: 1, cashUnchanged: true, shiftDifference: 0, reportRevenue: expected, cashierObservedMs, managerObservedMs, providerScope: "synthetic local IPN; no hosted SePay checkout/bank transfer executed" };
  });
  await check("GK-RC-UC40-responsive-cash-ledger", async () => {
    const cashier = pages.CASHIER;
    await cashier.setViewportSize({ width: 375, height: 1000 });
    await nav(cashier, "Ca làm việc");
    await cashier.getByRole("button", { name: "Mở ca", exact: true }).click();
    await cashier.getByLabel("Tiền đầu ca (nghìn đồng)", { exact: true }).fill("100");
    await submit(cashier, "Lưu");
    for (const [title, amount, reason] of [
      ["Thu tiền ngoài hóa đơn", "20000", "Bổ sung tiền lẻ"],
      ["Chi tiền ngoài hóa đơn", "15000", "Chi tiền vệ sinh"],
    ]) {
      await cashier.getByRole("button", { name: title, exact: true }).click();
      await cashier.getByLabel("Số tiền (nghìn đồng)", { exact: true }).fill(String(Number(amount) / 1000));
      await cashier.getByLabel("Lý do", { exact: true }).fill(reason);
      await screenshot(cashier, amount === "20000" ? "uc40-thu-375.png" : "uc40-chi-375.png");
      await submit(cashier, "Lưu");
      await expect(cashier.getByRole("cell", { name: reason, exact: true })).toBeVisible();
    }
    for (const width of [320, 375, 768, 1024, 1440]) {
      await cashier.setViewportSize({ width, height: 1000 });
      assert.ok(await cashier.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await screenshot(cashier, `uc40-ledger-${width}.png`);
    }
    const snapshot = await (await contexts.CASHIER.request.get(`${fixture.base}/api/app`)).json();
    const shift = snapshot.shifts.find((row) => row.cashier_id === snapshot.user.id && row.status === "OPEN");
    await cashier.getByRole("button", { name: "Chốt ca", exact: true }).click();
    await cashier.getByLabel("Tiền mặt thực tế (nghìn đồng)", { exact: true }).fill("105");
    await submit(cashier, "Lưu");
    const closed = one("SELECT expected_cash, difference FROM work_shifts WHERE id=?", shift.id);
    assert.equal(closed.expected_cash, 105000);
    assert.equal(closed.difference, 0);
    await screenshot(cashier, "uc40-closed-1440.png");
    return { expectedCash: 105000, difference: 0 };
  });
  assert.deepEqual(pageErrors, []);
} catch (error) {
  process.exitCode = 1; console.error(error);
  for (const [role, page] of Object.entries(pages)) await screenshot(page, `failure-${role}.png`).catch(() => {});
} finally {
  await browser.close(); db.close();
  fs.writeFileSync(path.join(out, "browser.json"), JSON.stringify({ sourceSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), dirty: !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(), target: fixture.base, engine: "Playwright Chromium", database: "isolated local D1", providerScope: "controlled IPN only", cases, pageErrors }, null, 2));
}
