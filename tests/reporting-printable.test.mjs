import test, { describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnvironment, createJsonRequest } from "./helpers/test-fixture.mjs";
import {
  CSV_UTF8_BOM,
  buildReportCsv,
  escapeCsvField,
  toCsvRow,
  withUtf8Bom,
} from "../lib/report-csv.ts";

let fixture;

beforeEach(async () => {
  fixture = await setupTestEnvironment();
});

describe("BF-REPORT-02: Export Printable Reports and Invoices", () => {
  test("Report snapshot contains complete metrics for printable export", async () => {
    const { appRoute, managerCookie, server } = fixture;
    const db = server.getRawDb();

    // Seed test data for report
    await db.prepare("INSERT INTO areas (id, code, name) VALUES ('a_rep', 'KV_REP', 'Khu Báo Cáo')").run();
    await db.prepare("INSERT INTO table_types (id, code, name, base_hourly_rate) VALUES ('tt_rep', 'REP_TYPE', 'Bàn Tiêu Chuẩn', 60000)").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('tbl_rep', 'REP1', 'Bàn R1', 'a_rep', 'tt_rep', 'AVAILABLE')").run();

    const now = new Date().toISOString();
    await db.prepare("INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_rep', 'PS-REP', 'tbl_rep', 'usr_manager', 'CLOSED', ?, ?, 120000)").bind(now, now).run();

    await db.prepare("INSERT INTO invoices (id, code, session_id, status, table_amount, service_amount, total_amount, paid_at, created_by) VALUES ('inv_rep', 'HD-REP', 'ses_rep', 'PAID', 120000, 30000, 150000, ?, 'usr_manager')").bind(now).run();
    await db.prepare("INSERT INTO invoice_items (id, invoice_id, source_type, description, quantity, unit_price, amount) VALUES ('ii_table', 'inv_rep', 'TABLE', 'Tiền bàn', 1, 120000, 120000)").run();
    await db.prepare("INSERT INTO invoice_items (id, invoice_id, source_type, description, quantity, unit_price, amount) VALUES ('ii_drink', 'inv_rep', 'PRODUCT', 'Nước suối Aquafina', 3, 10000, 30000)").run();
    await db.prepare("INSERT INTO payments (id, invoice_id, method, amount, reference, received_by) VALUES ('pay_rep', 'inv_rep', 'CASH', 150000, 'TIEN_MAT_HD_REP', 'usr_manager')").run();

    const res = await appRoute.GET(createJsonRequest("http://localhost:3000/api/app", "GET", null, managerCookie));
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.ok(body.report, "Manager must receive report data");
    assert.ok(Array.isArray(body.report.revenue), "Revenue report must be an array");
    assert.ok(Array.isArray(body.report.tables), "Tables report must be an array");
    assert.ok(Array.isArray(body.report.products), "Products report must be an array");
    assert.ok(Array.isArray(body.report.inventory), "Inventory report must be an array");

    // Verify revenue figures
    const todayRevenue = body.report.revenue.find((r) => r.revenue >= 150000);
    assert.ok(todayRevenue, "Should reflect today's paid invoice revenue");
    assert.equal(todayRevenue.table_revenue, 120000);
    assert.equal(todayRevenue.service_revenue, 30000);

    // Verify invoice items for printable invoice
    const inv = body.invoices.find((i) => i.id === "inv_rep");
    assert.ok(inv);
    assert.equal(inv.code, "HD-REP");
    assert.equal(inv.total_amount, 150000);
    assert.equal(inv.paid_amount, 150000);
    assert.equal(inv.status, "PAID");

    const items = body.invoiceItems.filter((item) => item.invoice_id === "inv_rep");
    assert.equal(items.length, 2);
  });

  test("Print stylesheet defines @media print with margins, page break rules, and element suppression", () => {
    const cssPath = path.resolve(process.cwd(), "app/globals.css");
    const cssContent = fs.readFileSync(cssPath, "utf8");

    assert.match(cssContent, /@media\s+print\s*\{/, "Must contain @media print block");
    assert.match(cssContent, /@page\s*\{[^}]*margin:\s*12mm;/, "Must define @page margin");
    assert.match(cssContent, /display:\s*none\s*!important/, "Must hide interactive non-print elements");
    assert.match(cssContent, /break-inside:\s*avoid/, "Must enforce break-inside: avoid for cards and table rows");
    assert.match(cssContent, /table\s*\{[^}]*width:\s*100%\s*!important/, "Tables must span full print width");
  });

  test("Reports view exposes the print button and CSV export trigger", () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), "components/reports-view.tsx"), "utf8");
    assert.match(source, /In báo cáo/, "Reports view must keep the 'In báo cáo' print button");
    assert.match(source, /window\.print\(\)/, "Print button must call window.print()");
    assert.match(source, /Xuất CSV/, "Reports view must expose the CSV export trigger");
    assert.match(source, /buildReportCsv/, "CSV export must use the shared report CSV builder");
    assert.match(source, /withUtf8Bom/, "CSV export must prepend the UTF-8 BOM for Excel");
    assert.match(source, /downloadCsvFile/, "CSV export must trigger a client-side Blob download");
    assert.match(source, /no-print/, "Interactive filter controls must be excluded from print output");
  });

  test("CSV serializer emits BOM, RFC 4180 escaping, headers, and rows", () => {
    assert.equal(CSV_UTF8_BOM, "\uFEFF");
    assert.equal(withUtf8Bom("a,b"), "\uFEFFa,b");

    // RFC 4180: quotes, commas, and newlines force quoting; inner quotes double up.
    assert.equal(escapeCsvField("Nước suối"), "Nước suối");
    assert.equal(escapeCsvField('Bàn "VIP"'), '"Bàn ""VIP"""');
    assert.equal(escapeCsvField("A,B"), '"A,B"');
    assert.equal(escapeCsvField("line1\nline2"), '"line1\nline2"');
    assert.equal(escapeCsvField(null), "");
    assert.equal(escapeCsvField(undefined), "");
    assert.equal(toCsvRow([1, "Hai", null]), "1,Hai,");

    const snapshot = {
      revenue: [{ day: "2026-12-01", invoice_count: 2, revenue: 150000, table_revenue: 120000, service_revenue: 30000, discount_amount: 0, surcharge_amount: 0 }],
      tables: [{ name: 'Bàn "R1"', session_count: 1, minutes: 90, revenue: 120000 }],
      products: [{ name: "Nước suối, Aquafina", quantity: 3, revenue: 30000 }],
      inventory: [{ name: "Red Bull", imported: 24, exported: 20, adjusted: 0, stock_quantity: 4 }],
    };
    const csv = buildReportCsv(snapshot, { from: "2026-12-01", to: "2026-12-01", timezone: "Asia/Ho_Chi_Minh" });

    assert.match(csv, /DOANH THU THEO NGÀY \(2026-12-01 → 2026-12-01, Asia\/Ho_Chi_Minh\)/);
    assert.match(csv, /Ngày,Số hóa đơn,Doanh thu,Doanh thu bàn,Doanh thu dịch vụ,Giảm giá,Phụ thu/);
    assert.match(csv, /2026-12-01,2,150000,120000,30000,0,0/);
    assert.match(csv, /"Bàn ""R1""",1,90,120000/);
    assert.match(csv, /"Nước suối, Aquafina",3,30000/);
    assert.match(csv, /Red Bull,24,20,0,4/);
    assert.match(csv, /HIỆU SUẤT BÀN/);
    assert.match(csv, /SẢN PHẨM \/ DỊCH VỤ BÁN CHẠY/);
    assert.match(csv, /NHẬP - XUẤT - TỒN TRONG KỲ/);
    assert.doesNotMatch(csv, /^\uFEFF/, "buildReportCsv itself must not include the BOM; withUtf8Bom adds it");
    assert.equal(withUtf8Bom(csv).startsWith(CSV_UTF8_BOM), true);
  });

  test("CSV export totals match the billing snapshot served by the API", async () => {
    const { appRoute, managerCookie, server } = fixture;
    const db = server.getRawDb();
    const now = new Date().toISOString();

    await db.prepare("INSERT INTO areas (id, code, name) VALUES ('a_csv', 'KV_CSV', 'Khu CSV')").run();
    await db.prepare("INSERT INTO table_types (id, code, name, base_hourly_rate) VALUES ('tt_csv', 'CSV_TYPE', 'Bàn CSV', 60000)").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('tbl_csv', 'CSV1', 'Bàn C1', 'a_csv', 'tt_csv', 'AVAILABLE')").run();
    await db.prepare("INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_csv', 'PS-CSV', 'tbl_csv', 'usr_manager', 'CLOSED', ?, ?, 120000)").bind(now, now).run();
    await db.prepare("INSERT INTO invoices (id, code, session_id, status, table_amount, service_amount, total_amount, paid_at, created_by) VALUES ('inv_csv', 'HD-CSV', 'ses_csv', 'PAID', 120000, 30000, 150000, ?, 'usr_manager')").bind(now).run();
    await db.prepare("INSERT INTO invoice_items (id, invoice_id, source_type, description, quantity, unit_price, amount) VALUES ('ii_csv_t', 'inv_csv', 'TABLE', 'Tiền bàn', 1, 120000, 120000)").run();
    await db.prepare("INSERT INTO invoice_items (id, invoice_id, source_type, description, quantity, unit_price, amount) VALUES ('ii_csv_p', 'inv_csv', 'PRODUCT', 'Nước suối Aquafina', 3, 10000, 30000)").run();
    await db.prepare("INSERT INTO payments (id, invoice_id, method, amount, reference, received_by) VALUES ('pay_csv', 'inv_csv', 'CASH', 150000, 'TIEN_MAT_HD_CSV', 'usr_manager')").run();

    const res = await appRoute.GET(createJsonRequest("http://localhost:3000/api/app", "GET", null, managerCookie));
    assert.equal(res.status, 200);
    const body = await res.json();

    const csv = buildReportCsv(body.report, { from: "2026-01-01", to: "2026-12-31", timezone: "Asia/Ho_Chi_Minh" });
    const revenueRows = body.report.revenue;
    const expectedTotal = revenueRows.reduce((sum, row) => sum + Number(row.revenue), 0);
    assert.ok(expectedTotal >= 150000, "Snapshot must include the seeded paid invoice revenue");

    // Every revenue day row must appear verbatim in the CSV with raw totals.
    for (const row of revenueRows) {
      assert.ok(
        csv.includes(`${row.day},${row.invoice_count},${row.revenue},${row.table_revenue},${row.service_revenue},${row.discount_amount},${row.surcharge_amount}`),
        `Revenue row for ${row.day} must be exported with exact figures`,
      );
    }
    // The seeded invoice's product line must be exported with its exact quantity/revenue.
    assert.match(csv, /Nước suối Aquafina,3,30000/);
  });

  test("Single-invoice receipt renders itemized lines and payments with print isolation", () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), "components/invoice-receipt.tsx"), "utf8");
    assert.match(source, /InvoiceReceiptDialog/, "Dedicated receipt component must exist");
    assert.match(source, /invoice\.code/, "Receipt must show the invoice code");
    assert.match(source, /created_at|paid_at/, "Receipt must show timestamps");
    assert.match(source, /table_name|session_code/, "Receipt must show table/session info");
    assert.match(source, /items\.map/, "Receipt must render itemized invoice items");
    assert.match(source, /payments\.map/, "Receipt must render the payment breakdown (method + amount)");
    assert.match(source, /total_amount/, "Receipt must show the total");
    assert.match(source, /discount_amount/, "Receipt must show the discount");
    assert.match(source, /paid_amount/, "Receipt must show amounts paid");
    assert.match(source, /remaining/, "Receipt must show the remaining balance");
    assert.match(source, /receipt-print-mode/, "Receipt must toggle the print isolation class on body");
    assert.match(source, /receipt-print-area/, "Receipt content must be wrapped in the printable area");
    assert.match(source, /window\.print\(\)/, "Receipt dialog must offer a print action");

    const css = fs.readFileSync(path.resolve(process.cwd(), "app/globals.css"), "utf8");
    assert.match(css, /body\.receipt-print-mode > \*:not\(\[data-slot="dialog-portal"\]\)/, "Print mode must hide everything except the receipt portal");
    assert.match(css, /body\.receipt-print-mode \[data-slot="dialog-overlay"\]/, "Print mode must hide the dialog overlay");
    assert.match(css, /body\.receipt-print-mode \[data-slot="dialog-content"\]/, "Print mode must flatten the dialog content for clean receipt printing");

    const appSource = fs.readFileSync(path.resolve(process.cwd(), "components/bidaflow-app.tsx"), "utf8");
    assert.match(appSource, /InvoiceReceiptDialog/, "Invoices view must wire the receipt dialog");
    assert.match(appSource, /setReceiptInvoiceId/, "Each invoice row must trigger the receipt for its own invoice");
  });
});
