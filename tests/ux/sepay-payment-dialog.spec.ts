import { expect, test } from "@playwright/test";

function buildCashierFixture(invoiceStatus: "ISSUED" | "PAID", paidAmount: number) {
  const now = new Date().toISOString();
  return {
    user: {
      id: "usr_cashier",
      email: "cashier@bidaflow.test",
      fullName: "Thu Ngân Kiểm Thử",
      roleCode: "CASHIER",
      roleName: "Thu ngân",
      permissions: ["TABLES_VIEW", "INVOICES_VIEW", "INVOICES_MANAGE", "PAYMENTS_MANAGE", "SHIFTS_MANAGE"],
    },
    summary: {
      playing_count: 0,
      table_count: 1,
      available_count: 1,
      reserved_count: 0,
      maintenance_count: 0,
      open_orders_count: 0,
      today_revenue: paidAmount,
    },
    areas: [{ id: "area_1", code: "KV1", name: "Khu A" }],
    tableTypes: [{ id: "tt_1", code: "LIBRE", name: "Libre", base_hourly_rate: 50000 }],
    priceRules: [],
    tables: [{ id: "tbl_1", code: "B101", name: "Bàn 101", area_id: "area_1", area_name: "Khu A", type_name: "Libre", base_hourly_rate: 50000, status: "AVAILABLE" }],
    sessions: [],
    reservations: [],
    categories: [],
    products: [],
    orders: [],
    orderItems: [],
    customers: [],
    tiers: [],
    invoices: [
      {
        id: "inv_ux_sepay_1",
        code: "HD-UX-SEPAY-001",
        status: invoiceStatus,
        table_amount: 50000,
        service_amount: 30000,
        discount_amount: 0,
        surcharge_amount: 0,
        total_amount: 80000,
        paid_amount: paidAmount,
        issued_at: now,
        paid_at: invoiceStatus === "PAID" ? now : null,
        created_at: now,
      },
    ],
    invoiceItems: [],
    invoiceAdjustments: [],
    payments:
      invoiceStatus === "PAID"
        ? [
            {
              id: "pay_ux_1",
              invoice_id: "inv_ux_sepay_1",
              invoice_code: "HD-UX-SEPAY-001",
              method: "BANK_TRANSFER",
              amount: 80000,
              reference: "tx-ux-sepay-1",
              paid_at: now,
              received_by_name: "Thu Ngân Kiểm Thử",
            },
          ]
        : [],
    paymentRequests: [],
    inventory: [],
    replenishmentRequests: [],
    shifts: [{ id: "sh_ux_1", code: "CA-001", cashier_id: "usr_cashier", cashier_name: "Thu Ngân Kiểm Thử", status: "OPEN", opening_cash: 500000, current_expected_cash: 500000, cash_payments_total: 0, opened_at: now }],
    users: [],
    roles: [],
    permissionRows: [],
    auditLogs: [],
    report: null,
  };
}

