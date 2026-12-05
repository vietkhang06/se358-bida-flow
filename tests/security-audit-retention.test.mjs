import { test, beforeEach, afterEach, describe } from "node:test";
import assert from "node:assert/strict";
import { operationsFixture } from "./helpers/operations-fixture.mjs";
import { createJsonRequest } from "./helpers/test-fixture.mjs";
import * as statusRoute from "../app/api/auth/status/route.ts";
import * as logoutRoute from "../app/api/auth/logout/route.ts";
import { audit, auditStatement, verifyPassword } from "../lib/server.ts";
import { runAuditRetention } from "../lib/audit-retention.ts";
import { handleLoginPost } from "../lib/login-service.ts";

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
    assert.equal(rerun.status, "completed");
    assert.equal(rerun.hasMore, false);
    assert.equal(rerun.matchedCount, 0);
    assert.equal(rerun.deletedCount, 0);
  });

  test("audit retention handles >100 eligible rows (default batch 200, large exemptions, duplicate timestamps) within D1 100-bind limit", async () => {
    const fixedNow = new Date("2026-06-01T00:00:00.000Z");
    await f.db._raw.exec("DELETE FROM audit_logs;");

    const largeExemptions = Array.from({ length: 120 }, (_, i) => `EXEMPT_ACTION_${i}`);
    const insertStmt = f.db._raw.prepare(
      "INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, summary, created_at) VALUES (?, 'usr_admin', ?, 'AREA', 'a1', 'bulk', ?)",
    );
    f.db._raw.exec("BEGIN");
    for (let i = 0; i < 250; i += 1) {
      // Share duplicate timestamps across groups to test keyset (created_at, id) stability
      const ts = i < 125 ? "2026-04-01 00:00:00" : "2026-04-10 00:00:00";
      insertStmt.run(`log_bulk_${String(i).padStart(4, "0")}`, "OLD_BULK", ts);
    }
    for (let i = 0; i < 10; i += 1) {
      insertStmt.run(`log_exempt_${i}`, largeExemptions[i], "2026-04-01 00:00:00");
    }
    insertStmt.run("log_cutoff_exact", "OLD_BULK", "2026-05-02 00:00:00");
    insertStmt.run("log_recent", "OLD_BULK", "2026-05-20 00:00:00");
    f.db._raw.exec("COMMIT");

    const res = await runAuditRetention({
      retentionDays: 30,
      dryRun: false,
      confirmDelete: true,
      exemptActions: largeExemptions,
      now: fixedNow,
    });

    assert.equal(res.status, "completed");
    assert.equal(res.hasMore, false);
    assert.equal(res.matchedCount, 250);
    assert.equal(res.deletedCount, 250);
    assert.equal(res.batchesProcessed, 2);
    assert.ok(res.maxBindCount <= 100, `Expected <= 100 binds, got ${res.maxBindCount}`);
    assert.equal((await f.one("SELECT COUNT(*) n FROM audit_logs")).n, 12);
  });

  test("audit retention distinguishes partial backlog from completed and resumes cleanly", async () => {
    const fixedNow = new Date("2026-06-01T00:00:00.000Z");
    await f.db._raw.exec("DELETE FROM audit_logs;");
    const insertStmt = f.db._raw.prepare(
      "INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, summary, created_at) VALUES (?, 'usr_admin', 'OLD_OP', 'AREA', 'a1', 'row', '2026-04-01 00:00:00')",
    );
    for (let i = 0; i < 5; i += 1) {
      insertStmt.run(`log_p_${i}`);
    }

    const partial = await runAuditRetention({
      retentionDays: 30,
      batchSize: 2,
      maxBatches: 2,
      dryRun: false,
      confirmDelete: true,
      now: fixedNow,
    });
    assert.equal(partial.status, "partial");
    assert.equal(partial.hasMore, true);
    assert.equal(partial.deletedCount, 4);
    assert.equal(partial.batchesProcessed, 2);

    const exact = await runAuditRetention({
      retentionDays: 30,
      batchSize: 2,
      maxBatches: 1,
      dryRun: false,
      confirmDelete: true,
      now: fixedNow,
    });
    assert.equal(exact.status, "completed");
    assert.equal(exact.hasMore, false);
    assert.equal(exact.deletedCount, 1);
    assert.equal(exact.batchesProcessed, 1);
    assert.equal((await f.one("SELECT COUNT(*) n FROM audit_logs")).n, 0);
  });

  test("audit retention stops safely on lease expiry and protects DELETE + newer owner lock", async () => {
    await f.db._raw.exec("DELETE FROM audit_logs;");
    const insertStmt = f.db._raw.prepare(
      "INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, summary, created_at) VALUES (?, 'usr_admin', 'OLD_OP', 'AREA', 'a1', 'row', '2026-04-01 00:00:00')",
    );
    for (let i = 0; i < 4; i += 1) {
      insertStmt.run(`log_lease_${i}`);
    }

    // Controlled clock: advance past 1000ms lease right after batch 1 SELECT+DELETE before batch 2 DELETE
    let currentMs = Date.parse("2026-06-01T00:00:00.000Z");
    let calls = 0;
    let takeoverDone = false;
    const nowProvider = () => {
      calls += 1;
      // Call 1: initial acquire; Call 2..3: batch 1 renew + write; Call 4: batch 2 renew -> expire & simulate takeover
      if (calls >= 4 && !takeoverDone) {
        currentMs += 5000;
        takeoverDone = true;
        // Another worker takes over the expired lock in app_settings
        f.db._raw.prepare(
          "UPDATE app_settings SET value = ?, updated_at = ? WHERE key = 'audit_retention_run_lock'",
        ).run(
          JSON.stringify({
            runId: "new-owner-run",
            acquiredAt: new Date(currentMs).toISOString(),
            expiresAt: new Date(currentMs + 60_000).toISOString(),
          }),
          new Date(currentMs).toISOString(),
        );
      }
      return new Date(currentMs);
    };

    const lost = await runAuditRetention({
      retentionDays: 30,
      batchSize: 2,
      maxBatches: 5,
      leaseTtlMs: 1000,
      dryRun: false,
      confirmDelete: true,
      nowProvider,
    });

    assert.equal(lost.status, "lock_lost");
    assert.equal(lost.hasMore, true);
    assert.equal(lost.deletedCount, 2);
    assert.equal(lost.batchesProcessed, 1);

    // Old owner must NOT have deleted the new owner's lock
    const lockRow = await f.one("SELECT value FROM app_settings WHERE key = 'audit_retention_run_lock'");
    assert.ok(lockRow);
    assert.equal(JSON.parse(lockRow.value).runId, "new-owner-run");

    // Clear new owner lock and let a fresh run finish remaining 2 rows
    await f.db._raw.exec("DELETE FROM app_settings WHERE key = 'audit_retention_run_lock';");
    const finish = await runAuditRetention({
      retentionDays: 30,
      batchSize: 2,
      dryRun: false,
      confirmDelete: true,
      now: new Date(currentMs),
    });
    assert.equal(finish.status, "completed");
    assert.equal(finish.deletedCount, 2);
  });

  test("audit redaction covers snake_case and camelCase in both audit() and batched auditStatement() without mutating source", async () => {
    const req = new Request("http://localhost/api/action", {
      headers: { "cf-connecting-ip": "203.0.113.99" },
    });
    const sourceMeta = {
      password_hash: "SENTINEL_HASH_1",
      password_salt: "SENTINEL_SALT_2",
      session_token: "SENTINEL_SESS_3",
      api_key: "SENTINEL_API_4",
      nested: [{ access_token: "SENTINEL_NESTED_5", safe_field: "kept_value" }],
      orderCode: "ORD-001",
    };

    await audit(req, "usr_manager", "TEST_SNAKE_REDACT", "USER", "usr_manager", "Test password_hash=SENTINEL_SUM api_key=SENTINEL_SUM2", sourceMeta);
    await f.db.batch([
      auditStatement(req, "usr_manager", "TEST_SNAKE_BATCH", "USER", "usr_manager", "Batch session_token=SENTINEL_SUM3", sourceMeta),
    ]);

    // Source object must remain untouched
    assert.equal(sourceMeta.password_hash, "SENTINEL_HASH_1");
    assert.equal(sourceMeta.nested[0].access_token, "SENTINEL_NESTED_5");

    for (const action of ["TEST_SNAKE_REDACT", "TEST_SNAKE_BATCH"]) {
      const row = await f.one("SELECT summary, metadata_json FROM audit_logs WHERE action = ?", action);
      assert.ok(row);
      assert.doesNotMatch(row.summary, /SENTINEL_SUM/);
      assert.doesNotMatch(row.metadata_json, /SENTINEL_/);
      const parsed = JSON.parse(row.metadata_json);
      assert.equal(parsed.password_hash, "[REDACTED]");
      assert.equal(parsed.password_salt, "[REDACTED]");
      assert.equal(parsed.session_token, "[REDACTED]");
      assert.equal(parsed.api_key, "[REDACTED]");
      assert.equal(parsed.nested[0].access_token, "[REDACTED]");
      assert.equal(parsed.nested[0].safe_field, "kept_value");
      assert.equal(parsed.orderCode, "ORD-001");
    }
  });

  test("concurrent login attempts enforce atomic 10-attempt cap, unify email/username, respect window expiry, and release only own slot on success", async () => {
    const serviceRow = await f.one("SELECT id, email, username FROM users WHERE id = 'usr_service'");
    const serviceEmail = serviceRow.email;
    const serviceUsername = serviceRow.username || "service_user";
    if (!serviceRow.username) {
      await f.db.prepare("UPDATE users SET username = ? WHERE id = 'usr_service'").bind(serviceUsername).run();
    }

    let nowMs = 1_700_000_000_000;
    let releaseBarrier;
    const barrier = new Promise((resolve) => {
      releaseBarrier = resolve;
    });
    let verifierCalls = 0;

    // 15 concurrent bad-password requests: at most 10 may reach password verification; 5 must get 429 immediately
    const concurrentReqs = Array.from({ length: 15 }, (_, idx) =>
      handleLoginPost(
        createJsonRequest("http://localhost/api/auth/login", "POST", {
          identity: idx % 2 === 0 ? serviceEmail : serviceUsername,
          password: "WrongPassword123!",
        }),
        {
          nowMs: () => nowMs,
          verifyPasswordFn: async (pwd, salt, hash) => {
            verifierCalls += 1;
            await barrier;
            return verifyPassword(pwd, salt, hash);
          },
        },
      ),
    );
    // Allow microtasks to queue at barrier, then release
    await Promise.resolve();
    await Promise.resolve();
    releaseBarrier();
    const responses = await Promise.all(concurrentReqs);

    const statuses = responses.map((r) => r.status);
    assert.equal(verifierCalls, 10);
    assert.equal(statuses.filter((s) => s === 401).length, 10);
    assert.equal(statuses.filter((s) => s === 429).length, 5);
    assert.equal(responses.filter((r) => r.headers.get("set-cookie")).length, 0);

    // Email and username share the same quota (both blocked at 429)
    const viaUsername = await handleLoginPost(
      createJsonRequest("http://localhost/api/auth/login", "POST", {
        identity: serviceUsername,
        password: "StrongPass123!",
      }),
      { nowMs: () => nowMs },
    );
    assert.equal(viaUsername.status, 429);

    // Advance past 15-minute window: quota resets
    nowMs += 15 * 60 * 1000 + 1;

    // 9 failures, then 1 success: success releases only its own slot, preserving the 9 prior failures
    for (let i = 0; i < 9; i += 1) {
      const r = await handleLoginPost(
        createJsonRequest("http://localhost/api/auth/login", "POST", {
          identity: i % 2 === 0 ? serviceEmail : serviceUsername,
          password: "WrongPassword123!",
        }),
        { nowMs: () => nowMs },
      );
      assert.equal(r.status, 401);
    }

    const okRes = await handleLoginPost(
      createJsonRequest("http://localhost/api/auth/login", "POST", {
        identity: serviceUsername,
        password: "StrongPass123!",
      }),
      { nowMs: () => nowMs },
    );
    assert.equal(okRes.status, 200);
    assert.ok(okRes.headers.get("set-cookie"));

    // 10th failure is still allowed, 11th is throttled (confirming success didn't wipe prior 9 failures)
    const tenthFail = await handleLoginPost(
      createJsonRequest("http://localhost/api/auth/login", "POST", {
        identity: serviceEmail,
        password: "WrongPassword123!",
      }),
      { nowMs: () => nowMs },
    );
    assert.equal(tenthFail.status, 401);

    const eleventhFail = await handleLoginPost(
      createJsonRequest("http://localhost/api/auth/login", "POST", {
        identity: serviceEmail,
        password: "WrongPassword123!",
      }),
      { nowMs: () => nowMs },
    );
    assert.equal(eleventhFail.status, 429);
  });
});
