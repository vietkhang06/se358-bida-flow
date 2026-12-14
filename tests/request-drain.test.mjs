import test from "node:test";
import assert from "node:assert/strict";
import { discardRequestBody } from "@/lib/server";

function upload(body, signal) {
  return new Request("https://example.test/api/action", { method: "POST", body, signal, duplex: "half" });
}

test("drain dừng ở giới hạn, giữ lỗi HTTP ban đầu và hủy stream", async () => {
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      if (++pulls === 8) controller.close();
      else controller.enqueue(new Uint8Array(512 * 1024));
    },
    cancel() { cancelled = true; },
  });
  await discardRequestBody(upload(body));
  assert.equal(cancelled, true);
  assert.ok(pulls < 8);
});

test("client ngắt khi drain không giữ handler chờ luồng tải lên", async () => {
  const controller = new AbortController();
  let cancelled = false;
  let started;
  const reading = new Promise((resolve) => { started = resolve; });
  let close;
  const body = new ReadableStream({
    start(stream) { close = () => stream.close(); },
    pull() { started(); },
    cancel() { cancelled = true; },
  });
  const drain = discardRequestBody(upload(body, controller.signal));
  await reading;
  controller.abort();
  try {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cancelled, true);
  } finally {
    if (!cancelled) close();
    await drain;
  }
});

test("route trái origin trả 403 sau khi cắt upload vượt ngưỡng", async () => {
  const { POST } = await import("@/app/api/action/route");
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(stream) {
      if (++pulls === 8) stream.close();
      else stream.enqueue(new Uint8Array(512 * 1024));
    },
    cancel() { cancelled = true; },
  });
  const request = upload(body);
  request.headers.set("origin", "https://other.example.test");
  const response = await POST(request);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "ORIGIN_DENIED");
  assert.equal(cancelled, true);
});

test("hết thời gian đọc thì hủy stream đang chờ", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let cancelled = false;
  const request = upload(new ReadableStream({ cancel() { cancelled = true; } }));
  const drain = discardRequestBody(request);
  t.mock.timers.tick(2000);
  await drain;
  assert.equal(cancelled, true);
});
