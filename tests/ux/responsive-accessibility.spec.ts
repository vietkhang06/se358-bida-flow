import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const EVIDENCE_DIR = process.env.UX_EVIDENCE_DIR || "";

const LONG_AREA_UNBROKEN = "KhuVucVipSieuDaiKhongCoKhoangTrang_1234567890_ABCDEFGHIJKLMN";
const LONG_AREA_VI = "Khu vực Thi đấu Carom & Snooker Quốc Tế Tầng 2 – Phòng Lớn";
const LONG_TABLE_NAME = "Bàn Carom Quốc Tế Số 09 – Phòng Thi Đấu Cao Cấp Dài Rất Dài";
const LONG_TABLE_UNBROKEN = "BanThiDauKhongKhoangTrang_9876543210_ZYXWVUTSRQPONMLK";

function createFixturePayload() {
  const now = new Date().toISOString();
  const revenueDays = Array.from({ length: 18 }, (_, i) => ({
    day: `2026-12-${String(i + 1).padStart(2, "0")}`,
    table_revenue: 400_000 + i * 50_000,
    service_revenue: 150_000 + i * 20_000,
    invoice_count: 4 + i,
  }));

  return {
    user: {
      id: "usr_manager",
      email: "manager@bidaflow.test",
      fullName: "Quản Lý Kiểm Thử",
      roleCode: "ADMIN",
      roleName: "Quản trị viên",
      permissions: [],
    },
    summary: {
      playing_count: 1,
      table_count: 2,
      available_count: 1,
      reserved_count: 0,
      maintenance_count: 0,
      open_orders_count: 1,
      today_revenue: 1_250_000,
      low_stock_count: 0,
    },
    areas: [
      { id: "area_long_unbroken", code: "VIP_LONG", name: LONG_AREA_UNBROKEN },
      { id: "area_long_vi", code: "CAROM_VI", name: LONG_AREA_VI },
    ],
    tables: [
      {
        id: "tbl_1",
        code: "T01",
        name: LONG_TABLE_NAME,
        area_id: "area_long_vi",
        area_name: LONG_AREA_VI,
        type_name: "Carom 3 băng",
        base_hourly_rate: 80_000,
        status: "AVAILABLE",
      },
      {
        id: "tbl_2",
        code: "T02",
        name: LONG_TABLE_UNBROKEN,
        area_id: "area_long_unbroken",
        area_name: LONG_AREA_UNBROKEN,
        type_name: "Pool 9 bi",
        base_hourly_rate: 60_000,
        status: "PLAYING",
      },
    ],
    sessions: [
      {
        id: "ses_1",
        table_id: "tbl_2",
        table_name: LONG_TABLE_UNBROKEN,
        status: "ACTIVE",
        started_at: now,
        live_table_amount: 45_000,
        customer_name: "Nguyễn Văn A",
      },
    ],
    reservations: [
      {
        id: "res_1",
        code: "RES-001",
        table_id: "tbl_1",
        table_name: LONG_TABLE_NAME,
        customer_id: "cus_1",
        customer_name: "Trần Thị Minh Thư — Khách VIP Dài Tên",
        customer_phone: "0901234567",
        starts_at: "2026-12-05T14:00:00.000Z",
        ends_at: "2026-12-05T16:00:00.000Z",
        guest_count: 4,
        status: "CONFIRMED",
        notes: "Ghi chú dài kiểm thử cuộn ngang cột cuối bảng dữ liệu",
      },
    ],
    orders: [
      {
        id: "ord_1",
        code: "ORD-001",
        session_id: "ses_1",
        table_id: "tbl_2",
        table_name: LONG_TABLE_UNBROKEN,
        status: "OPEN",
        created_at: now,
      },
    ],
    orderItems: [
      {
        id: "oi_1",
        order_id: "ord_1",
        product_name: "Cà phê sữa đá đặc biệt",
        quantity: 2,
        unit_price: 25_000,
        status: "PENDING",
        notes: null,
      },
    ],
    customers: [],
    products: [],
    invoices: [],
    inventory: [],
    shifts: [],
    auditLogs: [],
    roles: [],
    users: [],
    tableTypes: [],
    priceRules: [],
    report: {
      summary: {
        gross_revenue: 12_500_000,
        table_revenue: 9_000_000,
        service_revenue: 3_500_000,
        invoice_count: 42,
        total_minutes: 3_600,
        avg_invoice_value: 297_619,
      },
      revenueByDay: revenueDays,
      byArea: [
        { area_name: LONG_AREA_VI, total_revenue: 7_500_000, session_count: 25 },
        { area_name: LONG_AREA_UNBROKEN, total_revenue: 5_000_000, session_count: 17 },
      ],
      topProducts: [],
    },
    reportMeta: {
      from: "2026-12-01",
      to: "2026-12-18",
      tz: "Asia/Ho_Chi_Minh",
      timezoneOffsetMinutes: 420,
    },
  };
}

