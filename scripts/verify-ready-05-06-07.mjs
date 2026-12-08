import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const baseUrl = process.env.BIDAFLOW_E2E_URL ?? "http://127.0.0.1:8788";
const baseOrigin = new URL(baseUrl).origin;
const setupCode = process.env.BIDAFLOW_TEST_SETUP_CODE ?? "bidaflow-local-qa-setup-code";
const evidenceDir = path.resolve(process.cwd(), "docs", "qa", "evidence", "BF-READY-05-06-07");
fs.mkdirSync(evidenceDir, { recursive: true });

const runId = Date.now().toString(36).toUpperCase();
const tag = `READY-${runId}`;
const password = `BidaFlow!${runId}`;

async function api(apiPath, { method = "GET", body, cookie, expectedStatus } = {}) {
  const headers = { "content-type": "application/json", origin: baseOrigin };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method,
    headers,
    signal: AbortSignal.timeout(15_000),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (expectedStatus !== undefined) {
    assert.equal(res.status, expectedStatus, `${method} ${apiPath} expected ${expectedStatus}, got ${res.status}: ${text}`);
  }
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, json, cookie: setCookie ? setCookie.split(";")[0] : cookie };
}

async function launchBrowser() {
  const defaultPath = chromium.executablePath();
  if (fs.existsSync(defaultPath)) {
    return chromium.launch({ headless: true });
  }
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({ headless: true, channel });
    } catch {
      // Try next installed browser channel
    }
  }
  return chromium.launch({ headless: true });
}

async function loginInContext(browser, email) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Email hoặc tên đăng nhập").fill(email);
  await page.getByLabel("Mật khẩu").fill(password);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await page.getByRole("button", { name: "Hóa đơn" }).or(page.getByRole("button", { name: "Kho hàng" })).first().waitFor({ timeout: 15_000 });
  return { context, page, pageErrors };
}

