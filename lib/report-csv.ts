/**
 * Pure CSV serialization helpers for printable/exportable reports (BF-REPORT-02).
 *
 * This module must stay dependency-free (no server, no `cloudflare:workers`,
 * no React) so it can be imported from client components and unit-tested
 * directly with Node's test runner.
 */

/** UTF-8 byte-order mark so Excel opens Vietnamese text correctly. */
export const CSV_UTF8_BOM = "\uFEFF";

/** RFC 4180 field escaping: wrap in quotes when the value contains quotes, commas, or newlines. */
export function escapeCsvField(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /["\,\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Serialize one CSV row from raw cell values. */
export function toCsvRow(cells: readonly unknown[]): string {
  return cells.map(escapeCsvField).join(",");
}

/** Prepend the UTF-8 BOM so the downloaded file is detected as UTF-8 by Excel. */
export function withUtf8Bom(csv: string): string {
  return `${CSV_UTF8_BOM}${csv}`;
}

export type ReportCsvRow = Record<string, unknown>;

export type ReportCsvSnapshot = {
  revenue: readonly ReportCsvRow[];
  tables: readonly ReportCsvRow[];
  products: readonly ReportCsvRow[];
  inventory: readonly ReportCsvRow[];
};

export type ReportCsvMeta = {
  from: string;
  to: string;
  timezone: string;
};

function section(title: string, header: readonly string[], rows: readonly ReportCsvRow[], fields: readonly string[]): string {
  const lines = [toCsvRow([title]), toCsvRow(header)];
  for (const row of rows) lines.push(toCsvRow(fields.map((field) => row[field])));
  return lines.join("\n");
}

/**
 * Build the full report CSV text (without BOM) from the exact snapshot data
 * rendered by the reports view: daily revenue, table performance, top products
 * and inventory movements. Numbers stay raw so Excel can aggregate them.
 */
export function buildReportCsv(snapshot: ReportCsvSnapshot, meta: ReportCsvMeta): string {
  const revenue = snapshot.revenue ?? [];
  const tables = snapshot.tables ?? [];
  const products = snapshot.products ?? [];
  const inventory = snapshot.inventory ?? [];

  const sections = [
    section(
      `DOANH THU THEO NGÀY (${meta.from} → ${meta.to}, ${meta.timezone})`,
      ["Ngày", "Số hóa đơn", "Doanh thu", "Doanh thu bàn", "Doanh thu dịch vụ", "Giảm giá", "Phụ thu"],
      revenue,
      ["day", "invoice_count", "revenue", "table_revenue", "service_revenue", "discount_amount", "surcharge_amount"],
    ),
    section(
      "HIỆU SUẤT BÀN",
      ["Bàn", "Số phiên", "Thời gian tính phí (phút)", "Doanh thu"],
      tables,
      ["name", "session_count", "minutes", "revenue"],
    ),
    section(
      "SẢN PHẨM / DỊCH VỤ BÁN CHẠY",
      ["Sản phẩm", "Số lượng", "Doanh thu"],
      products,
      ["name", "quantity", "revenue"],
    ),
    section(
      "NHẬP - XUẤT - TỒN TRONG KỲ",
      ["Hàng hóa", "Nhập", "Xuất", "Điều chỉnh", "Tồn hiện tại"],
      inventory,
      ["name", "imported", "exported", "adjusted", "stock_quantity"],
    ),
  ];

  return sections.join("\n\n");
}

/** Trigger a browser (or Workers-compatible) CSV download from a Blob URL. */
export function downloadCsvFile(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}