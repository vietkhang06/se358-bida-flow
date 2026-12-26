"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, CreditCard, Eye, EyeOff, Landmark, ShieldCheck, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Settings = {
  version: number; schemaReady: boolean; source: string; environment: string;
  payeeAccount: string; payeeBank: string;
  merchantId: { configured: boolean }; merchantSecret: { configured: boolean }; ipnSecret: { configured: boolean }; ipnHmacSecret: { configured: boolean };
  checkoutConfigured: boolean; ipnConfigured: boolean; providerVerified: boolean; ipnVerified: boolean; paymentReady: boolean; autoVerificationApproved: boolean; paymentBlockers: string[];
  runtime?: { merchantIdPresent: boolean; merchantSecretPresent: boolean; ipnSecretPresent: boolean; ipnHmacSecretPresent: boolean; masterKeyPresent: boolean; masterKeyStatus: "READY" | "MISSING_KEY" | "MISSING_VERSION" | "INVALID_KEY" };
  bank: { name: string; code: string; accountNumber: string; accountHolder: string; qrImageId: string | null; active: boolean };
};
type QrState = { kind: "idle" | "selected" | "decoding" | "decoded" | "unreadable" | "uploading" | "uploaded" | "saved" | "error"; detail: string; fileName?: string };
type VerifyState = { kind: "idle" | "checking" | "success" | "error"; detail: string };
type BarcodeDetectorConstructor = new (options?: { formats: string[] }) => { detect(source: ImageBitmap): Promise<Array<{ rawValue: string }>> };

function readEmvFields(value: string): Array<{ tag: string; value: string }> {
  const fields: Array<{ tag: string; value: string }> = [];
  for (let offset = 0; offset + 4 <= value.length;) {
    const tag = value.slice(offset, offset + 2);
    const length = Number(value.slice(offset + 2, offset + 4));
    if (!/^\d{2}$/.test(tag) || !Number.isInteger(length) || length < 0 || offset + 4 + length > value.length) break;
    fields.push({ tag, value: value.slice(offset + 4, offset + 4 + length) });
    offset += 4 + length;
  }
  return fields;
}

async function inspectQr(file: File) {
  const Detector = (window as Window & { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  if (!Detector) return { supported: false, bankCode: "", accountNumber: "" };
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    const results = await new Detector({ formats: ["qr_code"] }).detect(bitmap);
    const raw = results[0]?.rawValue;
    if (!raw) return { supported: true, bankCode: "", accountNumber: "" };
    const root = readEmvFields(raw);
    const merchantInfo = root.find((field) => Number(field.tag) >= 26 && Number(field.tag) <= 51 && field.value.includes("A000000727"));
    const nested = merchantInfo ? readEmvFields(merchantInfo.value) : [];
    const bankCode = nested.find((field) => field.tag === "01")?.value ?? "";
    const accountNumber = nested.find((field) => field.tag === "02")?.value ?? "";
    return { supported: true, bankCode: /^[A-Za-z0-9]{3,12}$/.test(bankCode) ? bankCode : "", accountNumber: /^\d{6,24}$/.test(accountNumber) ? accountNumber : "" };
  } finally { bitmap?.close(); }
}

async function api<T>(url: string, options?: RequestInit) {
  let response: Response;
  try { response = await fetch(url, { cache: "no-store", ...options }); }
  catch { throw new Error("Không kết nối được máy chủ BidaFlow. Kiểm tra mạng rồi thử lại; cấu hình chưa được xác nhận đã lưu."); }
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string; data: T };
  const errors: Record<string, string> = {
    SEPAY_NOT_CONFIGURED: "Chưa có Merchant ID và Merchant Secret. Hãy cấu hình SePay trước khi kiểm tra kết nối.",
    PROVIDER_CREDENTIALS_REJECTED: "SePay từ chối thông tin xác thực. Hãy kiểm tra Merchant ID và Merchant Secret.",
    PROVIDER_RATE_LIMITED: "SePay đang giới hạn yêu cầu. Hãy đợi một lúc rồi thử lại.",
  };
  if (!response.ok) throw new Error(errors[body.code ?? ""] ?? body.error ?? `Yêu cầu thất bại (HTTP ${response.status}).`);
  return body.data;
}
function StatusLine({ label, value, good, detail, action, onAction }: { label: string; value: string; good: boolean; detail?: string; action?: string; onAction?: () => void }) {
  return <div className="flex min-w-0 items-start gap-2 text-xs">
    {good ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-700" /> : <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-700" />}
    <div className="min-w-0 flex-1 leading-5"><p><span className="font-semibold text-[#344c3d]">{label}:</span> <span className={good ? "text-emerald-800" : "text-amber-900"}>{value}</span></p>{detail && <p className="mt-0.5 text-[#66756a]">{detail}</p>}</div>
    {action && onAction && <button type="button" onClick={onAction} className="shrink-0 rounded-md px-2 py-1 font-semibold text-[#176348] underline underline-offset-2 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#34785c]">{action}</button>}
  </div>;
}

