// End-to-end verification suite against a real Cloudflare Worker + D1 instance
// (supports isolated local Wrangler D1 via scripts/with-local-wrangler.mjs or dedicated staging via BIDAFLOW_E2E_URL).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const base = process.env.BIDAFLOW_E2E_URL ?? "http://127.0.0.1:8788";
const baseOrigin = new URL(base).origin;
const isLoopback = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname);
if (!isLoopback && (process.env.BIDAFLOW_E2E_ALLOW_REMOTE !== "1" || process.env.BIDAFLOW_E2E_ENV !== "staging")) {
  throw new Error(
    `Refusing remote E2E against ${base}. Set BIDAFLOW_E2E_ALLOW_REMOTE=1 and BIDAFLOW_E2E_ENV=staging for a dedicated test/staging D1 environment.`,
  );
}

const runId = Date.now().toString(36).toUpperCase();
const tag = `QA-E2E-${runId}`;
const password = "BidaFlowE2E!2026";
const setupCode = process.env.BIDAFLOW_TEST_SETUP_CODE ?? "bidaflow-local-qa-setup-code";
const results = [];

async function api(path, { method = "GET", body, cookie, origin = baseOrigin, expectedStatus } = {}) {
  const headers = { "content-type": "application/json" };
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = cookie;

  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    signal: AbortSignal.timeout(15_000),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }).catch((error) => { throw new Error(`${method} ${path}: ${error.message}`, { cause: error }); });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (expectedStatus !== undefined) {
    assert.equal(res.status, expectedStatus, `${method} ${path} expected ${expectedStatus}, got ${res.status}: ${text}`);
  }
  const setCookie = res.headers.get("set-cookie");
  const nextCookie = setCookie ? setCookie.split(";")[0] : cookie;
  return { status: res.status, headers: res.headers, json, cookie: nextCookie };
}

function record(id, description, detail = {}) {
  results.push({ id, description, status: "PASS", ...detail });
}

