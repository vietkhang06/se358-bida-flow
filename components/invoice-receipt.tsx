"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */

import * as React from "react";
import { Printer } from "lucide-react";
import { BidaFlowWordmark } from "@/components/brand-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { paymentChannelLabel } from "@/lib/payment-intent";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";

type Row = Record<string, any>;

const money = (amount: unknown) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(Number(amount ?? 0));

const dateTime = (value: unknown) =>
  value ? new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(String(value))) : "-";

const INVOICE_STATUS_LABELS: Record<string, string> = {
  DRAFT: "Nháp",
  ISSUED: "Chờ thanh toán",
  PAID: "Đã thanh toán",
  CANCELLED: "Đã hủy",
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: "Tiền mặt",
  BANK_TRANSFER: "Chuyển khoản",
  CARD: "Thẻ",
  EWALLET: "Ví điện tử",
};

/**
 * Printable single-invoice receipt (BF-REPORT-02).
 *
 * While open, the component marks `document.body` with `receipt-print-mode`
 * so `@media print` rules in `app/globals.css` hide the app shell and print
 * only this receipt — never the invoices table or navigation chrome.
 */
export function InvoiceReceiptDialog({
  invoice,
  items,
  adjustments = [],
  payments,
  open,
  onOpenChange,
}: {
  invoice: Row | null;
  items: Row[];
  adjustments?: Row[];
  payments: Row[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  React.useEffect(() => {
    if (!open || typeof document === "undefined") return;
    document.body.classList.add("receipt-print-mode");
    return () => document.body.classList.remove("receipt-print-mode");
  }, [open]);

  if (!invoice) return null;

  const tableAmount = Number(invoice.table_amount ?? 0);
  const serviceAmount = Number(invoice.service_amount ?? 0);
  const discountAmount = Number(invoice.discount_amount ?? 0);
  const surchargeAmount = Number(invoice.surcharge_amount ?? 0);
  const totalAmount = Number(invoice.total_amount ?? 0);
  const paidAmount = Number(invoice.paid_amount ?? 0);
  const remaining = Math.max(0, totalAmount - paidAmount);
  const statusLabel = INVOICE_STATUS_LABELS[String(invoice.status)] ?? String(invoice.status ?? "-");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="receipt-dialog grid-cols-[minmax(0,1fr)] [overflow-wrap:anywhere] max-h-[88vh] overflow-y-auto rounded-2xl sm:max-w-lg"
        data-receipt-print="true"
      >
        <DialogHeader>
          <DialogTitle>Hóa đơn {invoice.code}</DialogTitle>
          <DialogDescription>Phiếu thanh toán đơn lẻ — in riêng không kèm giao diện ứng dụng.</DialogDescription>
        </DialogHeader>

        <div className="receipt-print-area min-w-0 space-y-4" data-receipt-print-area>
          <div className="flex items-center justify-between border-b pb-3">
            <BidaFlowWordmark variant="print" subtitle="Phiếu thanh toán dịch vụ bida" />
          </div>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs text-muted-foreground">Mã hóa đơn</p>
              <p className="font-mono text-sm font-semibold">{invoice.code}</p>
              <p className="mt-1 text-xs text-muted-foreground">Ngày lập: {dateTime(invoice.created_at)}</p>
              {invoice.issued_at && <p className="text-xs text-muted-foreground">Ngày phát hành: {dateTime(invoice.issued_at)}</p>}
              {invoice.paid_at && <p className="text-xs text-muted-foreground">Thanh toán lúc: {dateTime(invoice.paid_at)}</p>}
            </div>
            <Badge variant="outline" className="font-medium">{statusLabel}</Badge>
          </div>

          <div className="rounded-xl border p-3 text-sm">
            <p><span className="text-muted-foreground">Bàn:</span> {invoice.table_name || "Hóa đơn tách/gộp"}</p>
            {invoice.session_code && <p><span className="text-muted-foreground">Phiên:</span> {invoice.session_code}</p>}
            <p><span className="text-muted-foreground">Khách hàng:</span> {invoice.customer_name || "Khách lẻ"}</p>
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Dịch vụ / sản phẩm</TableHead>
                <TableHead className="text-right">SL</TableHead>
                <TableHead className="text-right">Đơn giá</TableHead>
                <TableHead className="text-right">Thành tiền</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.length ? items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>{item.description}</TableCell>
                  <TableCell className="text-right">{item.quantity}</TableCell>
                  <TableCell className="text-right">{money(item.unit_price)}</TableCell>
                  <TableCell className="text-right font-medium">{money(item.amount)}</TableCell>
                </TableRow>
              )) : (
                <TableRow><TableCell colSpan={4} className="h-14 text-center text-muted-foreground">Không có dòng chi tiết</TableCell></TableRow>
              )}
            </TableBody>
          </Table>

          <div className="space-y-1 border-t pt-3 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Tạm tính (bàn + dịch vụ)</span><span>{money(tableAmount + serviceAmount)}</span></div>
            {adjustments.map((adj) => (
              <div key={adj.id} className="flex justify-between text-xs text-muted-foreground">
                <span>{adj.description}</span>
                <span className={adj.type === "SURCHARGE" ? "text-emerald-700" : "text-rose-600"}>
                  {adj.type === "SURCHARGE" ? `+${money(adj.amount)}` : `-${money(adj.amount)}`}
                </span>
              </div>
            ))}
            <div className="flex justify-between"><span className="text-muted-foreground">Giảm giá / ưu đãi</span><span className="text-rose-600">-{money(discountAmount)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Phụ thu</span><span className="text-emerald-700">+{money(surchargeAmount)}</span></div>
            <div className="flex justify-between border-t pt-2 text-base font-semibold"><span>Tổng cộng</span><span>{money(totalAmount)}</span></div>
          </div>

          <div className="space-y-1.5 border-t pt-3 text-sm">
            <p className="font-medium">Thanh toán &amp; đối soát</p>
            {payments.length ? payments.map((payment) => (
              <div key={payment.id} className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">
                    {PAYMENT_METHOD_LABELS[String(payment.method)] ?? payment.method}
                    <span className="ml-1.5 font-normal text-muted-foreground">· {paymentChannelLabel(String(payment.method), payment.idempotency_key, payment.settlement_source)}</span>
                  </p>
                  <p>
                    {payment.paid_at ? dateTime(payment.paid_at) : "-"}
                    {payment.reference ? ` · Mã tham chiếu: ${payment.reference}` : ""}
                    {payment.received_by_name ? ` · Thu ngân: ${payment.received_by_name}` : ""}
                  </p>
                </div>
                <span className="shrink-0 font-medium">{money(payment.amount)}</span>
              </div>
            )) : (
              <p className="text-muted-foreground">Chưa có giao dịch thanh toán</p>
            )}
            <div className="flex justify-between border-t pt-2"><span className="text-muted-foreground">Đã thanh toán</span><span className="font-medium">{money(paidAmount)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Còn lại</span><span className={remaining > 0 ? "font-semibold text-rose-600" : "font-semibold text-emerald-700"}>{money(remaining)}</span></div>
          </div>

          {invoice.cancel_reason && (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              Lý do hủy: {invoice.cancel_reason}
            </p>
          )}
        </div>

        <DialogFooter className="no-print gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Đóng</Button>
          <Button onClick={() => window.print()}><Printer className="size-4" />In hóa đơn</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}