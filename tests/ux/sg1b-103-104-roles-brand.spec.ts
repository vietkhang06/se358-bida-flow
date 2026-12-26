import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const EVIDENCE_DIR = process.env.UX_EVIDENCE_DIR || "";

const ROLE_CONFIGS = [
  {
    roleCode: "ADMIN",
    roleName: "Quản trị viên",
    permissions: [],
    expectedDefaultHeading: "Sơ đồ bàn trực tiếp",
    expectedNav: ["Sơ đồ bàn", "Quản trị", "Nhật ký", "Hồ sơ"],
  },
  {
    roleCode: "MANAGER",
    roleName: "Quản lý",
    permissions: [
      "TABLES_VIEW", "TABLES_MANAGE", "TABLE_STATUS", "SESSIONS_MANAGE",
      "RESERVATIONS_MANAGE", "PRICES_MANAGE", "PRODUCTS_MANAGE", "ORDERS_MANAGE",
      "CUSTOMERS_MANAGE", "MEMBERSHIPS_MANAGE", "INVOICES_VIEW", "INVOICES_MANAGE",
      "PAYMENTS_MANAGE", "INVENTORY_MANAGE", "SHIFTS_MANAGE", "SHIFTS_HISTORY",
      "REPORTS_VIEW", "AUDIT_VIEW", "PROFILE_MANAGE",
    ],
    expectedDefaultHeading: "Sơ đồ bàn trực tiếp",
    expectedNav: ["Sơ đồ bàn", "Báo cáo", "Nhật ký", "Hồ sơ"],
  },
  {
    roleCode: "CASHIER",
    roleName: "Thu ngân",
    permissions: [
      "TABLES_VIEW", "TABLE_STATUS", "SESSIONS_MANAGE", "RESERVATIONS_MANAGE",
      "ORDERS_MANAGE", "CUSTOMERS_MANAGE", "INVOICES_VIEW", "INVOICES_MANAGE",
      "PAYMENTS_MANAGE", "SHIFTS_MANAGE", "PROFILE_MANAGE",
    ],
    expectedDefaultHeading: "Sơ đồ bàn trực tiếp",
    expectedNav: ["Sơ đồ bàn", "Khách hàng", "Hóa đơn", "Ca làm việc", "Hồ sơ"],
  },
  {
    roleCode: "SERVICE",
    roleName: "Nhân viên phục vụ",
    permissions: [
      "TABLES_VIEW", "TABLE_STATUS", "SESSIONS_MANAGE", "ORDERS_MANAGE",
      "INVOICES_VIEW", "PROFILE_MANAGE",
    ],
    expectedDefaultHeading: "Sơ đồ bàn trực tiếp",
    expectedNav: ["Sơ đồ bàn", "Order & phục vụ", "Hóa đơn", "Hồ sơ"],
  },
  {
    roleCode: "WAREHOUSE",
    roleName: "Nhân viên kho",
    permissions: ["PRODUCTS_MANAGE", "INVENTORY_MANAGE", "PROFILE_MANAGE"],
    expectedDefaultHeading: "Kho & hàng hóa",
    expectedNav: ["Kho hàng", "Quản trị", "Hồ sơ"],
  },
] as const;

function buildRoleAppData(role: (typeof ROLE_CONFIGS)[number]) {
  const now = new Date().toISOString();
  return {
    user: {
      id: `usr_${role.roleCode.toLowerCase()}`,
      email: `${role.roleCode.toLowerCase()}@bidaflow.test`,
      fullName: `Nhân sự ${role.roleName}`,
      roleCode: role.roleCode,
      roleName: role.roleName,
      permissions: [...role.permissions],
    },
    summary: {
      playing_count: 0,
      table_count: 1,
      available_count: 1,
      reserved_count: 0,
      maintenance_count: 0,
      open_orders_count: 0,
      reservation_count: 0,
      today_revenue: role.roleCode === "ADMIN" || role.roleCode === "MANAGER" ? 500_000 : undefined,
      low_stock_count: 1,
    },
    areas: [{ id: "a1", code: "K1", name: "Khu A" }],
    tableTypes: [{ id: "tt1", code: "POOL", name: "Bàn Lỗ", base_hourly_rate: 60_000 }],
    priceRules: [],
    tables: [{
      id: "t1", code: "B01", name: "Bàn 01", area_id: "a1", area_name: "Khu A",
      type_name: "Bàn Lỗ", base_hourly_rate: 60_000, status: "AVAILABLE",
    }],
    sessions: [],
    reservations: [],
    categories: [],
    products: [{
      id: "p1", code: "RB", name: "Red Bull", unit: "lon", sale_price: 25_000,
      cost_price: 15_000, min_stock: 10, stock_quantity: 5, track_stock: 1,
    }],
    orders: [],
    orderItems: [],
    customers: [{
      id: "c1", code: "KH-001", full_name: "Khách Hàng Mẫu", phone: "0901234567",
      email: null, membership_id: null, points: 0, tier_name: null,
    }],
    tiers: [{ id: "tier1", code: "VIP", name: "VIP", min_points: 10, discount_percent: 10 }],
    invoices: [{
      id: "inv1", code: "HD-001", status: "ISSUED", table_name: "Bàn 01",
      customer_name: "Khách Hàng Mẫu", table_amount: 60_000, service_amount: 0,
      discount_amount: 0, surcharge_amount: 0, total_amount: 60_000, paid_amount: 0,
      created_at: now, issued_at: now,
    }],
    invoiceItems: [{
      id: "ii1", invoice_id: "inv1", description: "Tiền bàn - Bàn 01",
      quantity: 1, unit_price: 60_000, amount: 60_000,
    }],
    payments: [],
    inventory: [],
    replenishmentRequests: [],
    shifts: [],
    users: [],
    roles: [],
    permissionRows: [],
    auditLogs: [],
    report: role.roleCode === "ADMIN" || role.roleCode === "MANAGER"
      ? { revenue: [], tables: [], products: [], inventory: [] }
      : null,
    reportMeta: null,
  };
}