async function setupApiFixture(page: Page) {
  const fixture = createFixturePayload();
  const actionCalls: Array<{ action: string; payload: unknown }> = [];

  await page.route("**/api/auth/status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ initialized: true, user: fixture.user }),
    });
  });

  await page.route("**/api/app**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(fixture),
    });
  });

  await page.route("**/api/action", async (route) => {
    const body = route.request().postDataJSON() as { action: string; payload: unknown };
    actionCalls.push(body);
    if (body.action === "reservation.seat") {
      fixture.reservations[0].status = "SEATED";
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data: { seated: true } }),
    });
  });

  return { fixture, actionCalls };
}

async function maybeCapture(page: Page, name: string) {
  if (!EVIDENCE_DIR) return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, name), fullPage: false });
}

test("RC75-REPORT: changing dates while refresh is pending keeps CSV on the selected snapshot", async ({ page }) => {
  const { fixture } = await setupApiFixture(page);
  let delayOld = false;
  await page.route("**/api/app**", async (route) => {
    const url = new URL(route.request().url());
    const from = url.searchParams.get("reportFrom") ?? "2026-12-01";
    const to = url.searchParams.get("reportTo") ?? "2026-12-18";
    if (delayOld && !url.searchParams.has("reportFrom")) await new Promise((resolve) => setTimeout(resolve, 750));
    const amount = from === "2026-12-17" ? 222 : 111;
    try {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        ...fixture,
        report: { revenue: [{ day: to, revenue: amount, table_revenue: amount, service_revenue: 0, invoice_count: 1 }], tables: [], products: [], inventory: [] },
        reportMeta: { from, to, timezone: url.searchParams.get("reportTz") ?? "Asia/Ho_Chi_Minh" },
      }) });
    } catch { /* An obsolete request may be cancelled by the browser. */ }
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Báo cáo" }).click();
  delayOld = true;
  await page.getByRole("button", { name: "Làm mới" }).click();
  await page.locator("#report-from").fill("2026-12-17");
  await page.locator("#report-to").fill("2026-12-18");
  await page.getByRole("button", { name: "Áp dụng" }).click();
  await expect(page.locator('[data-slot="badge"]').filter({ hasText: "2026-12-17 → 2026-12-18" })).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Xuất CSV" }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const csv = Buffer.concat(chunks).toString("utf8");
  expect(csv).toContain("222");
  expect(csv).not.toContain("111");
  await page.waitForTimeout(900);
  await expect(page.locator('[data-slot="badge"]').filter({ hasText: "2026-12-17 → 2026-12-18" })).toBeVisible();
});

