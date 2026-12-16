import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const baseUrl = process.env.BIDAFLOW_E2E_URL ?? "http://127.0.0.1:8788";
const baseOrigin = new URL(baseUrl).origin;
const setupCode = process.env.BIDAFLOW_TEST_SETUP_CODE ?? "bidaflow-local-qa-setup-code";
const ipnSecret = process.env.BIDAFLOW_TEST_IPN_SECRET ?? "";
const evidenceDir = path.resolve(process.cwd(), "docs", "qa", "evidence", "BK-RC-04");
fs.mkdirSync(evidenceDir, { recursive: true });

const runId = Date.now().toString(36).toUpperCase();
const tag = `BKRC04-${runId}`;
const password = `BidaFlow!${runId}`;

async function api(apiPath, { method = "GET", body, cookie, headers: extraHeaders, expectedStatus } = {}) {
  const headers = { "content-type": "application/json", origin: baseOrigin, ...(extraHeaders ?? {}) };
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
  if (fs.existsSync(defaultPath)) return chromium.launch({ headless: true });
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({ headless: true, channel });
    } catch {
      // try next
    }
  }
  return chromium.launch({ headless: true });
}

async function login(browser, email) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Email hoặc tên đăng nhập").fill(email);
  await page.getByLabel("Mật khẩu").fill(password);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await page.getByRole("button", { name: "Hóa đơn" }).or(page.getByRole("button", { name: "Báo cáo" })).first().waitFor({ timeout: 15_000 });
  return { context, page, pageErrors };
}