function maybeSaveScreenshot(page: import("@playwright/test").Page, filename: string) {
  if (!EVIDENCE_DIR) return Promise.resolve();
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  return page.screenshot({ path: path.join(EVIDENCE_DIR, filename), fullPage: true });
}

test.describe("SG1B-103 & SG1B-104: Brand, manifest, 5-role workflows & session guards", () => {
  test("uses the current brand logo for favicon, manifest and login", async ({ page }) => {
    const iconRes = await page.request.get("/brand-logo.webp");
    expect(iconRes.status()).toBe(200);
    expect(iconRes.headers()["content-type"]).toContain("image/webp");

    const manifestRes = await page.request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const manifestJson = await manifestRes.json();
    expect(manifestJson.short_name).toBe("BidaFlow");
    expect(manifestJson.icons?.[0]?.src).toBe("/brand-logo.webp");

    await page.route("**/api/auth/status", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ initialized: true, user: null }) }),
    );
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    await expect(page.locator('link[rel="icon"][href="/brand-logo.webp"]')).toHaveCount(1);
    await expect(page.getByText("Chào mừng trở lại")).toBeVisible();
    await maybeSaveScreenshot(page, "auth-login-375.png");
  });

  for (const role of ROLE_CONFIGS) {
    test(`5-role × 5-viewport matrix: ${role.roleCode}`, async ({ page }) => {
      const appData = buildRoleAppData(role);
      await page.route("**/api/auth/status", (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ initialized: true, user: appData.user }) }),
      );
      await page.route("**/api/app*", (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(appData) }),
      );

      for (const [width, height] of [[320, 640], [375, 812], [768, 1024], [1024, 768], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        if (width === 320) {
          await page.goto("/");
          await expect(page.getByRole("heading", { name: role.expectedDefaultHeading })).toBeVisible();
        }
        const overflow = await page.evaluate(() => ({
          doc: document.documentElement.scrollWidth > window.innerWidth,
          body: document.body.scrollWidth > window.innerWidth,
        }));
        expect(overflow.doc, `${role.roleCode} at ${width}px doc overflow`).toBe(false);
        expect(overflow.body, `${role.roleCode} at ${width}px body overflow`).toBe(false);

        if (width === 1440) {
          for (const navLabel of role.expectedNav) {
            await expect(page.getByRole("button", { name: navLabel }).first()).toBeVisible();
          }
          await maybeSaveScreenshot(page, `role-${role.roleCode.toLowerCase()}-1440.png`);
        }
      }

      if (role.roleCode === "SERVICE") {
        await page.getByRole("button", { name: "Hóa đơn" }).first().click();
        await expect(page.getByRole("button", { name: "Phiếu" }).first()).toBeVisible();
        await expect(page.getByRole("button", { name: "Tạo hóa đơn" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Thanh toán" })).toHaveCount(0);
        await page.getByRole("button", { name: "Phiếu" }).first().click();
        await expect(page.getByText("Phiếu thanh toán dịch vụ bida")).toBeVisible();
        await maybeSaveScreenshot(page, "receipt-print-1440.png");
      }

      if (role.roleCode === "CASHIER") {
        await page.getByRole("button", { name: "Khách hàng" }).first().click();
        await expect(page.getByRole("button", { name: "Thêm khách" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Kích hoạt" })).toHaveCount(0);
      }

      if (role.roleCode === "WAREHOUSE") {
        await expect(page.getByRole("button", { name: "Bổ sung nhanh" })).toBeVisible();
        await expect(page.getByText("Quick Replenish")).toHaveCount(0);
      }
    });
  }

  test("customer form accepts name alone and hides date of birth", async ({ page }) => {
    const appData = buildRoleAppData(ROLE_CONFIGS[0]);
    const actions: Array<{ action: string; payload: Record<string, unknown> }> = [];
    await page.route("**/api/auth/status", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ initialized: true, user: appData.user }) }));
    await page.route("**/api/app*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(appData) }));
    await page.route("**/api/action", async (route) => {
      actions.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { id: "new-customer" } }) });
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Khách hàng", exact: true }).click();
    await page.getByRole("button", { name: "Thêm khách", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Họ tên")).toHaveAttribute("required", "");
    await expect(dialog.getByLabel("Số điện thoại")).not.toHaveAttribute("required", "");
    await expect(dialog.getByLabel("Email")).not.toHaveAttribute("required", "");
    await expect(dialog.getByLabel("Ghi chú")).toBeVisible();
    await expect(dialog.getByLabel("Ngày sinh")).toHaveCount(0);
    await dialog.getByLabel("Họ tên").fill("Khách chỉ có tên");
    await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
    await expect.poll(() => actions.length).toBe(1);
    expect(actions[0].action).toBe("customer.save");
    expect(actions[0].payload).toMatchObject({ fullName: "Khách chỉ có tên", phone: null, email: null, notes: null });
    expect(actions[0].payload).not.toHaveProperty("dateOfBirth");
  });

  test("order add and edit forms reject fractional, zero and negative quantities", async ({ page }) => {
    const appData = buildRoleAppData(ROLE_CONFIGS[0]);
    appData.tables[0].status = "PLAYING";
    appData.sessions = [{ id: "session-1", table_id: "t1", table_name: "Bàn 01", status: "ACTIVE", started_at: new Date().toISOString() }] as never;
    appData.orders = [{ id: "order-1", session_id: "session-1", table_id: "t1", table_name: "Bàn 01", code: "OD-1", status: "OPEN", created_at: new Date().toISOString() }] as never;
    appData.orderItems = [{ id: "item-1", order_id: "order-1", product_id: "p1", product_name: "Red Bull", quantity: 1, unit_price: 25_000, status: "PENDING", notes: "" }] as never;
    const actions: Array<{ action: string; payload: Record<string, unknown> }> = [];
    await page.route("**/api/auth/status", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ initialized: true, user: appData.user }) }));
    await page.route("**/api/app*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(appData) }));
    await page.route("**/api/action", async (route) => {
      actions.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: {} }) });
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Order & phục vụ", exact: true }).click();
    const assertInvalid = async (dialog: import("@playwright/test").Locator) => {
      const quantity = dialog.getByLabel("Số lượng");
      await expect(quantity).toHaveAttribute("min", "1");
      await expect(quantity).toHaveAttribute("step", "1");
      for (const value of ["1.03", "0", "-1"]) {
        await quantity.fill(value);
        expect(await quantity.evaluate((input: HTMLInputElement) => input.validity.valid), value).toBe(false);
        await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
        await expect(dialog).toBeVisible();
      }
    };
    await page.getByRole("button", { name: "Thêm món", exact: true }).click();
    let dialog = page.getByRole("dialog");
    await dialog.getByLabel("Sản phẩm / dịch vụ").selectOption("p1");
    await assertInvalid(dialog);
    expect(actions).toHaveLength(0);
    await dialog.getByRole("button", { name: "Hủy", exact: true }).click();

    await page.getByRole("button", { name: "Sửa Red Bull", exact: true }).click();
    dialog = page.getByRole("dialog");
    await assertInvalid(dialog);
    expect(actions).toHaveLength(0);
  });

  test("logout network failure shows unconfirmed logout screen and allows retry/verify without fake success", async ({ page }) => {
    const adminData = buildRoleAppData(ROLE_CONFIGS[0]);
    let loggedIn = true;
    await page.route("**/api/auth/status", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ initialized: true, user: loggedIn ? adminData.user : null }),
      }),
    );
    await page.route("**/api/app*", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(adminData) }),
    );
    await page.route("**/api/auth/logout", (route) => {
      if (loggedIn) {
        return route.abort("failed");
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sơ đồ bàn trực tiếp" })).toBeVisible();
    await page.getByRole("button", { name: "Hồ sơ" }).first().click();
    await page.locator("#main-content").getByRole("button", { name: "Đăng xuất" }).click();
    await expect(page.getByRole("heading", { name: "Đăng xuất khỏi BidaFlow?" })).toBeVisible();
    await page.getByRole("button", { name: "Ở lại" }).click();
    await expect(page.getByRole("heading", { name: "Hồ sơ cá nhân" })).toBeVisible();
    await page.locator("#main-content").getByRole("button", { name: "Đăng xuất" }).click();
    await page.getByRole("button", { name: "Đăng xuất" }).last().click();

    await expect(page.getByText("Chưa xác nhận được đăng xuất")).toBeVisible();
    await expect(page.getByRole("button", { name: "Thử đăng xuất lại" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Xác minh phiên" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sơ đồ bàn trực tiếp" })).toHaveCount(0);

    loggedIn = false;
    await page.getByRole("button", { name: "Xác minh phiên" }).click();
    await expect(page.getByText("Chào mừng trở lại")).toBeVisible();
  });
});
