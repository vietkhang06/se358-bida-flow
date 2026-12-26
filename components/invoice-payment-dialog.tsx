"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */

import { MoneyInput } from "@/components/money-input";
import { toThousands, toVnd } from "@/lib/money-input";
import * as React from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, QrCode, RefreshCw, ShieldAlert } from "lucide-react";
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

type PaymentChannelChoice = PaymentMethod | "SEPAY_VIETQR";

type SePayRequestView = {
  id: string;
  invoiceId?: string;
  invoice_id?: string;
  orderCode?: string;
  order_code?: string;
  expectedAmount?: number;
  expected_amount?: number;
  status: string;
  mismatchReason?: string | null;
  mismatch_reason?: string | null;
  expiresAt?: string;
  expires_at?: string;
};

type SePayCheckoutData = {
  paymentRequest: SePayRequestView;
  checkout: {
    checkoutUrl: string;
    fields: Record<string, string>;
  };
};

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
  requireManualShift = false,
  canConfigureBankQr = false,
  open,
  onOpenChange,
  run,
  reload,
}: {
  invoice: Row | null;
  payments: Row[];
  openShift: Row | null;
  requireManualShift?: boolean;
  canConfigureBankQr?: boolean;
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
            openShift={openShift} requireManualShift={requireManualShift} canConfigureBankQr={canConfigureBankQr}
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
  requireManualShift = false,
  canConfigureBankQr = false,
  onClose,
  setLockedOpen,
  run,
  reload,
}: {
  invoice: Row;
  payments: Row[];
  openShift: Row | null;
  requireManualShift?: boolean;
  canConfigureBankQr?: boolean;
  onClose: () => void;
  setLockedOpen: (locked: boolean) => void;
  run: RunAction;
  reload: () => Promise<void>;
}) {
  const invoiceId = String(invoice.id);
  const totalAmount = Number(invoice.total_amount ?? 0);
  const paidAmount = Number(invoice.paid_amount ?? 0);
  const remaining = Math.max(0, totalAmount - paidAmount);

  const [method, setMethod] = React.useState<PaymentChannelChoice>(() => (openShift ? "CASH" : "BANK_TRANSFER"));
  const [amountInput, setAmountInput] = React.useState<string>(() => toThousands(remaining));
  const [cashReceivedInput, setCashReceivedInput] = React.useState<string>(() => toThousands(Math.ceil(remaining / 1000) * 1000));
  const [reference, setReference] = React.useState<string>("");
  const [externalConfirmed, setExternalConfirmed] = React.useState<boolean>(false);
  const [busy, setBusy] = React.useState<boolean>(false);
  const [syncing, setSyncing] = React.useState<boolean>(false);
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const [resyncNotice, setResyncNotice] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState<PaymentAttemptState>(() => createInitialPaymentAttempt(invoiceId));
  const [sepaySession, setSepaySession] = React.useState<SePayCheckoutData | null>(null);
  const [sepayStatusNotice, setSepayStatusNotice] = React.useState<string | null>(null);
  const [qrUploading, setQrUploading] = React.useState(false);
  const [qrUploadNotice, setQrUploadNotice] = React.useState<string | null>(null);
  const [reconcileState, setReconcileState] = React.useState<"checking" | "ready" | "error">("checking");
  const reconcileBlocked = reconcileState !== "ready";
  // Parent refreshes replace reload. Keep the polling lifecycle tied to the invoice.
  const reloadRef = React.useRef(reload);
  React.useEffect(() => { reloadRef.current = reload; }, [reload]);
  const refreshInvoice = React.useCallback(() => reloadRef.current(), []);

  const inFlightRef = React.useRef(false);
  const sepayFormRef = React.useRef<HTMLFormElement | null>(null);

  const matchedAttemptPayment = payments.find((p) => p.idempotency_key && p.idempotency_key === attempt.key) ?? null;
  const isZeroInvoice = remaining === 0;
  const [sepayAvailable, setSepayAvailable] = React.useState(false);
  React.useEffect(() => {
    const controller = new AbortController();
    fetch("/api/payments/availability", { signal: controller.signal, cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<{ data?: { sepay?: boolean } }> : null)
      .then(payload => { if (!controller.signal.aborted) setSepayAvailable(payload?.data?.sepay === true); })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  async function openCustomerDisplay() {
    const tab = window.open("about:blank", "_blank");
    if (!tab) { setErrorText("Hãy cho phép trình duyệt mở tab thanh toán."); return; }
    tab.opener = null;
    try {
      const response = await fetch("/api/payments/display", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId }),
      });
      const payload = await response.json() as { error?: string; data?: { token?: string } };
      if (!response.ok || !payload.data?.token) throw new Error(payload.error || "Không thể mở màn hình thanh toán.");
      tab.location.replace("/customer-payment#" + encodeURIComponent(payload.data.token));
    } catch (error) {
      tab.close();
      setErrorText(error instanceof Error ? error.message : "Không thể mở màn hình thanh toán.");
    }
  }
  const isSepay = !isZeroInvoice && method === "SEPAY_VIETQR";
  const invoiceSettledUnmatched = attempt.uncertain && !matchedAttemptPayment && String(invoice.status) === "PAID";
  const isExternal = !isZeroInvoice && !isSepay && isExternalManualMethod(method);
  const refMeta = isSepay
    ? REFERENCE_HINTS.BANK_TRANSFER
    : (REFERENCE_HINTS[method as PaymentMethod] ?? REFERENCE_HINTS.BANK_TRANSFER);
  const sepayOrderCode = sepaySession ? (sepaySession.paymentRequest.orderCode ?? sepaySession.paymentRequest.order_code ?? "") : "";
  const sepayStatus = sepaySession?.paymentRequest.status ?? null;
  const statusLabels: Record<string, string> = {
    PENDING: "Chờ thanh toán", PAID: "Đã thanh toán", REVIEW: "Cần đối soát",
    EXPIRED: "Đã hết hạn", CANCELLED: "Đã hủy", FAILED: "Không thành công",
  };
  const mismatch = sepaySession?.paymentRequest.mismatchReason ?? sepaySession?.paymentRequest.mismatch_reason;
  const fieldsLocked = busy || attempt.uncertain || Boolean(matchedAttemptPayment) || sepayStatus === "PENDING" || sepayStatus === "PAID";

  const enteredAmount = isZeroInvoice ? 0 : toVnd(amountInput);
  const previewAmount = Number.isFinite(enteredAmount) ? enteredAmount : 0;
  const updatePaymentAmount = (value: string) => {
    setAmountInput(value);
    const parsed = toVnd(value);
    if (Number.isFinite(parsed) && parsed > 0) setCashReceivedInput(toThousands(Math.ceil(parsed / 1000) * 1000));
  };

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

  const pollSepayStatus = React.useCallback(async (targetOrderCode: string) => {
    if (!targetOrderCode) return;
    setSyncing(true);
    try {
      const res = await fetch(`/api/payments/sepay/status?orderCode=${encodeURIComponent(targetOrderCode)}`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: { requests?: SePayRequestView[] } } | null;
      const latest = json?.data?.requests?.[0];
      if (res.ok && latest && (latest.invoice_id ?? latest.invoiceId) === invoiceId &&
          (latest.order_code ?? latest.orderCode) === targetOrderCode) {
        setSepaySession(prev => prev?.paymentRequest.id === latest.id && prev.paymentRequest.status === "PENDING"
          ? { ...prev, paymentRequest: latest } : prev);
        if (latest.status === "PAID") {
          setSepayStatusNotice("Thanh toán SePay đã được xác nhận thành công!");
          await refreshInvoice();
        } else if (latest.status === "REVIEW") {
          setSepayStatusNotice("SePay phát hiện sai lệch và đã chuyển sang CẦN ĐỐI SOÁT. Không tự động cộng tiền.");
          await refreshInvoice();
        } else if (latest.status === "EXPIRED" || latest.status === "CANCELLED" || latest.status === "FAILED") {
          setSepayStatusNotice(`Yêu cầu SePay đã kết thúc. Kiểm tra lịch sử giao dịch trước khi thu lại.`);
          await refreshInvoice();
        }
      }
    } catch {
      // Ignore transient poll errors; cashier can retry manually
    } finally {
      setSyncing(false);
    }
  }, [invoiceId, refreshInvoice]);

  React.useEffect(() => {
    if (sepayStatus !== "PENDING" || !sepayOrderCode) return;
    const timer = window.setInterval(() => {
      void pollSepayStatus(sepayOrderCode);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [pollSepayStatus, sepayOrderCode, sepayStatus]);

  const settlementComplete = sepayStatus === "PAID" || (invoice.status === "PAID" && sepayStatus !== "PENDING");
  React.useEffect(() => {
    if (settlementComplete) return;
    let active = true;
    let inFlight = false;
    const reconcile = async () => {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch("/api/payments/sepay/reconcile", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ invoiceId }),
          cache: "no-store",
        });
        const payload = await response.json().catch(() => null) as {
          data?: { invoiceStatus?: string; paidAmount?: number; settledRequestId?: string | null; reviewCount?: number;
            requests?: Array<{ id: string; order_code: string; expected_amount: number; status: string; mismatch_reason?: string | null }> };
          error?: string;
          code?: string;
        } | null;
        if (!active) return;
        if (!response.ok || !payload?.data) throw new Error("RECONCILE_UNAVAILABLE");
        const requests = payload.data.requests ?? [];
        const latest = requests.find(r => r.status === "PENDING") ?? requests[0];
        setReconcileState("ready");
        if (latest) {
          setSepaySession(previous => {
            if (previous) {
              const matching = requests.find(r => r.id === previous.paymentRequest.id);
              if (!matching || previous.paymentRequest.status !== "PENDING") return previous;
              return { ...previous, paymentRequest: { ...previous.paymentRequest, status: matching.status, mismatchReason: matching.mismatch_reason } };
            }
            return {
              paymentRequest: { id: latest.id, invoiceId, orderCode: latest.order_code,
                expectedAmount: latest.expected_amount, status: latest.status, mismatchReason: latest.mismatch_reason },
              checkout: { checkoutUrl: "", fields: {} },
            };
          });
          if (latest.status === "PENDING") setSepayStatusNotice("Đang đối soát yêu cầu SePay hiện có. Không thu lại.");
        }
        if (payload.data.settledRequestId) {
          setSepayStatusNotice("SePay xác nhận giao dịch qua API có xác thực; hóa đơn đã được cập nhật.");
          await refreshInvoice();
        } else if ((payload.data.reviewCount ?? 0) > 0) {
          setSepayStatusNotice("Có giao dịch SePay trùng hoặc sai lệch cần đối soát; hệ thống không cộng trùng vào hóa đơn.");
          await refreshInvoice();
        }
      } catch {
        if (active) setReconcileState("error");
      } finally {
        inFlight = false;
      }
    };
    void reconcile();
    const timer = window.setInterval(() => void reconcile(), 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [invoiceId, refreshInvoice, settlementComplete]);

  const handleCancelSepay = async () => {
    if (!sepaySession) return;
    setBusy(true);
    setErrorText(null);
    try {
      const res = await fetch("/api/payments/sepay/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paymentRequestId: sepaySession.paymentRequest.id }),
      });
      const json = (await res.json().catch(() => null)) as { error?: string; data?: { status?: string } } | null;
      if (!res.ok) throw new Error(json?.error ?? "Không thể hủy yêu cầu SePay.");
      setSepaySession((prev) =>
        prev ? { ...prev, paymentRequest: { ...prev.paymentRequest, status: json?.data?.status ?? "CANCELLED" } } : null,
      );
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : "Không thể hủy yêu cầu SePay.");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (inFlightRef.current || busy || reconcileBlocked || sepayStatus === "PENDING" || sepayStatus === "REVIEW") return;
    setErrorText(null);
    setResyncNotice(null);
    setSepayStatusNotice(null);

    if (matchedAttemptPayment || sepayStatus === "PAID") {
      onClose();
      return;
    }
    if (invoiceSettledUnmatched) {
      setErrorText("Hóa đơn đã chuyển sang trạng thái Đã thanh toán trên máy chủ. Vui lòng kiểm tra sổ đối soát trước khi đóng.");
      return;
    }

    if (isSepay && !sepayAvailable && !attempt.uncertain) {
      setErrorText("SePay chưa sẵn sàng. Hãy kiểm tra cấu hình hoặc chọn phương thức khác.");
      return;
    }
    const numericAmount = enteredAmount;
    if (!isZeroInvoice && (!Number.isInteger(numericAmount) || numericAmount <= 0 || numericAmount > remaining)) {
      setErrorText(`Số tiền thanh toán phải là số nguyên từ 1 đến ${money(remaining)}.`);
      return;
    }
    const cashRequired = numericAmount === remaining ? Math.ceil(remaining / 1000) * 1000 : numericAmount;
    if (method === "CASH" && !isZeroInvoice && (!Number.isInteger(toVnd(cashReceivedInput)) || toVnd(cashReceivedInput) < cashRequired)) {
      setErrorText(`Tiền mặt khách đưa phải ít nhất ${money(cashRequired)}.`);
      return;
    }

    if (isSepay) {
      const nextAttempt = preparePaymentSubmission(attempt, {
        invoiceId,
        method: "BANK_TRANSFER",
        amount: numericAmount,
        reference: "SEPAY_VIETQR",
      });
      setAttempt(nextAttempt);
      inFlightRef.current = true;
      setBusy(true);
      try {
        const res = await fetch("/api/payments/sepay/checkout", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            invoiceId,
            amount: numericAmount,
            idempotencyKey: `sepay-${nextAttempt.key}`,
          }),
        });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; code?: string; data?: SePayCheckoutData } | null;
        if (!res.ok || !json?.data) {
          throw new ApiRequestError(json?.error ?? "Không thể khởi tạo cổng thanh toán SePay.", res.status, json?.code);
        }
        setSepaySession(json.data);
        setSepayStatusNotice("Đã tạo mã đơn hàng SePay. Vui lòng mở cổng thanh toán để khách quét VietQR.");
      } catch (error) {
        if (isUncertainPaymentError(error)) {
          setAttempt(markPaymentOutcomeUncertain(nextAttempt, true));
        }
        setErrorText(error instanceof Error ? error.message : "Không thể khởi tạo thanh toán SePay.");
      } finally {
        inFlightRef.current = false;
        setBusy(false);
      }
      return;
    }

    const activeMethod = method as PaymentMethod;
    const trimmedRef = reference.trim();
    if (isExternal && requireManualShift && !openShift && !attempt.uncertain) {
      setErrorText("Hãy mở ca của bạn trước khi xác nhận chuyển khoản.");
      return;
    }
    if (isExternal) {
      if (trimmedRef.length < 3 || trimmedRef.length > 80) {
        setErrorText("Giao dịch bên ngoài bắt buộc có mã tham chiếu đối soát (3–80 ký tự).");
        return;
      }
      if (!externalConfirmed) {
        setErrorText("Vui lòng xác nhận đã đối chiếu giao dịch thực nhận bên ngoài trước khi ghi nhận.");
        return;
      }
    } else if (activeMethod === "CASH" && !isZeroInvoice && !openShift) {
      setErrorText("Bạn cần mở ca trước khi nhận thanh toán tiền mặt.");
      return;
    }

    const nextAttempt = preparePaymentSubmission(attempt, {
      invoiceId,
      method: activeMethod,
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
        method: activeMethod,
        amount: numericAmount,
        cashReceived: activeMethod === "CASH" ? toVnd(cashReceivedInput) : undefined,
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
    <>
    <form onSubmit={handleSubmit} className="space-y-4">
      <Button type="button" variant="outline" onClick={() => void openCustomerDisplay()}>Mở màn hình khách hàng</Button>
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
              const nextMethod = event.target.value as PaymentChannelChoice;
              setMethod(nextMethod);
              if (nextMethod === "CASH") setCashReceivedInput(toThousands(Math.ceil(enteredAmount / 1000) * 1000));
              setExternalConfirmed(false);
              setErrorText(null);
            }}
            wrapperClassName="w-full min-w-0 max-w-full"
            className="w-full"
          >
            <NativeSelectOption value="CASH">Tiền mặt (thu tại quầy)</NativeSelectOption>
            <NativeSelectOption value="SEPAY_VIETQR" disabled={isZeroInvoice || (!sepayAvailable && !attempt.uncertain)}>SePay VietQR {sepayAvailable ? "(xác nhận tự động)" : "(chưa sẵn sàng)"}</NativeSelectOption>
            <NativeSelectOption value="BANK_TRANSFER">Chuyển khoản (xác nhận thủ công)</NativeSelectOption>
          </NativeSelect>
        </div>

        <div className="min-w-0 space-y-2">
          <Label htmlFor="payment-amount">Số tiền thanh toán (VND)</Label>
          <MoneyInput id="payment-amount" required disabled={fieldsLocked || isZeroInvoice}
            min={isZeroInvoice ? 0 : 1} max={remaining} value={isZeroInvoice ? "0" : amountInput}
            onChange={updatePaymentAmount} />
          {!isZeroInvoice && (
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={fieldsLocked}
                onClick={() => updatePaymentAmount(toThousands(remaining))}
              >
                Thu đủ ({money(remaining)})
              </Button>
              {remaining > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={fieldsLocked}
                  onClick={() => updatePaymentAmount(toThousands(Math.max(1, Math.floor(remaining / 2))))}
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

      {method === "CASH" && !isZeroInvoice && (
        <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3" data-cash-change-preview="true">
          <Label htmlFor="cash-received">Tiền mặt khách đưa (VND)</Label>
          <MoneyInput id="cash-received" required disabled={fieldsLocked || !openShift} min={1} value={cashReceivedInput} onChange={setCashReceivedInput} />
          {(() => {
            const paymentAmount = enteredAmount === remaining ? Math.ceil(remaining / 1000) * 1000 : enteredAmount;
            const tendered = toVnd(cashReceivedInput);
            const change = tendered - paymentAmount;
            const rounding = Math.max(0, paymentAmount - enteredAmount);
            return <div aria-live="polite" className="space-y-1 text-sm">
              <p>Số tiền khách cần đưa: <strong>{money(paymentAmount)}</strong>{rounding > 0 && <span className="text-muted-foreground"> (làm tròn lên; {money(rounding)} ghi riêng vào sổ tiền mặt ca, không đổi hóa đơn)</span>}</p>
              <p className={change < 0 ? "font-semibold text-rose-700" : "font-semibold text-emerald-800"}>{change < 0 ? `Khách cần đưa thêm ${money(-change)}` : `Tiền thối lại: ${money(change)}`}</p>
            </div>;
          })()}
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
            <strong className="font-mono">{invoice.code}</strong> số tiền <strong>{money(previewAmount)}</strong>.
            Khoản thu này không cộng vào két tiền mặt trong ca.
          </p>
          <div className="rounded-lg border border-sky-200 bg-white/80 p-3">
            <Label htmlFor="manual-bank-qr" className="font-medium">Ảnh QR chuyển khoản</Label>
            {canConfigureBankQr ? <Input id="manual-bank-qr" type="file" accept="image/png,image/jpeg,image/webp" disabled={fieldsLocked || qrUploading}
              onChange={async (event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (!file) return;
                setQrUploading(true); setQrUploadNotice(null); setErrorText(null);
                try {
                  const response = await fetch("/api/payments/settings/qr?purpose=BANK_QR", { method: "POST", headers: { "Content-Type": file.type }, body: file });
                  const payload = await response.json().catch(() => ({})) as { error?: string };
                  if (!response.ok) throw new Error(payload.error || "Không tải được ảnh QR.");
                  setQrUploadNotice("Đã lưu ảnh QR. Ảnh sẽ hiện trên màn hình khách hàng nếu cấu hình chuyển khoản đang bật.");
                } catch (error) {
                  setErrorText(error instanceof Error ? error.message : "Không tải được ảnh QR.");
                } finally { setQrUploading(false); }
              }} /> : <p className="mt-1 text-muted-foreground">Quản trị viên có thể tải hoặc đổi ảnh QR trong Cấu hình thanh toán.</p>}
            <p className="mt-1 text-muted-foreground">Ảnh PNG, JPEG hoặc WebP, tối đa 256 KB. Bấm “Mở màn hình khách hàng” để hiển thị cùng số tiền và nội dung chuyển khoản của hóa đơn này.</p>
            {qrUploading && <p role="status" className="mt-2">Đang tải ảnh QR…</p>}
            {qrUploadNotice && <p role="status" className="mt-2 text-emerald-800">{qrUploadNotice}</p>}
          </div>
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

      {reconcileState === "error" && (
        <p role="alert">Chưa thể đối soát với SePay. Hệ thống sẽ tự thử lại. Vui lòng chưa thu tiền.</p>
      )}
      {(isSepay || sepaySession) && (
        <div data-payment-mode="AUTO_VERIFIED" className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs text-indigo-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              <QrCode className="size-4 text-indigo-700" />
              <span>Cổng thanh toán SePay VietQR (Sandbox)</span>
            </div>
            <Badge variant="outline" className="border-indigo-300 bg-white text-indigo-900">
              {sepayStatus ? statusLabels[sepayStatus] ?? "Đang kiểm tra" : "Chưa khởi tạo"}
            </Badge>
          </div>
          {!sepaySession ? (
            <p>
              Hệ thống sẽ tạo mã đơn hàng duy nhất cho hóa đơn <strong className="font-mono">{invoice.code}</strong> số tiền{" "}
              <strong>{money(previewAmount)}</strong> và tự động cập nhật khi nhận IPN từ SePay.
            </p>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-2">
                <span>Mã đơn hàng SePay</span>
                <code className="min-w-0 break-all font-mono font-semibold text-indigo-900">{sepayOrderCode}</code>
              </div>
              {sepayStatusNotice && <p className="font-medium text-indigo-900">{sepayStatusNotice}</p>}
              {mismatch && (
                <p className="font-medium text-rose-700">
                  {mismatch.includes("AMOUNT") ? "Số tiền không khớp." : mismatch.includes("DUPLICATE") ? "Có thể có giao dịch trùng." : "Giao dịch cần kiểm tra."} Không thu lại. Đề nghị quản lý đối chiếu mã đơn trên SePay.
                </p>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                {sepayStatus === "PENDING" && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={reconcileBlocked || !sepaySession.checkout.checkoutUrl}
                      onClick={() => sepayFormRef.current?.submit()}
                    >
                      <ExternalLink className="size-3.5" />
                      Mở cổng thanh toán SePay
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="bg-white"
                      disabled={syncing}
                      onClick={() => void pollSepayStatus(sepayOrderCode)}
                    >
                      <RefreshCw className={syncing ? "size-3.5 animate-spin" : "size-3.5"} />
                      Kiểm tra trạng thái
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="bg-white text-rose-700"
                      disabled={busy || reconcileBlocked}
                      onClick={() => void handleCancelSepay()}
                    >
                      Hủy yêu cầu
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {!isSepay && (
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
      )}

      <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-muted-foreground">
        <span>Khóa chống thu trùng (Idempotency)</span>
        <code className="min-w-0 break-all font-mono text-slate-700">{attempt.key}</code>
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
        {!matchedAttemptPayment && !invoiceSettledUnmatched && sepayStatus !== "PAID" && sepayStatus !== "PENDING" && sepayStatus !== "REVIEW" && (
          <Button type="submit" disabled={busy || syncing || reconcileBlocked}>
            {busy && <RefreshCw className="size-4 animate-spin" />}
            {busy
              ? "Đang xử lý..."
              : isSepay
                ? "Tạo yêu cầu SePay VietQR"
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
    {sepaySession && (
      <form
        ref={sepayFormRef}
        method="POST"
        action={sepaySession.checkout.checkoutUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="hidden"
      >
        {Object.entries(sepaySession.checkout.fields).map(([key, val]) => (
          <input key={key} type="hidden" name={key} value={val} />
        ))}
      </form>
    )}
    </>
  );
}
