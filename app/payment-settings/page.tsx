"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Settings = {
  version: number; schemaReady: boolean; source: string; environment: string;
  merchantId: { configured: boolean }; merchantSecret: { configured: boolean }; ipnSecret: { configured: boolean };
  checkoutConfigured: boolean; ipnConfigured: boolean; providerVerified: boolean; ipnVerified: boolean;
  bank: { name: string; code: string; accountNumber: string; accountHolder: string; qrImageId: string | null; active: boolean };
};
async function api<T>(url: string, options?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...options });
  const body = await response.json() as { error?: string; code?: string; data: T };
  if (!response.ok) throw new Error(body.error || ({
    PROVIDER_CREDENTIALS_REJECTED: "SePay từ chối thông tin xác thực. Hãy kiểm tra Merchant ID và Merchant Secret.",
    PROVIDER_NETWORK_UNCERTAIN: "Chưa kết nối được SePay. Hãy thử lại sau.",
    PROVIDER_RATE_LIMITED: "SePay đang giới hạn yêu cầu. Hãy thử lại sau.",
  } as Record<string, string>)[body.code ?? ""] || "SePay chưa phản hồi thành công. Hãy kiểm tra cấu hình và thử lại.");
  return body.data;
}
export default function PaymentSettingsPage() {
  const [settings, setSettings] = useState<Settings>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Settings>("/api/payments/settings").then(setSettings).catch(error => setMessage(error.message));
  }, []);
  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await task(); } catch (error) { setMessage(error instanceof Error ? error.message : "Không thể hoàn thành yêu cầu."); }
    finally { setBusy(false); }
  }
  return <main className="mx-auto max-w-3xl space-y-5 p-6">
    <Link href="/" className="underline">Về không gian làm việc</Link>
    <h1 className="text-2xl font-semibold">Cấu hình thanh toán</h1>
    {message && <p role="status">{message}</p>}
    {settings && !settings.schemaReady && <p>Cần áp dụng migration 0009 trước khi lưu cấu hình.</p>}
    {settings && <form key={settings.version} autoComplete="off" className="space-y-5" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void perform(async () => {
        const bank = { name: form.get("name"), code: form.get("code"), accountHolder: form.get("accountHolder"), active: form.has("active") };
        const file = form.get("qr");
        let qrImageId = form.has("removeQr") ? null : settings.bank.qrImageId;
        let uploaded: string | undefined;
        try {
          if (file instanceof File && file.size) {
            if (file.size > 262144) throw new Error("Ảnh QR vượt 256 KB. Hãy nén ảnh rồi thử lại.");
            uploaded = (await api<{id:string}>("/api/images?purpose=BANK_QR", { method: "POST", body: file, headers: { "Content-Type": file.type } })).id as string;
            qrImageId = uploaded;
          }
          const changes = Object.fromEntries(["merchantId","merchantSecret","ipnSecret","payeeAccount","payeeBank"].flatMap(key => {
            const value = form.get(key);
            return typeof value === "string" && value.trim() ? [[key, value]] : [];
          }));
          const accountNumber = String(form.get("accountNumber") ?? "").trim();
          const updated = await api<Settings>("/api/payments/settings", { method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expectedVersion: settings.version, ...changes, bank: { ...bank, qrImageId, ...(accountNumber ? { accountNumber } : {}) } }) });
          setSettings(updated);
          setMessage("Đã lưu cấu hình.");
        } catch (error) {
          if (uploaded) await fetch("/api/images/" + uploaded, { method: "DELETE" }).catch(() => undefined);
          throw error;
        }
      });
    }}>
      <fieldset disabled={busy || !settings.schemaReady} className="grid gap-4 rounded-xl border p-4 sm:grid-cols-2">
        <legend className="px-2 font-semibold">SePay {settings.environment === "sandbox" ? "Sandbox" : "Production"}</legend>
        <p className="sm:col-span-2">{settings.source === "ENVIRONMENT" ? "Máy chủ đang ưu tiên cấu hình SePay từ biến môi trường." : "Để trống các trường bí mật nếu muốn giữ giá trị đã lưu."}</p>
        <p className="sm:col-span-2">Checkout {settings.checkoutConfigured ? "đã cấu hình" : "thiếu cấu hình"} · IPN {settings.ipnConfigured ? "đã cấu hình" : "thiếu cấu hình"} · {settings.ipnVerified ? "Đã xác minh IPN" : "Chưa xác minh IPN"}</p>
        {(["merchantId","merchantSecret","ipnSecret"] as const).map(key => <label key={key}>{({merchantId:"Merchant ID",merchantSecret:"Merchant Secret",ipnSecret:"IPN Secret"})[key]}<Input name={key} type="password" disabled={settings.source === "ENVIRONMENT"} autoComplete="new-password" placeholder={settings[key].configured ? "Đã lưu · nhập để thay thế" : "Chưa cấu hình"} /></label>)}
        <label>Tài khoản nhận SePay<Input name="payeeAccount" disabled={settings.source === "ENVIRONMENT"} /></label>
        <label>Mã ngân hàng SePay<Input name="payeeBank" disabled={settings.source === "ENVIRONMENT"} /></label>
        <Button type="button" variant="outline" disabled={!settings.checkoutConfigured} onClick={() => void perform(async () => {
          await api("/api/payments/settings/verify", { method: "POST" });
          setMessage("SePay đã chấp nhận thông tin xác thực. Trạng thái IPN được kiểm tra riêng.");
        })}>Kiểm tra kết nối SePay</Button>
      </fieldset>
      <fieldset disabled={busy || !settings.schemaReady} className="grid gap-4 rounded-xl border p-4 sm:grid-cols-2">
        <legend className="px-2 font-semibold">Chuyển khoản thủ công</legend>
        <label>Ngân hàng<Input name="name" defaultValue={settings.bank.name} /></label>
        <label>Mã ngân hàng<Input name="code" defaultValue={settings.bank.code} /></label>
        <label>Chủ tài khoản<Input name="accountHolder" defaultValue={settings.bank.accountHolder} /></label>
        <label>Số tài khoản<Input name="accountNumber" placeholder={settings.bank.accountNumber || "Nhập số tài khoản"} /></label>
        <label>Ảnh QR<Input name="qr" type="file" accept="image/png,image/jpeg,image/webp" /></label>
        {settings.bank.qrImageId && <div><a className="underline" href={"/api/images/" + settings.bank.qrImageId} target="_blank" rel="noreferrer">Xem QR hiện tại</a><label className="block"><input name="removeQr" type="checkbox" /> Gỡ QR khỏi cấu hình</label></div>}
        <label><input name="active" type="checkbox" defaultChecked={settings.bank.active} /> Hiển thị thông tin chuyển khoản</label>
      </fieldset>
      <Button disabled={busy || !settings.schemaReady}>Lưu cấu hình</Button>
    </form>}
  </main>;
}
