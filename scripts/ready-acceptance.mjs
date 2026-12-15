// Disposable local Worker/D1 acceptance. Run through with-local-wrangler.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawnSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const base = process.env.BIDAFLOW_E2E_URL;
const state = process.env.BIDAFLOW_LOCAL_D1_STATE;
assert.ok(base && ["127.0.0.1", "localhost"].includes(new URL(base).hostname));
assert.ok(state && path.basename(path.dirname(state)).startsWith("bidaflow-wrangler-"), "Only the harness's disposable local D1 is allowed");
const outputRoot = path.resolve("outputs/bf-ready");
fs.mkdirSync(outputRoot, { recursive: true });
const out = fs.mkdtempSync(path.join(outputRoot, "run-"));
const tag = `READY-${Date.now().toString(36).toUpperCase()}`;
const cases = [];
const credentials = {};
const cookies = {};
const wrangler = path.resolve("node_modules/wrangler/bin/wrangler.js");
const config = process.env.BIDAFLOW_LOCAL_D1_CONFIG;
const testedSha = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
const dirty = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" }).stdout.trim().length > 0;
const password = `Ready!Aa1-${crypto.randomUUID()}`;
let db;
const fixturePath = path.join(out, "browser-fixture.json");

function databaseFile(dir) {
  const files = fs.readdirSync(dir, { recursive: true }).filter((name) => name.endsWith(".sqlite") && path.basename(name) !== "metadata.sqlite" && name.split(path.sep).includes("d1"));
  assert.equal(files.length, 1, "Expected one local D1 database");
  return path.join(dir, files[0]);
}
async function api(route, body, role = "ADMIN", expected = 200) {
  const res = await fetch(base + route, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", origin: base, ...(cookies[role] ? { cookie: cookies[role] } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
  });
  const json = await res.json();
  if (expected !== null) assert.equal(res.status, expected, `${route} ${body?.action ?? ""}: ${JSON.stringify(json)}`);
  return { status: res.status, json, cookie: res.headers.get("set-cookie")?.split(";")[0] };
}
const action = async (name, payload = {}, role = "ADMIN", expected = 200) => (await api("/api/action", { action: name, payload }, role, expected));
const read = async (role = "ADMIN") => (await api("/api/app", null, role)).json;
const one = (sql, ...args) => db.prepare(sql).get(...args);
async function check(id, fn) {
  const at = Date.now();
  try { const evidence = await fn(); cases.push({ id, status: "PASS", durationMs: Date.now() - at, ...evidence }); console.log(`PASS ${id}`); }
  catch (error) { cases.push({ id, status: "FAIL", error: error.message }); throw error; }
}
function cli(args) {
  const r = spawnSync(process.execPath, [wrangler, ...args, "--config", config], { encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}\n${r.stdout}`);
  return r.stdout;
}

try {
  db = new DatabaseSync(databaseFile(state));
  await check("R08-auth-five-roles", async () => {
    await api("/api/action", { action: "session.start", payload: {} }, "NONE", 401);
    // Regression: a rejected POST must not poison the next request to the Worker.
    const initial = await api("/api/auth/status");
    assert.equal(initial.json.initialized, false);
    credentials.ADMIN = { email: `${tag.toLowerCase()}-admin@bidaflow.test`, password };
    const reg = await api("/api/auth/register", { fullName: "Ready Admin", ...credentials.ADMIN, setupCode: process.env.BIDAFLOW_TEST_SETUP_CODE }, "NONE", 201);
    cookies.ADMIN = reg.cookie;
    const snapshot = await read();
    for (const role of ["MANAGER", "CASHIER", "SERVICE", "WAREHOUSE"]) {
      const roleId = snapshot.roles.find((r) => r.code === role).id;
      credentials[role] = { email: `${tag.toLowerCase()}-${role.toLowerCase()}@bidaflow.test`, password };
      const invitationCode = (await action("user.invite", { roleId, email: credentials[role].email })).json.data.invitationCode;
      const staff = await api("/api/auth/register", { fullName: `Ready ${role}`, ...credentials[role], invitationCode }, "NONE", 201);
      cookies[role] = staff.cookie;
    }
    const roles = [];
    for (const role of Object.keys(credentials)) {
      const snapshot = await read(role);
      assert.equal(snapshot.user.roleCode, role);
      const privileged = ["ADMIN", "MANAGER"].includes(role);
      await action("price.save", {}, role, privileged ? 400 : 403);
      if (!privileged) assert.equal(snapshot.report, null);
      if (role === "WAREHOUSE") { assert.equal(snapshot.tables.length, 0); await action("session.start", {}, role, 403); }
      roles.push({ role, authenticated: true, deniedOrValidated: true });
    }
    if (process.env.BIDAFLOW_KEEP_LOCAL_D1 === "1") {
      fs.mkdirSync(".sites-runtime", { recursive: true });
      fs.writeFileSync(".sites-runtime/bf-ready-test-accounts.json", JSON.stringify({ localState: state, credentials }, null, 2), { mode: 0o600 });
    }
    return { roles };
  });
  const areaId = (await action("area.save", { code: tag, name: tag }, "MANAGER")).json.data.id;
  const typeId = (await action("tableType.save", { code: tag, name: tag, baseHourlyRate: 60000 }, "MANAGER")).json.data.id;
  const destinationTypeId = (await action("tableType.save", { code: `${tag}-VIP`, name: `${tag} VIP`, baseHourlyRate: 120000 }, "MANAGER")).json.data.id;
  const tableIds = [];
  for (let i = 1; i <= 3; i++) tableIds.push((await action("table.save", { code: `${tag}-T${i}`, name: `${tag} Bàn ${i}`, areaId, tableTypeId: i === 2 ? destinationTypeId : typeId }, "MANAGER")).json.data.id);
  const productId = (await action("product.save", { code: tag, name: `${tag} Nước`, salePrice: 15000 }, "MANAGER")).json.data.id;
  const serviceId = (await action("product.save", { code: `${tag}-SVC`, name: `${tag} Dịch vụ`, kind: "SERVICE", salePrice: 20000 }, "MANAGER")).json.data.id;
  await action("inventory.move", { productId, type: "IN", quantity: 10, reason: tag }, "WAREHOUSE");
  let sessionId;
  await check("R03-concurrent-start-booking", async () => {
    const starts = await Promise.all(Array.from({ length: 4 }, (_, i) => action("session.start", { tableId: tableIds[0] }, i % 2 ? "SERVICE" : "CASHIER", null)));
    assert.equal(starts.filter((r) => r.status === 200).length, 1);
    assert.ok(starts.every((r) => [200, 409].includes(r.status)));
    sessionId = starts.find((r) => r.status === 200).json.data.sessionId;
    assert.equal(one("SELECT COUNT(*) n FROM play_sessions WHERE table_id=? AND status IN ('ACTIVE','PAUSED')", tableIds[0]).n, 1);
    const startsAt = new Date(Date.now() + 3600000).toISOString();
    const endsAt = new Date(Date.now() + 7200000).toISOString();
    const booking = { tableId: tableIds[2], customerName: tag, customerPhone: "0900000000", startsAt, endsAt };
    const bookings = await Promise.all(Array.from({ length: 3 }, () => action("reservation.save", booking, "CASHIER", null)));
    assert.equal(bookings.filter((r) => r.status === 200).length, 1);
    const reservationId = bookings.find((r) => r.status === 200).json.data.reservationId;
    await action("reservation.status", { id: reservationId, status: "CANCELLED" }, "CASHIER");
    return { starts: starts.map((r) => r.status), bookings: bookings.map((r) => r.status), sessionId };
  });
  await check("R03-pause-transfer-fixed-midnight-money", async () => {
    await action("session.pause", { sessionId }, "SERVICE", 403);
    await action("session.pause", { sessionId }, "CASHIER");
    await action("session.transfer", { sessionId, toTableId: tableIds[1] }, "CASHIER");
    assert.equal(one("SELECT status FROM play_sessions WHERE id=?", sessionId).status, "PAUSED");
    const segments = db.prepare("SELECT id FROM session_segments WHERE session_id=? ORDER BY started_at, id").all(sessionId);
    const old = one("SELECT id FROM session_segments WHERE session_id=? AND ended_at IS NOT NULL", sessionId).id;
    const current = segments.find((s) => s.id !== old).id;
    assert.equal(one("SELECT hourly_rate FROM session_segments WHERE id=?", old).hourly_rate, 60000);
    assert.equal(one("SELECT hourly_rate FROM session_segments WHERE id=?", current).hourly_rate, 120000);
    // Test-only clock fixtures: Jan 4 23:30 -> Jan 5 01:00 in Vietnam.
    db.prepare("UPDATE session_segments SET started_at=?,ended_at=? WHERE id=?").run("2026-01-04T16:30:00.000Z", "2026-01-04T17:00:00.000Z", old);
    db.prepare("UPDATE session_segments SET started_at=? WHERE id=?").run("2026-01-04T17:00:00.000Z", current);
    db.prepare("UPDATE session_pauses SET started_at=?,ended_at=? WHERE session_id=? AND segment_id=?").run("2026-01-04T16:40:00.000Z", "2026-01-04T16:50:00.000Z", sessionId, old);
    db.prepare("UPDATE session_pauses SET started_at=? WHERE session_id=? AND segment_id=? AND ended_at IS NULL").run("2026-01-04T18:00:00.000Z", sessionId, current);
    const first = (await read("CASHIER")).sessions.find((s) => s.id === sessionId);
    assert.equal(first.billable_seconds, 4800);
    assert.equal(first.live_table_amount, 140000);
    await action("session.end", { sessionId }, "CASHIER");
    assert.equal(one("SELECT table_amount FROM play_sessions WHERE id=?", sessionId).table_amount, 140000);
    return { policy: "existing frozen rate per segment; owner approval PENDING", segments: [{ seconds: 1200, minutes: 20, rate: 60000, amount: 20000 }, { seconds: 3600, minutes: 60, rate: 120000, amount: 120000 }], total: 140000 };
  });
  // A second live session exercises serving, failures and replenishment.
  const stockSession = (await action("session.start", { tableId: tableIds[0] }, "SERVICE")).json.data.sessionId;
  let soldItem;
  await check("R04-service-stock-race-cancel-retry", async () => {
    const add = async (quantity, pid = productId) => (await action("order.add", { sessionId: stockSession, productId: pid, quantity }, "SERVICE")).json.data.itemId;
    const cancelledStockItem = await add(2);
    await action("order.item.status", { itemId: cancelledStockItem, status: "CANCELLED" }, "SERVICE");
    await action("order.item.status", { itemId: cancelledStockItem, status: "CANCELLED" }, "SERVICE");
    assert.equal(one("SELECT stock_quantity FROM products WHERE id=?", productId).stock_quantity, 10);
    assert.equal(one("SELECT COUNT(*) n FROM inventory_transactions WHERE reference_id=?", cancelledStockItem).n, 0);
    soldItem = await add(7);
    await action("order.item.update", { itemId: soldItem, quantity: 7, notes: tag }, "SERVICE");
    const other = await add(7);
    const served = await Promise.all([soldItem, soldItem, other].map((itemId) => action("order.item.status", { itemId, status: "SERVED" }, "SERVICE", null)));
    assert.equal(one("SELECT stock_quantity FROM products WHERE id=?", productId).stock_quantity, 3);
    assert.equal(one("SELECT COUNT(*) n FROM inventory_transactions WHERE product_id=? AND type='SALE'", productId).n, 1);
    assert.ok(served.every((r) => [200, 400, 409].includes(r.status)));
    const pending = one("SELECT id FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id=?) AND status='PENDING'", stockSession).id;
    await action("inventory.move", { productId, type: "IN", quantity: 4, reason: tag }, "WAREHOUSE");
    await action("order.item.status", { itemId: pending, status: "SERVED" }, "SERVICE");
    await action("order.item.status", { itemId: pending, status: "SERVED" }, "SERVICE");
    assert.equal(one("SELECT stock_quantity FROM products WHERE id=?", productId).stock_quantity, 0);
    await action("order.add", { sessionId: stockSession, productId, quantity: 1 }, "SERVICE", 400);
    const cancelled = await add(2, serviceId);
    await action("order.item.status", { itemId: cancelled, status: "CANCELLED" }, "SERVICE");
    await action("order.item.status", { itemId: cancelled, status: "SERVED" }, "SERVICE", 400);
    await action("order.item.status", { itemId: await add(1, serviceId), status: "SERVED" }, "SERVICE");
    const ledger = db.prepare("SELECT type,quantity,before_quantity,after_quantity,reference_type,reference_id,created_by FROM inventory_transactions WHERE product_id=? AND type='SALE'").all(productId);
    assert.equal(ledger.length, 2);
    for (const row of ledger) {
      assert.equal(row.before_quantity - row.quantity, row.after_quantity);
      assert.equal(row.reference_type, "ORDER_ITEM");
      assert.ok(row.created_by);
      assert.equal(one("SELECT COUNT(*) n FROM audit_logs WHERE entity_id=? AND action='ORDER_ITEM_STATUS_CHANGED' AND summary LIKE '%SERVED%'", row.reference_id).n, 1);
    }
    return { finalStock: 0, ledger, servedStatuses: served.map((r) => r.status), returnsPolicy: "no physical return after SERVED; Zikenic approval PENDING" };
  });
  await check("R04-real-d1-ledger-and-audit-rollback", async () => {
    await action("inventory.move", { productId, type: "IN", quantity: 3, reason: tag }, "WAREHOUSE");
    const itemId = (await action("order.add", { sessionId: stockSession, productId, quantity: 2 }, "SERVICE")).json.data.itemId;
    for (const [table, when] of [["inventory_transactions", "NEW.type='SALE'"], ["audit_logs", "NEW.action='ORDER_ITEM_STATUS_CHANGED'"]]) {
      db.exec(`CREATE TRIGGER ready_failure BEFORE INSERT ON ${table} WHEN ${when} BEGIN SELECT RAISE(ABORT,'READY injected failure'); END`);
      try {
        await action("order.item.status", { itemId, status: "SERVED" }, "SERVICE", 500);
        assert.equal(one("SELECT status FROM order_items WHERE id=?", itemId).status, "PENDING");
        assert.equal(one("SELECT stock_quantity FROM products WHERE id=?", productId).stock_quantity, 3);
        assert.equal(one("SELECT COUNT(*) n FROM inventory_transactions WHERE reference_id=?", itemId).n, 0);
        assert.equal(one("SELECT COUNT(*) n FROM audit_logs WHERE entity_id=? AND action='ORDER_ITEM_STATUS_CHANGED'", itemId).n, 0);
      } finally { db.exec("DROP TRIGGER ready_failure"); }
    }
    await action("order.item.status", { itemId, status: "SERVED" }, "SERVICE");
    return { itemId, finalStock: 1, injectedFailures: ["ledger", "audit"] };
  });
  await check("R08-invoice-payment-shift-report", async () => {
    await action("session.end", { sessionId: stockSession }, "SERVICE");
    const tableInvoice = (await action("invoice.create", { sessionId }, "CASHIER")).json.data;
    assert.equal(tableInvoice.total, 140000);
    const { invoiceId, total } = (await action("invoice.create", { sessionId: stockSession }, "CASHIER")).json.data;
    assert.equal(one("SELECT service_amount FROM invoices WHERE id=?", invoiceId).service_amount, 260000); // (7+7+2)*15000 + service 20000
    assert.equal(one("SELECT COUNT(*) n FROM invoice_items WHERE invoice_id=? AND source_type='PRODUCT'", invoiceId).n, 3);
    await action("invoice.pay", { invoiceId, method: "BANK_TRANSFER", amount: -1 }, "CASHIER", 400);
    await action("invoice.pay", { invoiceId, method: "UNKNOWN", amount: 1 }, "CASHIER", 400);
    await action("shift.open", { openingCash: 100000 }, "CASHIER");
    for (const [amount, key] of [[10000, `${tag}-partial`], [0, `${tag}-remaining`]]) {
      await Promise.all(Array.from({ length: 5 }, () => action("invoice.pay", { invoiceId, method: "CASH", amount, idempotencyKey: key }, "CASHIER")));
    }
    assert.equal(one("SELECT COUNT(*) n FROM payments WHERE invoice_id=?", invoiceId).n, 2);
    assert.equal(one("SELECT SUM(amount) total FROM payments WHERE invoice_id=?", invoiceId).total, total);
    assert.equal(one("SELECT COUNT(*) n FROM shift_cash_movements WHERE reference_id=? AND type='PAYMENT'", invoiceId).n, 2);
    await action("invoice.pay", { invoiceId: tableInvoice.invoiceId, method: "BANK_TRANSFER", amount: 140000, reference: `FT-${tag}-TABLE`, recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true }, "CASHIER");
    const close = (await action("shift.close", { actualCash: 100000 + total }, "CASHIER")).json.data;
    assert.equal(close.difference, 0);
    await action("invoice.pay", { invoiceId, method: "CASH", amount: 10000, idempotencyKey: `${tag}-partial` }, "CASHIER");
    assert.equal(one("SELECT COUNT(*) n FROM payments WHERE invoice_id=?", invoiceId).n, 2);
    await action("invoice.pay", { invoiceId, method: "CASH", amount: 1 }, "CASHIER", 400);
    await action("order.item.update", { itemId: soldItem, quantity: 1 }, "SERVICE", 400);
    const report = (await read("MANAGER")).report;
    assert.ok(report.revenue.some((r) => r.revenue >= total + 140000));
    return { invoiceId, tableInvoiceTotal: 140000, serviceAmount: 260000, paidTotal: total, shift: close };
  });
  await check("R47-report-independent-fixture", async () => {
    const adminId = one("SELECT id FROM users WHERE email=?", credentials.ADMIN.email).id;
    const rows = [
      ["start", "PAID", 11000, "2026-10-31 17:00:00"],
      ["end", "PAID", 22000, "2026-11-01 16:59:59"],
      ["before", "PAID", 44000, "2026-10-31 16:59:59"],
      ["after", "PAID", 88000, "2026-11-01 17:00:00"],
      ["unpaid", "ISSUED", 55000, null],
      ["partial", "ISSUED", 66000, "2026-11-01 10:00:00"],
      ["cancelled", "CANCELLED", 77000, "2026-11-01 10:00:00"],
    ];
    for (const [name, status, total, paidAt] of rows) {
      db.prepare("INSERT INTO invoices (id, code, status, total_amount, paid_at, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(`${tag}-${name}`, `${tag}-${name}`, status, total, paidAt, adminId);
    }
    db.prepare("INSERT INTO payments (id, invoice_id, method, amount, received_by) VALUES (?, ?, 'CARD', 10000, ?)").run(`${tag}-partial-pay`, `${tag}-partial`, adminId);
    return { from: "2026-11-01", timezone: "Asia/Ho_Chi_Minh", expectedRevenue: 33000, expectedInvoices: 2, rows };
  });
  fs.writeFileSync(fixturePath, JSON.stringify({ base, tag, credentials, tableIds, productId, serviceId }), { mode: 0o600 });
  await check("R08-playwright-ui", async () => {
    const child = spawn(process.execPath, ["scripts/ready-browser.mjs"], { env: { ...process.env, BIDAFLOW_BROWSER_FIXTURE: fixturePath }, stdio: "inherit" });
    const status = await new Promise((resolve, reject) => { child.on("error", reject); child.on("exit", resolve); });
    assert.equal(status, 0, "Playwright UI acceptance failed");
    return { report: "browser-results.json" };
  });
  if (process.env.BIDAFLOW_GK_RC_UAT === "1") {
    await check("GK-RC-browser-mobile-vietqr", async () => {
      const child = spawn(process.execPath, ["scripts/gk-rc-browser.mjs"], {
        env: { ...process.env, BIDAFLOW_BROWSER_FIXTURE: fixturePath }, stdio: "inherit",
      });
      const status = await new Promise((resolve, reject) => { child.on("error", reject); child.on("exit", resolve); });
      assert.equal(status, 0, "GK-RC browser acceptance failed");
      return { report: "gk-rc/browser.json", providerScope: "controlled local IPN, not live SePay sandbox" };
    });
  }
  await check("R08-local-backup-restore", async () => {
    const schemaBackup = path.join(out, "local-backup-schema.sql");
    const dataBackup = path.join(out, "local-backup-data.sql");
    // Wrangler 4.92 export cannot select --persist-to; use its own local D1 export mechanism.
    const require = createRequire(pathToFileURL(fs.realpathSync(wrangler)));
    const { Miniflare } = await import(pathToFileURL(require.resolve("miniflare")).href);
    const databaseId = JSON.parse(fs.readFileSync(config, "utf8")).d1_databases.find((d) => d.binding === "DB").database_id;
    const exporter = new Miniflare({ modules: true, script: "export default {}", d1Persist: path.join(state, "v3/d1"), d1Databases: { DATABASE: databaseId } });
    try {
      const binding = await exporter.getD1Database("DATABASE");
      // Create every table before importing data; deferred FKs cannot reference missing tables.
      for (const [file, noSchema, noData] of [[schemaBackup, false, true], [dataBackup, true, false]]) {
        const dump = await binding.prepare("PRAGMA miniflare_d1_export(?,?,?);").bind(noSchema, noData).raw();
        fs.writeFileSync(file, dump[0].join("\n"), { mode: 0o600 });
      }
    } finally { await exporter.dispose(); }
    const restoredState = path.join(path.dirname(state), "restored");
    cli(["d1", "execute", "DB", "--local", "--persist-to", restoredState, "--file", schemaBackup]);
    cli(["d1", "execute", "DB", "--local", "--persist-to", restoredState, "--file", dataBackup]);
    const restored = new DatabaseSync(databaseFile(restoredState));
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '_cf*' ORDER BY name").all().map((row) => row.name);
    assert.ok(tables.length > 0);
    try {
      const objects = "SELECT type,name,tbl_name FROM sqlite_master WHERE type IN ('table','index','trigger') AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '_cf*' ORDER BY type,name";
      assert.deepEqual(restored.prepare(objects).all(), db.prepare(objects).all(), "Restored schema objects");
      for (const table of tables) {
        assert.deepEqual(restored.prepare(`PRAGMA table_info("${table}")`).all(), db.prepare(`PRAGMA table_info("${table}")`).all(), `Restored columns ${table}`);
        assert.deepEqual(restored.prepare(`PRAGMA foreign_key_list("${table}")`).all(), db.prepare(`PRAGMA foreign_key_list("${table}")`).all(), `Restored foreign keys ${table}`);
        const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((column) => `"${column.name}"`);
        const sql = `SELECT * FROM "${table}" ORDER BY ${columns.join(",")}`;
        assert.deepEqual(restored.prepare(sql).all(), db.prepare(sql).all(), `Restored ${table}`);
      }
      assert.deepEqual(restored.prepare("PRAGMA foreign_key_check").all(), []);
      const invoice = restored.prepare("SELECT id,created_by FROM invoices LIMIT 1").get();
      assert.throws(() => restored.prepare("INSERT INTO payments(id,invoice_id,method,amount,received_by) VALUES('ready-invalid',?,'INVALID',1,?)").run(invoice.id, invoice.created_by), /INVALID_PAYMENT_METHOD/);
    } finally { restored.close(); }
    const restoredPort = Number(new URL(base).port) + 1;
    const restoredBase = `http://127.0.0.1:${restoredPort}`;
    const worker = spawn(process.execPath, [wrangler, "dev", "--config", config, "--local", "--persist-to", restoredState, "--port", String(restoredPort), "--ip", "127.0.0.1", "--inspector-port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
    let logs = "";
    for (const stream of [worker.stdout, worker.stderr]) stream.on("data", (c) => { logs = (logs + c.toString()).slice(-12000); });
    try {
      let ready = false;
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline && worker.exitCode === null) {
        try {
          const r = await fetch(restoredBase + "/api/auth/status", { signal: AbortSignal.timeout(2000) });
          const json = await r.json();
          if (json.initialized && logs.includes(`Ready on ${restoredBase}`)) { ready = true; break; }
        } catch { /* worker booting */ }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.ok(ready, `Restored Worker readiness: ${logs}`);
      const login = await fetch(restoredBase + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: restoredBase }, body: JSON.stringify({ identity: credentials.ADMIN.email, password }), signal: AbortSignal.timeout(15000) });
      await login.arrayBuffer();
      assert.equal(login.status, 200);
      const cookie = login.headers.get("set-cookie").split(";")[0];
      const app = await fetch(restoredBase + "/api/app", { headers: { cookie }, signal: AbortSignal.timeout(15000) });
      const snapshot = await app.json();
      assert.equal(app.status, 200);
      assert.equal(snapshot.invoices.filter((i) => i.status === "PAID").length, one("SELECT COUNT(*) n FROM invoices WHERE status='PAID'").n);
    } finally {
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(worker.pid), "/T", "/F"], { stdio: "ignore" });
      else worker.kill();
    }
    return { backup: ["local-backup-schema.sql", "local-backup-data.sql (private synthetic data; do not publish)"], restoredState, tablesCompared: tables.length, foreignKeyErrors: 0, stagingRehearsal: "BLOCKED - no staging supplied" };
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  db?.close();
  fs.rmSync(fixturePath, { force: true });
  const result = { runTag: tag, target: base, localState: state, database: "local-wrangler-d1", testedSha, dirty, cases, releaseStatus: "BLOCKED - staging and human approvals pending" };
  fs.writeFileSync(path.join(out, "acceptance.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
