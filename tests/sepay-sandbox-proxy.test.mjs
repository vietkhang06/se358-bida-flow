import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createSandboxProxy } from "../scripts/sepay-sandbox-proxy.mjs";

test("sandbox proxy forwards only JSON IPN, never credentials for the dashboard or redirects", async t => {
  const hits = [];
  const worker = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    hits.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
    res.writeHead(hits.length === 1 ? 200 : 503);
    res.end("internal diagnostic");
  });
  async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    return server.address().port;
  }
  const port = await listen(createSandboxProxy(await listen(worker)));
  const base = "http://127.0.0.1:" + port;
  const path = "/api/payments/sepay/ipn";
  const body = '{ "notification_type": "ORDER_PAID" }';
  const request = { method: "POST", body, headers: {
    "content-type": "application/json; charset=utf-8", "x-secret-key": "synthetic",
    "x-sepay-request-id": "test-request", cookie: "test-only", authorization: "Bearer synthetic",
  } };
  assert.equal((await fetch(base + "/api/payments/settings", request)).status, 404);
  assert.equal((await fetch(base + path)).status, 405);
  assert.equal((await fetch(base + path, { method: "POST", body })).status, 415);
  assert.equal((await fetch(base + path, { ...request, body: "a".repeat(65537) })).status, 413);
  assert.equal(hits.length, 0);
  for (const status of [200, 503]) {
    const response = await fetch(base + path, request);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { ok: status === 200 });
  }
  assert.equal(hits.length, 2);
  for (const hit of hits) {
    assert.equal(hit.path, path);
    assert.equal(hit.body, body);
    assert.equal(hit.headers["x-secret-key"], "synthetic");
    assert.equal(hit.headers["x-sepay-request-id"], "test-request");
    assert.equal(hit.headers.cookie, undefined);
    assert.equal(hit.headers.authorization, undefined);
  }
});
