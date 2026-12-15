import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { operationsFixture } from "./helpers/operations-fixture.mjs";

describe("UC40: thu chi ngoài hóa đơn", () => {
  let f;
  let shiftId;
  const action = "shift.cashMovement";
  const payload = (overrides = {}) => ({
    shiftId, direction: "CASH_IN", amount: 20000, reason: "Bổ sung tiền lẻ",
    idempotencyKey: crypto.randomUUID(), ...overrides,
  });
  const count = async () => (await f.one("SELECT count(*) n FROM shift_cash_movements WHERE reference_type='MANUAL_CASH'")).n;

  beforeEach(async () => {
    f = await operationsFixture();
    await f.call("shift.open", { openingCash: 100000 });
    shiftId = (await f.read()).shifts.find((shift) => shift.status === "OPEN").id;
  });

  afterEach(() => f.db._raw.close());

  test("tổng két 115.000 đồng, ghi lịch sử/audit và giữ nguyên hóa đơn/thanh toán", async () => {
    const sessionId = await f.start();
    await f.db.prepare("UPDATE session_segments SET started_at=datetime('now', '-10 minutes', '-1 second') WHERE session_id=?").bind(sessionId).run();
    await f.call("session.end", { sessionId });
    const { invoiceId } = (await f.call("invoice.create", { sessionId })).data;
    await f.call("invoice.pay", { invoiceId, amount: 10000, method: "CASH", recordingMode: "COUNTER_CASH" });
    const before = await f.read();
    await f.call(action, payload());
    await f.call(action, payload({ direction: "CASH_OUT", amount: 15000, reason: "Chi tiền vệ sinh" }));
    const after = await f.read();
    assert.equal(after.shifts.find((s) => s.id === shiftId).current_expected_cash, 115000);
    assert.equal(after.shiftCashHistory.length, 2);
    assert.deepEqual(after.invoices, before.invoices);
    assert.deepEqual(after.payments, before.payments);
    assert.equal((await f.one("SELECT count(*) n FROM loyalty_transactions")).n, 0);
    assert.equal((await f.one("SELECT count(*) n FROM audit_logs WHERE action='SHIFT_CASH_MOVEMENT_RECORDED'")).n, 2);
    assert.deepEqual((await f.call("shift.close", { actualCash: 115000 })).data, { expectedCash: 115000, difference: 0 });
  });

  test("kiểm quyền, chủ ca, trạng thái và dữ liệu đầu vào", async () => {
    for (const role of ["service", "warehouse"]) {
      await f.call(action, payload(), role, 403);
      assert.deepEqual((await f.read(role)).shiftCashHistory, []);
    }
    await f.call(action, payload(), "manager", 404);
    await f.call(action, payload({ shiftId: "missing" }), "cashier", 404);
    for (const amount of [0, -1, 1.5, 9007199254740992]) {
      await f.call(action, payload({ amount }), "cashier", 400);
    }
    await f.call(action, payload({ reason: "   " }), "cashier", 400);
    await f.call("shift.close", { actualCash: 100000 });
    await f.call(action, payload(), "cashier", 409);
    assert.equal(await count(), 0);
  });

  test("gửi trùng đồng thời, retry sau đóng ca và đổi nội dung cùng khóa", async () => {
    const input = payload();
    const results = await Promise.all(Array.from({ length: 4 }, () => f.call(action, input)));
    assert.equal(new Set(results.map((r) => r.data.movementId)).size, 1);
    assert.equal(results.filter((r) => !r.data.deduplicated).length, 1);
    assert.equal(await count(), 1);
    await f.call(action, { ...input, amount: 1 }, "cashier", 409);
    await f.call("shift.close", { actualCash: 120000 });
    assert.equal((await f.call(action, input)).data.deduplicated, true);
  });

  test("hai khoản chi đồng thời không làm âm két", async () => {
    const results = await Promise.all([1, 2].map(() => f.call(action, payload({ direction: "CASH_OUT", amount: 80000 }), "cashier", null)));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await f.read()).shifts.find((s) => s.id === shiftId).current_expected_cash, 20000);
  });

  test("chi tiền và chốt ca đồng thời giữ số dư đóng ca đúng với ledger", async () => {
    const [movement, close] = await Promise.all([
      f.call(action, payload({ direction: "CASH_OUT", amount: 15000 }), "cashier", null),
      f.call("shift.close", { actualCash: 100000 }),
    ]);
    assert.ok([200, 409].includes(movement.status));
    const expectedCash = movement.status === 200 ? 85000 : 100000;
    assert.deepEqual(close.data, { expectedCash, difference: 100000 - expectedCash });
    assert.equal(await count(), movement.status === 200 ? 1 : 0);
  });

  test("ghi audit lỗi thì rollback, retry thành công đúng một lần", async () => {
    const input = payload();
    f.db._raw.exec(`CREATE TRIGGER fail_manual_cash_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action='SHIFT_CASH_MOVEMENT_RECORDED'
      BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END;`);
    assert.ok([400, 500].includes((await f.call(action, input, "cashier", null)).status));
    assert.equal(await count(), 0);
    f.db._raw.exec("DROP TRIGGER fail_manual_cash_audit");
    await f.call(action, input);
    assert.equal(await count(), 1);
  });
});
