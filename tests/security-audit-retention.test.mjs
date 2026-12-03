import { test, beforeEach, afterEach, describe } from "node:test";
import assert from "node:assert/strict";
import { operationsFixture } from "./helpers/operations-fixture.mjs";
import { createJsonRequest } from "./helpers/test-fixture.mjs";
import * as statusRoute from "../app/api/auth/status/route.ts";
import * as logoutRoute from "../app/api/auth/logout/route.ts";
import { audit } from "../lib/server.ts";
import { runAuditRetention } from "../lib/audit-retention.ts";

let f;
beforeEach(async () => { f = await operationsFixture(); });
afterEach(() => f.db._raw.close());

describe("BF-SEC-01: API defensive headers, audit redaction, atomicity, and retention", () => {
  test("session-backed and auth API responses emit no-store and defensive headers on success and error", async () => {
    const appOk = await f.appRoute.GET(createJsonRequest("http://localhost/api/app", "GET", null, f.managerCookie));
    assert.equal(appOk.status, 200);
    assert.match(appOk.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(appOk.headers.get("x-content-type-options"), "nosniff");
    assert.equal(appOk.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.match(appOk.headers.get("vary") ?? "", /Cookie/i);

    const appErr = await f.appRoute.GET(createJsonRequest("http://localhost/api/app", "GET", null, null));
    assert.equal(appErr.status, 401);
    assert.match(appErr.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(appErr.headers.get("x-content-type-options"), "nosniff");

    const statusRes = await statusRoute.GET(createJsonRequest("http://localhost/api/auth/status", "GET", null, f.managerCookie));
    assert.equal(statusRes.status, 200);
    assert.match(statusRes.headers.get("cache-control") ?? "", /no-store/);
    assert.match(statusRes.headers.get("vary") ?? "", /Cookie/i);

    const actionOk = await f.actionRoute.POST(createJsonRequest("http://localhost/api/action", "POST", {
      action: "area.save",
      payload: { code: "SEC1", name: "Khu SEC1" },
    }, f.managerCookie));
    assert.equal(actionOk.status, 200);
    assert.match(actionOk.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(actionOk.headers.get("x-content-type-options"), "nosniff");

    const actionErr = await f.actionRoute.POST(createJsonRequest("http://localhost/api/action", "POST", {
      action: "unknown.action",
      payload: {},
    }, f.managerCookie));
    assert.equal(actionErr.status, 404);
    assert.match(actionErr.headers.get("cache-control") ?? "", /no-store/);

    const logoutRes = await logoutRoute.POST(createJsonRequest("http://localhost/api/auth/logout", "POST", {}, f.serviceCookie));
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get("cache-control") ?? "", /no-store/);
  });

  test("audit projection omits ip_address and metadata_json, respects AUDIT_VIEW, and redacts sensitive fields", async () => {
    const req = new Request("http://localhost/api/action", {
      headers: { "cf-connecting-ip": "203.0.113.42" },
    });
    await audit(req, "usr_manager", "TEST_SENSITIVE", "USER", "usr_manager", "Test password=Secret123! token=tok_abc\nline2", {
      password: "MyPassword123!",
      invitationCode: "INV-SECRET",
      nested: { sessionToken: "tok_xyz", safeField: "ok" },
    });

    const stored = await f.one("SELECT summary, metadata_json, ip_address FROM audit_logs WHERE action='TEST_SENSITIVE'");
    assert.doesNotMatch(stored.summary, /Secret123!|\n/);
    assert.match(stored.summary, /password=\[REDACTED\]/);
    assert.doesNotMatch(stored.metadata_json, /MyPassword123!|INV-SECRET|tok_xyz/);
    assert.match(stored.metadata_json, /\[REDACTED\]/);
    assert.match(stored.metadata_json, /safeField/);

    const managerApp = await (await f.appRoute.GET(createJsonRequest("http://localhost/api/app", "GET", null, f.managerCookie))).json();
    const row = managerApp.auditLogs.find((item) => item.action === "TEST_SENSITIVE");
    assert.ok(row);
    assert.equal(row.ip_address, undefined);
    assert.equal(row.metadata_json, undefined);
    assert.equal(row.actor_name, "Manager Test");

    const serviceApp = await (await f.appRoute.GET(createJsonRequest("http://localhost/api/app", "GET", null, f.serviceCookie))).json();
    assert.deepEqual(serviceApp.auditLogs, []);
  });

  test("sensitive mutation rolls back atomically if audit write fails and succeeds on retry", async () => {
    const beforeHash = (await f.one("SELECT password_hash FROM users WHERE id='usr_service'")).password_hash;
    f.db._raw.exec("CREATE TRIGGER fail_audit_once BEFORE INSERT ON audit_logs WHEN NEW.action = 'PASSWORD_CHANGED' BEGIN SELECT RAISE(ABORT, 'audit failure'); END;");

    const failRes = await f.actionRoute.POST(createJsonRequest("http://localhost/api/action", "POST", {
      action: "password.change",
      payload: { currentPassword: "StrongPass123!", newPassword: "NewStrongPass123!", confirmPassword: "NewStrongPass123!" },
    }, f.serviceCookie));
    assert.equal(failRes.status, 500);
    assert.equal((await f.one("SELECT password_hash FROM users WHERE id='usr_service'")).password_hash, beforeHash);

    f.db._raw.exec("DROP TRIGGER fail_audit_once;");
    const retryRes = await f.actionRoute.POST(createJsonRequest("http://localhost/api/action", "POST", {
      action: "password.change",
      payload: { currentPassword: "StrongPass123!", newPassword: "NewStrongPass123!", confirmPassword: "NewStrongPass123!" },
    }, f.serviceCookie));
    assert.equal(retryRes.status, 200);
    assert.notEqual((await f.one("SELECT password_hash FROM users WHERE id='usr_service'")).password_hash, beforeHash);
  });

  test("login throttling limits repeated failed attempts per identity without blocking other accounts", async () => {
    const serviceEmail = (await f.one("SELECT email FROM users WHERE id='usr_service'")).email;
    const managerEmail = (await f.one("SELECT email FROM users WHERE id='usr_manager'")).email;

    for (let i = 0; i < 10; i += 1) {
      const res = await f.loginRoute.POST(createJsonRequest("http://localhost/api/auth/login", "POST", {
        identity: serviceEmail,
        password: "WrongPassword123!",
      }));
      assert.equal(res.status, 401);
    }

    const throttled = await f.loginRoute.POST(createJsonRequest("http://localhost/api/auth/login", "POST", {
      identity: serviceEmail,
      password: "StrongPass123!",
    }));
    assert.equal(throttled.status, 429);

    const managerOk = await f.loginRoute.POST(createJsonRequest("http://localhost/api/auth/login", "POST", {
      identity: managerEmail,
      password: "StrongPass123!",
    }));
    assert.equal(managerOk.status, 200);
  });

  test("audit retention enforces policy validation, cutoff boundaries, dry-run, batching, exemptions, and overlap lock", async () => {
    await assert.rejects(() => runAuditRetention({ retentionDays: 0 }), /retentionDays/);
    await assert.rejects(() => runAuditRetention({ retentionDays: 30, dryRun: false }), /confirmDelete/);

    const fixedNow = new Date("2026-06-01T00:00:00.000Z");
    // Cutoff for 30 days is 2026-05-02T00:00:00.000Z
    await f.db._raw.exec(`
      DELETE FROM audit_logs;
      INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, summary, created_at) VALUES
        ('log_1', 'usr_admin', 'OLD_A', 'AREA', 'a1', 'old 1', '2026-04-01 00:00:00'),
        ('log_2', 'usr_admin', 'OLD_B', 'AREA', 'a1', 'old 2', '2026-04-15 12:00:00'),
        ('log_3', 'usr_admin', 'OLD_C', 'AREA', 'a1', 'old 3', '2026-05-01 23:59:59'),
        ('log_4', 'usr_admin', 'EXEMPT_OP', 'USER', 'u1', 'exempt', '2026-04-01 00:00:00'),
        ('log_5', 'usr_admin', 'EXACT_CUTOFF', 'AREA', 'a1', 'exact', '2026-05-02 00:00:00'),
        ('log_6', 'usr_admin', 'AFTER_CUTOFF', 'AREA', 'a1', 'after', '2026-05-10 00:00:00');
    `);

    const dry = await runAuditRetention({
      retentionDays: 30,
      dryRun: true,
      exemptActions: ["EXEMPT_OP"],
      now: fixedNow,
    });
    assert.equal(dry.status, "completed");
    assert.equal(dry.dryRun, true);
    assert.equal(dry.matchedCount, 3);
    assert.equal(dry.deletedCount, 0);
    assert.equal((await f.one("SELECT COUNT(*) n FROM audit_logs")).n, 6);

    // Simulate overlapping lock
    await f.db.prepare("INSERT INTO app_settings (key, value) VALUES ('audit_retention_run_lock', ?)").bind(JSON.stringify({
      runId: "other",
      acquiredAt: fixedNow.toISOString(),
    })).run();
    const overlap = await runAuditRetention({ retentionDays: 30, dryRun: false, confirmDelete: true, now: fixedNow });
    assert.equal(overlap.status, "skipped_overlap");
    await f.db.prepare("DELETE FROM app_settings WHERE key = 'audit_retention_run_lock'").run();

    // Multi-batch execution (batchSize: 2 for 3 eligible rows -> 2 batches)
    const exec = await runAuditRetention({
      retentionDays: 30,
      batchSize: 2,
      dryRun: false,
      confirmDelete: true,
      exemptActions: ["EXEMPT_OP"],
      now: fixedNow,
    });
    assert.equal(exec.status, "completed");
    assert.equal(exec.dryRun, false);
    assert.equal(exec.matchedCount, 3);
    assert.equal(exec.deletedCount, 3);
    assert.equal(exec.batchesProcessed, 2);

    const remainingIds = (await f.db.prepare("SELECT id FROM audit_logs ORDER BY id").all()).results.map((r) => r.id);
    assert.deepEqual(remainingIds, ["log_4", "log_5", "log_6"]);

    // Business tables remain untouched
    assert.equal((await f.one("SELECT COUNT(*) n FROM users")).n >= 4, true);

    // Idempotent re-run
    const rerun = await runAuditRetention({
      retentionDays: 30,
      dryRun: false,
      confirmDelete: true,
      exemptActions: ["EXEMPT_OP"],
      now: fixedNow,
    });
    assert.equal(rerun.matchedCount, 0);
    assert.equal(rerun.deletedCount, 0);
  });
});