async function main() {
  const act = (action, payload, cookie, expectedStatus = 200) =>
    api("/api/action", { method: "POST", body: { action, payload }, cookie, expectedStatus });

  // 1. Bootstrap ADMIN and register MANAGER, CASHIER, SERVICE, WAREHOUSE in real local D1
  const adminEmail = `admin-${runId.toLowerCase()}@bidaflow.test`;
  const regAdmin = await api("/api/auth/register", {
    method: "POST",
    body: { fullName: `Admin ${tag}`, email: adminEmail, password, setupCode },
    expectedStatus: 201,
  });
  const adminCookie = regAdmin.cookie;
  const adminApp = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  const rolesByCode = new Map(adminApp.json.roles.map((r) => [r.code, r.id]));

  const staff = {};
  for (const roleCode of ["MANAGER", "CASHIER", "SERVICE", "WAREHOUSE"]) {
    const email = `${roleCode.toLowerCase()}-${runId.toLowerCase()}@bidaflow.test`;
    const inv = await act("user.invite", { roleId: rolesByCode.get(roleCode), email }, adminCookie);
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: { fullName: `${roleCode} ${tag}`, email, password, invitationCode: inv.json.data.invitationCode },
      expectedStatus: 201,
    });
    staff[roleCode] = { email, cookie: reg.cookie };
  }

  // 2. Seed tables, pricing, products, VIP customer & membership, and 4 closed sessions
  const areaId = (await act("area.save", { code: `KV-${runId}`, name: "Khu VIP" }, adminCookie)).json.data.id;
  const typeId = (await act("tableType.save", { code: `TT-${runId}`, name: "Pool Pro", baseHourlyRate: 100_000 }, adminCookie)).json.data.id;
  const tableIds = [];
  for (const idx of [1, 2, 3, 4]) {
    const t = await act("table.save", { code: `B${idx}-${runId}`, name: `Bàn ${idx}`, areaId, tableTypeId: typeId }, adminCookie);
    tableIds.push(t.json.data.id);
  }
  const catId = (await act("category.save", { code: `CAT-${runId}`, name: "Đồ uống" }, adminCookie)).json.data.id;
  const productId = (await act("product.save", { code: `PRD-${runId}`, name: "Sting Dâu", categoryId: catId, salePrice: 20_000 }, adminCookie)).json.data.id;
  await act("inventory.move", { productId, type: "IN", quantity: 100, unitCost: 12_000, reason: "Nhập đầu kỳ" }, staff.WAREHOUSE.cookie);

  await act("customer.save", { fullName: "Nguyễn Minh Hội Viên", phone: "0908881122" }, staff.CASHIER.cookie);
  await act("tier.save", { code: `GOLD-${runId}`, name: "Vàng 10%", minPoints: 0, discountPercent: 10 }, staff.MANAGER.cookie);
  const setupApp = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  const vipCustomerId = setupApp.json.customers.find((c) => c.phone === "0908881122").id;
  const goldTierId = setupApp.json.tiers.find((t) => t.code === `GOLD-${runId}`).id;
  await act("membership.save", { customerId: vipCustomerId, tierId: goldTierId }, staff.MANAGER.cookie);

  // Create 4 real closed sessions and invoices:
  // Inv1 (Walk-in, 100k table + 40k Sting = 140k) -> used for uncertain post-commit abort + retry test (CASH)
  // Inv2 (VIP 10% + Voucher 20k + Surcharge 10k: 200k table + 100k Sting = 300k - 30k - 20k + 10k = 260k) -> multi-method CASH 100k + BANK_TRANSFER 100k (pre-abort then retry) + EWALLET 60k
  // Inv3 (Walk-in, 160k) -> partial CASH 60k + CARD 40k, remains ISSUED (100k paid, 60k remaining)
  // Inv4 (Walk-in, 80k) -> duplicate external reference 409 check against Inv2's BANK_TRANSFER reference
  const sessionIds = [];
  for (let i = 0; i < 4; i += 1) {
    const s = await act("session.start", {
      tableId: tableIds[i],
      customerId: i === 1 ? vipCustomerId : null,
      notes: `Phiên ${i + 1}`,
    }, staff.CASHIER.cookie);
    sessionIds.push(s.json.data.sessionId);
  }
  const oi1 = (await act("order.add", { sessionId: sessionIds[0], productId, quantity: 2 }, staff.SERVICE.cookie)).json.data.itemId;
  await act("order.item.status", { itemId: oi1, status: "SERVED" }, staff.SERVICE.cookie);
  const oi2 = (await act("order.add", { sessionId: sessionIds[1], productId, quantity: 5 }, staff.SERVICE.cookie)).json.data.itemId;
  await act("order.item.status", { itemId: oi2, status: "SERVED" }, staff.SERVICE.cookie);

  for (const sid of sessionIds) {
    await act("session.end", { sessionId: sid }, staff.CASHIER.cookie);
  }
  const inv1Id = (await act("invoice.create", { sessionId: sessionIds[0] }, staff.CASHIER.cookie)).json.data.invoiceId;
  const inv2Id = (await act("invoice.create", { sessionId: sessionIds[1] }, staff.CASHIER.cookie)).json.data.invoiceId;
  const inv3Id = (await act("invoice.create", { sessionId: sessionIds[2] }, staff.CASHIER.cookie)).json.data.invoiceId;
  const inv4Id = (await act("invoice.create", { sessionId: sessionIds[3] }, staff.CASHIER.cookie)).json.data.invoiceId;

  // Adjust table items via direct invoice.adjust so amounts are deterministic regardless of millisecond play-time rounding
  const beforeInvSnapshot = await api("/api/app", { cookie: staff.CASHIER.cookie, expectedStatus: 200 });
  const inv1Orig = beforeInvSnapshot.json.invoices.find((x) => x.id === inv1Id);
  const inv2Orig = beforeInvSnapshot.json.invoices.find((x) => x.id === inv2Id);
  const inv3Orig = beforeInvSnapshot.json.invoices.find((x) => x.id === inv3Id);
  const inv4Orig = beforeInvSnapshot.json.invoices.find((x) => x.id === inv4Id);

  const normalizeInvoiceToTarget = async (inv, targetTotal, desc) => {
    const diff = targetTotal - inv.total_amount;
    if (diff > 0) {
      await act("invoice.adjust", { invoiceId: inv.id, type: "SURCHARGE", amount: diff, description: desc }, staff.CASHIER.cookie);
    } else if (diff < 0) {
      await act("invoice.adjust", { invoiceId: inv.id, type: "DISCOUNT", amount: Math.abs(diff), description: desc }, staff.CASHIER.cookie);
    }
  };
  await normalizeInvoiceToTarget(inv1Orig, 140_000, "Chuẩn hóa tổng bàn Inv1");
  // For Inv2: table_amount is ~0, service_amount = 100,000, member 10% = 10,000 -> total 90,000.
  // Add SURCHARGE 200,000 (tiền bàn gói) -> 290,000, then Voucher DISCOUNT 20,000 -> 270,000, minus 10,000 -> 260,000.
  await normalizeInvoiceToTarget(inv2Orig, 280_000, "Gói giờ bàn VIP");
  await act("invoice.adjust", { invoiceId: inv2Id, type: "DISCOUNT", amount: 20_000, description: "Voucher BIDA20K" }, staff.CASHIER.cookie);
  await normalizeInvoiceToTarget(inv3Orig, 160_000, "Gói giờ bàn Inv3");
  await normalizeInvoiceToTarget(inv4Orig, 80_000, "Gói giờ bàn Inv4");

  const browser = await launchBrowser();
  const evidence = {
    runTag: tag,
    baseUrl,
    environment: "local-wrangler-worker-d1",
    gatewayScope: "MANUAL_EXTERNAL (no payment gateway provider/sandbox configured)",
    checks: [],
    screenshots: [],
  };

  try {
    // 3. CASHIER Playwright context: BF-READY-05 + BF-READY-06
    const cashier = await loginInContext(browser, staff.CASHIER.email);

    // 3a. Open shift with 500,000 VND via UI
    await cashier.page.getByRole("button", { name: "Ca làm việc" }).click();
    await cashier.page.getByRole("button", { name: "Mở ca" }).click();
    await cashier.page.getByLabel("Tiền đầu ca").fill("500000");
    await cashier.page.getByRole("button", { name: "Lưu" }).click();
    await cashier.page.getByText("Ca đang mở").waitFor({ timeout: 10_000 });

    // Navigate to Billing
    await cashier.page.getByRole("button", { name: "Hóa đơn" }).click();
    await cashier.page.getByText(inv1Orig.code).waitFor({ timeout: 10_000 });

    // 3b. BF-READY-05 (Case A): Post-commit network drop on CASH payment + initial auto-resync failure -> manual Đồng bộ confirms D1 commit
    let postCommitInterceptedKey = null;
    let interceptPostCommit = true;
    let failInitialAppResync = false;
    await cashier.page.route("**/api/app", async (route) => {
      if (failInitialAppResync) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    await cashier.page.route("**/api/action", async (route) => {
      const req = route.request();
      const postData = req.postDataJSON();
      if (interceptPostCommit && postData?.action === "invoice.pay" && postData?.payload?.invoiceId === inv1Id) {
        interceptPostCommit = false;
        postCommitInterceptedKey = postData.payload.idempotencyKey;
        failInitialAppResync = true;
        // Let the real Worker/D1 commit the payment, then abort the browser response (and initial /api/app auto-resync)!
        await route.fetch();
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    const inv1Row = cashier.page.locator("tr", { hasText: inv1Orig.code });
    await inv1Row.getByRole("button", { name: "Thanh toán" }).click();
    const dialog = cashier.page.locator('[data-payment-dialog="true"]');
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Ghi nhận thanh toán" }).click();

    // Since both POST response and initial reload aborted, UI must stay uncertain with locked fields and preserved key
    await dialog.getByText("Trạng thái gửi trước chưa rõ — đang giữ khóa chống trùng").waitFor({ timeout: 10_000 });
    assert.ok(postCommitInterceptedKey, "Client must send idempotencyKey");
    assert.equal(await dialog.locator("#payment-method").isDisabled(), true, "Method must stay locked while uncertain");
    assert.equal(await dialog.locator("#payment-amount").isDisabled(), true, "Amount must stay locked while uncertain");
    assert.equal(await dialog.locator("#payment-reference").isDisabled(), true, "Reference must stay locked while uncertain");
    await dialog.getByText(postCommitInterceptedKey).waitFor();

    // Now allow /api/app to succeed and click Đồng bộ -> reveals the already-committed D1 payment
    failInitialAppResync = false;
    await dialog.getByRole("button", { name: "Đồng bộ" }).click();
    await dialog.getByText("Giao dịch trước đó đã được ghi nhận thành công trên máy chủ.").waitFor({ timeout: 10_000 });
    assert.equal(await dialog.locator('button[type="submit"]').count(), 0, "Submit button must hide once payment is verified in D1");
    await dialog.getByRole("button", { name: "Đóng" }).click();
    await dialog.waitFor({ state: "hidden" });
    await cashier.page.unroute("**/api/app");

    // Verify D1 has exactly 1 payment for Inv1
    const afterInv1 = await api("/api/app", { cookie: staff.CASHIER.cookie, expectedStatus: 200 });
    const inv1Pays = afterInv1.json.payments.filter((p) => p.invoice_id === inv1Id);
    assert.equal(inv1Pays.length, 1);
    assert.equal(inv1Pays[0].amount, 140_000);
    assert.equal(inv1Pays[0].idempotency_key, postCommitInterceptedKey);
    evidence.checks.push({ id: "READY-05-POST-COMMIT-RESYNC-RECOVERY", status: "PASS", idempotencyKey: postCommitInterceptedKey });

    // 3c. BF-READY-05 (Case B) + BF-READY-06: Inv2 multi-method (CASH 100k + BANK_TRANSFER 100k with pre-send abort, resync preserves uncertain state & exact key reuse + EWALLET 60k)
    const inv2Row = cashier.page.locator("tr", { hasText: inv2Orig.code });
    await inv2Row.getByRole("button", { name: "Thanh toán" }).click();
    await dialog.waitFor();
    await dialog.locator("#payment-amount").fill("100000");
    await dialog.getByRole("button", { name: "Ghi nhận thanh toán" }).click();
    await dialog.waitFor({ state: "hidden" });

    // Second payment on Inv2: BANK_TRANSFER 100,000, simulate pre-send network abort -> resync when unrecorded preserves uncertain -> retry reuses exact same idempotencyKey
    const bankKeys = [];
    let abortNextBank = true;
    await cashier.page.route("**/api/action", async (route) => {
      const postData = route.request().postDataJSON();
      if (postData?.action === "invoice.pay" && postData?.payload?.invoiceId === inv2Id && postData?.payload?.method === "BANK_TRANSFER") {
        bankKeys.push(postData.payload.idempotencyKey);
        if (abortNextBank) {
          abortNextBank = false;
          await route.abort("failed");
          return;
        }
        // Delay slightly to verify submit lock disables button in-flight
        await new Promise((r) => setTimeout(r, 250));
      }
      await route.continue();
    });

    await inv2Row.getByRole("button", { name: "Thanh toán" }).click();
    await dialog.waitFor();
    await dialog.locator("#payment-method").selectOption("BANK_TRANSFER");
    await dialog.locator('[data-payment-mode="MANUAL_EXTERNAL"]').waitFor();
    await dialog.locator("#payment-amount").fill("100000");
    await dialog.locator("#payment-reference").fill(`FT-${runId}-001`);
    await dialog.locator("#payment-external-confirmed").click();
    await cashier.page.screenshot({ path: path.join(evidenceDir, "payment-manual-external.png"), fullPage: true });
    evidence.screenshots.push("docs/qa/evidence/BF-READY-05-06-07/payment-manual-external.png");

    // First attempt aborts before reaching Worker
    await dialog.getByRole("button", { name: "Xác nhận đã nhận bên ngoài" }).click();
    await dialog.getByText("Trạng thái gửi trước chưa rõ — đang giữ khóa chống trùng").waitFor({ timeout: 10_000 });

    // Clicking Đồng bộ when D1 has NO matching payment must preserve uncertain state & locked fields (P2 regression)
    await dialog.getByRole("button", { name: "Đồng bộ" }).click();
    await dialog.getByText(/Đã đồng bộ dữ liệu từ máy chủ/).waitFor({ timeout: 10_000 });
    await dialog.getByText("Trạng thái gửi trước chưa rõ — đang giữ khóa chống trùng").waitFor();
    assert.equal(await dialog.locator("#payment-method").isDisabled(), true, "Method must remain locked after resync without verified payment");
    assert.equal(await dialog.locator("#payment-amount").isDisabled(), true, "Amount must remain locked after resync without verified payment");
    assert.equal(await dialog.locator("#payment-reference").isDisabled(), true, "Reference must remain locked after resync without verified payment");
    await dialog.getByText(bankKeys[0]).waitFor();

    // Retry reuses the EXACT same idempotencyKey and locks submit button while in-flight
    const retryBtn = dialog.getByRole("button", { name: "Thử lại thanh toán" });
    await retryBtn.click();
    assert.equal(await dialog.locator('button[type="submit"]').isDisabled(), true, "Submit button must lock while payment is in flight");
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });
    assert.equal(bankKeys.length, 2);
    assert.equal(bankKeys[0], bankKeys[1], "Retry must reuse identical idempotencyKey");
    evidence.checks.push({ id: "READY-05-PRE-SEND-RESYNC-PRESERVES-UNCERTAIN", status: "PASS", idempotencyKey: bankKeys[0] });

    // Third payment on Inv2: EWALLET 60,000 finishes Inv2
    await inv2Row.getByRole("button", { name: "Thanh toán" }).click();
    await dialog.waitFor();
    await dialog.locator("#payment-method").selectOption("EWALLET");
    await dialog.locator("#payment-reference").fill(`MOMO-${runId}-002`);
    await dialog.locator("#payment-external-confirmed").click();
    await dialog.getByRole("button", { name: "Xác nhận đã nhận bên ngoài" }).click();
    await dialog.waitFor({ state: "hidden" });

    // 3d. BF-READY-06 Duplicate external reference rejection on Inv4
    const inv4Row = cashier.page.locator("tr", { hasText: inv4Orig.code });
    await inv4Row.getByRole("button", { name: "Thanh toán" }).click();
    await dialog.waitFor();
    await dialog.locator("#payment-method").selectOption("BANK_TRANSFER");
    await dialog.locator("#payment-reference").fill(`FT-${runId}-001`);
    await dialog.locator("#payment-external-confirmed").click();
    await dialog.getByRole("button", { name: "Xác nhận đã nhận bên ngoài" }).click();
    await dialog.getByText(/Mã tham chiếu giao dịch bên ngoài đã được ghi nhận trước đó/).waitFor({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Đóng" }).click();
    await dialog.waitFor({ state: "hidden" });
    evidence.checks.push({ id: "READY-06-DUPLICATE-REFERENCE-409", status: "PASS", reference: `FT-${runId}-001` });

    // 3e. Partial payments on Inv3: 60,000 CASH + 40,000 CARD (leaving 60,000 ISSUED)
    const inv3Row = cashier.page.locator("tr", { hasText: inv3Orig.code });
    await inv3Row.getByRole("button", { name: "Thanh toán" }).click();
    await dialog.waitFor();
    await dialog.locator("#payment-amount").fill("60000");
    await dialog.getByRole("button", { name: "Ghi nhận thanh toán" }).click();
    await dialog.waitFor({ state: "hidden" });

    await inv3Row.getByRole("button", { name: "Thanh toán" }).click();
    await dialog.waitFor();
    await dialog.locator("#payment-method").selectOption("CARD");
    await dialog.locator("#payment-amount").fill("40000");
    await dialog.locator("#payment-reference").fill(`POS-${runId}-003`);
    await dialog.locator("#payment-external-confirmed").click();
    await dialog.getByRole("button", { name: "Xác nhận đã nhận bên ngoài" }).click();
    await dialog.waitFor({ state: "hidden" });

    // Verify reconciliation ledger and receipt dialog on Cashier
    await cashier.page.getByText("Sổ đối soát giao dịch thanh toán").waitFor();
    await cashier.page.screenshot({ path: path.join(evidenceDir, "payment-ledger-reconciliation.png"), fullPage: true });
    evidence.screenshots.push("docs/qa/evidence/BF-READY-05-06-07/payment-ledger-reconciliation.png");

    await inv2Row.getByRole("button", { name: "Phiếu" }).click();
    const receipt = cashier.page.locator('[data-receipt-print="true"]');
    await receipt.waitFor();
    await receipt.getByText(`FT-${runId}-001`).waitFor();
    await receipt.getByText(`MOMO-${runId}-002`).waitFor();
    await receipt.getByText("Voucher BIDA20K").waitFor();
    await cashier.page.screenshot({ path: path.join(evidenceDir, "receipt-print-preview.png"), fullPage: true });
    evidence.screenshots.push("docs/qa/evidence/BF-READY-05-06-07/receipt-print-preview.png");
    await receipt.getByRole("button", { name: "Đóng" }).click();

    // 3f. Close cashier shift and verify expected cash = 500,000 + 140,000 + 100,000 + 60,000 = 800,000
    await cashier.page.getByRole("button", { name: "Ca làm việc" }).click();
    await cashier.page.getByText("800.000").first().waitFor({ timeout: 10_000 });
    await cashier.page.getByRole("button", { name: "Chốt ca" }).click();
    await cashier.page.getByLabel("Tiền mặt thực tế").fill("800000");
    await cashier.page.getByRole("button", { name: "Lưu" }).click();
    await cashier.page.getByText("Đã đóng").or(cashier.page.getByText("CLOSED")).or(cashier.page.getByText("Chưa mở ca")).first().waitFor({ timeout: 10_000 });
    await cashier.page.screenshot({ path: path.join(evidenceDir, "shift-reconciliation.png"), fullPage: true });
    evidence.screenshots.push("docs/qa/evidence/BF-READY-05-06-07/shift-reconciliation.png");
    assert.equal(cashier.pageErrors.length, 0, `Cashier page errors: ${cashier.pageErrors.join("; ")}`);
    await cashier.context.close();

    // 4. MANAGER Playwright context: BF-READY-07 Reports + Timezone switch + KPI parity
    const manager = await loginInContext(browser, staff.MANAGER.email);
    await manager.page.getByRole("button", { name: "Báo cáo" }).click();
    await manager.page.getByRole("heading", { name: "Báo cáo & thống kê" }).waitFor();
    await manager.page.getByText("400.000").first().waitFor({ timeout: 10_000 });
    await manager.page.screenshot({ path: path.join(evidenceDir, "reports-kpi-ict.png"), fullPage: true });
    evidence.screenshots.push("docs/qa/evidence/BF-READY-05-06-07/reports-kpi-ict.png");

    // Switch timezone filter to UTC and apply
    await manager.page.getByLabel("Múi giờ báo cáo").selectOption("UTC");
    await manager.page.getByRole("button", { name: "Áp dụng" }).click();
    await manager.page.getByText(/· UTC/).waitFor({ timeout: 10_000 });
    await manager.page.screenshot({ path: path.join(evidenceDir, "reports-kpi-utc.png"), fullPage: true });
    evidence.screenshots.push("docs/qa/evidence/BF-READY-05-06-07/reports-kpi-utc.png");
    assert.equal(manager.pageErrors.length, 0, `Manager page errors: ${manager.pageErrors.join("; ")}`);
    await manager.context.close();

    // 5. SERVICE Playwright context: read-only invoice + receipt print view (no pay/adjust/cancel/create)
    const service = await loginInContext(browser, staff.SERVICE.email);
    await service.page.getByRole("button", { name: "Hóa đơn" }).click();
    await service.page.getByText(inv2Orig.code).first().waitFor({ timeout: 10_000 });
    assert.equal(await service.page.getByRole("button", { name: "Thanh toán" }).count(), 0);
    assert.equal(await service.page.getByRole("button", { name: "Tạo hóa đơn" }).count(), 0);
    await service.page.locator("tr", { hasText: inv2Orig.code }).first().getByRole("button", { name: "Phiếu" }).click();
    await service.page.locator('[data-receipt-print="true"]').waitFor();
    await service.page.screenshot({ path: path.join(evidenceDir, "service-readonly-receipt.png"), fullPage: true });
    evidence.screenshots.push("docs/qa/evidence/BF-READY-05-06-07/service-readonly-receipt.png");
    assert.equal(service.pageErrors.length, 0, `Service page errors: ${service.pageErrors.join("; ")}`);
    await service.context.close();

    // 6. Final API/D1 parity check
    const finalAdmin = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
    const finalInv1 = finalAdmin.json.invoices.find((i) => i.id === inv1Id);
    const finalInv2 = finalAdmin.json.invoices.find((i) => i.id === inv2Id);
    const finalInv3 = finalAdmin.json.invoices.find((i) => i.id === inv3Id);
    const finalInv4 = finalAdmin.json.invoices.find((i) => i.id === inv4Id);
    const finalShift = finalAdmin.json.shifts[0];
    const vipMember = finalAdmin.json.customers.find((c) => c.id === vipCustomerId);

    assert.equal(finalInv1.status, "PAID");
    assert.equal(finalInv1.paid_amount, 140_000);
    assert.equal(finalInv2.status, "PAID");
    assert.equal(finalInv2.paid_amount, 260_000);
    assert.equal(finalInv3.status, "ISSUED");
    assert.equal(finalInv3.paid_amount, 100_000);
    assert.equal(finalInv4.status, "ISSUED");
    assert.equal(finalInv4.paid_amount, 0);
    assert.equal(finalShift.expected_cash, 800_000);
    assert.equal(finalShift.actual_cash, 800_000);
    assert.equal(finalShift.difference, 0);
    assert.equal(finalAdmin.json.summary.today_revenue, 400_000);
    assert.equal(vipMember.points, 26);

    evidence.checks.push({
      id: "READY-07-D1-UI-PARITY",
      status: "PASS",
      metrics: {
        inv1Paid: finalInv1.paid_amount,
        inv2Paid: finalInv2.paid_amount,
        inv3Paid: finalInv3.paid_amount,
        inv3Remaining: finalInv3.total_amount - finalInv3.paid_amount,
        inv4Paid: finalInv4.paid_amount,
        shiftExpectedCash: finalShift.expected_cash,
        shiftDifference: finalShift.difference,
        todayRevenuePaidOnly: finalAdmin.json.summary.today_revenue,
        vipLoyaltyPoints: vipMember.points,
      },
    });

    fs.writeFileSync(
      path.join(evidenceDir, "verification-summary.json"),
      JSON.stringify(evidence, null, 2) + "\n",
      "utf8",
    );
    console.log(JSON.stringify(evidence, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("READY-05/06/07 verification failed:", err);
  process.exit(1);
});