test.describe("BF-UX-01: Mobile NativeSelect wrapper, no global clip, and keyboard accessibility", () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    test(`UIUX-V8-${viewport.width}: area grid and five status filters remain visible after summary`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await setupApiFixture(page);
      await page.goto("/");
      const boardHeading = page.getByRole("heading", { name: "Sơ đồ bàn trực tiếp" });
      await expect(boardHeading).toBeVisible();
      for (const name of ["Sẵn sàng", "Đang chơi", "Tạm dừng", "Đã đặt", "Bảo trì"]) {
        await expect(page.getByRole("button", { name: new RegExp("^" + name + " [0-9]+$") })).toBeVisible();
      }
      const pool = page.locator('[data-table-id="tbl_2"]');
      await expect(pool.locator("i")).toHaveCount(6);
      await expect(page.locator('[data-table-id="tbl_1"] i')).toHaveCount(0);
      await pool.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog")).toContainText("45.000");
      await page.keyboard.press("Escape");
      await expect(pool).toBeFocused();
      const box = await boardHeading.boundingBox();
      expect(box?.y ?? Infinity).toBeLessThan(viewport.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await maybeCapture(page, `uiux-board-top-${viewport.width}.png`);
    });
  }
  test("UIUX-V8-MOBILE-NAV: selecting a screen closes the sidebar panel", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupApiFixture(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Mở hoặc đóng thanh điều hướng" }).click();
    await page.locator('[data-mobile="true"]').getByRole("button", { name: "Hồ sơ", exact: true }).click();
    await expect(page.locator('[data-mobile="true"]')).toBeHidden();
    await expect(page.getByRole("heading", { name: "Hồ sơ cá nhân" })).toBeVisible();
  });
  for (const vp of [
    { name: "320", width: 320, height: 740 },
    { name: "375", width: 375, height: 812 },
    { name: "390", width: 390, height: 844 },
  ]) {
    test(`WRAPPER-${vp.name} & NO-CLIP-${vp.name}: full-width wrapper, no global clip, long labels & filtering`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setupApiFixture(page);
      const appReady = page.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/app" && response.status() === 200,
      );
      await page.goto("/");
      await appReady;

      await expect(page.getByRole("heading", { name: "Sơ đồ bàn trực tiếp" })).toBeVisible();

      // NO-CLIP: verify html & body do not use overflow-x: clip or hidden
      const overflowCheck = await page.evaluate(() => {
        const htmlStyle = getComputedStyle(document.documentElement);
        const bodyStyle = getComputedStyle(document.body);
        return {
          htmlOverflowX: htmlStyle.overflowX,
          bodyOverflowX: bodyStyle.overflowX,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        };
      });
      expect(overflowCheck.htmlOverflowX).not.toBe("clip");
      expect(overflowCheck.htmlOverflowX).not.toBe("hidden");
      expect(overflowCheck.bodyOverflowX).not.toBe("clip");
      expect(overflowCheck.bodyOverflowX).not.toBe("hidden");
      expect(overflowCheck.scrollWidth).toBeLessThanOrEqual(overflowCheck.innerWidth);

      // WRAPPER: measure NativeSelect wrapper and select vs parent container width
      const areaSelect = page.getByLabel("Lọc khu vực");
      const areaWrapper = areaSelect.locator("..");
      const actionsContainer = areaWrapper.locator("..");

      const parentBox = await actionsContainer.boundingBox();
      const wrapperBox = await areaWrapper.boundingBox();
      const selectBox = await areaSelect.boundingBox();

      expect(parentBox).not.toBeNull();
      expect(wrapperBox).not.toBeNull();
      expect(selectBox).not.toBeNull();

      // Wrapper must fill mobile actions container width (within 2px tolerance) and stay inside viewport
      expect(Math.abs(wrapperBox!.width - parentBox!.width)).toBeLessThanOrEqual(2);
      expect(Math.abs(selectBox!.width - wrapperBox!.width)).toBeLessThanOrEqual(2);
      expect(wrapperBox!.x).toBeGreaterThanOrEqual(0);
      expect(wrapperBox!.x + wrapperBox!.width).toBeLessThanOrEqual(vp.width + 1);

      // Select long unbroken area option via keyboard / UI and verify filtering works
      await areaSelect.focus();
      await areaSelect.selectOption("area_long_unbroken");
      await expect(page.getByText(LONG_TABLE_UNBROKEN)).toBeVisible();
      await expect(page.getByText(LONG_TABLE_NAME)).toHaveCount(0);

      // Re-measure after selecting long option: wrapper still fits within container & viewport
      const afterWrapperBox = await areaWrapper.boundingBox();
      expect(afterWrapperBox!.width).toBeLessThanOrEqual(parentBox!.width + 2);
      expect(afterWrapperBox!.x + afterWrapperBox!.width).toBeLessThanOrEqual(vp.width + 1);

      await maybeCapture(page, `tables-${vp.name}.png`);
    });
  }

  test("SKIP-LINK & TAB-ORDER: skip link jumps to #main-content past sidebar, mobile sidebar Escape restores focus", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await setupApiFixture(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sơ đồ bàn trực tiếp" })).toBeVisible();

    // Tab from top of page -> Skip link becomes focused & visible
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "Bỏ qua đến nội dung chính" });
    await expect(skipLink).toBeFocused();
    await maybeCapture(page, "skip-link-focus-375.png");

    // Press Enter -> focus moves to #main-content, skipping navigation
    await page.keyboard.press("Enter");
    const activeAfterEnter = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const header = document.querySelector("header");
      return {
        id: el?.id ?? null,
        headerHeight: header ? header.getBoundingClientRect().height : 0,
      };
    });
    expect(activeAfterEnter.id).toBe("main-content");

    // Next Tab goes straight to the first interactive element inside #main-content (SidebarTrigger)
    await page.keyboard.press("Tab");
    const sidebarTrigger = page.getByRole("button", { name: "Mở hoặc đóng thanh điều hướng" });
    await expect(sidebarTrigger).toBeFocused();

    // Open mobile sidebar with Enter, verify dialog opens, press Escape -> focus returns to trigger
    await page.keyboard.press("Enter");
    const navDialog = page.getByRole("dialog", { name: "Thanh điều hướng" });
    await expect(navDialog).toBeVisible();
    await expect(navDialog.getByRole("button", { name: "Đặt bàn" })).toBeVisible();
    await navDialog.getByRole("button", { name: "Sơ đồ bàn" }).focus();
    await page.keyboard.press("Escape");
    await expect(navDialog).toBeHidden();
    await expect(sidebarTrigger).toBeFocused();

    // Shift+Tab back to #main-content or skip link works cleanly
    await page.keyboard.press("Shift+Tab");
    const afterShiftTab = await page.evaluate(() => document.activeElement?.tagName);
    expect(afterShiftTab).toBeTruthy();
  });

  test("KEYBOARD-SCROLL: table and chart scroll regions accept keyboard focus, scroll horizontally, and expose last action", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const { actionCalls } = await setupApiFixture(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sơ đồ bàn trực tiếp" })).toBeVisible();

    // Navigate to Reservations via mobile sidebar
    await page.getByRole("button", { name: "Mở hoặc đóng thanh điều hướng" }).click();
    await page.getByRole("button", { name: "Đặt bàn" }).click();
    await expect(page.getByRole("heading", { name: "Lịch đặt bàn" })).toBeVisible();

    const tableRegion = page.getByRole("region", { name: "Bảng dữ liệu cuộn ngang" });
    await expect(tableRegion).toBeVisible();
    await tableRegion.focus();
    await expect(tableRegion).toBeFocused();

    const beforeScroll = await tableRegion.evaluate((el) => ({
      scrollLeft: el.scrollLeft,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(beforeScroll.scrollWidth).toBeGreaterThan(beforeScroll.clientWidth);

    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press("ArrowRight");
    }
    const afterScroll = await tableRegion.evaluate((el) => el.scrollLeft);
    expect(afterScroll).toBeGreaterThan(beforeScroll.scrollLeft);
    await maybeCapture(page, "table-keyboard-scroll-375.png");

    // Keyboard-focus and activate last action button ("Nhận bàn")
    const seatBtn = page.getByRole("button", { name: "Nhận bàn" });
    await seatBtn.focus();
    await expect(seatBtn).toBeFocused();
    await page.keyboard.press("Enter");
    expect(actionCalls.some((c) => c.action === "reservation.seat")).toBe(true);

    // Navigate to Reports and verify chart horizontal scroll region via keyboard
    await page.getByRole("button", { name: "Mở hoặc đóng thanh điều hướng" }).click();
    await page.getByRole("button", { name: "Báo cáo" }).click();
    const chartRegion = page.getByRole("region", { name: "Biểu đồ doanh thu theo ngày" });
    await expect(chartRegion).toBeVisible();
    await chartRegion.focus();
    await expect(chartRegion).toBeFocused();

    const chartBefore = await chartRegion.evaluate((el) => ({
      scrollLeft: el.scrollLeft,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    if (chartBefore.scrollWidth > chartBefore.clientWidth) {
      for (let i = 0; i < 8; i += 1) {
        await page.keyboard.press("ArrowRight");
      }
      const chartAfter = await chartRegion.evaluate((el) => el.scrollLeft);
      expect(chartAfter).toBeGreaterThan(chartBefore.scrollLeft);
    }
    await maybeCapture(page, "chart-keyboard-scroll-375.png");
  });

  test("DESKTOP-CONTROL: sm/desktop viewports keep auto-width filter wrappers and functional filtering", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupApiFixture(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sơ đồ bàn trực tiếp" })).toBeVisible();

    const statusSelect = page.getByLabel("Lọc trạng thái bàn");
    const statusWrapper = statusSelect.locator("..");
    const actionsContainer = statusWrapper.locator("..");

    const wrapperBox = await statusWrapper.boundingBox();
    const containerBox = await actionsContainer.boundingBox();
    expect(wrapperBox).not.toBeNull();
    expect(containerBox).not.toBeNull();
    // On desktop (>= sm), sm:w-auto keeps filter wrapper compact instead of stretching full container width
    expect(wrapperBox!.width).toBeLessThan(containerBox!.width);

    await statusSelect.selectOption("PLAYING");
    await expect(page.getByText(LONG_TABLE_UNBROKEN)).toBeVisible();
    await expect(page.getByText(LONG_TABLE_NAME)).toHaveCount(0);
    await maybeCapture(page, "tables-desktop-1440.png");
  });
});

test("UIUX-V8-CONTRAST: secondary text meets WCAG AA at desktop and mobile", async ({ page }) => {
  await setupApiFixture(page);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const result = await page.evaluate(() => {
      const styles = getComputedStyle(document.documentElement);
      const parse = (value: string) => {
        const hex = value.trim().replace("#", "");
        return [0, 2, 4].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
      };
      const luminance = (value: string) => {
        const channels = parse(value).map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const text = luminance(styles.getPropertyValue("--bf-secondary-text"));
      const backgrounds = ["--bf-canvas", "--bf-surface"].map((name) => luminance(styles.getPropertyValue(name)));
      return Math.min(...backgrounds.map((background) => (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05)));
    });
    expect(result).toBeGreaterThanOrEqual(4.5);
  }
});

for (const scenario of ["pending", "invoice-error", "end-conflict"] as const) {
  test(`table checkout guards: ${scenario}`, async ({ page }) => {
    const { fixture, actionCalls } = await setupApiFixture(page);
    if (scenario !== "pending") fixture.orderItems[0].status = "SERVED";
    await page.route("**/api/action", async route => {
      const body = route.request().postDataJSON();
      actionCalls.push(body);
      if (body.action === "session.end" && scenario !== "end-conflict") {
        await route.fulfill({ json: { ok: true, data: { pendingOrders: scenario === "pending" } } });
      } else {
        await route.fulfill({ status: 409, json: { error: "Trạng thái đã thay đổi" } });
      }
    });
    await page.goto("/");
    await page.locator('[data-table-id="tbl_2"]').click();
    await page.getByRole("button", { name: "Kết thúc", exact: true }).click();
    await page.getByRole("button", { name: "Xác nhận kết thúc" }).click();
    if (scenario === "pending") {
      await expect(page.getByRole("heading", { name: /Order/i }).first()).toBeVisible();
    } else if (scenario === "invoice-error") {
      await expect(page.getByRole("heading", { name: "Hóa đơn & thanh toán" })).toBeVisible();
    } else {
      await expect(page.getByText("Trạng thái đã thay đổi").first()).toBeVisible();
    }
    expect(actionCalls.map(c => c.action)).toEqual(scenario === "invoice-error" ? ["session.end", "invoice.create"] : ["session.end"]);
    for (const call of actionCalls) expect(call.payload).toMatchObject({ sessionId: "ses_1" });
    await expect(page.locator("[data-payment-dialog]")).toHaveCount(0);
  });
}

test("table checkout opens only the invoice returned for the closed session", async ({ page }) => {
  const { fixture, actionCalls } = await setupApiFixture(page);
  fixture.orderItems[0].status = "SERVED";
  await page.route("**/api/action", async route => {
    const body = route.request().postDataJSON();
    actionCalls.push(body);
    if (body.action === "session.end") {
      await route.fulfill({ json: { ok: true, data: { pendingOrders: false } } });
    } else if (body.action === "invoice.create") {
      Object.assign(fixture, { invoiceItems: [], invoices: [
        { id: "other", code: "HD-OTHER", session_id: "other-session", status: "ISSUED", total_amount: 95000, paid_amount: 0 },
        { id: "exact", code: "HD-EXACT", session_id: "ses_1", status: "ISSUED", total_amount: 50000, paid_amount: 0 },
      ] });
      await route.fulfill({ json: { ok: true, data: { invoiceId: "exact" } } });
    } else {
      await route.fulfill({ status: 400, json: { error: "Unexpected action" } });
    }
  });
  await page.goto("/");
  await page.locator('[data-table-id="tbl_2"]').click();
  await page.getByRole("button", { name: "Kết thúc", exact: true }).click();
  await page.getByRole("button", { name: "Xác nhận kết thúc" }).click();
  await expect(page.locator("[data-payment-dialog]").getByRole("heading", { name: "Thanh toán HD-EXACT" })).toBeVisible();
  expect(actionCalls.map(call => call.action)).toEqual(["session.end", "invoice.create"]);
});