test.describe("SePay VietQR InvoicePaymentDialog UX", () => {
  test.beforeEach(async ({ page, baseURL }) => {
    // No real application API or hosted payment request may escape the fixtures.
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL!).origin) return route.abort();
      if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404, json: {} });
      return route.continue();
    });
    await page.route("**/api/payments/sepay/reconcile", route => route.fulfill({ json: { ok: true, data: { requestCount: 0 } } }));
  });

  test("cashier sees reconciliation 503 and cannot submit another QR before recovery", async ({ page }) => {
    await page.clock.install();
    const data = buildCashierFixture("ISSUED", 0);
    let attempts = 0;
    await page.route("**/api/auth/status", route => route.fulfill({ json: { initialized: true, user: data.user } }));
    await page.route("**/api/app**", route => route.fulfill({ json: data }));
    await page.route("**/api/payments/availability", route => route.fulfill({ json: { ok: true, data: { sepay: true } } }));
    await page.route("**/api/payments/sepay/reconcile", route => {
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { error: "Chưa thể đối soát với SePay." } });
      return route.fulfill({ json: { ok: true, data: { requests: [{ id: "restored", order_code: "TEST-RESTORED", status: "PENDING", expected_amount: 80000 }] } } });
    });
    await page.route("**/api/payments/sepay/status**", route => route.fulfill({ status: 503, json: {} }));
    await page.goto("/");
    await page.getByRole("button", { name: "Hóa đơn" }).first().click();
    await page.getByRole("button", { name: "Thanh toán" }).first().click();
    const dialog = page.locator('[data-payment-dialog="true"]');
    await expect(dialog.getByText(/Chưa thể đối soát với SePay/)).toBeVisible();
    await expect(dialog.locator('button[type="submit"]')).toBeDisabled();
    await page.clock.fastForward(15001);
    await expect(dialog.getByText("TEST-RESTORED")).toBeVisible();
    await expect(dialog.getByText("Chờ thanh toán", { exact: true })).toBeVisible();
    await expect(dialog.locator('button[type="submit"]')).toHaveCount(0);
  });

  test("cashier and customer follow one shared fixture without a reload or second checkout", async ({ page, context, baseURL }) => {
    const customer = await context.newPage();
    const invoice = buildCashierFixture("ISSUED", 0).invoices[0];
    const order = { id: "req-fixture", invoice_id: invoice.id, order_code: "TEST-SYNC", expected_amount: invoice.total_amount };
    let paid = false;
    let writes = 0;
    await page.clock.install();
    let lookups = 0;
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL!).origin) return route.abort();
      if (url.pathname === "/api/payments/display" && route.request().headers().authorization === "Bearer sync-test") {
        return route.fulfill({ json: { data: { invoiceCode: invoice.code, paymentAmount: paid ? 0 : order.expected_amount,
          transferReference: order.order_code, paymentStatus: paid ? "PAID" : "PENDING", bank: { name: "Fixture", hasQrImage: false } } } });
      }
      return url.pathname.startsWith("/api/") ? route.abort() : route.continue();
    });
    await page.route("**/api/auth/status", route => route.fulfill({ json: { initialized: true, user: buildCashierFixture("ISSUED", 0).user } }));
    await page.route("**/api/app**", route => route.fulfill({ json: buildCashierFixture(paid ? "PAID" : "ISSUED", paid ? order.expected_amount : 0) }));
    await page.route("**/api/payments/availability", route => route.fulfill({ json: { ok: true, data: { sepay: true } } }));
    await page.route("**/api/payments/sepay/reconcile", route => {
      lookups++;
      expect(route.request().postDataJSON().invoiceId).toBe(invoice.id);
      return route.fulfill({ json: { ok: true, data: { requests: [{ ...order, status: paid ? "PAID" : "PENDING" }] } } });
    });
    await page.route("**/api/payments/sepay/status**", route => {
      expect(new URL(route.request().url()).searchParams.get("orderCode")).toBe(order.order_code);
      return route.fulfill({ json: { ok: true, data: { requests: [{ ...order, status: paid ? "PAID" : "PENDING" }] } } });
    });
    await page.route(/\/api\/(action|payments\/sepay\/checkout)$/, route => { writes++; return route.abort(); });
    await page.goto("/");
    await page.getByRole("button", { name: "Hóa đơn" }).first().click();
    await page.getByRole("button", { name: "Thanh toán" }).first().click();
    const dialog = page.locator('[data-payment-dialog="true"]');
    await expect(dialog.getByText(order.order_code)).toBeVisible();
    await customer.goto("/customer-payment#sync-test");
    await expect(customer.getByText("Hóa đơn " + invoice.code)).toBeVisible();
    await expect(customer.getByText(/TEST-SYNC/)).toBeVisible();
    await expect(dialog.getByText("Chờ thanh toán", { exact: true })).toBeVisible();
    paid = true;
    await expect(dialog.getByText("Đã thanh toán", { exact: true })).toBeVisible();
    await expect(customer.getByText("Đã thanh toán")).toBeVisible();
    await expect(customer.getByText(/TEST-SYNC/)).toHaveCount(0);
    await expect(dialog.locator('button[type="submit"]')).toHaveCount(0);
    expect(writes).toBe(0);
    const afterPaid = lookups;
    await page.clock.fastForward(31000);
    await expect(dialog.getByText("Đã thanh toán", { exact: true })).toBeVisible();
    expect(lookups).toBe(afterPaid);
  });

  test("customer hides transfer instructions during 503 and updates to paid without refreshing", async ({ page }) => {
    let state = "PENDING";
    await page.route("**/api/payments/display", route => {
      if (state === "offline") return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { data: { invoiceCode: "TEST-INV", paymentAmount: state === "PAID" ? 0 : 80000,
        transferReference: "TEST-TRANSFER", paymentStatus: state, bank: { name: "Fixture", hasQrImage: false } } } });
    });
    await page.goto("/customer-payment#fixture-token");
    await expect(page.getByText(/TEST-TRANSFER/)).toBeVisible();
    state = "offline";
    await expect(page.getByText(/Mất kết nối/)).toBeVisible();
    await expect(page.getByText(/TEST-TRANSFER/)).toHaveCount(0);
    state = "PAID";
    await expect(page.getByText("Đã thanh toán")).toBeVisible();
    await expect(page.getByText(/TEST-TRANSFER/)).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe("");
  });

  test("creates SePay VietQR request, recovers from transient status poll error, and auto-updates PENDING -> PAID", async ({ page }) => {
    let paidOnServer = false;
    let statusCalls = 0;

    await page.route("**/api/auth/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ initialized: true, user: buildCashierFixture("ISSUED", 0).user }),
      });
    });

    await page.route("**/api/app**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(buildCashierFixture(paidOnServer ? "PAID" : "ISSUED", paidOnServer ? 80000 : 0)),
      });
    });

    await page.route("**/api/payments/availability", route => route.fulfill({ json: { ok: true, data: { sepay: true } } }));
    await page.route("**/api/payments/sepay/checkout", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            deduplicated: false,
            paymentRequest: {
              id: "payreq_ux_1",
              invoiceId: "inv_ux_sepay_1",
              orderCode: "BF-UX-SEPAY-001",
              expectedAmount: 80000,
              currency: "VND",
              status: "PENDING",
              idempotencyKey: "sepay-ux-1",
              expiresAt: new Date(Date.now() + 900_000).toISOString(),
            },
            checkout: {
              checkoutUrl: "https://pay-sandbox.sepay.vn/v1/checkout/init",
              fields: { merchant: "SP-TEST", order_invoice_number: "BF-UX-SEPAY-001", order_amount: "80000", signature: "sig" },
            },
          },
        }),
      });
    });

    await page.route("**/api/payments/sepay/status**", async (route) => {
      statusCalls += 1;
      if (statusCalls === 1) {
        // Simulate transient network/server drop on first check
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Temporary outage" }) });
        return;
      }
      paidOnServer = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            requests: [
              {
                id: "payreq_ux_1",
                invoice_id: "inv_ux_sepay_1",
                order_code: "BF-UX-SEPAY-001",
                expected_amount: 80000,
                status: "PAID",
              },
            ],
            invoice: { id: "inv_ux_sepay_1", status: "PAID", totalAmount: 80000, paidAmount: 80000, remainingAmount: 0 },
          },
        }),
      });
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Hóa đơn" }).first().click();
    await page.getByRole("button", { name: "Thanh toán" }).first().click();

    const dialog = page.locator('[data-payment-dialog="true"]');
    await expect(dialog).toBeVisible();

    const amount = dialog.locator("#payment-amount");
    await expect(amount).toHaveValue("80");
    await amount.fill("30");
    await expect(dialog.locator("#payment-amount-result")).toHaveText("30.000 đ");
    await amount.fill("81");
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await dialog.getByRole("button", { name: /^50%/ }).click();
    await expect(amount).toHaveValue("40");
    await dialog.getByRole("button", { name: /^Thu đủ/ }).click();
    await expect(amount).toHaveValue("80");

    await dialog.locator("#payment-method").selectOption("SEPAY_VIETQR");
    await expect(dialog.locator('[data-payment-mode="AUTO_VERIFIED"]')).toBeVisible();

    await dialog.getByRole("button", { name: /Tạo yêu cầu SePay VietQR/i }).click();
    await expect(dialog.getByText("BF-UX-SEPAY-001")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Mở cổng thanh toán SePay/i })).toBeVisible();

    // First manual check hits transient 500, second check transitions PENDING -> PAID without opening checkout tab
    const checkBtn = dialog.getByRole("button", { name: /Kiểm tra trạng thái/i });
    await checkBtn.click();
    await expect(dialog.getByText("Chờ thanh toán", { exact: true })).toBeVisible();

    await checkBtn.click();
    await expect(dialog.getByText("Thanh toán SePay đã được xác nhận thành công!")).toBeVisible();
    await expect(dialog.getByText("Đã thanh toán", { exact: true })).toBeVisible();
  });
});
