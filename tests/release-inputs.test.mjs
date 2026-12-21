import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { operationsFixture } from "./helpers/operations-fixture.mjs";

let f;
beforeEach(async () => { f = await operationsFixture(); });
afterEach(() => f.db._raw.close());

test("rejected request bodies are drained as a stream and can be discarded repeatedly", async () => {
  let chunks = 0;
  const request = new Request("http://localhost/api/action", {
    method: "POST", duplex: "half",
    body: new ReadableStream({ pull(controller) {
      if (chunks === 8) controller.close();
      else { chunks++; controller.enqueue(new Uint8Array(65536)); }
    } }),
  });
  await f.server.discardRequestBody(request);
  assert.equal(chunks, 8);
  assert.equal(request.bodyUsed, true);
  assert.equal(request.body.locked, false);
  await f.server.discardRequestBody(request);
});

test("invalid payment methods and non-finite/fractional amounts cannot settle an invoice", async () => {
  await f.call("shift.open", { openingCash: 0 });
  const sessionId = await f.start();
  await f.call("order.add", { sessionId, productId: "svc", quantity: 1 });
  const itemId = (await f.one("SELECT id FROM order_items")).id;
  await f.call("order.item.status", { itemId, status: "SERVED" });
  await f.call("session.end", { sessionId });
  const { invoiceId } = (await f.call("invoice.create", { sessionId })).data;
  for (const amount of ["NaN", "Infinity", 1.5]) {
    await f.call("invoice.adjust", { invoiceId, type: "DISCOUNT", amount, description: "Invalid" }, "cashier", 400);
  }
  assert.equal((await f.one("SELECT COUNT(*) n FROM invoice_adjustments")).n, 0);
  for (const amount of [-1, "NaN", "Infinity", 1.5, true]) {
    await f.call("invoice.pay", { invoiceId, method: "BANK_TRANSFER", amount }, "cashier", 400);
  }
  await f.call("invoice.pay", { invoiceId, method: "UNKNOWN", amount: 1 }, "cashier", 400);
  assert.equal((await f.one("SELECT COUNT(*) n FROM payments")).n, 0);
  assert.equal((await f.one("SELECT status FROM invoices WHERE id=?", invoiceId)).status, "ISSUED");
  // Existing callers can still omit amount to pay the outstanding balance.
  await f.call("invoice.pay", { invoiceId, method: "BANK_TRANSFER", reference: "FT-RELEASE-01", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true });
  assert.equal((await f.one("SELECT status FROM invoices WHERE id=?", invoiceId)).status, "PAID");
});

test("invalid shift money is rejected before creating or closing a shift", async () => {
  for (const openingCash of ["NaN", "Infinity", 1.5, true]) {
    await f.call("shift.open", { openingCash }, "cashier", 400);
  }
  assert.equal((await f.one("SELECT COUNT(*) n FROM work_shifts")).n, 0);
  await f.call("shift.open", { openingCash: 100000 });
  for (const actualCash of ["NaN", "Infinity", 1.5, true]) {
    await f.call("shift.close", { actualCash }, "cashier", 400);
  }
  assert.equal((await f.one("SELECT status FROM work_shifts")).status, "OPEN");
});
