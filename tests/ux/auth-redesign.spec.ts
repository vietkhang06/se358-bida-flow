import { expect, test, type Page } from "@playwright/test";

async function showAuth(page: Page, initialized = true) {
  await page.route("**/api/auth/status", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ initialized, user: null }),
  }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: initialized ? "Chào mừng trở lại" : "Thiết lập hệ thống" })).toBeVisible({ timeout: 20_000 });
}

test("auth mockup layout, real controls and reduced motion at desktop/mobile", async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await showAuth(page);
    await expect(page.getByText("Mật khẩu được băm và phiên đăng nhập lưu bằng cookie bảo mật", { exact: false })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Đăng nhập" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Email hoặc tên đăng nhập" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 1440) {
      await page.keyboard.press("Tab");
      const identity = page.getByRole("textbox", { name: "Email hoặc tên đăng nhập" });
      await expect(identity).toBeFocused();
      expect(await identity.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe("none");
      await expect(page.getByRole("heading", { name: /Nhìn rõ từng bàn/ })).toBeVisible();
      await expect(page.getByText("Bàn & đặt chỗ")).toBeVisible();
    } else {
      await expect(page.getByRole("heading", { name: /Nhìn rõ từng bàn/ })).toBeHidden();
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  const animation = await page.locator(".bf-auth-card").evaluate((element) => getComputedStyle(element).animationName);
  expect(animation).toBe("none");
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
  { width: 390, height: 667 },
]) {
  test(`login fits common viewport heights without vertical page scroll (${viewport.width}×${viewport.height})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await showAuth(page);
    await page.evaluate(() => document.fonts.ready);
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(height).toBeLessThanOrEqual(viewport.height + 1);
  });
}

test("auth failure stays near form; submit is locked while pending and network failure is readable", async ({ page }) => {
  await showAuth(page);
  let finishRequest: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { finishRequest = resolve; });
  let calls = 0;
  await page.route("**/api/auth/login", async (route) => {
    calls += 1;
    await pending;
    await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "Thông tin đăng nhập không đúng." }) });
  });
  await page.getByRole("textbox", { name: "Email hoặc tên đăng nhập" }).fill("wrong@bidaflow.test");
  await page.getByLabel("Mật khẩu").fill("WrongPassword123!");
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByRole("button", { name: "Đang xử lý..." })).toBeDisabled();
  expect(calls).toBe(1);
  finishRequest?.();
  await expect(page.getByRole("alert")).toContainText("Thông tin đăng nhập không đúng.");

  await page.unroute("**/api/auth/login");
  await page.route("**/api/auth/login", (route) => route.abort());
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByRole("alert")).toContainText("Không thể kết nối máy chủ. Vui lòng thử lại.");
});

test("invitation and first-account registration keep their real fields", async ({ page }) => {
  await showAuth(page);
  await page.getByRole("button", { name: "Đăng ký" }).click();
  await expect(page.getByLabel("Mã mời")).toBeVisible();
  await expect(page.getByLabel("Họ và tên")).toBeVisible();
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByLabel("Mã mời")).toHaveCount(0);

  await page.unroute("**/api/auth/status");
  await page.route("**/api/auth/status", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ initialized: false, user: null }) }));
  await page.reload();
  await expect(page.getByLabel("Mã thiết lập ban đầu")).toBeVisible();
  const switcher = page.locator(".bf-auth-switch");
  await expect(switcher).toContainText("Đã có tài khoản?");
  await switcher.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByRole("heading", { name: "Chào mừng trở lại" })).toBeVisible();
  await expect(page.getByText("Dữ liệu local này chưa có tài khoản quản trị.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Tạo tài khoản quản trị" }).click();
  await expect(page.getByLabel("Mã thiết lập ban đầu")).toBeVisible();
});

test("first-account form keeps the login link below submit at desktop and mobile widths", async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await showAuth(page, false);
    const submit = page.getByRole("button", { name: "Tạo tài khoản", exact: true });
    const login = page.getByRole("button", { name: "Đăng nhập" });
    await expect(submit).toBeVisible();
    await expect(login).toBeVisible();
    const submitBox = await submit.boundingBox();
    const loginBox = await login.boundingBox();
    expect(loginBox!.y).toBeGreaterThan(submitBox!.y + submitBox!.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    if (viewport.width === 1440) {
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(viewport.height + 1);
    }
  }
});
