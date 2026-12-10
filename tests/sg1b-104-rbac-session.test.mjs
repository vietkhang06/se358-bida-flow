import { test, beforeEach, afterEach, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { operationsFixture } from "./helpers/operations-fixture.mjs";
import { createJsonRequest } from "./helpers/test-fixture.mjs";
import * as statusRoute from "../app/api/auth/status/route.ts";
import * as logoutRoute from "../app/api/auth/logout/route.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let f;
beforeEach(async () => { f = await operationsFixture(); });
afterEach(() => f.db._raw.close());

async function callApi(action, payload, cookie, origin = "http://localhost") {
  const headers = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  if (origin) headers.origin = origin;
  return f.actionRoute.POST(new Request("http://localhost/api/action", {
    method: "POST",
    headers,
    body: JSON.stringify({ action, payload }),
  }));
}

describe("SG1B-104: 5-role RBAC alignment, WebMCP gating, and session lifecycle", () => {
  test("UI gates CustomersView, BillingView, ShiftsView, WebMCP tools, and logout verification", () => {
    const uiSource = fs.readFileSync(path.join(root, "components/bidaflow-app.tsx"), "utf8");
    assert.match(uiSource, /canManageCustomers\s*=\s*allowed\("CUSTOMERS_MANAGE"\)/);
    assert.match(uiSource, /canManageMemberships\s*=\s*allowed\("MEMBERSHIPS_MANAGE"\)/);
    assert.match(uiSource, /canManageInvoices\s*=\s*allowed\("INVOICES_MANAGE"\)/);
    assert.match(uiSource, /canManagePayments\s*=\s*allowed\("PAYMENTS_MANAGE"\)/);
    assert.match(uiSource, /canManageShifts\s*=\s*props\.data\.user\.roleCode === "ADMIN" \|\| props\.data\.user\.permissions\.includes\("SHIFTS_MANAGE"\)/);
    assert.match(uiSource, /if \(canTool\("SESSIONS_MANAGE"\)\)/);
    assert.match(uiSource, /if \(canTool\("RESERVATIONS_MANAGE"\)\)/);
    assert.match(uiSource, /Chưa xác nhận được đăng xuất/);
    assert.match(uiSource, /Thử đăng xuất lại/);
    assert.match(uiSource, /Xác minh phiên/);
  });

  test("5-role server allow/deny matrix prevents UI-hidden actions and client actor/role spoofing", async () => {
    // SERVICE has INVOICES_VIEW but must be denied all INVOICES_MANAGE & PAYMENTS_MANAGE mutations
    for (const [action, payload] of [
      ["invoice.create", { sessionId: "ses_missing" }],
      ["invoice.pay", { invoiceId: "inv_missing", method: "CASH" }],
      ["invoice.adjust", { invoiceId: "inv_missing", description: "x", amount: 1000 }],
      ["invoice.split", { invoiceId: "inv_missing", itemIds: ["i1"] }],
      ["invoice.cancel", { invoiceId: "inv_missing", reason: "x" }],
      ["invoice.merge", { targetInvoiceId: "inv1", sourceInvoiceIds: ["inv2"] }],
      ["session.pause", { sessionId: "ses_1" }],
      ["session.resume", { sessionId: "ses_1" }],
      ["session.transfer", { sessionId: "ses_1", toTableId: "tbl_2" }],
    ]) {
      const res = await callApi(action, payload, f.serviceCookie);
      assert.equal(res.status, 403, `${action} should return 403 for SERVICE`);
      assert.equal((await res.json()).code, "FORBIDDEN");
    }

    // CASHIER has CUSTOMERS_MANAGE (allowed customer.save) but lacks MEMBERSHIPS_MANAGE (denied membership.save)
    const custOk = await callApi("customer.save", { fullName: "Khách Ca" }, f.cashierCookie);
    assert.equal(custOk.status, 200);
    const memDenied = await callApi("membership.save", { customerId: "cus_1", tierId: "tier_1" }, f.cashierCookie);
    assert.equal(memDenied.status, 403);
    assert.equal((await memDenied.json()).code, "FORBIDDEN");

    // WAREHOUSE denied session.start, reservation.save, shift.open
    for (const [action, payload] of [
      ["session.start", { tableId: "tbl_1" }],
      ["reservation.save", { tableId: "tbl_1", customerName: "A", customerPhone: "090", startsAt: "2099-01-01T10:00:00Z", endsAt: "2099-01-01T11:00:00Z" }],
      ["shift.open", {}],
    ]) {
      const res = await callApi(action, payload, f.warehouseCookie);
      assert.equal(res.status, 403, `${action} should return 403 for WAREHOUSE`);
      assert.equal((await res.json()).code, "FORBIDDEN");
    }

    // Client-spoofed role/actor fields cannot elevate permissions or overwrite another user
    const spoofed = await callApi("profile.update", {
      fullName: "Service Spoof",
      id: "usr_admin",
      userId: "usr_admin",
      roleId: "role_admin",
      roleCode: "ADMIN",
      permissions: ["USERS_MANAGE", "ROLES_MANAGE"],
    }, f.serviceCookie);
    assert.equal(spoofed.status, 200);
    assert.equal((await f.one("SELECT role_id FROM users WHERE id='usr_service'")).role_id, "role_service");
    assert.equal((await f.one("SELECT full_name FROM users WHERE id='usr_admin'")).full_name, "Admin Test");
  });

  test("session lifecycle: logout invalidates cookie, status verifies revocation, and role/lock changes apply immediately", async () => {
    // 1. Valid session reads /api/app
    const appOk = await f.appRoute.GET(createJsonRequest("http://localhost/api/app", "GET", null, f.cashierCookie));
    assert.equal(appOk.status, 200);

    // 2. Logout revokes session on server and status confirms user: null
    const out = await logoutRoute.POST(createJsonRequest("http://localhost/api/auth/logout", "POST", {}, f.cashierCookie));
    assert.equal(out.status, 200);

    const statusAfter = await (await statusRoute.GET(createJsonRequest("http://localhost/api/auth/status", "GET", null, f.cashierCookie))).json();
    assert.equal(statusAfter.user, null);

    // 3. Old cookie is rejected on /api/app and /api/action
    const appOld = await f.appRoute.GET(createJsonRequest("http://localhost/api/app", "GET", null, f.cashierCookie));
    assert.equal(appOld.status, 401);
    const actionOld = await callApi("shift.open", {}, f.cashierCookie);
    assert.equal(actionOld.status, 401);
    assert.equal((await actionOld.json()).code, "UNAUTHENTICATED");

    // 4. Locking an active user revokes their session immediately
    const lockRes = await callApi("user.update", {
      id: "usr_service",
      roleId: "role_service",
      fullName: "Service Locked",
      status: "LOCKED",
    }, f.adminCookie);
    assert.equal(lockRes.status, 200);
    const serviceAppAfterLock = await f.appRoute.GET(createJsonRequest("http://localhost/api/app", "GET", null, f.serviceCookie));
    assert.equal(serviceAppAfterLock.status, 401);
  });
});
