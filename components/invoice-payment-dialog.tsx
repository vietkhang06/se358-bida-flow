"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */

import * as React from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { ActionName, ActionWirePayload } from "@/lib/action-contract";
import { ApiRequestError } from "@/lib/live-sync";
import {
  createInitialPaymentAttempt,
  isExternalManualMethod,
  isUncertainPaymentError,
  markPaymentOutcomeUncertain,
  preparePaymentSubmission,
  type PaymentAttemptState,
  type PaymentMethod,
} from "@/lib/payment-intent";

type Row = Record<string, any>;
type RunAction = <A extends ActionName>(action: A, payload: ActionWirePayload<A>, refresh?: boolean) => Promise<any>;

const money = (amount: unknown) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(Number(amount ?? 0));

const REFERENCE_HINTS: Record<PaymentMethod, { label: string; placeholder: string; hint: string }> = {
  CASH: {
    label: "Ghi chú phiếu thu (tùy chọn)",
    placeholder: "VD: PT-01 hoặc thu tiền mặt tại quầy",
    hint: "Tiền mặt sẽ cộng trực tiếp vào sổ ca đang mở của thu ngân.",
  },
  BANK_TRANSFER: {
    label: "Mã tham chiếu giao dịch *",
    placeholder: "VD: FT263420001 / mã sao kê NAPAS",
    hint: "Nhập mã giao dịch ngân hàng (3–80 ký tự) sau khi thấy tiền về tài khoản.",
  },
  CARD: {
    label: "Mã tham chiếu giao dịch *",
    placeholder: "VD: POS-APP-88421 / số batch máy quẹt thẻ",
    hint: "Nhập mã chuẩn chi / số biên lai máy POS (3–80 ký tự).",
  },
  EWALLET: {
    label: "Mã tham chiếu giao dịch *",
    placeholder: "VD: MOMO-TRX-99182 / mã giao dịch ZaloPay/VNPay",
    hint: "Nhập mã giao dịch ví điện tử (3–80 ký tự) sau khi đối chiếu thành công.",
  },
};

