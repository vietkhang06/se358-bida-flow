"use client";
import { useEffect, useRef, useState } from "react";
type Payment = { invoiceCode: string; amountDue: number; paymentAmount: number; transferReference: string; paymentStatus: string; bank: { name: string; accountNumber: string; accountHolder: string; hasQrImage: boolean } | null };
const labels: Record<string,string> = { PAID: "Đã thanh toán", UNPAID: "Chờ thanh toán", PENDING: "Đang chờ xác nhận", REVIEW: "Đang đối soát", CANCELLED: "Đã hủy", EXPIRED: "Đã hết hạn", FAILED: "Thanh toán thất bại" };
export default function CustomerPaymentPage() {
  const [payment, setPayment] = useState<Payment>();
  const [message, setMessage] = useState("Đang tải hóa đơn…");
  const [qr, setQr] = useState("");
  const tokenRef = useRef("");
  useEffect(() => {
    const token = tokenRef.current ||= location.hash.slice(1);
    history.replaceState(null, "", location.pathname);
    if (!token) { queueMicrotask(() => setMessage("Hãy mở màn hình từ hóa đơn tại quầy.")); return; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let imageUrl = "";
    const options = { headers: { Authorization: "Bearer " + token }, signal: controller.signal, cache: "no-store" as const };
    async function poll() {
      try {
        const response = await fetch("/api/payments/display", options);
        if ([401,404].includes(response.status)) { setPayment(undefined); setQr(""); setMessage("Phiên hiển thị đã hết hạn hoặc đã đóng."); return; }
        if (!response.ok) throw new Error();
        const data: Payment = (await response.json() as { data: Payment }).data;
        setPayment(data); setMessage("");
        if (data.bank?.hasQrImage && !["PAID","CANCELLED","EXPIRED","REVIEW","FAILED"].includes(data.paymentStatus)) {
          if (!imageUrl) {
            const image = await fetch("/api/payments/display?image=1", options);
            if (image.ok) { imageUrl = URL.createObjectURL(await image.blob()); setQr(imageUrl); }
          }
        } else if (imageUrl) { URL.revokeObjectURL(imageUrl); imageUrl = ""; setQr(""); }
      } catch { if (!controller.signal.aborted) setMessage("Mất kết nối. Đang thử kết nối lại…"); }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2500);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); if (imageUrl) URL.revokeObjectURL(imageUrl); };
  }, []);
  return <main className="grid min-h-screen place-items-center bg-muted p-4">
    <article className="w-full max-w-lg space-y-4 rounded-2xl border bg-background p-6 text-center sm:p-10">
      <h1 className="text-2xl font-semibold">Thanh toán BidaFlow</h1>
      {message && <p role="status">{message}</p>}
      {payment && <><p>Hóa đơn {payment.invoiceCode}</p><p className="text-4xl font-bold tabular-nums">{new Intl.NumberFormat("vi-VN",{style:"currency",currency:"VND"}).format(payment.paymentAmount)}</p><p role="status">{labels[payment.paymentStatus] || "Chờ đối soát"}</p>
        {!message && ["PENDING","UNPAID"].includes(payment.paymentStatus) && payment.bank && <>
          {(payment.bank.name || payment.bank.accountNumber) && <p>{[payment.bank.name, payment.bank.accountNumber].filter(Boolean).join(" · ")}</p>}
          {payment.bank.accountHolder && <p>Chủ tài khoản: {payment.bank.accountHolder}</p>}
          <p>Nội dung chuyển khoản: {payment.transferReference}</p>
          {qr && <picture><img className="mx-auto w-full max-w-64 object-contain" src={qr} alt="Mã QR thanh toán" /></picture>}
          {payment.bank.hasQrImage && !qr && <p role="status" className="text-sm text-muted-foreground">Đang tải mã QR thanh toán…</p>}
        </>}
      </>}
    </article>
  </main>;
}
