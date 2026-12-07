// Run only with with-local-wrangler.mjs: fixtures are written to its disposable D1.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const base = process.env.BIDAFLOW_TEST_URL;
if (!base || !["127.0.0.1", "localhost"].includes(new URL(base).hostname) || !process.env.BIDAFLOW_TEST_SETUP_CODE) {
  throw new Error("Run through scripts/with-local-wrangler.mjs on isolated local D1.");
}
const tag = `QA-FE-${Date.now().toString(36).toUpperCase()}`;
const email = `${tag.toLowerCase()}@bidaflow.test`;
const password = "BidaFlowFE!2026";
const origin = new URL(base).origin;
const results = [];

async function post(path, body, cookie) {
  const response = await fetch(`${base}${path}`, {
    method: "POST", headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json();
  assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(data)}`);
  return { data, cookie: response.headers.get("set-cookie")?.split(";")[0] };
}

const browser = await chromium.launch({ headless: true });
try {
  const registered = await post("/api/auth/register", {
    fullName: tag, email, password, setupCode: process.env.BIDAFLOW_TEST_SETUP_CODE,
  });
  const cookie = registered.cookie;
  assert.ok(cookie);
  const action = async (name, payload) => (await post("/api/action", { action: name, payload }, cookie)).data.data;
  const area = await action("area.save", { code: `AR-${tag}`, name: `Khu ${tag}` });
  const type = await action("tableType.save", { code: `TT-${tag}`, name: `Pool ${tag}`, baseHourlyRate: 60000 });
  await action("table.save", { code: `T1-${tag}`, name: `Bàn ${tag}`, areaId: area.id, tableTypeId: type.id });

  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  await pageA.goto(base);
  await pageA.getByRole("textbox", { name: "Email hoặc tên đăng nhập" }).fill(email);
  await pageA.getByRole("textbox", { name: "Mật khẩu" }).fill(password);
  await pageA.getByRole("button", { name: "Đăng nhập" }).click();
  await pageA.getByRole("heading", { name: "Sơ đồ bàn", exact: true }).waitFor();
  await pageA.getByText(`Bàn ${tag}`).waitFor();
  results.push("FE-01: mở trang và đăng nhập quản trị");

  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  await pageB.goto(base);
  await pageB.getByRole("textbox", { name: "Email hoặc tên đăng nhập" }).fill(email);
  await pageB.getByRole("textbox", { name: "Mật khẩu" }).fill(password);
  await pageB.getByRole("button", { name: "Đăng nhập" }).click();
  await pageB.getByRole("heading", { name: "Sơ đồ bàn", exact: true }).waitFor();
  await pageA.getByRole("button", { name: "Mở bàn" }).click();
  await pageA.getByRole("button", { name: "Bắt đầu tính giờ" }).click();
  await pageA.getByText("Đang chơi", { exact: true }).last().waitFor();
  await pageB.bringToFront();
  await pageB.getByText("Đang chơi", { exact: true }).last().waitFor({ timeout: 20_000 });
  results.push("FE-02: mở bàn và đồng bộ trạng thái sang phiên thứ hai");

  await pageA.bringToFront();
  await pageA.getByRole("button", { name: "Kết thúc" }).click();
  await pageA.getByRole("button", { name: "Xác nhận kết thúc" }).click();
  await pageA.getByText("Sẵn sàng", { exact: true }).last().waitFor();
  await pageA.getByRole("button", { name: "Báo cáo" }).click();
  await pageA.getByRole("heading", { name: "Báo cáo", exact: true }).waitFor();
  await pageA.getByRole("button", { name: "Hôm nay" }).click();
  results.push("FE-03: kết thúc bàn, xem báo cáo và lọc hôm nay");

  console.log(JSON.stringify({ target: base, tag, passed: results.length, results }, null, 2));
} finally {
  await browser.close();
}