export function InvoicePaymentDialog({
  invoice,
  payments,
  openShift,
  open,
  onOpenChange,
  run,
  reload,
}: {
  invoice: Row | null;
  payments: Row[];
  openShift: Row | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  run: RunAction;
  reload: () => Promise<void>;
}) {
  const lockedOpenRef = React.useRef(false);
  return (
    <Dialog
      open={open && Boolean(invoice)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && lockedOpenRef.current) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-xl" data-payment-dialog="true">
        {open && invoice && (
          <InvoicePaymentDialogBody
            key={`${String(invoice.id)}-${open ? "open" : "closed"}`}
            invoice={invoice}
            payments={payments}
            openShift={openShift}
            onClose={() => onOpenChange(false)}
            setLockedOpen={(locked) => { lockedOpenRef.current = locked; }}
            run={run}
            reload={reload}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function InvoicePaymentDialogBody({
  invoice,
  payments,
  openShift,
  onClose,
  setLockedOpen,
  run,
  reload,
}: {
  invoice: Row;
  payments: Row[];
  openShift: Row | null;
  onClose: () => void;
  setLockedOpen: (locked: boolean) => void;
  run: RunAction;
  reload: () => Promise<void>;
}) {
  const invoiceId = String(invoice.id);
  const totalAmount = Number(invoice.total_amount ?? 0);
  const paidAmount = Number(invoice.paid_amount ?? 0);
  const remaining = Math.max(0, totalAmount - paidAmount);

  const [method, setMethod] = React.useState<PaymentMethod>(() => (openShift ? "CASH" : "BANK_TRANSFER"));
  const [amountInput, setAmountInput] = React.useState<string>(() => String(remaining));
  const [reference, setReference] = React.useState<string>("");
  const [externalConfirmed, setExternalConfirmed] = React.useState<boolean>(false);
  const [busy, setBusy] = React.useState<boolean>(false);
  const [syncing, setSyncing] = React.useState<boolean>(false);
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const [resyncNotice, setResyncNotice] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState<PaymentAttemptState>(() => createInitialPaymentAttempt(invoiceId));

  const inFlightRef = React.useRef(false);

  const matchedAttemptPayment = payments.find((p) => p.idempotency_key && p.idempotency_key === attempt.key) ?? null;
  const isZeroInvoice = remaining === 0;
  const invoiceSettledUnmatched = attempt.uncertain && !matchedAttemptPayment && String(invoice.status) === "PAID";
  const isExternal = !isZeroInvoice && isExternalManualMethod(method);
  const refMeta = REFERENCE_HINTS[method];
  const fieldsLocked = busy || attempt.uncertain || Boolean(matchedAttemptPayment);

  const displayedAmountInput = React.useMemo(() => {
    if (isZeroInvoice) return "0";
    const parsed = Number(amountInput);
    if (amountInput !== "" && Number.isFinite(parsed) && parsed > remaining) {
      return String(remaining);
    }
    return amountInput;
  }, [amountInput, isZeroInvoice, remaining]);

  const handleResync = async () => {
    setSyncing(true);
    setErrorText(null);
    setResyncNotice(null);
    try {
      await reload();
      setResyncNotice(
        "Đã đồng bộ dữ liệu từ máy chủ. Nếu chưa thấy giao dịch khớp khóa chống trùng, hệ thống vẫn giữ nguyên khóa để bạn thử lại an toàn.",
      );
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : "Không thể đồng bộ lại số dư hóa đơn.");
    } finally {
      setSyncing(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (inFlightRef.current || busy) return;
    setErrorText(null);
    setResyncNotice(null);

    if (matchedAttemptPayment) {
      onClose();
      return;
    }
    if (invoiceSettledUnmatched) {
      setErrorText("Hóa đơn đã chuyển sang trạng thái Đã thanh toán trên máy chủ. Vui lòng kiểm tra sổ đối soát trước khi đóng.");
      return;
    }

    const numericAmount = isZeroInvoice ? 0 : Number(displayedAmountInput);
    if (!isZeroInvoice && (!Number.isInteger(numericAmount) || numericAmount <= 0 || numericAmount > remaining)) {
      setErrorText(`Số tiền thanh toán phải là số nguyên từ 1 đến ${money(remaining)}.`);
      return;
    }

    const trimmedRef = reference.trim();
    if (isExternal) {
      if (trimmedRef.length < 3 || trimmedRef.length > 80) {
        setErrorText("Giao dịch bên ngoài bắt buộc có mã tham chiếu đối soát (3–80 ký tự).");
        return;
      }
      if (!externalConfirmed) {
        setErrorText("Vui lòng xác nhận đã đối chiếu giao dịch thực nhận bên ngoài trước khi ghi nhận.");
        return;
      }
    } else if (method === "CASH" && !isZeroInvoice && !openShift) {
      setErrorText("Bạn cần mở ca trước khi nhận thanh toán tiền mặt.");
      return;
    }

    const nextAttempt = preparePaymentSubmission(attempt, {
      invoiceId,
      method,
      amount: numericAmount,
      reference: trimmedRef || null,
    });
    setAttempt(nextAttempt);

    inFlightRef.current = true;
    setLockedOpen(true);
    setBusy(true);
    try {
      await run("invoice.pay", {
        invoiceId,
        method,
        amount: numericAmount,
        reference: trimmedRef || null,
        idempotencyKey: nextAttempt.key,
        recordingMode: isZeroInvoice ? undefined : (isExternal ? "MANUAL_EXTERNAL" : "COUNTER_CASH"),
        externalConfirmed: isExternal ? externalConfirmed : undefined,
      });
      setAttempt((prev) => markPaymentOutcomeUncertain(prev, false));
      setLockedOpen(false);
      onClose();
    } catch (error) {
      if (isUncertainPaymentError(error)) {
        setAttempt(markPaymentOutcomeUncertain(nextAttempt, true));
        setErrorText(
          "Kết nối bị gián đoạn khi gửi thanh toán. Hệ thống giữ nguyên khóa chống trùng để thử lại an toàn và đang đồng bộ lại số dư.",
        );
        await reload().catch(() => undefined);
      } else {
        setErrorText(error instanceof Error ? error.message : "Không thể ghi nhận thanh toán.");
        if (error instanceof ApiRequestError && error.status === 409) {
          await reload().catch(() => undefined);
        }
      }
    } finally {
      inFlightRef.current = false;
      setLockedOpen(false);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Thanh toán {invoice.code}</DialogTitle>
        <DialogDescription>
          Tổng hóa đơn {money(totalAmount)} · Đã thu {money(paidAmount)} · Còn lại{" "}
          <strong className="text-foreground">{money(remaining)}</strong>
        </DialogDescription>
      </DialogHeader>

      {matchedAttemptPayment && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-700" />
            <div className="space-y-1">
              <p className="font-medium">Giao dịch trước đó đã được ghi nhận thành công trên máy chủ.</p>
              <p>
                Số tiền {money(matchedAttemptPayment.amount)} ({matchedAttemptPayment.method}) đã khớp khóa chống trùng{" "}
                <code className="font-mono">{attempt.key.slice(-12)}</code>. Bạn có thể đóng hộp thoại an toàn.
              </p>
            </div>
          </div>
        </div>
      )}

      {attempt.uncertain && !matchedAttemptPayment && (
        <div role="alert" data-payment-uncertain="true" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700" />
              <div className="space-y-1">
                <p className="font-medium">Trạng thái gửi trước chưa rõ — đang giữ khóa chống trùng</p>
                <p>
                  {invoiceSettledUnmatched ? (
                    <>
                      Hóa đơn đã ở trạng thái <strong>Đã thanh toán</strong> nhưng chưa tìm thấy giao dịch khớp khóa{" "}
                      <code className="font-mono">{attempt.key.slice(-12)}</code>. Hệ thống khóa tạo giao dịch mới để tránh thu trùng; hãy kiểm tra sổ đối soát.
                    </>
                  ) : (
                    <>
                      Bấm <strong>Thử lại thanh toán</strong> để gửi lại cùng khóa{" "}
                      <code className="font-mono">{attempt.key.slice(-12)}</code>, hoặc bấm <strong>Đồng bộ</strong> để kiểm tra xem máy chủ đã ghi nhận chưa.
                    </>
                  )}
                </p>
                {resyncNotice && !invoiceSettledUnmatched && (
                  <p className="font-medium text-amber-900">{resyncNotice}</p>
                )}
              </div>
            </div>
            <Button type="button" size="sm" variant="outline" className="shrink-0 bg-white" disabled={syncing || busy} onClick={handleResync}>
              <RefreshCw className={syncing ? "size-3.5 animate-spin" : "size-3.5"} />
              Đồng bộ
            </Button>
          </div>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <Label htmlFor="payment-method">Phương thức thanh toán</Label>
          <NativeSelect
            id="payment-method"
            value={method}
            disabled={fieldsLocked}
            onChange={(event) => {
              const nextMethod = event.target.value as PaymentMethod;
              setMethod(nextMethod);
              setExternalConfirmed(false);
              setErrorText(null);
            }}
            wrapperClassName="w-full min-w-0 max-w-full"
            className="w-full"
          >
            <NativeSelectOption value="CASH">Tiền mặt (thu tại quầy)</NativeSelectOption>
            <NativeSelectOption value="BANK_TRANSFER">Chuyển khoản (xác nhận thủ công)</NativeSelectOption>
            <NativeSelectOption value="CARD">Thẻ / POS (xác nhận thủ công)</NativeSelectOption>
            <NativeSelectOption value="EWALLET">Ví điện tử / QR (xác nhận thủ công)</NativeSelectOption>
          </NativeSelect>
        </div>

        <div className="min-w-0 space-y-2">
          <Label htmlFor="payment-amount">Số tiền thu (VND)</Label>
          <Input
            id="payment-amount"
            type="number"
            min={isZeroInvoice ? 0 : 1}
            max={isZeroInvoice ? 0 : remaining}
            step={1}
            required
            disabled={fieldsLocked || isZeroInvoice}
            value={displayedAmountInput}
            onChange={(event) => setAmountInput(event.target.value)}
          />
          {!isZeroInvoice && (
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={fieldsLocked}
                onClick={() => setAmountInput(String(remaining))}
              >
                Thu đủ ({money(remaining)})
              </Button>
              {remaining > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={fieldsLocked}
                  onClick={() => setAmountInput(String(Math.max(1, Math.floor(remaining / 2))))}
                >
                  50% ({money(Math.max(1, Math.floor(remaining / 2)))})
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {method === "CASH" && !isZeroInvoice && (
        <div
          data-payment-mode="COUNTER_CASH"
          className={
            openShift
              ? "rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-900"
              : "rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
          }
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">Thu tiền mặt tại quầy</span>
            <Badge variant="outline" className="bg-white">
              {openShift ? `Ca đang mở: ${openShift.code}` : "Chưa mở ca"}
            </Badge>
          </div>
          <p className="mt-1">
            {openShift
              ? "Giao dịch này sẽ ghi vào sổ tiền mặt của ca hiện tại."
              : "Thu ngân phải mở ca ở mục Ca làm việc trước khi nhận thanh toán tiền mặt."}
          </p>
        </div>
      )}

      {isExternal && (
        <div data-payment-mode="MANUAL_EXTERNAL" className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/70 p-3.5 text-xs text-sky-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="size-4 text-sky-700" />
              <span>Ghi nhận thủ công giao dịch bên ngoài</span>
            </div>
            <Badge variant="outline" className="border-sky-300 bg-white text-sky-900">
              Chưa kết nối cổng tự động
            </Badge>
          </div>
          <p>
            Thu ngân xác nhận đã nhận tiền bên ngoài (app ngân hàng, máy POS hoặc ví QR) đúng hóa đơn{" "}
            <strong className="font-mono">{invoice.code}</strong> số tiền <strong>{money(Number(displayedAmountInput || 0))}</strong>.
            Khoản thu này không cộng vào két tiền mặt trong ca.
          </p>
          <div className="flex items-start gap-2.5 pt-1">
            <Checkbox
              id="payment-external-confirmed"
              checked={externalConfirmed}
              disabled={fieldsLocked}
              onCheckedChange={(checked) => setExternalConfirmed(checked === true)}
            />
            <label htmlFor="payment-external-confirmed" className="cursor-pointer leading-snug font-medium">
              Tôi xác nhận đã đối chiếu giao dịch thực nhận bên ngoài khớp số tiền và mã hóa đơn {invoice.code}.
            </label>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="payment-reference">{refMeta.label}</Label>
        <Input
          id="payment-reference"
          required={isExternal}
          maxLength={80}
          disabled={fieldsLocked}
          value={reference}
          onChange={(event) => setReference(event.target.value)}
          placeholder={refMeta.placeholder}
        />
        <p className="text-xs text-muted-foreground">{refMeta.hint}</p>
      </div>

      <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-muted-foreground">
        <span>Khóa chống thu trùng (Idempotency)</span>
        <code className="font-mono text-slate-700">{attempt.key}</code>
      </div>

      {errorText && !matchedAttemptPayment && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {errorText}
        </div>
      )}

      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Đóng
        </Button>
        {!matchedAttemptPayment && !invoiceSettledUnmatched && (
          <Button type="submit" disabled={busy || syncing}>
            {busy && <RefreshCw className="size-4 animate-spin" />}
            {busy
              ? "Đang ghi nhận..."
              : attempt.uncertain
                ? "Thử lại thanh toán"
                : isZeroInvoice
                  ? "Tất toán hóa đơn 0 ₫"
                  : isExternal
                    ? "Xác nhận đã nhận bên ngoài"
                    : "Ghi nhận thanh toán"}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}