export default function PaymentSettingsPage() {
  const [settings, setSettings] = useState<Settings>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [verifyState, setVerifyState] = useState<VerifyState>({ kind: "idle", detail: "" });
  const [qrFile, setQrFile] = useState<File | null>(null);
  const [qrState, setQrState] = useState<QrState>({ kind: "idle", detail: "" });
  const [visibleSecrets, setVisibleSecrets] = useState<Record<string, boolean>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const qrSelection = useRef(0);
  const connectButtonRef = useRef<HTMLButtonElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const guideRef = useRef<HTMLDetailsElement>(null);
  const [qrPreview, setQrPreview] = useState<string | null>(null);
  useEffect(() => {
    api<Settings>("/api/payments/settings").then(setSettings).catch(error => setMessage(error.message));
  }, []);
  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await task(); } catch (error) { setMessage(error instanceof Error ? error.message : "Không thể hoàn thành yêu cầu."); }
    finally { setBusy(false); }
  }
  function focusField(name: string) {
    const field = formRef.current?.elements.namedItem(name);
    if (field instanceof HTMLElement) {
      field.scrollIntoView({ behavior: "smooth", block: "center" });
      field.focus({ preventScroll: true });
    }
  }
  function focusGuide() {
    if (guideRef.current) guideRef.current.open = true;
    const summary = guideRef.current?.querySelector("summary");
    summary?.scrollIntoView({ behavior: "smooth", block: "center" });
    summary?.focus({ preventScroll: true });
  }
  async function verifySePay() {
    if (!settings) return;
    const fail = (detail: string, field?: string) => {
      setVerifyState({ kind: "error", detail });
      setMessage(detail);
      if (field) focusField(field);
    };
    if (settings.source === "ENVIRONMENT" && (!settings.runtime?.merchantIdPresent || !settings.runtime.merchantSecretPresent)) {
      fail("Cấu hình máy chủ đang thiếu Merchant ID hoặc Merchant Secret. Cập nhật biến môi trường rồi khởi động lại Worker.");
      return;
    }
    const merchantInput = formRef.current?.elements.namedItem("merchantId");
    const secretInput = formRef.current?.elements.namedItem("merchantSecret");
    const merchantPresent = settings.merchantId.configured || (merchantInput instanceof HTMLInputElement && Boolean(merchantInput.value.trim()));
    const secretPresent = settings.merchantSecret.configured || (secretInput instanceof HTMLInputElement && Boolean(secretInput.value.trim()));
    if (!merchantPresent) { fail("Thiếu Merchant ID. Đã đưa con trỏ tới trường cần điền.", "merchantId"); return; }
    if (!secretPresent) { fail("Thiếu Merchant Secret. Đã đưa con trỏ tới trường cần điền.", "merchantSecret"); return; }
    if (!settings.checkoutConfigured) {
      const detail = "Bạn vừa nhập khóa mới. Hãy lưu cấu hình trước, sau đó kiểm tra kết nối SePay.";
      fail(detail);
      saveButtonRef.current?.focus();
      return;
    }

    setBusy(true);
    setMessage("");
    setVerifyState({ kind: "checking", detail: "Đang gửi yêu cầu kiểm tra chỉ đọc tới SePay. Quá trình này có thể mất vài giây…" });
    try {
      await api("/api/payments/settings/verify", { method: "POST", signal: AbortSignal.timeout(12_000) });
      setSettings(await api<Settings>("/api/payments/settings"));
      const detail = "Kết nối API SePay thành công. Xác minh IPN là trạng thái riêng và chưa được kiểm tra bằng thao tác này.";
      setVerifyState({ kind: "success", detail });
      setMessage(detail);
    } catch (error) {
      const detail = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")
        ? "Hết thời gian chờ phản hồi từ SePay (12 giây). Chưa thể kết luận khóa sai; hãy kiểm tra mạng rồi thử lại."
        : error instanceof Error ? error.message : "Không thể hoàn thành kiểm tra kết nối SePay.";
      setVerifyState({ kind: "error", detail });
      setMessage(detail);
    } finally {
      setBusy(false);
    }
  }
  async function selectQr(file?: File) {
    if (!file) return;
    const selection = ++qrSelection.current;
    const accepted = ["image/png", "image/jpeg", "image/webp"];
    if (!accepted.includes(file.type)) {
      setQrFile(null);
      setQrPreview(null);
      const input = formRef.current?.elements.namedItem("qr"); if (input instanceof HTMLInputElement) input.value = "";
      setQrState({ kind: "error", fileName: file.name, detail: `Định dạng ${file.type || "không xác định"} không được hỗ trợ. Hãy chọn PNG, JPG hoặc WEBP.` });
      return;
    }
    if (file.size > 262144) {
      setQrFile(null);
      setQrPreview(null);
      const input = formRef.current?.elements.namedItem("qr"); if (input instanceof HTMLInputElement) input.value = "";
      setQrState({ kind: "error", fileName: file.name, detail: `Ảnh có ${(file.size / 1024).toFixed(0)} KB, vượt giới hạn 256 KB. Hãy nén ảnh rồi chọn lại.` });
      return;
    }
    setQrFile(file);
    setQrPreview(null);
    const reader = new FileReader();
    reader.onload = () => { if (selection === qrSelection.current) setQrPreview(typeof reader.result === "string" ? reader.result : null); };
    reader.readAsDataURL(file);
    setQrState({ kind: "decoding", fileName: file.name, detail: "Đang kiểm tra mã QR và tìm thông tin tài khoản…" });
    try {
      const detected = await inspectQr(file);
      if (selection !== qrSelection.current) return;
      if (!detected.supported) {
        setQrState({ kind: "selected", fileName: file.name, detail: "Đã chọn ảnh. Trình duyệt này không hỗ trợ đọc QR tự động; bạn vẫn có thể tải ảnh và nhập thông tin bằng tay." });
        return;
      }
      if (detected.bankCode || detected.accountNumber) {
        const bankInput = formRef.current?.elements.namedItem("code");
        const accountInput = formRef.current?.elements.namedItem("accountNumber");
        if (bankInput instanceof HTMLInputElement && detected.bankCode) bankInput.value = detected.bankCode;
        if (accountInput instanceof HTMLInputElement && detected.accountNumber) accountInput.value = detected.accountNumber;
        const filled = [detected.bankCode && "mã ngân hàng", detected.accountNumber && "số tài khoản"].filter(Boolean).join(" và ");
        setQrState({ kind: "decoded", fileName: file.name, detail: `Đã đọc QR và điền ${filled}. Hãy đối chiếu với thông tin ngân hàng trước khi lưu; tên ngân hàng và chủ tài khoản cần xác nhận thủ công.` });
      } else {
        setQrState({ kind: "unreadable", fileName: file.name, detail: "Ảnh đã chọn nhưng không tìm thấy QR VietQR có số tài khoản. Bạn có thể tải ảnh; hãy nhập và kiểm tra thông tin thủ công." });
      }
    } catch {
      if (selection !== qrSelection.current) return;
      setQrState({ kind: "unreadable", fileName: file.name, detail: "Không giải mã được QR trong ảnh. Hãy chọn ảnh rõ, không bị cắt; bạn vẫn có thể tải ảnh và nhập thông tin thủ công." });
    }
  }
  return <main className="min-h-screen bg-[#fbfaf7] px-4 py-6 text-[#263b31] sm:px-6 sm:py-8 lg:px-8">
    <div className="mx-auto max-w-5xl space-y-7">
      <Link href="/" className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-[#dce5dc] bg-[#fffefa] px-4 text-sm font-medium text-[#315541] shadow-sm transition hover:-translate-x-0.5 hover:border-[#9dbbab] hover:bg-[#f3f7f1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#34785c] focus-visible:ring-offset-2">
        <ArrowLeft className="size-4" aria-hidden="true" />
        Về không gian làm việc
      </Link>
      <header className="rounded-2xl border border-[#e5e8dc] bg-[#f2f6ed] p-5 sm:p-7">
        <div className="flex items-start gap-4">
          <div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-white text-[#337762] shadow-sm"><CreditCard className="size-6" /></div>
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[.14em] text-[#337762]">Thiết lập thu tiền</p>
            <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-[#254c36] sm:text-3xl">Cấu hình thanh toán</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[#536358]">Quản lý kết nối SePay và thông tin chuyển khoản hiển thị cho khách hàng. Thông tin bí mật được giữ kín trên máy chủ.</p>
          </div>
        </div>
      </header>
      {message && <div role="status" className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${message.startsWith("Đã lưu") || message.includes("đã chấp nhận") ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-950"}`}>
        {message.startsWith("Đã lưu") || message.includes("đã chấp nhận") ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <AlertCircle className="mt-0.5 size-4 shrink-0" />}
        <span>{message}</span>
      </div>}
      {settings && !settings.schemaReady && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">Cần áp dụng migration 0009 trước khi lưu cấu hình.</div>}
      {!settings && !message && <div className="rounded-2xl border border-[#e5e8dc] bg-[#fffefa] p-6 text-sm text-[#536358]">Đang tải cấu hình thanh toán…</div>}
      {settings && <form ref={formRef} key={settings.version} autoComplete="off" className="space-y-5" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      if (form.has("active") && !qrFile && !settings.bank.qrImageId) {
        const firstMissing = (["name", "code", "accountHolder", "accountNumber"] as const).find((key) => !String(form.get(key) ?? "").trim());
        if (firstMissing) { setMessage("Để bật chuyển khoản, hãy tải ảnh QR hoặc điền đủ thông tin tài khoản. Đã đưa con trỏ tới trường còn thiếu đầu tiên."); focusField(firstMissing); return; }
      }
      if (settings.runtime?.masterKeyStatus !== "READY") {
        setMessage("Chưa lưu được: máy chủ thiếu hoặc cấu hình sai khóa mã hóa PAYMENT_SETTINGS_KEY/PAYMENT_SETTINGS_KEY_VERSION. Hãy cấu hình máy chủ rồi khởi động lại Worker.");
        focusGuide();
        return;
      }
      void perform(async () => {
        const bank = { name: form.get("name"), code: form.get("code"), accountHolder: form.get("accountHolder"), active: form.has("active") };
        const file = qrFile;
        let qrImageId = form.has("removeQr") ? null : settings.bank.qrImageId;
        let uploaded: string | undefined;
        try {
          if (file) {
            setQrState({ kind: "uploading", fileName: file.name, detail: "Đang tải ảnh lên kho an toàn…" });
            uploaded = (await api<{id:string}>("/api/images?purpose=BANK_QR", { method: "POST", body: file, headers: { "Content-Type": file.type } })).id as string;
            setQrState({ kind: "uploaded", fileName: file.name, detail: "Ảnh đã tải lên máy chủ. Đang lưu liên kết vào cấu hình…" });
            qrImageId = uploaded;
          }
          const changes = Object.fromEntries(["merchantId","merchantSecret","ipnSecret","ipnHmacSecret","payeeAccount","payeeBank"].flatMap(key => {
            const value = form.get(key);
            return typeof value === "string" && value.trim() ? [[key, value]] : [];
          }));
          const accountNumber = String(form.get("accountNumber") ?? "").trim();
          const updated = await api<Settings>("/api/payments/settings", { method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expectedVersion: settings.version, ...changes, bank: { ...bank, qrImageId, ...(accountNumber ? { accountNumber } : {}) } }) });
          setSettings({ ...updated, runtime: settings.runtime });
          if (file) { setQrState({ kind: "saved", fileName: file.name, detail: "Đã tải ảnh QR và lưu vào cấu hình thành công." }); setQrFile(null); }
          setMessage("Đã lưu cấu hình.");
        } catch (error) {
          const detail = error instanceof Error ? error.message : "Không thể lưu cấu hình.";
          if (file) setQrState({ kind: "error", fileName: file.name, detail: uploaded ? `Ảnh đã tải nhưng chưa gắn được vào cấu hình: ${detail}` : `Không tải được ảnh: ${detail}` });
          if (uploaded) {
            const cleanup = await fetch("/api/images/" + uploaded, { method: "DELETE" }).catch(() => null);
            if (!cleanup?.ok) setQrState({ kind: "error", fileName: file?.name, detail: `Không lưu được cấu hình (${detail}); ảnh tạm chưa dọn được. Hãy thử lại hoặc liên hệ quản trị viên.` });
          }
          throw error;
        }
      });
    }}>
      <fieldset disabled={busy || !settings.schemaReady} className="grid min-w-0 gap-x-5 gap-y-4 rounded-2xl border border-[#e2e7dd] bg-[#fffefa] p-5 shadow-[0_8px_28px_rgba(48,70,57,.035)] sm:grid-cols-2 sm:p-6">
        <legend className="px-2"><span className="rounded-lg bg-[#eaf3ed] px-2.5 py-1 text-sm font-semibold text-[#254c36]">SePay</span><span className={`ml-2 rounded-full px-2.5 py-1 text-xs font-semibold ${settings.environment === "sandbox" ? "bg-sky-50 text-sky-800" : "bg-amber-50 text-amber-900"}`}>{settings.environment === "sandbox" ? "Sandbox" : "Production"}</span></legend>
        <p className="sm:col-span-2 text-sm leading-6 text-[#536358]">{settings.source === "ENVIRONMENT" ? "Máy chủ đang ưu tiên cấu hình SePay từ biến môi trường." : "Để trống các trường bí mật nếu muốn giữ giá trị đã lưu."}</p>
        <div className="grid gap-2 rounded-xl border border-[#e4e9e0] bg-[#f8faf6] p-3 sm:col-span-2 sm:grid-cols-2">
          <StatusLine label="Thông tin Checkout" value={settings.checkoutConfigured ? "Đã cấu hình" : "Thiếu Merchant ID hoặc Merchant Secret"} good={settings.checkoutConfigured} detail={!settings.checkoutConfigured ? "Điền cả hai khóa rồi lưu cấu hình." : undefined} action={!settings.checkoutConfigured ? settings.source === "ENVIRONMENT" ? "Mở hướng dẫn" : "Đi tới ô" : undefined} onAction={() => settings.source === "ENVIRONMENT" ? focusGuide() : focusField(!settings.merchantId.configured ? "merchantId" : "merchantSecret")} />
          <StatusLine label="Kết nối SePay" value={settings.providerVerified ? "Đã kiểm tra thành công" : settings.checkoutConfigured ? "Chưa kiểm tra thành công" : "Chờ cấu hình Checkout"} good={settings.providerVerified} detail={!settings.providerVerified && settings.checkoutConfigured ? "Lưu khóa trước, sau đó chạy kiểm tra kết nối." : undefined} action={!settings.providerVerified && settings.checkoutConfigured ? "Đi tới nút kiểm tra" : undefined} onAction={() => connectButtonRef.current?.focus()} />
          <StatusLine label="Thông tin IPN" value={settings.ipnConfigured ? "Đã cấu hình khóa xác thực" : "Thiếu IPN Secret hoặc HMAC Secret"} good={settings.ipnConfigured} detail={!settings.ipnConfigured ? "Chỉ cần điền một trong hai loại khóa theo cấu hình webhook." : undefined} action={!settings.ipnConfigured ? settings.source === "ENVIRONMENT" ? "Mở hướng dẫn" : "Đi tới ô" : undefined} onAction={() => settings.source === "ENVIRONMENT" ? focusGuide() : focusField(!settings.ipnSecret.configured ? "ipnSecret" : "ipnHmacSecret")} />
          <StatusLine label="Xác minh IPN" value={settings.ipnVerified ? "Đã xác minh callback" : "Chưa nhận callback hợp lệ"} good={settings.ipnVerified} detail={!settings.ipnVerified ? "Cần webhook gọi đúng URL công khai, xác thực đúng khóa và khớp giao dịch Sandbox." : undefined} action={!settings.ipnVerified ? "Mở hướng dẫn" : undefined} onAction={focusGuide} />
          <StatusLine label="Tài khoản nhận SePay" value={settings.payeeAccount ? "Đã cấu hình" : "Thiếu số tài khoản nhận"} good={Boolean(settings.payeeAccount)} action={!settings.payeeAccount ? settings.source === "ENVIRONMENT" ? "Mở hướng dẫn" : "Đi tới ô" : undefined} onAction={() => settings.source === "ENVIRONMENT" ? focusGuide() : focusField("payeeAccount")} />
          <StatusLine label="Mã ngân hàng SePay" value={settings.payeeBank ? "Đã cấu hình" : "Thiếu mã ngân hàng"} good={Boolean(settings.payeeBank)} action={!settings.payeeBank ? settings.source === "ENVIRONMENT" ? "Mở hướng dẫn" : "Đi tới ô" : undefined} onAction={() => settings.source === "ENVIRONMENT" ? focusGuide() : focusField("payeeBank")} />
          <StatusLine label="Duyệt tự động Production" value={settings.environment === "sandbox" ? "Không bắt buộc trong Sandbox" : settings.autoVerificationApproved ? "Đã được duyệt" : "Đang khóa theo chính sách an toàn"} good={settings.environment === "sandbox" || settings.autoVerificationApproved} detail={settings.environment === "production" && !settings.autoVerificationApproved ? "Chỉ chủ triển khai được bật SEPAY_AUTO_VERIFIED_APPROVED=true sau khi phê duyệt kiểm thử. Không nhập ở màn hình này." : undefined} />
          <StatusLine label="Khóa mã hóa lưu cấu hình" value={settings.runtime?.masterKeyStatus === "READY" ? "Sẵn sàng" : settings.runtime?.masterKeyStatus === "MISSING_KEY" ? "Thiếu PAYMENT_SETTINGS_KEY" : settings.runtime?.masterKeyStatus === "MISSING_VERSION" ? "Thiếu PAYMENT_SETTINGS_KEY_VERSION" : settings.runtime?.masterKeyStatus === "INVALID_KEY" ? "Khóa không hợp lệ; cần đúng 32 byte Base64" : "Chưa xác định"} good={settings.runtime?.masterKeyStatus === "READY"} detail={settings.runtime?.masterKeyStatus !== "READY" ? "Đây là khóa mã hóa cấu hình trên máy chủ, khác Merchant Secret/IPN key. Cần cấu hình biến môi trường máy chủ rồi khởi động lại Worker." : "Không hiển thị giá trị khóa; khóa chỉ dùng để mã hóa cấu hình lưu trong cơ sở dữ liệu."} action={settings.runtime?.masterKeyStatus !== "READY" ? "Mở hướng dẫn" : undefined} onAction={focusGuide} />
          <StatusLine label="Tự động ghi nhận thanh toán" value={settings.paymentReady ? "Sẵn sàng" : `${settings.paymentBlockers.length} điều kiện còn thiếu`} good={settings.paymentReady} detail={!settings.paymentReady ? "Mở từng trạng thái phía trên để đi thẳng tới trường hoặc hướng dẫn tương ứng." : undefined} />
          {settings.runtime && <p className="text-xs text-[#536358] sm:col-span-2">Nguồn cấu hình: {settings.source === "ENVIRONMENT" ? "biến môi trường máy chủ" : settings.source === "DATABASE" ? "cấu hình đã mã hóa trong cơ sở dữ liệu" : "chưa có"}{settings.source === "ENVIRONMENT" && ` · Merchant ID ${settings.runtime.merchantIdPresent ? "có" : "thiếu"} · Merchant Secret ${settings.runtime.merchantSecretPresent ? "có" : "thiếu"} · IPN Secret ${settings.runtime.ipnSecretPresent ? "có" : "thiếu"} · HMAC Secret ${settings.runtime.ipnHmacSecretPresent ? "có" : "thiếu"} · khóa mã hóa ${settings.runtime.masterKeyPresent ? "có" : "thiếu"}`}</p>}
        </div>
        {(["merchantId","merchantSecret","ipnSecret","ipnHmacSecret"] as const).map(key => <label className="grid min-w-0 gap-1.5 text-sm font-medium text-[#344c3d]" key={key}>
          <span>{({merchantId:"Merchant ID",merchantSecret:"Merchant Secret",ipnSecret:"IPN Secret (API Key)",ipnHmacSecret:"IPN HMAC Secret"})[key]}{settings[key].configured && <span className="ml-2 text-xs font-normal text-emerald-700">Đã lưu</span>}</span>
          <span className="relative block"><Input className="w-full bg-white pr-12" name={key} type={visibleSecrets[key] ? "text" : "password"} disabled={settings.source === "ENVIRONMENT"} autoComplete="new-password" placeholder={settings[key].configured ? "Đã lưu · nhập để thay thế" : "Chưa cấu hình"} />
            <Button type="button" variant="ghost" size="icon" className="absolute right-1 top-1/2 size-9 -translate-y-1/2 text-[#536358] hover:text-[#176348]" aria-label={visibleSecrets[key] ? `Ẩn ${key}` : `Hiện ${key}`} aria-pressed={Boolean(visibleSecrets[key])} disabled={settings.source === "ENVIRONMENT"} onClick={() => setVisibleSecrets((state) => ({ ...state, [key]: !state[key] }))}>{visibleSecrets[key] ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</Button>
          </span>
        </label>)}
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-[#344c3d]">Tài khoản nhận SePay<Input className="w-full bg-white" name="payeeAccount" disabled={settings.source === "ENVIRONMENT"} /></label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-[#344c3d]">Mã ngân hàng SePay<Input className="w-full bg-white" name="payeeBank" disabled={settings.source === "ENVIRONMENT"} /></label>
        <div className="grid items-end gap-3 sm:col-span-2">
          <Button ref={connectButtonRef} className="w-full sm:w-auto" type="button" variant="outline" disabled={busy} aria-busy={verifyState.kind === "checking"} onClick={() => void verifySePay()}>
            {verifyState.kind === "checking" ? <><span className="mr-2 inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent" />Đang kiểm tra SePay…</> : <>Kiểm tra kết nối SePay <ArrowRight className="size-4" /></>}
          </Button>
          {verifyState.kind !== "idle" && <div role={verifyState.kind === "error" ? "alert" : "status"} aria-live="polite" className={`flex items-start gap-2 rounded-xl border px-4 py-3 text-sm leading-6 ${verifyState.kind === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : verifyState.kind === "error" ? "border-amber-200 bg-amber-50 text-amber-950" : "border-sky-200 bg-sky-50 text-sky-950"}`}>
            {verifyState.kind === "success" ? <CheckCircle2 className="mt-1 size-4 shrink-0" /> : <AlertCircle className={`mt-1 size-4 shrink-0 ${verifyState.kind === "checking" ? "animate-pulse" : ""}`} />}
            <span>{verifyState.detail}</span>
          </div>}
        </div>
      </fieldset>
      <fieldset disabled={busy || !settings.schemaReady} className="grid min-w-0 gap-x-5 gap-y-4 rounded-2xl border border-[#e2e7dd] bg-[#fffefa] p-5 shadow-[0_8px_28px_rgba(48,70,57,.035)] sm:grid-cols-2 sm:p-6">
        <legend className="px-2"><span className="inline-flex items-center gap-2 rounded-lg bg-[#eaf3ed] px-2.5 py-1 text-sm font-semibold text-[#254c36]"><Landmark className="size-4" />Chuyển khoản thủ công</span></legend>
        <p className="sm:col-span-2 text-sm leading-6 text-[#536358]">Thông tin dưới đây dùng cho giao dịch do thu ngân đối chiếu và xác nhận.</p>
        <div className="grid gap-2 rounded-xl border border-[#e4e9e0] bg-[#f8faf6] p-3 sm:col-span-2 sm:grid-cols-2">
          <StatusLine label="Phương thức cho khách" value={settings.bank.qrImageId ? "Có ảnh QR đã tải" : settings.bank.name && settings.bank.code && settings.bank.accountNumber && settings.bank.accountHolder ? "Đã nhập đủ thông tin tài khoản" : "Chưa có QR hoặc đủ thông tin tài khoản"} good={Boolean(settings.bank.qrImageId || (settings.bank.name && settings.bank.code && settings.bank.accountNumber && settings.bank.accountHolder))} />
          <StatusLine label="Ảnh QR" value={settings.bank.qrImageId ? "Đã lưu trên máy chủ" : "Chưa tải ảnh QR"} good={Boolean(settings.bank.qrImageId)} />
          <StatusLine label="Hiển thị cho khách" value={settings.bank.active ? "Đang bật" : "Đang tắt"} good={settings.bank.active} />
        </div>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-[#344c3d]">Ngân hàng <span className="text-xs font-normal text-[#718075]">Không bắt buộc nếu dùng QR</span><Input className="w-full bg-white" name="name" defaultValue={settings.bank.name} /></label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-[#344c3d]">Mã ngân hàng <span className="text-xs font-normal text-[#718075]">Không bắt buộc nếu dùng QR</span><Input className="w-full bg-white" name="code" defaultValue={settings.bank.code} /></label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-[#344c3d]">Chủ tài khoản <span className="text-xs font-normal text-[#718075]">Không bắt buộc nếu dùng QR</span><Input className="w-full bg-white" name="accountHolder" defaultValue={settings.bank.accountHolder} /></label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-[#344c3d]">Số tài khoản <span className="text-xs font-normal text-[#718075]">Không bắt buộc nếu dùng QR</span><Input className="w-full bg-white" name="accountNumber" placeholder={settings.bank.accountNumber || "Nhập số tài khoản"} /></label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-[#344c3d] sm:col-span-2">Ảnh QR
          <span className="flex min-h-24 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#b8cdbd] bg-[#f8faf6] px-4 py-4 text-center text-sm font-normal text-[#536358] transition hover:border-[#337762] hover:bg-[#f2f7f1]">
            <Upload className="size-5 text-[#337762]" /><span>Chọn ảnh QR từ thiết bị</span><span className="text-xs">PNG, JPG hoặc WEBP · tối đa 256 KB</span>
            <Input className="sr-only" name="qr" type="file" accept="image/png,image/jpeg,image/webp" aria-label="Chọn ảnh QR chuyển khoản" onChange={(event) => void selectQr(event.currentTarget.files?.[0])} />
          </span>
        </label>
        <div aria-live="polite" className={`flex flex-col gap-3 rounded-xl border p-3 text-sm sm:flex-row sm:items-center ${qrState.kind === "error" ? "border-rose-200 bg-rose-50 text-rose-900" : qrState.kind === "saved" || (qrState.kind === "idle" && settings.bank.qrImageId) ? "border-emerald-200 bg-emerald-50 text-emerald-900" : qrState.kind === "idle" ? "border-[#e2e7dd] bg-[#f8faf6] text-[#536358]" : "border-sky-200 bg-sky-50 text-sky-950"}`}>
          {qrState.kind === "error" ? <AlertCircle className="size-5 shrink-0 text-rose-700" /> : qrState.kind === "saved" || (qrState.kind === "idle" && settings.bank.qrImageId) ? <CheckCircle2 className="size-5 shrink-0 text-emerald-700" /> : qrState.kind === "idle" ? <Upload className="size-5 shrink-0 text-[#536358]" /> : <Upload className={`size-5 shrink-0 text-sky-700 ${qrState.kind === "uploading" ? "animate-pulse" : ""}`} />}
          <div className="min-w-0 flex-1"><p className="font-semibold">{qrState.fileName ?? (settings.bank.qrImageId ? "Ảnh QR hiện tại" : "Trạng thái ảnh QR")}</p><p className="mt-0.5 text-xs leading-5">{qrState.detail || (settings.bank.qrImageId ? "Ảnh QR đã được lưu trong cấu hình." : "Chưa có ảnh QR được tải lên.")}</p></div>
          {qrPreview && <Image unoptimized src={qrPreview} alt="Xem trước ảnh QR vừa chọn" width={80} height={80} className="size-20 shrink-0 rounded-lg border border-white bg-white object-contain p-1" />}
          {qrFile && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { qrSelection.current += 1; setQrFile(null); setQrPreview(null); setQrState({ kind: "idle", detail: "Đã bỏ ảnh mới; cấu hình QR đã lưu không đổi." }); const input = formRef.current?.elements.namedItem("qr"); if (input instanceof HTMLInputElement) input.value = ""; }}>Bỏ ảnh</Button>}
        </div>
        {settings.bank.qrImageId && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-[#f5f7f2] p-3 text-sm sm:col-span-2">
          <a className="inline-flex items-center gap-1 font-medium text-[#176348] underline underline-offset-4" href={"/api/images/" + settings.bank.qrImageId} target="_blank" rel="noreferrer">Xem QR hiện tại <ArrowRight className="size-3.5" /></a>
          <label className="inline-flex items-center gap-2 text-[#536358]"><input name="removeQr" type="checkbox" className="size-4 accent-[#287457]" /> Gỡ QR khỏi cấu hình</label>
        </div>}
        <label className="flex items-center gap-3 rounded-xl border border-[#e2e7dd] bg-[#f8faf6] p-3 text-sm font-medium text-[#344c3d] sm:col-span-2"><input name="active" type="checkbox" defaultChecked={settings.bank.active} className="size-4 accent-[#287457]" onChange={(event) => {
          if (!event.currentTarget.checked || qrFile || settings.bank.qrImageId) return;
          const current = new FormData(formRef.current ?? undefined);
          const hasManualDetails = ["name", "code", "accountHolder", "accountNumber"].every((key) => String(current.get(key) ?? "").trim());
          if (!hasManualDetails) { event.currentTarget.checked = false; setMessage("Tải ảnh QR hoặc nhập đủ thông tin tài khoản trước khi bật hiển thị. Đã đưa con trỏ tới ảnh QR."); focusField("qr"); }
        }} /> Hiển thị thông tin chuyển khoản cho khách hàng</label>
      </fieldset>
      <div className="flex flex-col-reverse items-stretch justify-between gap-3 rounded-2xl border border-[#e5e8dc] bg-[#f4f6ed] p-4 sm:flex-row sm:items-center sm:px-5">
        <p className="flex items-center gap-2 text-xs leading-5 text-[#536358]"><ShieldCheck className="size-4 shrink-0 text-[#337762]" />Thông tin bí mật không hiển thị lại sau khi lưu.</p>
        <Button ref={saveButtonRef} className="min-h-11 w-full sm:w-auto" disabled={busy || !settings.schemaReady || settings.runtime?.masterKeyStatus !== "READY" || qrState.kind === "decoding"}>{busy ? "Đang lưu…" : "Lưu cấu hình"}<ArrowRight className="size-4" /></Button>
      </div>
    </form>}
      <details ref={guideRef} className="group rounded-2xl border border-[#e2e7dd] bg-[#fffefa] p-5 shadow-[0_8px_28px_rgba(48,70,57,.035)] sm:p-6">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-[#254c36] marker:hidden [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-3"><span className="grid size-9 place-items-center rounded-xl bg-[#eaf3ed] text-[#337762]"><ShieldCheck className="size-4" /></span>Hướng dẫn cấu hình và bảo mật</span>
          <ArrowRight className="size-4 shrink-0 text-[#337762] transition-transform group-open:rotate-90" />
        </summary>
        <div className="mt-5 grid gap-6 border-t border-[#e8e8df] pt-5 lg:grid-cols-2">
          <section className="space-y-3">
            <h2 className="font-semibold text-[#344c3d]">Lấy thông tin SePay</h2>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-6 text-[#536358]">
              <li>Đăng nhập cổng quản trị SePay và chọn đúng công ty/tài khoản cần nhận thanh toán.</li>
              <li>Dùng <strong>Test Mode/Sandbox</strong> trước. Mở mục tích hợp API/đơn hàng để lấy Merchant ID và Merchant Secret; nhập vào hai ô tương ứng.</li>
              <li>Tạo webhook/IPN trỏ tới <code className="break-all rounded bg-[#f2f6ed] px-1.5 py-0.5 text-xs">https://&lt;tên-miền-công-khai&gt;/api/payments/sepay/ipn</code>. Chọn phương thức xác thực khớp với IPN Secret (API Key) hoặc IPN HMAC Secret đã khai báo.</li>
              <li>Lưu cấu hình rồi bấm <strong>Kiểm tra kết nối SePay</strong>. Kết nối API và xác minh IPN là hai trạng thái riêng; trang sẽ chỉ báo sẵn sàng tự động khi đủ điều kiện.</li>
              <li>Nếu báo thiếu khóa mã hóa, quản trị triển khai cần cấu hình <code>PAYMENT_SETTINGS_KEY</code> (Base64 của đúng 32 byte ngẫu nhiên) và <code>PAYMENT_SETTINGS_KEY_VERSION</code> trên máy chủ/Worker rồi khởi động lại. Không xoay khóa tùy tiện sau khi đã lưu cấu hình vì dữ liệu cũ cần đúng khóa để giải mã.</li>
            </ol>
            <a className="inline-flex items-center gap-1 text-sm font-semibold text-[#176348] underline underline-offset-4" href="https://docs.sepay.vn/tich-hop-webhooks.html" target="_blank" rel="noreferrer">Hướng dẫn webhook chính thức của SePay <ArrowRight className="size-4" /></a>
          </section>
          <section className="space-y-3">
            <h2 className="font-semibold text-[#344c3d]">Thiết lập chuyển khoản thủ công</h2>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-6 text-[#536358]">
              <li>Chép tên ngân hàng, mã ngân hàng, tên chủ tài khoản và số tài khoản từ ứng dụng/cổng ngân hàng chính thức.</li>
              <li>Tải ảnh VietQR đúng tài khoản. Nếu trình duyệt đọc được QR, số tài khoản và mã ngân hàng sẽ được điền nhanh; hãy đối chiếu trước khi lưu.</li>
              <li>Bật hiển thị chỉ sau khi kiểm tra lại thông tin và ảnh QR. Khách sẽ nhìn thấy các chi tiết này trên màn hình thanh toán.</li>
            </ol>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950"><strong>Bảo mật:</strong> Không gửi Merchant Secret/IPN key qua chat, email hoặc ảnh chụp màn hình. Dùng Sandbox riêng với Production; chỉ nhập khóa trên máy chủ được bảo vệ, giới hạn quyền truy cập, bật HTTPS cho callback và thay khóa ngay nếu nghi bị lộ. Không nhập mật khẩu ngân hàng hoặc mã OTP vào BidaFlow.</div>
          </section>
        </div>
      </details>
    </div>
  </main>;
}