async function main() {
  // 1. Unauthenticated and cross-origin guards
  await api("/api/app", { expectedStatus: 401 });
  await api("/api/action", { method: "POST", body: { action: "area.save", payload: {} }, expectedStatus: 401 });
  record("E2E-01", "Unauthenticated requests return 401");

  // 2. Bootstrap / Admin authentication + negative auth checks
  const authStatus = await api("/api/auth/status", { expectedStatus: 200 });
  const adminEmail = `qa-admin-${runId.toLowerCase()}@bidaflow.test`;
  let adminCookie;
  let authenticatedEmail = adminEmail;

  if (!authStatus.json.initialized) {
    await api("/api/auth/register", {
      method: "POST",
      body: { fullName: `Admin ${tag}`, email: adminEmail, password, setupCode: "WRONG_SETUP" },
      expectedStatus: 403,
    });
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: { fullName: `Admin ${tag}`, email: adminEmail, password, setupCode },
      expectedStatus: 201,
    });
    adminCookie = reg.cookie;
  } else {
    const loginEmail = process.env.BIDAFLOW_E2E_ADMIN_EMAIL;
    const loginPassword = process.env.BIDAFLOW_E2E_ADMIN_PASSWORD;
    assert.ok(loginEmail && loginPassword, "Already initialized target requires BIDAFLOW_E2E_ADMIN_EMAIL and BIDAFLOW_E2E_ADMIN_PASSWORD");
    authenticatedEmail = loginEmail;
    const login = await api("/api/auth/login", {
      method: "POST",
      body: { identity: loginEmail, password: loginPassword },
      expectedStatus: 200,
    });
    adminCookie = login.cookie;
  }
  assert.ok(adminCookie, "Admin cookie must be present");

  await api("/api/auth/login", {
    method: "POST",
    body: { identity: authenticatedEmail, password: "WrongPassword1!" },
    expectedStatus: 401,
  });
  await api("/api/action", {
    method: "POST",
    body: { action: "area.save", payload: { code: "BAD", name: "Bad" } },
    cookie: adminCookie,
    origin: "https://evil.example.invalid",
    expectedStatus: 403,
  });
  record("E2E-02", "Admin auth, wrong password 401, and cross-origin 403 verified");

  if (isLoopback) {
    const avatarUrl = `${base}/api/profile/avatar`;
    console.log("Avatar HTTP: anonymous");
    assert.equal((await fetch(avatarUrl)).status, 401, "Avatar must require a session");
    console.log("Avatar HTTP: invalid");
    const invalidForm = new FormData();
    invalidForm.set("image", new File(["not an image"], "bad.png", { type: "image/png" }));
    assert.equal((await fetch(avatarUrl, { method: "POST", headers: { cookie: adminCookie, origin: baseOrigin }, body: invalidForm })).status, 400, "Magic bytes must be validated");
    console.log("Avatar HTTP: oversized");
    const oversizedForm = new FormData();
    oversizedForm.set("image", new File([Buffer.alloc(1024 * 1024 + 1)], "too-large.png", { type: "image/png" }));
    assert.equal((await fetch(avatarUrl, { method: "POST", headers: { cookie: adminCookie, origin: baseOrigin }, body: oversizedForm })).status, 413, "Oversized avatar must be rejected before parsing");
    console.log("Avatar HTTP: origin");
    const onePixelPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
    const validForm = new FormData();
    validForm.set("image", new File([onePixelPng], "avatar.png", { type: "image/png" }));
    assert.equal((await fetch(avatarUrl, { method: "POST", headers: { cookie: adminCookie, origin: "https://evil.example.invalid" }, body: validForm })).status, 403, "Cross-origin avatar upload must be rejected");
    assert.equal((await fetch(avatarUrl, { method: "POST", headers: { cookie: adminCookie, origin: baseOrigin }, body: validForm })).status, 204, "Own avatar upload must persist");
    const savedAvatar = await fetch(avatarUrl, { headers: { cookie: adminCookie } });
    assert.equal(savedAvatar.status, 200);
    assert.equal(savedAvatar.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await savedAvatar.arrayBuffer()), onePixelPng, "Stored avatar bytes must roundtrip through D1");
    const corruptPng = Buffer.from(onePixelPng);
    corruptPng[44] ^= 0xff;
    const corruptForm = new FormData();
    corruptForm.set("image", new File([corruptPng], "corrupt.png", { type: "image/png" }));
    assert.equal((await fetch(avatarUrl, { method: "POST", headers: { cookie: adminCookie, origin: baseOrigin }, body: corruptForm })).status, 400, "Corrupt PNG CRC must be rejected");
    const afterCorrupt = await fetch(avatarUrl, { headers: { cookie: adminCookie } });
    assert.deepEqual(Buffer.from(await afterCorrupt.arrayBuffer()), onePixelPng, "Rejected image must not overwrite avatar in D1");
    // A valid PNG tEXt chunk pushes the file past the previous 256 KiB cap.
    const metadata = Buffer.concat([Buffer.from("Comment\0"), Buffer.alloc(300 * 1024, 65)]);
    const chunkHeader = Buffer.alloc(8);
    chunkHeader.writeUInt32BE(metadata.length, 0);
    chunkHeader.write("tEXt", 4);
    let crc = -1;
    for (const byte of Buffer.concat([Buffer.from("tEXt"), metadata])) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const chunkCrc = Buffer.alloc(4);
    chunkCrc.writeUInt32BE((crc ^ -1) >>> 0);
    const largerPng = Buffer.concat([onePixelPng.subarray(0, -12), chunkHeader, metadata, chunkCrc, onePixelPng.subarray(-12)]);
    assert.ok(largerPng.length > 256 * 1024 && largerPng.length < 1024 * 1024);
    console.log("Avatar HTTP: large");
    const largerForm = new FormData();
    largerForm.set("image", new File([largerPng], "larger-avatar.png", { type: "image/png" }));
    assert.equal((await fetch(avatarUrl, { method: "POST", headers: { cookie: adminCookie, origin: baseOrigin }, body: largerForm })).status, 204, "Avatar above the old limit must upload");
    const largerSaved = await fetch(avatarUrl, { headers: { cookie: adminCookie } });
    assert.deepEqual(Buffer.from(await largerSaved.arrayBuffer()), largerPng, "Larger avatar must roundtrip through D1");
    record("E2E-AVATAR", "Avatar authentication, invalid file rejection, >256 KiB upload and persisted D1 roundtrip verified");
  }

  const act = (action, payload, cookie = adminCookie, expectedStatus = 200) =>
    api("/api/action", { method: "POST", body: { action, payload }, cookie, expectedStatus });

  // 3. Invite and register CASHIER, SERVICE, WAREHOUSE staff + RBAC checks
  const adminApp = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  const rolesByCode = new Map(adminApp.json.roles.map((r) => [r.code, r.id]));

  const staffCookies = {};
  const staffUserIds = [];
  for (const roleCode of ["MANAGER", "CASHIER", "SERVICE", "WAREHOUSE"]) {
    const staffEmail = `qa-${roleCode.toLowerCase()}-${runId.toLowerCase()}@bidaflow.test`;
    const inviteRes = await act("user.invite", { roleId: rolesByCode.get(roleCode), email: staffEmail });
    const inviteCode = inviteRes.json.data.invitationCode;

    // Wrong email for restricted invite -> 403
    await api("/api/auth/register", {
      method: "POST",
      body: { fullName: "Wrong Email", email: `other-${runId.toLowerCase()}@bidaflow.test`, password, invitationCode: inviteCode },
      expectedStatus: 403,
    });

    const regStaff = await api("/api/auth/register", {
      method: "POST",
      body: { fullName: `${roleCode} ${tag}`, email: staffEmail, password, invitationCode: inviteCode },
      expectedStatus: 201,
    });
    staffCookies[roleCode] = regStaff.cookie;

    // Replay single-use invitation -> 403
    await api("/api/auth/register", {
      method: "POST",
      body: { fullName: "Replay", email: staffEmail, password, invitationCode: inviteCode },
      expectedStatus: 403,
    });
  }
  if (process.env.BIDAFLOW_ROLE_BROWSER === "1") {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch();
    const expected = {
      ADMIN: [true, true], MANAGER: [true, true], CASHIER: [true, false],
      SERVICE: [true, false], WAREHOUSE: [false, false],
    };
    try {
      for (const [role, cookie] of Object.entries({ ADMIN: adminCookie, ...staffCookies })) {
        const [canSeeTables, canSeeReports] = expected[role];
        const pair = cookie.indexOf("=");
        for (const width of [1440, 390]) {
          const context = await browser.newContext({ viewport: { width, height: 900 } });
          try {
            await context.addCookies([{ name: cookie.slice(0, pair), value: cookie.slice(pair + 1), url: base }]);
            const page = await context.newPage();
            await page.goto(base);
            await page.locator("#main-content").waitFor();
            if (width < 768) await page.locator('[data-sidebar="trigger"]').click();
            const visibleNav = page.locator('[data-slot="sidebar-menu-button"]:visible');
            await visibleNav.first().waitFor();
            assert.equal(await visibleNav.filter({ hasText: /^S\u01a1 \u0111\u1ed3 b\u00e0n$/ }).count(), Number(canSeeTables), role);
            assert.equal(await visibleNav.filter({ hasText: /^B\u00e1o c\u00e1o$/ }).count(), Number(canSeeReports), role);
            const settingsResponse = await context.request.get(base + "/api/payments/settings");
            assert.equal(settingsResponse.status(), role === "ADMIN" ? 200 : 403, role);
            const paymentResponse = await context.request.get(base + "/api/payments/availability");
            assert.equal(paymentResponse.status(), ["ADMIN","MANAGER","CASHIER"].includes(role) ? 200 : 403, role);
          } finally { await context.close(); }
        }
      }
    } finally { await browser.close(); }
    record("E2E-ROLE-BROWSER", "Five authenticated roles at desktop/mobile, navigation and direct payment API authorization");
  }
  const refreshedAdmin = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  for (const u of refreshedAdmin.json.users) {
    if (String(u.email).includes(runId.toLowerCase()) && u.role_code !== "ADMIN") {
      staffUserIds.push({ id: u.id, roleId: u.role_id, fullName: u.full_name });
    }
  }

  // Negative RBAC assertions
  await act("area.save", { code: `NO-${runId}`, name: `No ${tag}` }, staffCookies.SERVICE, 403);
  await act("session.start", { tableId: "missing" }, staffCookies.WAREHOUSE, 403);
  const cashierApp = await api("/api/app", { cookie: staffCookies.CASHIER, expectedStatus: 200 });
  assert.equal(cashierApp.json.report, null, "Cashier must not see reports");
  assert.equal(cashierApp.json.summary.today_revenue, undefined, "Cashier must not see today_revenue");
  const whApp = await api("/api/app", { cookie: staffCookies.WAREHOUSE, expectedStatus: 200 });
  assert.equal(whApp.json.tables.length, 0, "Warehouse must not receive table board");
  record("E2E-03", "Staff invitation, single-use guard, and 403/filtered RBAC verified");

  // 4. Catalog, pricing, customer, membership, and inventory setup
  const areaId = (await act("area.save", { code: `AR-${runId}`, name: `Khu ${tag}` })).json.data.id;
  const tableTypeId = (await act("tableType.save", { code: `TT-${runId}`, name: `Pool ${tag}`, baseHourlyRate: 60000 })).json.data.id;
  const priceRuleId = (await act("price.save", { tableTypeId, name: `Giá ${tag}`, hourlyRate: 72000, priority: 1 })).json.data.id;
  const table1Id = (await act("table.save", { code: `T1-${runId}`, name: `Bàn 1 ${tag}`, areaId, tableTypeId })).json.data.id;
  const table2Id = (await act("table.save", { code: `T2-${runId}`, name: `Bàn 2 ${tag}`, areaId, tableTypeId })).json.data.id;
  await act("table.save", { code: `T1-${runId}`, name: `Trùng ${tag}`, areaId, tableTypeId }, adminCookie, 409);

  const catId = (await act("category.save", { code: `CAT-${runId}`, name: `Nhóm ${tag}` })).json.data.id;
  const productId = (await act("product.save", { code: `PRD-${runId}`, name: `Nước ${tag}`, categoryId: catId, salePrice: 20000 })).json.data.id;
  await act("inventory.move", { productId, type: "IN", quantity: 20, unitCost: 12000, reason: `Nhập ${tag}` }, staffCookies.WAREHOUSE);
  await act("inventory.move", { productId, type: "OUT", quantity: 99, reason: "Âm kho" }, staffCookies.WAREHOUSE, 400);

  await act("customer.save", { fullName: `Khách ${tag}`, phone: `09${runId.replace(/\D/g, "").padEnd(8, "7").slice(0, 8)}` }, staffCookies.CASHIER);
  await act("tier.save", { code: `VIP-${runId}`, name: `VIP ${tag}`, discountPercent: 10 });
  const afterSetupApp = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  const customerId = afterSetupApp.json.customers.find((c) => c.full_name === `Khách ${tag}`).id;
  const tierId = afterSetupApp.json.tiers.find((t) => t.code === `VIP-${runId}`).id;
  await act("membership.save", { customerId, tierId });
  record("E2E-04", "Catalog, pricing, duplicate checks, inventory guard, and membership persisted in D1");

  // 5. Reservation -> Seat -> Pause -> Resume -> Transfer -> Order -> End -> Invoice -> Payment -> Shift
  const startsAt = new Date(Date.now() + 60_000).toISOString();
  const endsAt = new Date(Date.now() + 3_600_000).toISOString();
  const reservationId = (
    await act("reservation.save", { tableId: table1Id, customerId, customerName: `Khách ${tag}`, customerPhone: "0900000001", startsAt, endsAt }, staffCookies.CASHIER)
  ).json.data.reservationId;
  // Overlapping reservation rejected
  await act("reservation.save", { tableId: table1Id, customerName: "Overlap", customerPhone: "0900000002", startsAt, endsAt }, staffCookies.CASHIER, 409);
  await act("reservation.status", { id: reservationId, status: "CONFIRMED" }, staffCookies.CASHIER);

  const sessionId = (await act("reservation.seat", { reservationId }, staffCookies.SERVICE)).json.data.sessionId;
  const midSessionApp = await api("/api/app", { cookie: staffCookies.CASHIER, expectedStatus: 200 });
  assert.equal(midSessionApp.json.tables.find((t) => t.id === table1Id).status, "PLAYING");

  await act("session.pause", { sessionId, reason: `Nghỉ ${tag}` }, staffCookies.CASHIER);
  await act("session.resume", { sessionId }, staffCookies.CASHIER);
  await act("session.transfer", { sessionId, toTableId: table2Id, reason: `Đổi bàn ${tag}` }, staffCookies.CASHIER);

  const afterTransferApp = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  assert.equal(afterTransferApp.json.tables.find((t) => t.id === table1Id).status, "AVAILABLE");
  assert.equal(afterTransferApp.json.tables.find((t) => t.id === table2Id).status, "PLAYING");

  const { itemId } = (await act("order.add", { sessionId, productId, quantity: 2 }, staffCookies.SERVICE)).json.data;
  await act("order.item.update", { itemId, quantity: 3, notes: `Ít đá ${tag}` }, staffCookies.SERVICE);
  await act("session.end", { sessionId }, staffCookies.SERVICE, 409);
  await act("session.end", { sessionId, confirmPendingOrders: true }, staffCookies.SERVICE);
  await act("invoice.create", { sessionId }, staffCookies.CASHIER, 400);

  // Serve twice idempotently -> deduct stock once (20 - 3 = 17)
  await act("order.item.status", { itemId, status: "SERVED" }, staffCookies.SERVICE);
  await act("order.item.status", { itemId, status: "SERVED" }, staffCookies.SERVICE);
  const afterServeApp = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  assert.equal(afterServeApp.json.products.find((p) => p.id === productId).stock_quantity, 17);

  await act("shift.open", { openingCash: 300000 }, staffCookies.CASHIER);
  const { invoiceId, total } = (await act("invoice.create", { sessionId }, staffCookies.CASHIER)).json.data;
  assert.ok(total > 0, "Invoice total must be positive");
  const { total: adjustedTotal } = (await act("invoice.adjust", { invoiceId, type: "SURCHARGE", amount: 5000, description: `Phụ thu ${tag}` }, staffCookies.CASHIER)).json.data;
  assert.equal(adjustedTotal, total + 5000);

  let displayToken;
  const displayRequest = (suffix = "", token = displayToken) => fetch(base + "/api/payments/display" + suffix, {
    headers: { Authorization: "Bearer " + token },
  });
  if (process.env.BIDAFLOW_PHASE1_HTTP === "1") {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
    const upload = async (query, cookie) => {
      const response = await fetch(base + "/api/images?" + query, {
        method: "POST", body: png, headers: { origin: baseOrigin, cookie, "content-type": "image/png" },
      });
      assert.equal(response.status, 201);
      return (await response.json()).data.id;
    };
    const imageId = await upload("purpose=PRODUCT&productId=" + encodeURIComponent(productId), staffCookies.WAREHOUSE);
    const image = await fetch(base + "/api/images/" + imageId, { headers: { cookie: staffCookies.SERVICE } });
    assert.equal(image.status, 200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    const qrImageId = await upload("purpose=BANK_QR", adminCookie);
    await api("/api/payments/settings", {method:"PUT", cookie:adminCookie, expectedStatus:200,
      body:{expectedVersion:0,bank:{name:"QA Bank",code:"QA",accountNumber:"123456789",accountHolder:"QA",active:true,qrImageId}}});
    const unavailable = await api("/api/payments/sepay/checkout", {method:"POST",cookie:staffCookies.CASHIER,expectedStatus:503,
      body:{invoiceId,amount:adjustedTotal,idempotencyKey:"qa-"+invoiceId}});
    assert.equal(unavailable.json.code, "SEPAY_NOT_CONFIGURED");
    const retry = await api("/api/payments/sepay/checkout", {method:"POST",cookie:staffCookies.CASHIER,expectedStatus:503,
      body:{invoiceId,amount:adjustedTotal,idempotencyKey:"qa-"+invoiceId}});
    assert.equal(retry.json.code, "SEPAY_NOT_CONFIGURED");
    const reopened = await api("/api/billing/checkout", {method:"POST",cookie:staffCookies.CASHIER,expectedStatus:200,body:{sessionId}});
    assert.equal(reopened.json.data.invoiceId,invoiceId);
    const minted = await api("/api/payments/display", {method:"POST",cookie:staffCookies.CASHIER,expectedStatus:200,body:{invoiceId}});
    displayToken = minted.json.data.token;
    assert.equal((await displayRequest("", "invalid")).status,401);
    const display = (await (await displayRequest()).json()).data;
    assert.equal(display.amountDue,adjustedTotal);
    assert.equal(display.paymentStatus,"UNPAID");
    assert.deepEqual(Buffer.from(await (await displayRequest("?image=1")).arrayBuffer()),png);
    record("E2E-PAYMENT-MEDIA", "D1 product and QR bytes, exact checkout recovery, unavailable SePay retry and scoped display");
  }

  const partAmount = Math.floor(adjustedTotal / 2);
  await act("invoice.pay", { invoiceId, method: "BANK_TRANSFER", amount: partAmount, reference: tag, recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true }, staffCookies.CASHIER);
  await act("invoice.pay", { invoiceId, method: "CASH", amount: adjustedTotal - partAmount, recordingMode: "COUNTER_CASH" }, staffCookies.CASHIER);

  if (displayToken) {
    const settled = (await (await displayRequest()).json()).data;
    assert.equal(settled.paymentStatus,"PAID");
    assert.equal(settled.amountDue,0);
    await api("/api/payments/display",{method:"DELETE",cookie:staffCookies.CASHIER,expectedStatus:204,body:{invoiceId}});
    assert.equal((await displayRequest()).status,401);
    record("E2E-DISPLAY-SETTLEMENT", "Cash and transfer settlement synchronize display and explicit revoke denies reads");
  }

  // Paid invoice immutability
  await act("invoice.adjust", { invoiceId, type: "DISCOUNT", amount: 1000, description: "Invalid" }, staffCookies.CASHIER, 400);
  await act("invoice.cancel", { invoiceId, reason: "Invalid" }, staffCookies.CASHIER, 400);
  await act("invoice.pay", { invoiceId, method: "CASH", amount: 1000 }, staffCookies.CASHIER, 400);
  const drawer = (await api("/api/app", { cookie: staffCookies.CASHIER, expectedStatus: 200 })).json;
  const shiftId = drawer.shifts.find((shift) => shift.status === "OPEN" && shift.cashier_id === drawer.user.id).id;
  const cashIn = { shiftId, direction: "CASH_IN", amount: 20000, reason: "Bổ sung tiền lẻ", idempotencyKey: crypto.randomUUID() };
  await act("shift.cashMovement", cashIn, staffCookies.SERVICE, 403);
  await act("shift.cashMovement", cashIn, staffCookies.CASHIER);
  assert.equal((await act("shift.cashMovement", cashIn, staffCookies.CASHIER)).json.data.deduplicated, true);
  await act("shift.cashMovement", { ...cashIn, direction: "CASH_OUT", amount: 15000, reason: "Chi tiền vệ sinh", idempotencyKey: crypto.randomUUID() }, staffCookies.CASHIER);
  const drawerTotal = 305000 + (adjustedTotal - partAmount);
  const closed = await act("shift.close", { actualCash: drawerTotal }, staffCookies.CASHIER);
  assert.deepEqual(closed.json.data, { expectedCash: drawerTotal, difference: 0 });
  record("E2E-UC40", "Thu/chi ngoài hóa đơn trên D1, replay, từ chối SERVICE và đối soát két");
  record("E2E-05", "Reservation, session transfer/pause/end, atomic stock serve, invoice pay/immutability, and shift close verified");

  // 6. Verify Admin snapshot, audit logs, reports (including #47 filters if present)
  const finalRead = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  const paidInv = finalRead.json.invoices.find((i) => i.id === invoiceId);
  assert.equal(paidInv.status, "PAID");
  assert.equal(paidInv.paid_amount, adjustedTotal);
  assert.ok(finalRead.json.auditLogs.some((l) => l.entity_id === invoiceId && l.action === "INVOICE_PAID"));

  if (finalRead.json.reportMeta) {
    const today = finalRead.json.reportMeta.to;
    const filtered = await api(`/api/app?reportFrom=${today}&reportTo=${today}&reportTz=Asia/Ho_Chi_Minh`, {
      cookie: adminCookie,
      expectedStatus: 200,
    });
    assert.ok(filtered.json.report.revenue.some((r) => r.day === today && r.revenue >= adjustedTotal));
    await api("/api/app?reportFrom=2026-11-11&reportTo=2026-11-10&reportTz=Asia/Ho_Chi_Minh", {
      cookie: adminCookie,
      expectedStatus: 400,
    });
    record("E2E-06", "Timezone-aware report filter query & invalid range 400 verified on D1");
  } else {
    record("E2E-06", "Base report snapshot verified (timezone filter extension pending #47 merge)");
  }

  if (isLoopback && process.env.BIDAFLOW_E2E_SCREENSHOTS_DIR) {
    const { chromium } = await import("@playwright/test");
    const directory = path.resolve(process.env.BIDAFLOW_E2E_SCREENSHOTS_DIR);
    fs.mkdirSync(directory, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    const [cookieName, cookieValue] = adminCookie.split("=");
    const screens = [
      ["tables", "Sơ đồ bàn"], ["reservations", "Đặt bàn"], ["orders", "Order & phục vụ"],
      ["customers", "Khách hàng"], ["billing", "Hóa đơn"], ["inventory", "Kho hàng"],
      ["shifts", "Ca làm việc"], ["reports", "Báo cáo"], ["admin", "Quản trị"],
      ["audit", "Nhật ký"], ["profile", "Hồ sơ"],
    ];
    try {
      for (const viewport of [{ label: "desktop", width: 1440, height: 900 }, { label: "tablet", width: 768, height: 1024 }, { label: "mobile", width: 390, height: 844 }]) {
        const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
        await context.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
        const page = await context.newPage();
        await page.goto(base, { waitUntil: "networkidle" });
        for (const [id, label] of screens) {
          if (id !== "tables") {
            if (viewport.width < 768) await page.getByRole("button", { name: "Mở hoặc đóng thanh điều hướng" }).click();
            await page.locator('[data-slot="sidebar-menu-button"]').filter({ hasText: label }).click();
            if (viewport.width < 768) await page.locator('[data-mobile="true"]').waitFor({ state: "hidden" });
          }
          if (id === "profile" && viewport.width === 1440) {
            const limit = 5 * 1024 * 1024;
            const input = page.getByLabel("Tải ảnh đại diện");
            await input.setInputFiles({ name: "oversize.png", mimeType: "image/png", buffer: Buffer.alloc(limit + 1) });
            await page.getByText("Chọn ảnh PNG, JPEG hoặc WebP tối đa 5 MB.", { exact: true }).waitFor();
            const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
            const { crc32 } = await import("node:zlib");
            const chunk = Buffer.alloc(limit - pixel.length, 65);
            chunk.writeUInt32BE(chunk.length - 12);
            chunk.write("tEXtComment\0", 4);
            chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
            const avatarPng = Buffer.concat([pixel.subarray(0, -12), chunk, pixel.subarray(-12)]);
            assert.equal(avatarPng.length, limit);
            const saved = page.waitForResponse((response) => response.url().includes("/api/profile/avatar") && response.request().method() === "POST");
            await page.getByLabel("Tải ảnh đại diện").setInputFiles({ name: "qa-avatar.png", mimeType: "image/png", buffer: avatarPng });
            assert.equal((await saved).status(), 204, "Profile file control must save the avatar through the app");
            await page.getByText("Đã cập nhật ảnh đại diện.").waitFor({ state: "visible" });
            await page.waitForFunction(() => {
              const image = document.querySelector('#main-content img[src*="/api/profile/avatar"]');
              return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
            });
          }
          await page.screenshot({ path: path.join(directory, `${viewport.label}-${id}.png`) });
        }
        await context.close();
      }
      for (const viewport of [{ label: "desktop", width: 1440, height: 900 }, { label: "mobile", width: 390, height: 844 }]) {
        const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
        await page.goto(base, { waitUntil: "networkidle" });
        await page.getByText("Chào mừng trở lại").waitFor({ state: "visible" });
        await page.screenshot({ path: path.join(directory, `${viewport.label}-auth.png`) });
        await page.close();
      }
      const serviceCookie = staffCookies.SERVICE.split("=");
      const serviceContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await serviceContext.addCookies([{ name: serviceCookie[0], value: serviceCookie[1], url: base }]);
      const servicePage = await serviceContext.newPage();
      await servicePage.goto(base, { waitUntil: "networkidle" });
      await servicePage.getByRole("button", { name: "Đăng xuất" }).click();
      await servicePage.getByRole("heading", { name: "Đăng xuất khỏi BidaFlow?" }).waitFor({ state: "visible" });
      await servicePage.getByRole("dialog").getByRole("button", { name: "Đăng xuất" }).click();
      await servicePage.getByText("Chào mừng trở lại").waitFor({ state: "visible" });
      await serviceContext.close();
      await api("/api/app", { cookie: staffCookies.SERVICE, expectedStatus: 401 });
      record("E2E-UI", "35 screenshots of the real app, avatar upload and confirmed UI logout with D1 session invalidation");
    } finally { await browser.close(); }
  }

  // 7. Cleanup test catalog, tables, prices, and lock temporary E2E staff
  await act("product.delete", { id: productId });
  await act("category.delete", { id: catId });
  await act("price.delete", { id: priceRuleId });
  await act("table.delete", { id: table1Id });
  await act("table.delete", { id: table2Id });
  await act("tableType.delete", { id: tableTypeId });
  await act("area.delete", { id: areaId });
  for (const s of staffUserIds) {
    await act("user.update", { id: s.id, roleId: s.roleId, fullName: s.fullName, status: "LOCKED" });
  }
  const afterCleanup = await api("/api/app", { cookie: adminCookie, expectedStatus: 200 });
  assert.equal(afterCleanup.json.tables.some((t) => t.id === table1Id || t.id === table2Id), false);
  assert.equal(afterCleanup.json.products.some((p) => p.id === productId), false);
  record("E2E-07", "Isolated test fixtures deactivated/locked and verified absent from active catalog");

  // 8. Logout invalidates cookie
  const logoutRes = await api("/api/auth/logout", { method: "POST", body: {}, cookie: adminCookie, expectedStatus: 200 });
  assert.match(logoutRes.headers.get("set-cookie") ?? "", /Max-Age=0/);
  await api("/api/app", { cookie: adminCookie, expectedStatus: 401 });
  record("E2E-08", "Logout clears session in D1 and subsequent /api/app returns 401");

  console.log(JSON.stringify({
    target: base,
    environmentType: isLoopback ? "local-wrangler-d1" : process.env.BIDAFLOW_E2E_ENV,
    runTag: tag,
    totalSteps: results.length,
    passedSteps: results.filter((r) => r.status === "PASS").length,
    steps: results,
  }, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ target: base, runTag: tag, environmentType: isLoopback ? "local-wrangler-d1" : process.env.BIDAFLOW_E2E_ENV, steps: results, status: "FAIL" }, null, 2));
  console.error("E2E D1 failed:", err);
  process.exit(1);
});