async function main() {
  const act = (action, payload, cookie, expectedStatus = 200) =>
    api("/api/action", { method: "POST", body: { action, payload }, cookie, expectedStatus });

  // 1. Bootstrap accounts
  const adminEmail = `admin-${runId.toLowerCase()}@bidaflow.test`;
  const adminCookie = (await api("/api/auth/register", {
    method: "POST",
    body: { fullName: `Admin ${tag}`, email: adminEmail, password, setupCode },
    expectedStatus: 201,
  })).cookie;
  const adminApp = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  const roles = new Map(adminApp.json.roles.map((r) => [r.code, r.id]));

  const staff = {};
  for (const roleCode of ["MANAGER", "CASHIER", "SERVICE", "WAREHOUSE"]) {
    const email = `${roleCode.toLowerCase()}-${runId.toLowerCase()}@bidaflow.test`;
    const inv = await act("user.invite", { roleId: roles.get(roleCode), email }, adminCookie);
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: { fullName: `${roleCode} ${tag}`, email, password, invitationCode: inv.json.data.invitationCode },
      expectedStatus: 201,
    });
    staff[roleCode] = { email, cookie: reg.cookie };
  }

  // 2. Seed catalog, tables, VIP 10% customer, 5 closed sessions
  const areaId = (await act("area.save", { code: `KV-${runId}`, name: "Khu BK04" }, adminCookie)).json.data.id;
  const typeId = (await act("tableType.save", { code: `TT-${runId}`, name: "Pool BK04", baseHourlyRate: 100_000 }, adminCookie)).json.data.id;
  const tableIds = [];
  for (let i = 1; i <= 5; i += 1) {
    tableIds.push((await act("table.save", { code: `B${i}-${runId}`, name: `Bàn ${i}`, areaId, tableTypeId: typeId }, adminCookie)).json.data.id);
  }
  const catId = (await act("category.save", { code: `CAT-${runId}`, name: "Đồ uống" }, adminCookie)).json.data.id;
  const prodId = (await act("product.save", { code: `PRD-${runId}`, name: "Sting Dâu", categoryId: catId, salePrice: 20_000 }, adminCookie)).json.data.id;
  await act("inventory.move", { productId: prodId, type: "IN", quantity: 100, unitCost: 10_000, reason: "Nhập đầu kỳ BK04" }, staff.WAREHOUSE.cookie);

  await act("customer.save", { fullName: "Hội Viên BK04", phone: "0904441122" }, staff.CASHIER.cookie);
  await act("tier.save", { code: `VIP10-${runId}`, name: "Vàng 10%", minPoints: 0, discountPercent: 10 }, staff.MANAGER.cookie);
  const setupSnap = (await api("/api/app", { cookie: adminCookie, expectedStatus: 200 })).json;
  const vipCustomerId = setupSnap.customers.find((c) => c.phone === "0904441122").id;
  const vipTierId = setupSnap.tiers.find((t) => t.code === `VIP10-${runId}`).id;
  await act("membership.save", { customerId: vipCustomerId, tierId: vipTierId }, staff.MANAGER.cookie);

  // Open cashier shift: 500,000 opening cash
  await act("shift.open", { openingCash: 500_000, notes: "Ca đối soát BK-RC-04" }, staff.CASHIER.cookie);

  const sessionIds = [];
  for (let i = 0; i < 5; i += 1) {
    const s = await act("session.start", { tableId: tableIds[i], customerId: i === 0 ? vipCustomerId : null }, staff.CASHIER.cookie);
    sessionIds.push(s.json.data.sessionId);
  }
  const oi0 = (await act("order.add", { sessionId: sessionIds[0], productId: prodId, quantity: 5 }, staff.SERVICE.cookie)).json.data.itemId;
  await act("order.item.status", { itemId: oi0, status: "SERVED" }, staff.SERVICE.cookie);
  for (const sid of sessionIds) await act("session.end", { sessionId: sid }, staff.CASHIER.cookie);

  // Create 5 invoices:
  // inv0 (VIP): normalize to 200,000 net -> pay 80,000 CASH + 60,000 CARD + 60,000 SePay IPN (or manual BANK_TRANSFER if no IPN secret) -> 20 points
  // inv1 (Zero VND): normalize to 50,000 -> 100% discount 50,000 -> total 0 -> settle 0 VND PAID
  // inv2 (Partial): normalize to 160,000 -> pay 60,000 CASH + 40,000 EWALLET -> remains ISSUED (100k paid, 60k remaining)
  // inv3 (Cancelled): normalize to 90,000 -> CANCELLED
  // inv4 (Post-shift-close): normalize to 80,000 -> pay BANK_TRANSFER 80,000 AFTER shift closes
  const invIds = [];
  for (const sid of sessionIds) {
    invIds.push((await act("invoice.create", { sessionId: sid }, staff.CASHIER.cookie)).json.data.invoiceId);
  }
  const beforeSnap = (await api("/api/app", { cookie: adminCookie, expectedStatus: 200 })).json;
  const norm = async (id, target, desc) => {
    const row = beforeSnap.invoices.find((x) => x.id === id);
    const diff = target - Number(row.total_amount);
    if (diff > 0) await act("invoice.adjust", { invoiceId: id, type: "SURCHARGE", amount: diff, description: desc }, staff.CASHIER.cookie);
    else if (diff < 0) await act("invoice.adjust", { invoiceId: id, type: "DISCOUNT", amount: Math.abs(diff), description: desc }, staff.CASHIER.cookie);
  };

  await norm(invIds[0], 220_000, "Gói giờ VIP BK04");
  await act("invoice.adjust", { invoiceId: invIds[0], type: "DISCOUNT", amount: 20_000, description: "Voucher BK04-20K" }, staff.CASHIER.cookie);
  await norm(invIds[1], 50_000, "Phí bàn 0đ");
  await norm(invIds[2], 160_000, "Phí bàn thu một phần");
  await norm(invIds[3], 90_000, "Phí bàn hủy");
  await norm(invIds[4], 80_000, "Phí bàn thu sau chốt ca");

  const beforeStateSnap = (await api("/api/app", { cookie: adminCookie, expectedStatus: 200 })).json;
  const beforeTables = {
    invoices: beforeStateSnap.invoices.map((i) => ({ code: i.code, status: i.status, total: i.total_amount, paid: i.paid_amount, discount: i.discount_amount, surcharge: i.surcharge_amount })),
    paymentsCount: beforeStateSnap.payments.length,
    vipPoints: beforeStateSnap.customers.find((c) => c.id === vipCustomerId).points ?? 0,
    shiftExpectedCash: beforeStateSnap.shifts[0].current_expected_cash,
    todayRevenue: beforeStateSnap.summary.today_revenue,
  };

  // Discount cap guard check on inv1 (total 50,000 -> discount 51,000 must fail 400)
  await act("invoice.adjust", { invoiceId: invIds[1], type: "DISCOUNT", amount: 51_000, description: "Quá tổng" }, staff.CASHIER.cookie, 400);
  // 100% discount on inv1 -> 0 VND -> settle 0 VND
  await act("invoice.adjust", { invoiceId: invIds[1], type: "DISCOUNT", amount: 50_000, description: "Miễn phí 100% BK04" }, staff.CASHIER.cookie);
  await act("invoice.pay", { invoiceId: invIds[1], method: "CASH", amount: 0, idempotencyKey: `bk04-zero-${runId}` }, staff.CASHIER.cookie);

  // Cancel inv3
  await act("invoice.cancel", { invoiceId: invIds[3], reason: "Khách hủy thử BK04" }, staff.CASHIER.cookie);

  // Settle inv0 (200,000): 80,000 CASH + 60,000 CARD + 60,000 SePay IPN (if configured)
  await act("invoice.pay", { invoiceId: invIds[0], method: "CASH", amount: 80_000, idempotencyKey: `bk04-inv0-cash-${runId}`, recordingMode: "COUNTER_CASH" }, staff.CASHIER.cookie);
  await act("invoice.pay", { invoiceId: invIds[0], method: "CARD", amount: 60_000, reference: `POS-${runId}-01`, idempotencyKey: `bk04-inv0-card-${runId}`, recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true }, staff.CASHIER.cookie);
  if (ipnSecret) {
    const ck = await api("/api/payments/sepay/checkout", {
      method: "POST",
      cookie: staff.CASHIER.cookie,
      body: { invoiceId: invIds[0], amount: 60_000, idempotencyKey: `bk04-sepay-${runId}` },
      expectedStatus: 200,
    });
    const orderCode = ck.json.data.paymentRequest.orderCode;
    await api("/api/payments/sepay/ipn", {
      method: "POST",
      headers: { "x-secret-key": ipnSecret },
      body: {
        timestamp: Math.floor(Date.now() / 1000),
        notification_type: "ORDER_PAID",
        order: { order_id: `NP-${runId}`, order_status: "CAPTURED", order_currency: "VND", order_amount: "60000.00", order_invoice_number: orderCode },
        transaction: { id: `tx-sepay-${runId}`, payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: "60000" },
      },
      expectedStatus: 200,
    });
  } else {
    await act("invoice.pay", { invoiceId: invIds[0], method: "BANK_TRANSFER", amount: 60_000, reference: `FT-${runId}-01`, idempotencyKey: `bk04-inv0-bank-${runId}`, recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true }, staff.CASHIER.cookie);
  }

  // Partial payment on inv2: 60,000 CASH + 40,000 EWALLET -> remains ISSUED (100k paid, 60k remaining)
  await act("invoice.pay", { invoiceId: invIds[2], method: "CASH", amount: 60_000, idempotencyKey: `bk04-inv2-cash-${runId}`, recordingMode: "COUNTER_CASH" }, staff.CASHIER.cookie);
  await act("invoice.pay", { invoiceId: invIds[2], method: "EWALLET", amount: 40_000, reference: `MOMO-${runId}-02`, idempotencyKey: `bk04-inv2-ew-${runId}`, recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true }, staff.CASHIER.cookie);

  // Close shift: expected = 500,000 + 80,000 + 60,000 = 640,000 (non-cash excluded!)
  const closed = await act("shift.close", { actualCash: 640_000, notes: "Chốt ca BK-RC-04" }, staff.CASHIER.cookie);
  assert.equal(closed.json.data.expectedCash, 640_000);
  assert.equal(closed.json.data.difference, 0);

  // Post-close contract: CASH blocked (400), BANK_TRANSFER allowed (200), shift untouched
  await act("invoice.pay", { invoiceId: invIds[4], method: "CASH", amount: 80_000, recordingMode: "COUNTER_CASH" }, staff.CASHIER.cookie, 400);
  await act("invoice.pay", { invoiceId: invIds[4], method: "BANK_TRANSFER", amount: 80_000, reference: `FT-POST-${runId}`, idempotencyKey: `bk04-inv4-bank-${runId}`, recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true }, staff.CASHIER.cookie);

  // Expected AFTER totals (pre-locked):
  // Paid invoices: inv0 (200k) + inv1 (0) + inv4 (80k) = 280,000 today_revenue!
  // Excluded: inv2 (ISSUED, 100k partial paid), inv3 (CANCELLED)
  // Total payments ledger: 80k + 60k + 60k + 60k + 40k + 80k = 380,000 (140k CASH + 240k non-cash)
  // Shift expected_cash: 500k + 140k = 640,000, diff = 0
  // VIP loyalty points: floor(200,000 / 10,000) = 20
  const afterSnap = (await api("/api/app", { cookie: adminCookie, expectedStatus: 200 })).json;
  const inv0After = afterSnap.invoices.find((i) => i.id === invIds[0]);
  const inv1After = afterSnap.invoices.find((i) => i.id === invIds[1]);
  const inv2After = afterSnap.invoices.find((i) => i.id === invIds[2]);
  const inv3After = afterSnap.invoices.find((i) => i.id === invIds[3]);
  const inv4After = afterSnap.invoices.find((i) => i.id === invIds[4]);
  const shiftAfter = afterSnap.shifts[0];
  const vipAfter = afterSnap.customers.find((c) => c.id === vipCustomerId);

  assert.equal(inv0After.status, "PAID");
  assert.equal(inv0After.paid_amount, 200_000);
  assert.equal(inv1After.status, "PAID");
  assert.equal(inv1After.total_amount, 0);
  assert.equal(inv1After.paid_amount, 0);
  assert.equal(inv2After.status, "ISSUED");
  assert.equal(inv2After.paid_amount, 100_000);
  assert.equal(inv3After.status, "CANCELLED");
  assert.equal(inv4After.status, "PAID");
  assert.equal(inv4After.paid_amount, 80_000);
  assert.equal(shiftAfter.expected_cash, 640_000);
  assert.equal(shiftAfter.difference, 0);
  assert.equal(afterSnap.summary.today_revenue, 280_000);
  assert.equal(vipAfter.points, 20);
  assert.equal(afterSnap.payments.reduce((s, p) => s + Number(p.amount), 0), 380_000);

  // Playwright visual receipt, ledger, shift, and KPI report screenshots
  const browser = await launchBrowser();
  const screenshots = [];
  try {
    const cashierUi = await login(browser, staff.CASHIER.email);
    await cashierUi.page.getByRole("button", { name: "Hóa đơn" }).click();
    await cashierUi.page.getByText(inv0After.code).first().waitFor({ timeout: 10_000 });
    await cashierUi.page.screenshot({ path: path.join(evidenceDir, "billing-ledger-reconciliation.png"), fullPage: true });
    screenshots.push("docs/qa/evidence/BK-RC-04/billing-ledger-reconciliation.png");

    await cashierUi.page.locator("tr", { hasText: inv0After.code }).first().getByRole("button", { name: "Phiếu" }).click();
    const receipt = cashierUi.page.locator('[data-receipt-print="true"]');
    await receipt.waitFor();
    await receipt.getByText(`POS-${runId}-01`).waitFor();
    await receipt.getByText("Voucher BK04-20K").waitFor();
    await cashierUi.page.screenshot({ path: path.join(evidenceDir, "receipt-multi-method.png"), fullPage: true });
    screenshots.push("docs/qa/evidence/BK-RC-04/receipt-multi-method.png");
    await receipt.getByRole("button", { name: "Đóng" }).first().click();

    await cashierUi.page.getByRole("button", { name: "Ca làm việc" }).click();
    await cashierUi.page.getByText("640.000").first().waitFor({ timeout: 10_000 });
    await cashierUi.page.screenshot({ path: path.join(evidenceDir, "shift-closed-reconciliation.png"), fullPage: true });
    screenshots.push("docs/qa/evidence/BK-RC-04/shift-closed-reconciliation.png");
    assert.equal(cashierUi.pageErrors.length, 0);
    await cashierUi.context.close();

    const managerUi = await login(browser, staff.MANAGER.email);
    await managerUi.page.getByRole("button", { name: "Báo cáo" }).click();
    await managerUi.page.getByRole("heading", { name: "Báo cáo & thống kê" }).waitFor();
    await managerUi.page.getByText("280.000").first().waitFor({ timeout: 10_000 });
    await managerUi.page.screenshot({ path: path.join(evidenceDir, "report-kpi-ict.png"), fullPage: true });
    screenshots.push("docs/qa/evidence/BK-RC-04/report-kpi-ict.png");
    assert.equal(managerUi.pageErrors.length, 0);
    await managerUi.context.close();
  } finally {
    await browser.close();
  }

  const evidenceReport = {
    ticket: "BK-RC-04",
    runTag: tag,
    environment: "D1_LOCAL (Wrangler Worker + local D1 + Playwright Chromium)",
    sepayIpnIncluded: Boolean(ipnSecret),
    before: beforeTables,
    after: {
      invoices: afterSnap.invoices.map((i) => ({ code: i.code, status: i.status, total: i.total_amount, paid: i.paid_amount, discount: i.discount_amount, surcharge: i.surcharge_amount })),
      payments: afterSnap.payments.map((p) => ({ invoiceCode: p.invoice_code, method: p.method, amount: p.amount, reference: p.reference, cashier: p.received_by_name })),
      paymentsSum: afterSnap.payments.reduce((s, p) => s + Number(p.amount), 0),
      shift: {
        openingCash: shiftAfter.opening_cash,
        cashPaymentsTotal: shiftAfter.cash_payments_total,
        expectedCash: shiftAfter.expected_cash,
        actualCash: shiftAfter.actual_cash,
        difference: shiftAfter.difference,
        status: shiftAfter.status,
      },
      vipLoyaltyPoints: vipAfter.points,
      todayRevenuePaidOnly: afterSnap.summary.today_revenue,
    },
    screenshots,
    status: "PASS",
  };

  fs.writeFileSync(
    path.join(evidenceDir, "reconciliation-before-after.json"),
    JSON.stringify(evidenceReport, null, 2) + "\n",
    "utf8",
  );
  console.log(JSON.stringify(evidenceReport, null, 2));
}

main().catch((err) => {
  console.error("BK-RC-04 verification failed:", err);
  process.exit(1);
});
