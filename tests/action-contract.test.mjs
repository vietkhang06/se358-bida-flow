import { test, beforeEach, afterEach, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { operationsFixture } from "./helpers/operations-fixture.mjs";
import { createJsonRequest } from "./helpers/test-fixture.mjs";
import { ACTION_ERROR_CODES, ACTION_NAMES, actionPayloadSchemas } from "../lib/action-contract.ts";
import { operationPermissions } from "../lib/operations.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let f;
beforeEach(async () => { f = await operationsFixture(); });
afterEach(() => f.db._raw.close());

async function postRawAction(body, cookie = f.managerCookie, origin = "http://localhost") {
  const headers = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  if (origin) headers.origin = origin;
  return f.actionRoute.POST(new Request("http://localhost/api/action", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

describe("BF-PLAT-04: typed action payloads and stable error contracts", () => {
  test("client-safe contract module has no server/D1 imports and matches baseline + handlers bidirectionally", () => {
    const contractSource = fs.readFileSync(path.join(root, "lib/action-contract.ts"), "utf8");
    assert.doesNotMatch(contractSource, /cloudflare:workers|@\/lib\/server|getRawDb|drizzle-orm/);

    const baseline = JSON.parse(fs.readFileSync(path.join(root, "docs/PM_PLATFORM_ACTION_BASELINE.json"), "utf8"));
    const routeSource = fs.readFileSync(path.join(root, "app/api/action/route.ts"), "utf8");
    const legacyCases = [...routeSource.matchAll(/\bcase "([a-zA-Z.]+)": \{/g)].map((m) => m[1]);
    const delegatedNames = Object.keys(operationPermissions);
    const handlerNames = [...new Set([...delegatedNames, ...legacyCases])].sort();
    const schemaNames = [...ACTION_NAMES].sort();
    const baselineNames = Object.keys(baseline.actions).sort();

    assert.equal(schemaNames.length, baseline.actionCount);
    assert.equal(Object.keys(actionPayloadSchemas).length, baseline.actionCount);
    assert.deepEqual(schemaNames, baselineNames);
    assert.deepEqual(schemaNames, handlerNames);
  });

  test("delegated and legacy success paths preserve { ok: true, data } and omitted payload works for shift.open", async () => {
    const delegated = await postRawAction({ action: "area.save", payload: { code: "VIP", name: "Khu VIP" } });
    assert.equal(delegated.status, 200);
    const delegatedJson = await delegated.json();
    assert.equal(delegatedJson.ok, true);
    assert.equal(typeof delegatedJson.data.id, "string");

    const legacy = await postRawAction({ action: "customer.save", payload: { fullName: "Nguyễn Văn A" } });
    assert.equal(legacy.status, 200);
    assert.deepEqual(await legacy.json(), { ok: true, data: null });

    const omittedPayload = await postRawAction({ action: "shift.open" }, f.cashierCookie);
    assert.equal(omittedPayload.status, 200);
    assert.deepEqual(await omittedPayload.json(), { ok: true, data: null });
  });

  test("distinguishes INVALID_JSON, INVALID_REQUEST, ACTION_NOT_FOUND, and INVALID_PAYLOAD without mutating DB or audit", async () => {
    const areasBefore = (await f.one("SELECT COUNT(*) n FROM areas")).n;
    const logsBefore = (await f.one("SELECT COUNT(*) n FROM audit_logs")).n;

    const badJson = await postRawAction("{not-json");
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assert.equal(badJsonBody.code, "INVALID_JSON");
    assert.equal(typeof badJsonBody.error, "string");

    for (const envelope of [null, [], { action: 123 }, { action: "area.save", payload: [] }]) {
      const res = await postRawAction(envelope);
      assert.equal(res.status, 400);
      const json = await res.json();
      assert.equal(json.code, "INVALID_REQUEST");
      assert.equal(typeof json.error, "string");
    }

    const unknownAction = await postRawAction({ action: "unknown.action", payload: {} });
    assert.equal(unknownAction.status, 404);
    const unknownBody = await unknownAction.json();
    assert.equal(unknownBody.code, "ACTION_NOT_FOUND");
    assert.equal(typeof unknownBody.error, "string");

    const invalidPayload = await postRawAction({ action: "area.save", payload: { code: "X", name: "X", sortOrder: "abc" } });
    assert.equal(invalidPayload.status, 400);
    const invalidBody = await invalidPayload.json();
    assert.equal(invalidBody.code, "INVALID_PAYLOAD");
    assert.equal(typeof invalidBody.error, "string");
    assert.ok(Array.isArray(invalidBody.issues));
    assert.equal(invalidBody.issues[0].path, "sortOrder");

    assert.equal((await f.one("SELECT COUNT(*) n FROM areas")).n, areasBefore);
    assert.equal((await f.one("SELECT COUNT(*) n FROM audit_logs")).n, logsBefore);
  });

  test("strips unknown extra keys safely while rejecting malformed types", async () => {
    const res = await postRawAction({
      action: "area.save",
      payload: { code: "A2", name: "Khu A2", extraAdminFlag: true, id: null },
    });
    assert.equal(res.status, 200);
    const saved = await f.one("SELECT code, name FROM areas WHERE code='A2'");
    assert.equal(saved.name, "Khu A2");

    for (const badSort of [true, {}, [], "12px", "NaN", "Infinity", "0x10", "-1", "1.5"]) {
      const bad = await postRawAction({ action: "area.save", payload: { code: "A3", name: "Khu A3", sortOrder: badSort } });
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).code, "INVALID_PAYLOAD");
    }
    assert.equal(await f.one("SELECT id FROM areas WHERE code='A3'"), null);
  });

  test("enforces UNAUTHENTICATED, ORIGIN_DENIED, and FORBIDDEN before payload validation", async () => {
    const unauth = await postRawAction({ action: "area.save", payload: {} }, null);
    assert.equal(unauth.status, 401);
    assert.equal((await unauth.json()).code, "UNAUTHENTICATED");

    const badOrigin = await postRawAction({ action: "area.save", payload: { code: "X", name: "X" } }, f.managerCookie, "https://evil.invalid");
    assert.equal(badOrigin.status, 403);
    assert.equal((await badOrigin.json()).code, "ORIGIN_DENIED");

    // Unauthorized caller with INVALID payload for known action must get 403 FORBIDDEN, not 400 INVALID_PAYLOAD
    const forbidden = await postRawAction({ action: "area.save", payload: { sortOrder: "not-a-number" } }, f.serviceCookie);
    assert.equal(forbidden.status, 403);
    assert.equal((await forbidden.json()).code, "FORBIDDEN");

    // Role restriction on session.pause/resume/transfer also runs before payload validation
    const sessionPauseDenied = await postRawAction({ action: "session.pause", payload: {} }, f.serviceCookie);
    assert.equal(sessionPauseDenied.status, 403);
    assert.equal((await sessionPauseDenied.json()).code, "FORBIDDEN");

    // role.permissions accepts empty array [] to clear all permissions
    const clearPerms = await postRawAction({ action: "role.permissions", payload: { roleId: "role_service", permissionCodes: [] } }, f.managerCookie);
    assert.equal(clearPerms.status, 200);
    assert.equal((await f.one("SELECT COUNT(*) n FROM role_permissions WHERE role_id='role_service'")).n, 0);
  });

  test("distinguishes 404 NOT_FOUND record from 404 ACTION_NOT_FOUND, 409 CONFLICT, DB_CONSTRAINT, and safe 500 INTERNAL_ERROR", async () => {
    const missingRecord = await postRawAction({ action: "area.delete", payload: { id: "area_missing" } });
    assert.equal(missingRecord.status, 404);
    assert.equal((await missingRecord.json()).code, "NOT_FOUND");

    const firstArea = await postRawAction({ action: "area.save", payload: { code: "DUP1", name: "Khu trùng" } });
    assert.equal(firstArea.status, 200);
    const dupArea = await postRawAction({ action: "area.save", payload: { code: "DUP1", name: "Khu mới" } });
    assert.equal(dupArea.status, 409);
    assert.equal((await dupArea.json()).code, "CONFLICT");

    // Direct SQLite UNIQUE constraint fallback -> DB_CONSTRAINT
    const dupCustomerCode = await postRawAction({
      action: "user.invite",
      payload: { roleId: "role_service" },
    });
    assert.equal(dupCustomerCode.status, 200);
    // Trigger FK constraint on membership.save with nonexistent customerId
    const fkRes = await postRawAction({
      action: "membership.save",
      payload: { customerId: "cus_nonexistent", tierId: "tier_nonexistent" },
    });
    assert.equal(fkRes.status, 400);
    const fkBody = await fkRes.json();
    assert.equal(fkBody.code, "DB_CONSTRAINT");
    assert.doesNotMatch(fkBody.error, /SQL|FOREIGN KEY|SELECT|INSERT/i);

    // Simulate unhandled 500 error and verify no SQL/stack/secrets leak
    const origPrepare = f.db.prepare.bind(f.db);
    f.db.prepare = () => { throw new Error("SELECT secret_token FROM internal_table WHERE password='leaked'"); };
    try {
      const errRes = await postRawAction({ action: "customer.save", payload: { fullName: "Test 500" } });
      assert.equal(errRes.status, 500);
      const errBody = await errRes.json();
      assert.equal(errBody.code, "INTERNAL_ERROR");
      assert.ok(ACTION_ERROR_CODES.includes(errBody.code));
      assert.doesNotMatch(JSON.stringify(errBody), /SELECT|secret_token|password|stack|internal_table/i);
    } finally {
      f.db.prepare = origPrepare;
    }

    // Non-action routes keep { error: string } compatibility
    const appUnauth = await f.appRoute.GET(createJsonRequest("http://localhost/api/app", "GET", null, null));
    assert.equal(appUnauth.status, 401);
    const appJson = await appUnauth.json();
    assert.equal(typeof appJson.error, "string");
    assert.equal(appJson.code, undefined);
  });
});
