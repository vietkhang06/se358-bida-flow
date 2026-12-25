"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */

import * as React from "react";
import Image from "next/image";
import {
  Activity, AlertTriangle, Archive, BarChart3, CalendarClock, Check,
  CircleDollarSign, ClipboardList, Clock3, Coffee, CreditCard, DoorOpen, History,
  LockKeyhole, LogOut, PackagePlus, Pause, Pencil, Play, Plus,
  ReceiptText, RefreshCw, Search, Settings2, ShieldCheck, Sparkles,
  Table2, TimerReset, UserRound, UsersRound, Warehouse, WifiOff, Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel,
  SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider,
  SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Toaster } from "@/components/ui/sonner";
import { ReportsView, type ReportFilterValue } from "@/components/reports-view";
import { BidaFlowMark } from "@/components/brand-logo";
import { InvoiceReceiptDialog } from "@/components/invoice-receipt";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import board from "./table-map.module.css";
import { ProductImages } from "@/components/product-images";
import { InvoicePaymentDialog } from "@/components/invoice-payment-dialog";
import { isUncertainPaymentError, paymentChannelLabel } from "@/lib/payment-intent";
import {
  actionPayloadSchemas,
  type ActionName,
  type ActionSuccessResponse,
  type ActionWirePayload,
  type INVENTORY_MOVE_TYPES,
  type INVOICE_ADJUSTMENT_TYPES,
  type ORDER_ITEM_STATUSES,
  type PRODUCT_KINDS,
  type RESERVATION_SAVE_STATUSES,
  type TABLE_STATUSES,
  type USER_STATUSES,
} from "@/lib/action-contract";
import {
  ApiRequestError,
  classifySyncError,
  createLatestSyncGuard,
  LIVE_POLL_INTERVAL_MS,
  type SyncState,
} from "@/lib/live-sync";
import { cn } from "@/lib/utils";
import { MoneyInput } from "@/components/money-input";
import { toThousands, toVnd } from "@/lib/money-input";
import { MAX_AVATAR_BYTES, MAX_AVATAR_LABEL, MAX_STORED_AVATAR_BYTES } from "@/lib/avatar";

declare global {
  interface Document {
    readonly modelContext?: {
      registerTool: (tool: {
        name: string; title?: string; description: string; inputSchema: object;
        annotations?: { readOnlyHint?: boolean; untrustedContentHint?: boolean };
        execute: (input: unknown) => unknown | Promise<unknown>;
      }, options?: { signal?: AbortSignal }) => void | Promise<void>;
    };
  }
}

type Row = Record<string, any>;
type User = { id: string; email: string; fullName: string; phone?: string | null; roleCode: string; roleName: string; permissions: string[] };
type AppData = Record<string, any> & { user: User; summary: Row };
type Option = { value: string; label: string };
type Field = {
  key: string; label: string; type?: "text" | "email" | "password" | "number" | "money" | "select" | "textarea" | "datetime-local" | "date" | "color";
  options?: Option[]; placeholder?: string; required?: boolean; min?: number; step?: number; value?: string | number | null;
};
type FormValue = string | number;
type FormValues = Record<string, FormValue>;
type FormConfig = { title: string; description?: string; submitLabel?: string; fields: Field[]; onSubmit: (values: FormValues) => Promise<void> };
type RunAction = <A extends ActionName>(action: A, payload: ActionWirePayload<A>, refresh?: boolean) => Promise<any>;

const formString = (values: FormValues, key: string) => String(values[key] ?? "");
const formOptional = (values: FormValues, key: string): string | null => {
  const raw = String(values[key] ?? "").trim();
  return raw ? raw : null;
};
const formId = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

const money = (amount: unknown) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(Number(amount ?? 0));
const dateTime = (value: unknown) => value ? new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(String(value))) : "-";
const localInput = (value?: string | null) => value ? new Date(new Date(value).getTime() - new Date(value).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";

const playingDuration = (session: Row) => {
  const delta = session.status === "ACTIVE" ? Math.max(0, (Date.now() - Date.parse(session.sampled_at)) / 1000) : 0;
  const seconds = Math.floor(Number(session.billable_seconds ?? 0) + delta);
  return [Math.floor(seconds / 3600), Math.floor(seconds % 3600 / 60), seconds % 60].map((v) => String(v).padStart(2, "0")).join(":");
};

const STATUS: Record<string, { label: string; className: string }> = {
  AVAILABLE: { label: "Sẵn sàng", className: "bg-[#eaf3ed] text-[#2c7256] border-[#cde0d1]" },
  PLAYING: { label: "Đang chơi", className: "bg-[#dcebe2] text-[#1d6348] border-[#b8d4c3]" },
  RESERVED: { label: "Đã đặt", className: "bg-[#fcf0e5] text-[#a66346] border-[#efd2bd]" },
  MAINTENANCE: { label: "Bảo trì", className: "bg-[#f0f2ed] text-[#617068] border-[#dce1d8]" },
  ACTIVE: { label: "Đang chạy", className: "bg-[#dcebe2] text-[#1d6348]" },
  PAUSED: { label: "Tạm dừng", className: "bg-amber-100 text-amber-800" },
  CLOSED: { label: "Đã kết thúc", className: "bg-slate-100 text-slate-700" },
  PENDING: { label: "Chờ xác nhận", className: "bg-amber-100 text-amber-800" },
  CONFIRMED: { label: "Đã xác nhận", className: "bg-sky-100 text-sky-800" },
  SEATED: { label: "Đã nhận bàn", className: "bg-emerald-100 text-emerald-800" },
  CANCELLED: { label: "Đã hủy", className: "bg-rose-100 text-rose-700" },
  NO_SHOW: { label: "Không đến", className: "bg-slate-100 text-slate-700" },
  ISSUED: { label: "Chờ thanh toán", className: "bg-amber-100 text-amber-800" },
  PAID: { label: "Đã thanh toán", className: "bg-emerald-100 text-emerald-800" },
  COMPLETED: { label: "Hoàn thành", className: "bg-emerald-100 text-emerald-800" },
  OPEN: { label: "Đang mở", className: "bg-emerald-100 text-emerald-800" },
  LOCKED: { label: "Đã khóa", className: "bg-rose-100 text-rose-700" },
};

function StatusBadge({ value }: { value: string }) {
  const status = STATUS[value] ?? { label: value, className: "bg-slate-100 text-slate-700" };
  return <Badge variant="outline" className={cn("font-medium", status.className)}>{status.label}</Badge>;
}

async function requestJson(url: string, options?: RequestInit): Promise<any> {
  const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(options?.headers ?? {}) } });
  const json = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!response.ok) throw new ApiRequestError(json.error || "Không thể hoàn tất yêu cầu.", response.status, typeof json.code === "string" ? json.code : undefined);
  return json;
}

// React Strict Mode can mount this effect twice in local development. Share the
// single background sweep across effect instances so both mounts do not race D1.
let reservationExpirySweep: Promise<any> | null = null;
function requestReservationExpirySweep(): Promise<any> {
  if (!reservationExpirySweep) {
    reservationExpirySweep = requestJson("/api/reservations/expire", { method: "POST", body: "{}" })
      .finally(() => { reservationExpirySweep = null; });
  }
  return reservationExpirySweep;
}

function AuthScreen({ initialized, onSuccess }: { initialized: boolean; onSuccess: () => void }) {
  const [mode, setMode] = React.useState<"login" | "register">(initialized ? "login" : "register");
  const [busy, setBusy] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState("");
  const [form, setForm] = React.useState({ fullName: "", email: "", password: "", setupCode: "", invitationCode: "" });
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setErrorMessage(""); setBusy(true);
    try {
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const payload = mode === "login" ? { identity: form.email, password: form.password } : form;
      await requestJson(path, { method: "POST", body: JSON.stringify(payload) });
      toast.success(mode === "login" ? "Đăng nhập thành công" : "Tài khoản đã sẵn sàng"); onSuccess();
    } catch (error) { setErrorMessage(error instanceof TypeError ? "Không thể kết nối máy chủ. Vui lòng thử lại." : error instanceof Error ? error.message : "Có lỗi xảy ra. Vui lòng thử lại."); }
    finally { setBusy(false); }
  };
  return (
    <main className="bf-auth min-h-screen text-[#202a25]">
      <div className="bf-auth-wave" aria-hidden="true" />
      <div className="bf-auth-layout">
        <section className="bf-auth-story" aria-label="Giới thiệu BidaFlow">
          <div className="bf-auth-ball-scene" aria-hidden="true">
            <span className="bf-auth-arc" /><span className="bf-auth-ball bf-auth-ball-ghost bf-auth-ball-ghost-one">9</span><span className="bf-auth-ball bf-auth-ball-ghost bf-auth-ball-ghost-two">9</span><span className="bf-auth-ball bf-auth-ball-ghost bf-auth-ball-ghost-three">9</span><span className="bf-auth-ball bf-auth-ball-main"><span>9</span></span>
          </div>
          <div className="bf-auth-brand"><Logo dark /><span>BidaFlow</span></div>
          <p className="bf-auth-eyebrow">Vận hành liền mạch</p>
          <h1>Nhìn rõ từng bàn.<br />Nắm chắc từng ca.</h1>
          <p className="bf-auth-intro">Một không gian làm việc thống nhất cho quản lý, thu ngân, phục vụ và nhân viên kho — từ lúc khách đặt bàn đến khi chốt doanh thu.</p>
          <div className="bf-auth-info" aria-label="Các chức năng chính">
            <div><strong>Bàn & đặt chỗ</strong><span>Theo dõi trạng thái bàn</span></div>
            <div><strong>Order & hóa đơn</strong><span>Phục vụ đến thanh toán</span></div>
            <div><strong>Kho & báo cáo</strong><span>Quản lý vận hành</span></div>
          </div>
        </section>
        <Card className="bf-auth-card">
          <CardHeader className="bf-auth-card-header">
            <div className="bf-auth-mobile-brand"><Logo dark /><span>BidaFlow</span></div>
            <div><h2 className="bf-auth-card-title">{mode === "login" ? "Chào mừng trở lại" : initialized ? "Tham gia đội ngũ" : "Thiết lập hệ thống"}</h2>
            <CardDescription className="bf-auth-card-description">{mode === "login" ? initialized ? "Đăng nhập bằng tài khoản nội bộ của quán." : "Dữ liệu local này chưa có tài khoản quản trị. Hãy tạo tài khoản đầu tiên trước khi đăng nhập." : initialized ? "Dùng mã mời do quản lý cung cấp." : "Tạo tài khoản quản trị đầu tiên để bắt đầu."}</CardDescription></div>
          </CardHeader>
          <CardContent className="bf-auth-card-content">
            <form onSubmit={submit} className={cn("bf-auth-form", mode === "register" && "bf-auth-form-register")} aria-busy={busy}>
              {mode === "register" && <FieldInput label="Họ và tên" value={form.fullName} onChange={(fullName) => setForm({ ...form, fullName })} placeholder="Nguyễn Minh Anh" />}
              <FieldInput label={mode === "login" ? "Email hoặc tên đăng nhập" : "Email"} type={mode === "login" ? "text" : "email"} value={form.email} onChange={(email) => setForm({ ...form, email })} placeholder="ban@quanbida.vn" />
              <FieldInput label="Mật khẩu" type="password" value={form.password} onChange={(password) => setForm({ ...form, password })} placeholder={mode === "register" ? "Tối thiểu 10 ký tự mạnh" : "Nhập mật khẩu"} />
              {mode === "register" && <FieldInput label={initialized ? "Mã mời" : "Mã thiết lập ban đầu"} type="password" value={initialized ? form.invitationCode : form.setupCode} onChange={(next) => setForm(initialized ? { ...form, invitationCode: next } : { ...form, setupCode: next })} placeholder={initialized ? "Mã dùng một lần" : "Mã cấu hình triển khai"} />}
              {errorMessage && <p className="bf-auth-error" role="alert">{errorMessage}</p>}
              <Button className="bf-auth-submit" disabled={busy}>{busy && <RefreshCw className="animate-spin" aria-hidden="true" />}{busy ? "Đang xử lý..." : mode === "login" ? "Đăng nhập" : "Tạo tài khoản"}</Button>
              <div className="bf-auth-switch">{mode === "login" ? initialized ? "Đã có mã mời? " : "Chưa thiết lập hệ thống? " : "Đã có tài khoản? "}<button type="button" onClick={() => { setErrorMessage(""); setMode(mode === "login" ? "register" : "login"); }}>{mode === "login" ? initialized ? "Đăng ký" : "Tạo tài khoản quản trị" : "Đăng nhập"}</button></div>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

function FieldInput({ label, value, onChange, type = "text", placeholder }: { label: string; value: string; onChange: (value: string) => void; type?: string; placeholder?: string }) {
  const inputId = React.useId();
  return <div className="space-y-2"><Label htmlFor={inputId}>{label}</Label><Input id={inputId} required type={type} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="h-11 rounded-xl" /></div>;
}

function Logo({ dark = false }: { dark?: boolean }) {
  return <BidaFlowMark variant={dark ? "dark" : "light"} />;
}

function QuickForm({ config, onClose, returnFocusRef }: { config: FormConfig | null; onClose: () => void; returnFocusRef: React.RefObject<HTMLElement | null> }) {
  return <Dialog open={Boolean(config)} onOpenChange={(open) => !open && onClose()}><DialogContent className="max-h-[88vh] overflow-y-auto rounded-2xl sm:max-w-xl" onCloseAutoFocus={(event) => {
    // These shared forms are opened imperatively, without a Radix DialogTrigger.
    event.preventDefault();
    const target = returnFocusRef.current;
    if (target?.isConnected) target.focus({ preventScroll: true });
    else document.getElementById("main-content")?.focus({ preventScroll: true });
  }}>
    {config && <QuickFormBody key={`${config.title}-${config.fields.map((field) => field.key).join("-")}`} config={config} onClose={onClose} />}
  </DialogContent></Dialog>;
}

function QuickFormBody({ config, onClose }: { config: FormConfig; onClose: () => void }) {
  const [values, setValues] = React.useState<FormValues>(() => Object.fromEntries(config.fields.map((field) => [field.key, field.type === "money" ? toThousands(field.value) : field.value ?? ""])));
  const [busy, setBusy] = React.useState(false);
  const inFlightRef = React.useRef(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    try {
      const payload = { ...values };
      for (const field of config.fields) {
        if (field.type === "money" && values[field.key] !== "") payload[field.key] = toVnd(values[field.key]);
      }
      await config.onSubmit(payload);
      onClose();
    } catch { /* toast handled upstream */ } finally { inFlightRef.current = false; setBusy(false); }
  };
  return <form onSubmit={submit} className="space-y-5"><DialogHeader><DialogTitle>{config.title}</DialogTitle>{config.description && <DialogDescription>{config.description}</DialogDescription>}</DialogHeader>
      <div className="grid gap-4 sm:grid-cols-2">{config.fields.map((field) => <div key={field.key} className={cn("min-w-0 space-y-2", field.type === "textarea" && "sm:col-span-2")}><Label htmlFor={`field-${field.key}`}>{field.label}</Label>
        {field.type === "select" ? <NativeSelect id={`field-${field.key}`} required={field.required} disabled={busy} value={String(values[field.key] ?? "")} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} wrapperClassName="w-full min-w-0 max-w-full" className="w-full"><NativeSelectOption value="">Chọn...</NativeSelectOption>{field.options?.map((option) => <NativeSelectOption key={option.value} value={option.value}>{option.label}</NativeSelectOption>)}</NativeSelect>
        : field.type === "money" ? <MoneyInput id={`field-${field.key}`} required={field.required} disabled={busy}
          min={field.min} value={String(values[field.key] ?? "")}
          onChange={(text) => setValues({ ...values, [field.key]: text })} />
        : field.type === "textarea" ? <Textarea id={`field-${field.key}`} disabled={busy} value={String(values[field.key] ?? "")} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} placeholder={field.placeholder} />
        : <Input id={`field-${field.key}`} required={field.required} disabled={busy} type={field.type ?? "text"} min={field.min} step={field.step} value={String(values[field.key] ?? "")} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} placeholder={field.placeholder} />}</div>)}</div>
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Hủy</Button><Button disabled={busy}>{busy && <RefreshCw className="animate-spin" />}{config.submitLabel ?? "Lưu"}</Button></DialogFooter>
    </form>;
}

export function BidaFlowApp() {
  const [auth, setAuth] = React.useState<{ initialized: boolean; user: User | null } | null>(null);
  const [data, setData] = React.useState<AppData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [page, setPage] = React.useState("tables");
  const [form, setForm] = React.useState<FormConfig | null>(null);
  const formOpenerRef = React.useRef<HTMLElement | null>(null);
  const openForm = React.useCallback((nextForm: FormConfig) => {
    formOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setForm(nextForm);
  }, []);
  const [reportFilter, setReportFilter] = React.useState<ReportFilterValue | null>(null);
  const reportFilterRef = React.useRef<ReportFilterValue | null>(null);
  const reportFilterRequestRef = React.useRef(0);
  const [bootError, setBootError] = React.useState<string | null>(null);
  const [syncState, setSyncState] = React.useState<SyncState>("idle");
  const [syncError, setSyncError] = React.useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = React.useState<string | null>(null);
  const [logoutWarning, setLogoutWarning] = React.useState<string | null>(null);
  const [logoutBusy, setLogoutBusy] = React.useState(false);
  const sessionEpochRef = React.useRef(0);
  const inFlightActionsRef = React.useRef(new Set<string>());
  const [syncGuard] = React.useState(() => createLatestSyncGuard());
  const loadData = React.useCallback(async function loadData(force = false, overrideFilter?: ReportFilterValue | null) {
    const epoch = sessionEpochRef.current;
    const token = syncGuard.begin(force);
    if (!token) return;
    setSyncState("syncing");
    try {
      const activeFilter = overrideFilter !== undefined ? overrideFilter : reportFilterRef.current;
      const params = activeFilter
        ? `?reportFrom=${encodeURIComponent(activeFilter.from)}&reportTo=${encodeURIComponent(activeFilter.to)}&reportTz=${encodeURIComponent(activeFilter.tz)}`
        : "";
      const next = await requestJson(`/api/app${params}`, { signal: token.signal, cache: "no-store" });
      if (epoch !== sessionEpochRef.current || !syncGuard.isCurrent(token.seq)) return;
      if (activeFilter && (next.reportMeta?.from !== activeFilter.from || next.reportMeta?.to !== activeFilter.to || next.reportMeta?.timezone !== activeFilter.tz)) {
        throw new Error("Dữ liệu báo cáo không khớp với bộ lọc đã chọn.");
      }
      setData(next);
      setReportFilter(activeFilter);
      setBootError(null);
      setSyncError(null);
      setSyncState("idle");
      setLastSyncedAt(String(next.summary?.snapshot_at ?? new Date().toISOString()));
      setAuth((current) => current ? { ...current, user: next.user } : { initialized: true, user: next.user });
    } catch (error) {
      if (epoch !== sessionEpochRef.current) return;
      const classified = classifySyncError(error, typeof navigator === "undefined" ? true : navigator.onLine);
      if (classified.kind === "abort") return;
      if (classified.kind === "unauthorized") {
        sessionEpochRef.current += 1;
        syncGuard.invalidate();
        setForm(null);
        reportFilterRef.current = null;
        setReportFilter(null);
        setData(null);
        setSyncError(null);
        setSyncState("idle");
        setLastSyncedAt(null);
        setPage("tables");
        setAuth((current) => ({ initialized: current?.initialized ?? true, user: null }));
        toast.error(classified.message);
        return;
      }
      if (!syncGuard.isCurrent(token.seq)) return;
      setSyncState(classified.kind === "offline" ? "offline" : "error");
      setSyncError(classified.message);
      throw error;
    } finally {
      if (syncGuard.finish(token.seq) && epoch === sessionEpochRef.current &&
        document.visibilityState === "visible" && navigator.onLine !== false) {
        void loadData(false).catch(() => undefined);
      }
    }
  }, [syncGuard]);
  const applyReportFilter = React.useCallback(async (nextFilter: ReportFilterValue | null) => {
    const previousFilter = reportFilterRef.current;
    const requestId = ++reportFilterRequestRef.current;
    reportFilterRef.current = nextFilter;
    try {
      await loadData(true, nextFilter);
    } catch (error) {
      if (requestId === reportFilterRequestRef.current) {
        reportFilterRef.current = previousFilter;
        syncGuard.invalidate();
      }
      throw error;
    }
  }, [loadData, syncGuard]);
  const loadAuth = React.useCallback(async () => {
    const epoch = sessionEpochRef.current;
    setLoading(true);
    setBootError(null);
    try {
      const next = await requestJson("/api/auth/status", { cache: "no-store" });
      if (epoch !== sessionEpochRef.current) return;
      setAuth(next);
      if (next.user) {
        try {
          await loadData(true);
        } catch (error) {
          if (epoch !== sessionEpochRef.current) return;
          const classified = classifySyncError(error, typeof navigator === "undefined" ? true : navigator.onLine);
          if (classified.kind !== "abort" && classified.kind !== "unauthorized") {
            setBootError(classified.message);
          }
        }
      }
    } catch (error) {
      if (epoch !== sessionEpochRef.current) return;
      const classified = classifySyncError(error, typeof navigator === "undefined" ? true : navigator.onLine);
      setBootError(classified.kind === "abort" ? "Đã hủy kết nối." : classified.message);
      toast.error(error instanceof Error ? error.message : "Không thể kết nối hệ thống");
    } finally {
      if (epoch === sessionEpochRef.current) setLoading(false);
    }
  }, [loadData]);
  React.useEffect(() => { queueMicrotask(() => { void loadAuth(); }); return () => syncGuard.invalidate(); }, [loadAuth, syncGuard]);
  React.useEffect(() => {
    if (!auth?.user) return;
    const poll = () => {
      if (document.visibilityState === "visible" && (typeof navigator === "undefined" || navigator.onLine !== false)) {
        void loadData(false).catch(() => undefined);
      }
    };
    const timer = window.setInterval(poll, LIVE_POLL_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadData(false).catch(() => undefined);
    };
    const onFocus = () => { void loadData(false).catch(() => undefined); };
    const onOnline = () => { void loadData(true).catch(() => undefined); };
    const onOffline = () => {
      setSyncState("offline");
      setSyncError("Mất kết nối mạng. Đang hiển thị dữ liệu gần nhất.");
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [auth?.user, loadData]);
  const currentUserId = auth?.user?.id ?? null;
  const canExpireReservations = Boolean(auth?.user && (auth.user.roleCode === "ADMIN" || auth.user.permissions.some((permission) => permission === "RESERVATIONS_MANAGE" || permission === "SESSIONS_MANAGE")));
  React.useEffect(() => {
    if (!currentUserId || !canExpireReservations) return;
    let active = true;
    let inFlight = false;
    const sweep = async () => {
      if (!active || inFlight || document.visibilityState !== "visible" || navigator.onLine === false) return;
      inFlight = true;
      try {
        const response = await requestReservationExpirySweep();
        if (!active) return;
        const expired = (response.data?.expired ?? []) as Array<{ code: string; table_name: string }>;
        if (expired.length) {
          const examples = expired.slice(0, 4).map((reservation) => `${reservation.code} · ${reservation.table_name}`).join(", ");
          toast.warning(`${expired.length} lịch đặt đã tự hủy do quá giờ hẹn 10 phút`, {
            description: `${examples}${expired.length > 4 ? ", …" : ""}. Bàn đã được trả về trạng thái sẵn sàng.`,
            duration: 10000,
          });
          await loadData(true).catch(() => undefined);
        }
      } catch {
        // The normal sync indicator handles connection failures; a background sweep must not interrupt cashier work.
      } finally {
        inFlight = false;
      }
    };
    void sweep();
    const timer = window.setInterval(() => { void sweep(); }, 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") void sweep(); };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [currentUserId, canExpireReservations, loadData]);
  const run = React.useCallback(async <A extends ActionName>(action: A, payload: ActionWirePayload<A>, refresh = true): Promise<any> => {
    const actionKey = `${action}:${JSON.stringify(payload)}`;
    if (inFlightActionsRef.current.has(actionKey)) {
      toast.info("Thao tác đang được xử lý, vui lòng chờ...");
      return undefined;
    }
    inFlightActionsRef.current.add(actionKey);
    const epoch = sessionEpochRef.current;
    try {
      const response = await requestJson("/api/action", { method: "POST", body: JSON.stringify({ action, payload }) }) as ActionSuccessResponse;
      if (epoch !== sessionEpochRef.current) return response.data;
      if (refresh) {
        await loadData(true).catch(() => {
          if (epoch === sessionEpochRef.current) {
            toast.warning("Đã ghi nhận trên máy chủ nhưng chưa tải lại được giao diện. Vui lòng bấm làm mới.");
          }
        });
      }
      if (epoch === sessionEpochRef.current) {
        if (action === "invoice.pay" && (response.data as Row | null)?.deduplicated) {
          toast.info("Giao dịch đã được ghi nhận trước đó (chống thu trùng).");
        } else {
          toast.success("Đã cập nhật");
        }
      }
      return response.data;
    } catch (error) {
      if (epoch === sessionEpochRef.current) {
        if (isUncertainPaymentError(error) || (error instanceof ApiRequestError && error.status === 409)) {
          void loadData(true).catch(() => undefined);
        }
        toast.error(error instanceof Error ? error.message : "Không thể hoàn tất thao tác");
      }
      throw error;
    } finally {
      inFlightActionsRef.current.delete(actionKey);
    }
  }, [loadData]);
  React.useEffect(() => {
    if (!auth?.user || !data || !document.modelContext?.registerTool) return;
    const lifecycle = new AbortController();
    const register = document.modelContext.registerTool.bind(document.modelContext);
    const canTool = (permission: string) => auth.user?.roleCode === "ADMIN" || Boolean(auth.user?.permissions.includes(permission));
    const tools: Array<{
      name: string; title: string; description: string; inputSchema: object;
      annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
      execute: (input: unknown) => Promise<unknown>;
    }> = [
      {
        name: "refresh_bidaflow_dashboard", title: "Làm mới BidaFlow", description: "Tải lại dữ liệu vận hành mới nhất và trả về chỉ số tổng quan.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, untrustedContentHint: false },
        execute: async () => {
          if (lifecycle.signal.aborted) throw new Error("Phiên làm việc đã kết thúc.");
          await loadData(true);
          return { status: "refreshed" };
        },
      },
    ];
    if (canTool("SESSIONS_MANAGE")) {
      tools.push({
        name: "start_billiards_session", title: "Mở bàn bida", description: "Bắt đầu phiên chơi thật cho một bàn đang sẵn sàng.",
        inputSchema: { type: "object", properties: { tableId: { type: "string" }, customerId: { type: "string" }, notes: { type: "string" } }, required: ["tableId"], additionalProperties: false },
        annotations: { readOnlyHint: false, untrustedContentHint: false },
        execute: async (input: unknown) => {
          if (lifecycle.signal.aborted || !canTool("SESSIONS_MANAGE")) throw new Error("Bạn không có quyền mở bàn.");
          const parsed = actionPayloadSchemas["session.start"].safeParse(input);
          if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "tableId là bắt buộc");
          const response = await run("session.start", parsed.data);
          return { status: "started", sessionId: response?.sessionId };
        },
      });
    }
    if (canTool("RESERVATIONS_MANAGE")) {
      tools.push({
        name: "create_billiards_reservation", title: "Tạo lịch đặt bàn", description: "Tạo lịch đặt thật sau khi kiểm tra xung đột bàn và thời gian.",
        inputSchema: { type: "object", properties: { tableId: { type: "string" }, customerName: { type: "string" }, customerPhone: { type: "string" }, startsAt: { type: "string" }, endsAt: { type: "string" }, guestCount: { type: "number" } }, required: ["tableId", "customerName", "customerPhone", "startsAt", "endsAt"], additionalProperties: false },
        annotations: { readOnlyHint: false, untrustedContentHint: false },
        execute: async (input: unknown) => {
          if (lifecycle.signal.aborted || !canTool("RESERVATIONS_MANAGE")) throw new Error("Bạn không có quyền tạo lịch đặt.");
          const raw = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
          const parsed = actionPayloadSchemas["reservation.save"].safeParse({ ...raw, status: "PENDING" });
          if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Dữ liệu đặt bàn không hợp lệ");
          await run("reservation.save", parsed.data);
          return { status: "created" };
        },
      });
    }
    tools.forEach((tool) => { try { void Promise.resolve(register(tool, { signal: lifecycle.signal })).catch(() => undefined); } catch { /* unsupported implementation */ } });
    return () => lifecycle.abort();
  }, [auth?.user, data, loadData, run]);
  const verifyLogoutSession = React.useCallback(async () => {
    setLogoutBusy(true);
    try {
      const status = await requestJson("/api/auth/status", { cache: "no-store" });
      if (!status?.user) {
        setLogoutWarning(null);
        setAuth({ initialized: Boolean(status?.initialized ?? true), user: null });
        toast.success("Đã xác nhận đăng xuất.");
        return;
      }
      setLogoutWarning("Phiên đăng nhập trên máy chủ vẫn còn hiệu lực. Vui lòng thử đăng xuất lại.");
      toast.error("Phiên trên máy chủ vẫn chưa được thu hồi.");
    } catch {
      setLogoutWarning("Chưa xác nhận được đăng xuất. Vui lòng kiểm tra kết nối và thử lại hoặc xác minh phiên.");
      toast.error("Chưa xác nhận được đăng xuất.");
    } finally {
      setLogoutBusy(false);
    }
  }, []);
  const logout = React.useCallback(async () => {
    sessionEpochRef.current += 1;
    syncGuard.invalidate();
    setForm(null);
    reportFilterRef.current = null;
    setReportFilter(null);
    setData(null);
    setSyncError(null);
    setSyncState("idle");
    setLastSyncedAt(null);
    setPage("tables");
    setLogoutBusy(true);
    try {
      await requestJson("/api/auth/logout", { method: "POST", body: "{}" });
      setLogoutWarning(null);
      setAuth({ initialized: true, user: null });
      toast.success("Đã đăng xuất.");
    } catch {
      await verifyLogoutSession();
    } finally {
      setLogoutBusy(false);
    }
  }, [syncGuard, verifyLogoutSession]);
  if (loading) return <LoadingScreen />;
  if (logoutWarning) return <><LogoutVerifyScreen message={logoutWarning} busy={logoutBusy} onRetry={() => void logout()} onVerify={() => void verifyLogoutSession()} /><Toaster richColors /></>;
  if (bootError && !data) return <><ConnectionErrorScreen message={bootError} onRetry={() => void loadAuth()} /><Toaster richColors /></>;
  if (!auth?.user) return <><AuthScreen initialized={auth?.initialized ?? false} onSuccess={() => { sessionEpochRef.current += 1; setLogoutWarning(null); void loadAuth(); }} /><Toaster richColors /></>;
  if (!data) return <LoadingScreen />;
  return <SidebarProvider className="bf-shell"><AppShell data={data} page={page} setPage={setPage} run={run} openForm={openForm} reload={() => loadData(true).catch(() => undefined)} logout={logout} syncState={syncState} syncError={syncError} lastSyncedAt={lastSyncedAt} reportFilter={reportFilter} applyReportFilter={applyReportFilter} /><QuickForm config={form} onClose={() => setForm(null)} returnFocusRef={formOpenerRef} /><Toaster richColors /></SidebarProvider>;
}

function LoadingScreen() {
  return <div className="grid min-h-screen place-items-center bg-[#f2f6f4]"><div className="space-y-4 text-center"><Logo dark /><div className="flex items-center gap-2 text-sm text-slate-500"><RefreshCw className="size-4 animate-spin" />Đang chuẩn bị không gian làm việc...</div></div></div>;
}

function ConnectionErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="grid min-h-screen place-items-center bg-[#f2f6f4] p-6"><Card className="max-w-md text-center"><CardHeader><div className="mx-auto mb-2 grid size-12 place-items-center rounded-2xl bg-rose-50 text-rose-600"><WifiOff className="size-6" /></div><CardTitle>Không thể kết nối máy chủ</CardTitle><CardDescription>{message}</CardDescription></CardHeader><CardContent><Button onClick={onRetry}><RefreshCw />Thử kết nối lại</Button></CardContent></Card></div>;
}

function LogoutVerifyScreen({ message, busy, onRetry, onVerify }: { message: string; busy: boolean; onRetry: () => void; onVerify: () => void }) {
  return <div className="grid min-h-screen place-items-center bg-[#f2f6f4] p-6"><Card className="max-w-md text-center"><CardHeader><div className="mx-auto mb-2 grid size-12 place-items-center rounded-2xl bg-amber-50 text-amber-700"><AlertTriangle className="size-6" /></div><CardTitle>Chưa xác nhận được đăng xuất</CardTitle><CardDescription>{message}</CardDescription></CardHeader><CardContent className="flex flex-wrap justify-center gap-2"><Button disabled={busy} onClick={onRetry}>{busy && <RefreshCw className="animate-spin" />}Thử đăng xuất lại</Button><Button disabled={busy} variant="outline" onClick={onVerify}>Xác minh phiên</Button></CardContent></Card></div>;
}

type Checkout = { sessionId: string; invoiceId: string };
type ShellProps = { checkout?: Checkout | null; onCheckout?: (target: Checkout | null) => void; data: AppData; page: string; setPage: (page: string) => void; run: RunAction; openForm: (form: FormConfig) => void; reload: () => Promise<void>; logout: () => Promise<void>; syncState?: SyncState; syncError?: string | null; lastSyncedAt?: string | null; reportFilter?: ReportFilterValue | null; applyReportFilter?: (next: ReportFilterValue | null) => Promise<void>; avatarVersion?: number; onAvatarUpdated?: () => void };

function AvatarFace({ name, version = 0, className = "size-9" }: { name: string; version?: number; className?: string }) {
  const [loadedVersion, setLoadedVersion] = React.useState<number | null>(null);
  return <span className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-[#dceade] font-bold text-[#1d6348]", className)} aria-label={`Ảnh đại diện của ${name}`}><span aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span><Image unoptimized loading="eager" src={`/api/profile/avatar?v=${version}`} alt="" width={80} height={80} className={cn("absolute inset-0 size-full object-cover", loadedVersion !== version && "opacity-0")} onLoad={() => setLoadedVersion(version)} onError={() => setLoadedVersion(null)} /></span>;
}

function AppShell(props: ShellProps) {
  const [checkout, setCheckout] = React.useState<Checkout | null>(null);
  const { setOpenMobile } = useSidebar();
  const [avatarVersion, setAvatarVersion] = React.useState(0);
  const [confirmLogout, setConfirmLogout] = React.useState(false);
  const permission = (code: string) => props.data.user.roleCode === "ADMIN" || props.data.user.permissions.includes(code);
  const nav = [
    { id: "tables", label: "Sơ đồ bàn", icon: Table2, show: permission("TABLES_VIEW") },
    { id: "reservations", label: "Đặt bàn", icon: CalendarClock, show: permission("RESERVATIONS_MANAGE") || permission("SESSIONS_MANAGE") },
    { id: "orders", label: "Order & phục vụ", icon: Coffee, show: permission("ORDERS_MANAGE") },
    { id: "customers", label: "Khách hàng", icon: UsersRound, show: permission("CUSTOMERS_MANAGE") || permission("MEMBERSHIPS_MANAGE") },
    { id: "billing", label: "Hóa đơn", icon: ReceiptText, show: permission("INVOICES_VIEW") },
    { id: "inventory", label: "Kho hàng", icon: Warehouse, show: permission("INVENTORY_MANAGE") },
    { id: "shifts", label: "Ca làm việc", icon: Clock3, show: permission("SHIFTS_MANAGE") || permission("SHIFTS_HISTORY") },
    { id: "reports", label: "Báo cáo", icon: BarChart3, show: permission("REPORTS_VIEW") },
    { id: "admin", label: "Quản trị", icon: Settings2, show: permission("USERS_MANAGE") || permission("ROLES_MANAGE") || permission("TABLES_MANAGE") || permission("PRICES_MANAGE") || permission("PRODUCTS_MANAGE") || permission("MEMBERSHIPS_MANAGE") },
    { id: "audit", label: "Nhật ký", icon: History, show: permission("AUDIT_VIEW") },
    { id: "profile", label: "Hồ sơ", icon: UserRound, show: true },
  ].filter((item) => item.show);
  const current = nav.find((item) => item.id === props.page) ?? nav[0];
  const selectPage = (id: string) => { setCheckout(null); props.setPage(id); setOpenMobile(false); };
  return <>
    <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-[#0b6b55] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:shadow-lg">Bỏ qua đến nội dung chính</a>
    <Sidebar collapsible="icon" className="border-r border-[#e8e8df] bg-[#fffefa] text-[#263b31] md:w-[264px]"><SidebarHeader className="px-5 pb-8 pt-7"><div className="flex items-center gap-3"><Logo dark /><div className="min-w-0 group-data-[collapsible=icon]:hidden"><p className="font-display text-lg font-extrabold tracking-tight text-[#254c36]">BidaFlow</p><p className="text-[10px] font-semibold uppercase tracking-[.16em] text-[#536358]">Quản lý vận hành</p></div></div></SidebarHeader>
      <SidebarContent><SidebarGroup className="px-3"><SidebarGroupLabel className="mb-2 px-3 text-[10px] font-bold uppercase tracking-wider text-[#536358]">Không gian làm việc</SidebarGroupLabel><SidebarGroupContent><SidebarMenu className="gap-1">{nav.map((item) => <SidebarMenuItem key={item.id}><SidebarMenuButton isActive={props.page === item.id} aria-current={props.page === item.id ? "page" : undefined} tooltip={item.label} onClick={() => selectPage(item.id)} className="rounded-xl px-3 text-[14px]"><item.icon className="size-[18px]" /><span>{item.label}</span></SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu></SidebarGroupContent></SidebarGroup></SidebarContent>
      <SidebarFooter className="gap-2 border-t border-[#e8e8df] p-3"><button onClick={() => selectPage("profile")} className="flex w-full items-center gap-3 rounded-xl border border-[#e8e8df] bg-[#f8faf6] p-2 text-left transition hover:bg-[#eaf3ed]"><AvatarFace name={props.data.user.fullName} version={avatarVersion} /><div className="min-w-0 group-data-[collapsible=icon]:hidden"><p className="truncate text-sm font-semibold">{props.data.user.fullName}</p><p className="truncate text-[11px] text-[#536358]">{props.data.user.roleName} · Xem hồ sơ</p></div></button><button onClick={() => setConfirmLogout(true)} className="flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm text-[#586b5d] hover:bg-[#eaf3ed] group-data-[collapsible=icon]:justify-center"><LogOut className="size-4" /><span className="group-data-[collapsible=icon]:hidden">Đăng xuất</span></button></SidebarFooter>
    </Sidebar>
    <SidebarInset id="main-content" tabIndex={-1} className="min-w-0 bg-[#fbfaf7]"><header className="sticky top-0 z-20 flex h-20 items-center gap-3 border-b border-[#e8e8df] bg-[#fffefa]/95 px-4 backdrop-blur-xl sm:px-8"><SidebarTrigger aria-label="Mở hoặc đóng thanh điều hướng" className="md:hidden" /><div className="min-w-0 flex-1"><span className="text-xs text-[#536358]">Không gian làm việc</span><h1 className="truncate text-sm font-semibold tracking-tight text-[#254c36]">{current.label}</h1></div><div className="ml-auto flex shrink-0 items-center gap-2">{props.data.user.roleCode === "ADMIN" && <a href="/payment-settings" className="rounded-lg border px-3 py-2 text-xs font-medium">Cấu hình thanh toán</a>}<LiveSyncIndicator syncState={props.syncState ?? "idle"} lastSyncedAt={props.lastSyncedAt ?? null} /><Button variant="ghost" size="icon" onClick={() => props.reload()} aria-label="Làm mới"><RefreshCw className={cn(props.syncState === "syncing" && "animate-spin")} /></Button><button onClick={() => selectPage("profile")} aria-label="Mở hồ sơ" className="rounded-full"><AvatarFace name={props.data.user.fullName} version={avatarVersion} /></button></div></header>
      <div className="soft-in mx-auto w-full max-w-[1530px] p-4 sm:p-6 lg:p-8">{(props.syncState === "offline" || props.syncState === "error") && props.syncError && <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"><div className="flex items-center gap-2">{props.syncState === "offline" ? <WifiOff className="size-4 text-rose-600" /> : <AlertTriangle className="size-4 text-amber-700" />}<span>{props.syncError}</span></div><Button size="sm" variant="outline" className="bg-white" onClick={() => props.reload()}><RefreshCw className="size-3.5" />Thử lại</Button></div>}<PageContent {...props} checkout={checkout} onCheckout={(target) => {
      setCheckout(target);
      if (target) props.setPage("billing");
    }} page={current.id} permission={permission} avatarVersion={avatarVersion} onAvatarUpdated={() => setAvatarVersion((version) => version + 1)} logout={async () => setConfirmLogout(true)} /></div>
    </SidebarInset>
    <Dialog open={confirmLogout} onOpenChange={setConfirmLogout}><DialogContent className="border-[#e8e8df] bg-[#fffefa]"><DialogHeader><DialogTitle>Đăng xuất khỏi BidaFlow?</DialogTitle><DialogDescription>Bạn sẽ trở về màn hình đăng nhập. Những thao tác chưa lưu sẽ bị mất.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setConfirmLogout(false)}>Ở lại</Button><Button onClick={() => { setConfirmLogout(false); void props.logout(); }}>Đăng xuất</Button></DialogFooter></DialogContent></Dialog>
  </>;
}

function PageContent(props: ShellProps & { permission: (code: string) => boolean }) {
  if (props.page === "tables") return <TablesView {...props} />;
  if (props.page === "reservations") return <ReservationsView {...props} />;
  if (props.page === "orders") return <OrdersView {...props} />;
  if (props.page === "customers") return <CustomersView {...props} />;
  if (props.page === "billing") return <BillingView {...props} />;
  if (props.page === "inventory") return <InventoryView {...props} />;
  if (props.page === "shifts") return <ShiftsView {...props} />;
  if (props.page === "reports") return <ReportsView report={props.data.report} reportMeta={props.data.reportMeta} activeFilter={props.reportFilter ?? null} onApplyFilter={props.applyReportFilter ?? (async () => {})} />;
  if (props.page === "admin") return <AdminView {...props} />;
  if (props.page === "audit") return <AuditView {...props} />;
  return <ProfileView {...props} />;
}

function SectionHeader({ title, description, actions }: { title: string; description: string; actions?: React.ReactNode }) {
  return <div className="mb-6 flex flex-wrap items-end justify-between gap-3"><div className="min-w-0 flex-1 basis-64"><h2 className="break-words text-[28px] font-semibold tracking-tight text-[#254c36]">{title}</h2><p className="mt-1 break-words text-sm text-muted-foreground">{description}</p></div>{actions && <div className="flex min-w-0 max-w-full flex-wrap gap-2">{actions}</div>}</div>;
}

function EmptyState({ icon: Icon = ClipboardList, title, description, action }: { icon?: React.ElementType; title: string; description: string; action?: React.ReactNode }) {
  return <div className="grid min-h-56 place-items-center rounded-2xl border border-dashed border-[#dce4d8] bg-[#fffefa] p-8 text-center"><div><div className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-[#eaf3ed] text-[#337762]"><Icon /></div><h3 className="font-semibold">{title}</h3><p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{description}</p>{action && <div className="mt-4">{action}</div>}</div></div>;
}

function LiveSyncIndicator({ syncState, lastSyncedAt }: { syncState: SyncState; lastSyncedAt: string | null }) {
  const timeLabel = lastSyncedAt
    ? new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(lastSyncedAt))
    : null;
  if (syncState === "offline") return <Badge variant="outline" className="border-rose-200 bg-rose-50 text-rose-700"><WifiOff className="mr-1 size-3" />Mất kết nối</Badge>;
  if (syncState === "error") return <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800"><AlertTriangle className="mr-1 size-3" />Lỗi đồng bộ</Badge>;
  if (syncState === "syncing") return <Badge variant="outline" className="border-sky-200 bg-sky-50 text-sky-700">Đang đồng bộ...</Badge>;
  return <Badge variant="outline" className="hidden bg-white text-emerald-800 sm:flex"><span className="mr-1.5 inline-block size-2 rounded-full bg-emerald-500" />Trực tiếp{timeLabel ? ` · ${timeLabel}` : ""}</Badge>;
}

function SummaryCards({ data }: { data: AppData }) {
  const tableCount = Number(data.summary.table_count ?? 0);
  const playingCount = Number(data.summary.playing_count ?? 0);
  const utilization = tableCount > 0 ? Math.round(playingCount / tableCount * 100) : 0;
  const cards = [
    { label: "Tỷ lệ bàn đang chơi", value: `${utilization}%`, sub: `${playingCount} / ${tableCount} bàn tại thời điểm này`, icon: Play },
    { label: "Lịch đặt hôm nay", value: data.summary.reservation_count ?? 0, sub: `${data.summary.open_orders_count ?? 0} order đang mở`, icon: CalendarClock },
    { label: "Doanh thu hôm nay", value: data.summary.today_revenue === undefined ? "—" : money(data.summary.today_revenue), sub: "Theo hóa đơn đã thanh toán", icon: CircleDollarSign },
    { label: "Hàng sắp hết", value: data.summary.low_stock_count ?? "—", sub: "Cần theo dõi tồn kho", icon: Archive },
  ];
  return <section className="bf-summary mb-8 rounded-2xl border border-[#e8e8df] bg-[#f4f6ed] p-5 sm:p-7"><p className="text-xs font-bold uppercase tracking-[.14em] text-[#337762]">Tổng quan trực tiếp</p><h2 className="mt-1 text-[28px] font-semibold tracking-tight text-[#254c36]">Không gian vận hành</h2><p className="mb-6 text-sm text-[#536358]">Một góc nhìn rõ ràng cho bàn chơi, lịch đặt và nhịp làm việc hôm nay.</p><div className="bf-summary-metrics grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{cards.map((card) => <div key={card.label} className="bf-summary-metric min-w-0 rounded-2xl border border-[#e8e8df] bg-[#fffefa] p-4 shadow-[0_8px_28px_rgba(48,70,57,.035)]"><div className="mb-4 grid size-9 place-items-center rounded-xl bg-[#eaf3ed] text-[#337762]"><card.icon className="size-4" /></div><p className="text-xs text-[#536358]">{card.label}</p><p className="mt-1 break-words font-display text-[26px] font-semibold tracking-tight text-[#254c36]">{card.value}</p><p className="mt-1 text-xs text-[#536358]">{card.sub}</p></div>)}</div></section>;
}

const itemLabels: Record<string, string> = { PENDING: "Mới gọi", PREPARING: "Đang làm", SERVED: "Đã phục vụ", CANCELLED: "Đã hủy" };

function TablesView(props: ShellProps) {
  const [area, setArea] = React.useState("all");
  const [query, setQuery] = React.useState("");
  const [, setTick] = React.useState(0);
  React.useEffect(() => { const timer = window.setInterval(() => setTick((tick) => tick + 1), 1000); return () => window.clearInterval(timer); }, []);
  const allowed = (permission: string) => props.data.user.roleCode === "ADMIN" || props.data.user.permissions.includes(permission);
  const canPause = allowed("SESSIONS_MANAGE") && ["ADMIN", "MANAGER", "CASHIER"].includes(props.data.user.roleCode);
  const [statusFilter, setStatusFilter] = React.useState("all");

  const activeSessions = (props.data.sessions as Row[]).filter((session) => ["ACTIVE", "PAUSED"].includes(session.status));
  const byTable = new Map(activeSessions.map(s => [s.table_id, s]));
  const stateOf = (t: Row) => byTable.get(t.id)?.status === "PAUSED" ? "PAUSED" : t.status;
  const scoped = (props.data.tables as Row[]).filter(t => (area === "all" || t.area_id === area)
    && `${t.name} ${t.code}`.toLowerCase().includes(query.trim().toLowerCase()));
  const tables = scoped.filter(t => statusFilter === "all" || stateOf(t) === statusFilter);
  const customerOptions = (props.data.customers as Row[]).map((customer) => ({ value: customer.id, label: `${customer.full_name}${customer.phone ? ` · ${customer.phone}` : ""}` }));
  const startSession = (table: Row) => props.openForm({ title: `Mở ${table.name}`, description: `Đơn giá hiện tại được chốt khi bắt đầu phiên.`, submitLabel: "Bắt đầu tính giờ", fields: [{ key: "customerId", label: "Khách hàng (không bắt buộc)", type: "select", options: customerOptions }, { key: "notes", label: "Ghi chú", type: "textarea" }], onSubmit: (values) => props.run("session.start", { tableId: String(table.id), customerId: formOptional(values, "customerId"), notes: formOptional(values, "notes") }) });
  const transfer = (session: Row) => props.openForm({ title: "Chuyển bàn", description: "Hệ thống chốt đoạn tính giờ tại bàn cũ và mở đoạn mới theo giá bàn đích.", submitLabel: "Chuyển bàn", fields: [{ key: "toTableId", label: "Bàn đích", type: "select", required: true, options: (props.data.tables as Row[]).filter((item) => item.status === "AVAILABLE" && item.id !== session.table_id).map((item) => ({ value: item.id, label: `${item.name} · ${item.type_name}` })) }, { key: "reason", label: "Lý do", type: "textarea" }], onSubmit: (values) => props.run("session.transfer", { sessionId: String(session.id), toTableId: formString(values, "toTableId"), reason: formOptional(values, "reason") }) });
  const addOrder = (session: Row) => props.openForm({ title: `Thêm món cho ${session.table_name}`, submitLabel: "Thêm vào order", fields: [{ key: "productId", label: "Sản phẩm / dịch vụ", type: "select", required: true, options: (props.data.products as Row[]).map((product) => ({ value: product.id, label: `${product.name} · ${money(product.sale_price)}` })) }, { key: "quantity", label: "Số lượng", type: "number", min: 1, step: 1, required: true, value: 1 }, { key: "notes", label: "Ghi chú", type: "textarea" }], onSubmit: (values) => props.run("order.add", { sessionId: String(session.id), productId: formString(values, "productId"), quantity: values.quantity ?? "", notes: formOptional(values, "notes") }) });
  const [selected, setSelected] = React.useState<string | null>(null);
  const opener = React.useRef<HTMLButtonElement | null>(null);
  const canCheckout = allowed("INVOICES_VIEW") && allowed("INVOICES_MANAGE") && allowed("PAYMENTS_MANAGE");
  const endSession = (session: Row) => {
    const orderIds = new Set((props.data.orders as Row[]).filter((order) => order.session_id === session.id).map((order) => order.id));
    const pending = (props.data.orderItems as Row[]).some((item) => orderIds.has(item.order_id) && ["PENDING", "PREPARING"].includes(item.status));
    const sessionId = String(session.id);
    props.openForm({
      title: `Kết thúc ${session.table_name}`,
      description: pending ? "Còn món chưa hoàn thành. Sau khi kết thúc phiên, hãy phục vụ hoặc hủy món trước khi lập hóa đơn."
        : canCheckout ? "Chốt tiền bàn, lập hóa đơn và mở thanh toán. Bạn sẽ xác nhận thu tiền ở bước tiếp theo."
        : "Chốt thời gian và tiền bàn cho phiên chơi này.",
      submitLabel: "Xác nhận kết thúc", fields: [],
      onSubmit: async () => {
        const ended = await props.run("session.end", { sessionId, confirmPendingOrders: pending });
        if (!ended) return;
        if (ended.pendingOrders) {
          toast.info("Đã kết thúc phiên. Hãy xử lý các món còn chờ trước khi lập hóa đơn.");
          if (allowed("ORDERS_MANAGE")) props.setPage("orders");
          return;
        }
        if (!canCheckout) return;
        try {
          const result = await props.run("invoice.create", { sessionId });
          if (!result?.invoiceId) throw new Error("Missing invoice");
          props.onCheckout?.({ sessionId, invoiceId: String(result.invoiceId) });
        } catch {
          toast.warning(`Phiên ${session.code} đã chốt. Kiểm tra hóa đơn trước khi thử lập lại.`);
          props.setPage("billing");
          await props.reload();
        }
      },
    });
  };
  const table = (props.data.tables as Row[]).find(t => t.id === selected);
  const session = activeSessions.find(s => s.table_id === selected);
  const items = session ? (props.data.orderItems as Row[]).filter(item => item.status !== "CANCELLED" &&
    (props.data.orders as Row[]).some(order => order.session_id === session.id && order.id === item.order_id)) : [];
  const states = ["AVAILABLE", "PLAYING", "PAUSED", "RESERVED", "MAINTENANCE"];
  const groups = Array.from(new Set(tables.map(t => t.area_id)));
  const chooseArea = (value: string) => setArea(value);
  return <>
    <SummaryCards data={props.data} />
    <SectionHeader title="Sơ đồ bàn trực tiếp" description={`${tables.length} bàn · ${tables.filter(t => t.status === "AVAILABLE").length} bàn trống · ${tables.filter(t => byTable.has(t.id)).length} phiên đang mở`} actions={<><div className="relative w-full min-w-0 sm:w-auto"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Tìm bàn" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm bàn..." className="w-full bg-white pl-9 sm:w-44" /></div><NativeSelect aria-label="Lọc khu vực" value={area} onChange={(event) => setArea(event.target.value)} wrapperClassName="w-full min-w-0 max-w-full sm:w-auto" className="w-full bg-white"><NativeSelectOption value="all">Tất cả khu vực</NativeSelectOption>{(props.data.areas as Row[]).map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.name}</NativeSelectOption>)}</NativeSelect><NativeSelect aria-label="Lọc trạng thái bàn" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} wrapperClassName="w-full min-w-0 max-w-full sm:w-auto" className="w-full"><NativeSelectOption value="all">Mọi trạng thái</NativeSelectOption>{states.map((status) => <NativeSelectOption key={status} value={status}>{STATUS[status].label}</NativeSelectOption>)}</NativeSelect></>} />
    <div className={board.map}>
      <div className="mb-4 flex flex-wrap gap-2">
        <button className={board.pill} aria-pressed={area === "all"} onClick={() => chooseArea("all")}>Tất cả khu vực</button>
        {(props.data.areas as Row[]).map(a => <button key={a.id} className={board.pill} aria-pressed={area === a.id} onClick={() => chooseArea(a.id)}>{a.name}</button>)}
      </div>
      <div className={board.panel}>
        <div className={board.legend}>
          <button className={board.pill} aria-pressed={statusFilter === "all"} onClick={() => setStatusFilter("all")}>Tất cả {scoped.length}</button>
          {states.map(state => <button key={state} className={board.pill} data-status={state}
            aria-pressed={statusFilter === state} onClick={() => setStatusFilter(state)}>
            <span className={board.dot} />{STATUS[state].label} {scoped.filter(t => stateOf(t) === state).length}
          </button>)}
        </div>
    {!tables.length ? ((props.data.tables as Row[]).length > 0 ? <EmptyState icon={Search} title="Không có bàn khớp bộ lọc" description="Thử xóa từ khóa tìm kiếm hoặc đặt lại bộ lọc khu vực/trạng thái." action={<Button variant="outline" onClick={() => { setArea("all"); setStatusFilter("all"); setQuery(""); }}>Xóa bộ lọc</Button>} /> : <EmptyState icon={Table2} title="Chưa có bàn để hiển thị" description="Quản lý cần tạo khu vực, loại bàn và bàn trong phần Quản trị." action={allowed("TABLES_MANAGE") ? <Button onClick={() => props.setPage("admin")}><Settings2 />Mở cấu hình</Button> : undefined} />) :
      groups.map(id => {
        const list = tables.filter(t => t.area_id === id);
        const first = list[0];
        const shared = list.every(t => t.type_name === first.type_name && t.base_hourly_rate === first.base_hourly_rate);
        return <section key={id} className={board.group}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm [overflow-wrap:anywhere]">
            <h3 className="font-semibold">{first.area_name}{shared && ` · ${first.type_name}`}</h3>
            {shared && <span>Giá cơ bản {money(first.base_hourly_rate)}/giờ</span>}
          </div>
          <div className={board.grid}>{list.map(t => {
            const live = byTable.get(t.id);
            const state = stateOf(t);
            const pockets = !/libre|carom|phăng|3 băng/i.test(t.type_name);
            return <button key={t.id} data-table-id={t.id} data-status={state}
              className={board.tile}
              aria-haspopup="dialog" aria-expanded={selected === t.id}
              onClick={event => { opener.current = event.currentTarget; setSelected(t.id); }}>
              <span aria-hidden="true" className={board.felt}>{pockets && Array.from({ length: 6 }, (_, i) => <i key={i} />)}</span>
              <strong className="text-sm">{t.name}</strong>
              <span>{STATUS[state]?.label ?? state}</span>
              {!shared && <span>{t.type_name} · {money(t.base_hourly_rate)}/giờ (cơ bản)</span>}
              {live && <><span>{playingDuration(live)}</span><strong>Tiền bàn<br />{money(live.live_table_amount)}</strong></>}
            </button>;
          })}</div>
        </section>;
      })}
      </div>
      <p className="mt-3 text-center text-xs text-muted-foreground">Chọn bàn để thao tác. Tiền bàn tạm tính chưa gồm món.</p>
    </div>
    <Sheet open={Boolean(table)} onOpenChange={open => { if (!open) setSelected(null); }}>
      {table && <SheetContent className="w-full overflow-y-auto sm:max-w-[425px] [overflow-wrap:anywhere]"
        onCloseAutoFocus={event => { event.preventDefault(); opener.current?.focus(); }}>
        <SheetHeader>
          <SheetTitle>{table.name}</SheetTitle>
          <SheetDescription>{table.area_name} · {table.type_name} · Giá cơ bản {money(table.base_hourly_rate)}/giờ</SheetDescription>
          <StatusBadge value={stateOf(table)} />
        </SheetHeader>
        <div className="space-y-4 px-4 pb-6" onClick={event => {
          if ((event.target as HTMLElement).closest("button")) setSelected(null);
        }}>
          {items.length > 0 && <section className="space-y-2 rounded-xl border p-3 text-sm">
            <h4 className="font-semibold">Món đã gọi</h4>
            {items.map(item => <div className="flex justify-between gap-2" key={item.id}>
              <span>{item.product_name} × {item.quantity} · {itemLabels[item.status] ?? item.status}</span>
              <span>{money(item.quantity * item.unit_price)}</span>
            </div>)}
            <p className="border-t pt-2 font-semibold">Tiền món {money(items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.unit_price), 0))}</p>
          </section>}
          {session ? <><div className="grid grid-cols-2 gap-2"><div className="rounded-xl bg-white/75 p-3"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">Thời gian</p><p className="mt-1 font-mono text-lg font-semibold">{playingDuration(session)}</p></div><div className="rounded-xl bg-white/75 p-3"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">Tiền bàn tạm tính</p><p className="mt-1 text-lg font-semibold">{money(session.live_table_amount)}</p></div></div>{session.customer_name && <p className="text-sm text-muted-foreground"><UserRound className="mr-1 inline size-4" />{session.customer_name}</p>}<div className="flex flex-wrap gap-2">
            {canPause && (session.status === "ACTIVE" ? <Button size="sm" variant="outline" onClick={() => props.openForm({ title: "Tạm dừng tính giờ", fields: [{ key: "reason", label: "Lý do", type: "textarea", required: true }], onSubmit: (values) => props.run("session.pause", { sessionId: String(session.id), reason: formOptional(values, "reason") }) })}><Pause />Tạm dừng</Button> : <Button size="sm" variant="outline" onClick={() => props.run("session.resume", { sessionId: String(session.id) })}><Play />Tiếp tục</Button>)}
            <Button disabled={!allowed("ORDERS_MANAGE")} size="sm" variant="outline" onClick={() => addOrder(session)}><Coffee />Thêm món</Button><Button disabled={!canPause} size="sm" variant="outline" onClick={() => transfer(session)}><TimerReset />Chuyển bàn</Button><Button disabled={!allowed("SESSIONS_MANAGE")} size="sm" onClick={() => endSession(session)}><Check />Kết thúc</Button>
          </div></> : <div className="flex min-h-24 flex-col justify-between"><p className="text-sm text-muted-foreground">{table.status === "AVAILABLE" ? "Bàn sẵn sàng nhận khách." : table.status === "RESERVED" ? "Có lịch đặt đang chờ nhận bàn." : "Bàn đang được bảo trì."}</p><div className="mt-4 flex gap-2">{table.status === "AVAILABLE" && <Button disabled={!allowed("SESSIONS_MANAGE")} size="sm" onClick={() => startSession(table)}><DoorOpen />Mở bàn</Button>}{table.status === "RESERVED" && allowed("SESSIONS_MANAGE") && <Button size="sm" onClick={() => props.setPage("reservations")}>Xem lịch đặt</Button>}<Button disabled={!allowed("TABLE_STATUS")} size="sm" variant="outline" onClick={() => props.openForm({ title: `Cập nhật ${table.name}`, fields: [{ key: "status", label: "Trạng thái", type: "select", required: true, value: table.status, options: [{ value: "AVAILABLE", label: "Sẵn sàng" }, { value: "RESERVED", label: "Đã đặt" }, { value: "MAINTENANCE", label: "Bảo trì" }] }], onSubmit: (values) => props.run("table.status", { id: String(table.id), status: formString(values, "status") as (typeof TABLE_STATUSES)[number] }) })}><Wrench />Trạng thái</Button></div></div>}
        </div>
      </SheetContent>}
    </Sheet>
  </>;
}

function ReservationsView(props: ShellProps) {
  const allowed = (permission: string) => props.data.user.roleCode === "ADMIN" || props.data.user.permissions.includes(permission);
  const canManage = allowed("RESERVATIONS_MANAGE");
  const [filter, setFilter] = React.useState({ date: "", table: "all", status: "all" });
  const tableOptions = (props.data.tables as Row[]).filter((table) => table.status !== "MAINTENANCE").map((table) => ({ value: table.id, label: `${table.name} · ${table.area_name}` }));
  const rows = (props.data.reservations as Row[]).filter((row) =>
    (filter.date === "" || new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(row.starts_at)) === filter.date) &&
    (filter.table === "all" || row.table_id === filter.table) && (filter.status === "all" || row.status === filter.status));
  const create = (row?: Row) => props.openForm({ title: row ? "Cập nhật lịch đặt" : "Tạo lịch đặt", description: "Một bàn không thể có hai lịch đặt chồng lấn.", fields: [
    { key: "customerName", label: "Tên khách", required: true, value: row?.customer_name }, { key: "customerPhone", label: "Số điện thoại", required: true, value: row?.customer_phone },
    { key: "tableId", label: "Bàn", type: "select", required: true, value: row?.table_id, options: tableOptions },
    { key: "startsAt", label: "Bắt đầu", type: "datetime-local", required: true, value: localInput(row?.starts_at) }, { key: "endsAt", label: "Kết thúc dự kiến", type: "datetime-local", required: true, value: localInput(row?.ends_at) },
    { key: "guestCount", label: "Số khách", type: "number", min: 1, step: 1, value: row?.guest_count ?? 1 },
    { key: "notes", label: "Ghi chú", type: "textarea", value: row?.notes },
  ], onSubmit: (values) => props.run("reservation.save", { id: formId(row?.id), tableId: formString(values, "tableId"), customerId: formId(row?.customer_id), customerName: formString(values, "customerName"), customerPhone: formString(values, "customerPhone"), startsAt: new Date(formString(values, "startsAt")).toISOString(), endsAt: new Date(formString(values, "endsAt")).toISOString(), guestCount: values.guestCount, status: (typeof row?.status === "string" ? row.status : "PENDING") as (typeof RESERVATION_SAVE_STATUSES)[number], notes: formOptional(values, "notes") }) });
  return <>
    <SectionHeader title="Lịch đặt bàn" description={canManage ? "Xác nhận, chỉnh sửa và theo dõi lịch đặt." : "Nhận bàn từ các lịch đã xác nhận."} actions={canManage && <Button onClick={() => create()}><Plus />Tạo lịch đặt</Button>} />
    <div className="mb-4 flex flex-wrap gap-2">
      <Input aria-label="Lọc ngày đặt" type="date" className="w-full bg-white sm:w-44" value={filter.date} onChange={(e) => setFilter({ ...filter, date: e.target.value })} />
      <NativeSelect aria-label="Lọc bàn đặt" value={filter.table} onChange={(e) => setFilter({ ...filter, table: e.target.value })} wrapperClassName="w-full min-w-0 max-w-full sm:w-auto" className="w-full"><NativeSelectOption value="all">Tất cả bàn</NativeSelectOption>{tableOptions.map((o) => <NativeSelectOption key={o.value} value={o.value}>{o.label}</NativeSelectOption>)}</NativeSelect>
      <NativeSelect aria-label="Lọc trạng thái đặt" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })} wrapperClassName="w-full min-w-0 max-w-full sm:w-auto" className="w-full"><NativeSelectOption value="all">Mọi trạng thái</NativeSelectOption>{["PENDING","CONFIRMED","SEATED","CANCELLED","NO_SHOW"].map((status) => <NativeSelectOption key={status} value={status}>{STATUS[status].label}</NativeSelectOption>)}</NativeSelect>
    </div>
    {!rows.length ? <EmptyState icon={CalendarClock} title="Không có lịch đặt phù hợp" description="Đổi bộ lọc hoặc tạo lịch đặt mới." /> :
      <Card className="gap-0 overflow-hidden py-0"><Table><TableHeader><TableRow><TableHead>Mã</TableHead><TableHead>Khách hàng</TableHead><TableHead>Bàn</TableHead><TableHead>Thời gian</TableHead><TableHead>Trạng thái</TableHead><TableHead>Thao tác</TableHead></TableRow></TableHeader><TableBody>
        {rows.map((row) => <TableRow key={row.id}><TableCell className="font-mono text-xs">{row.code}</TableCell><TableCell><div>{row.customer_name}</div><div className="text-xs text-muted-foreground">{row.customer_phone}</div></TableCell><TableCell>{row.table_name}</TableCell><TableCell><div>{dateTime(row.starts_at)}</div><div className="text-xs text-muted-foreground">đến {dateTime(row.ends_at)}</div></TableCell><TableCell><StatusBadge value={row.status} /></TableCell><TableCell><div className="flex flex-wrap gap-1">
          {canManage && ["PENDING","CONFIRMED"].includes(row.status) && <>
            <Button size="icon-sm" variant="ghost" onClick={() => create(row)} aria-label="Chỉnh sửa lịch đặt"><Pencil /></Button>
            {row.status === "PENDING" && <Button size="sm" variant="outline" onClick={() => props.run("reservation.status", { id: row.id, status: "CONFIRMED" })}>Xác nhận</Button>}
            <Button size="sm" variant="outline" onClick={() => props.run("reservation.status", { id: row.id, status: "CANCELLED" })}>Hủy lịch</Button>
            <Button size="sm" variant="ghost" onClick={() => props.run("reservation.status", { id: row.id, status: "NO_SHOW" })}>Không đến</Button>
          </>}
          {row.status === "CONFIRMED" && allowed("SESSIONS_MANAGE") && <Button size="sm" onClick={() => props.run("reservation.seat", { reservationId: row.id })}>Nhận bàn</Button>}
        </div></TableCell></TableRow>)}
      </TableBody></Table></Card>}
  </>;
}

function OrdersView(props: ShellProps) {
  const [filter, setFilter] = React.useState({ table: "all", status: "OPEN", date: "" });
  const sessions = (props.data.sessions as Row[]).filter((session) => ["ACTIVE", "PAUSED"].includes(session.status));
  const orders = (props.data.orders as Row[]).filter((order) =>
    (filter.table === "all" || order.table_id === filter.table) && (filter.status === "all" || order.status === filter.status) &&
    (!filter.date || new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(order.created_at.endsWith("Z") ? order.created_at : order.created_at.replace(" ", "T") + "Z")) === filter.date));
  const add = () => props.openForm({ title: "Thêm món vào bàn", fields: [
    { key: "sessionId", label: "Bàn đang chơi", type: "select", required: true, options: sessions.map((session) => ({ value: session.id, label: session.table_name })) },
    { key: "productId", label: "Sản phẩm / dịch vụ", type: "select", required: true, options: (props.data.products as Row[]).map((product) => ({ value: product.id, label: `${product.name} · ${money(product.sale_price)}` })) },
    { key: "quantity", label: "Số lượng", type: "number", min: 1, step: 1, required: true, value: 1 }, { key: "notes", label: "Ghi chú", type: "textarea" },
  ], onSubmit: (values) => props.run("order.add", { sessionId: formString(values, "sessionId"), productId: formString(values, "productId"), quantity: values.quantity ?? "", notes: formOptional(values, "notes") }) });
  const edit = (item: Row) => props.openForm({ title: `Sửa món · ${item.product_name}`, fields: [
    { key: "quantity", label: "Số lượng", type: "number", min: 1, step: 1, required: true, value: item.quantity },
    { key: "notes", label: "Ghi chú", type: "textarea", value: item.notes },
  ], onSubmit: (values) => props.run("order.item.update", { itemId: String(item.id), quantity: values.quantity ?? "", notes: formOptional(values, "notes") }) });
  const transitions: Record<string, string[]> = { PENDING: ["PENDING","PREPARING","SERVED","CANCELLED"], PREPARING: ["PREPARING","SERVED","CANCELLED"], SERVED: ["SERVED"], CANCELLED: ["CANCELLED"] };
  return <><ProductImages products={(props.data.products as Row[]).map(row => ({ id: String(row.id), name: String(row.name) }))} />
    <SectionHeader title="Order & phục vụ" description="Theo dõi món, chỉnh sửa số lượng và hoàn tất phục vụ." actions={<Button onClick={add} disabled={!sessions.length}><Plus />Thêm món</Button>} />
    <div className="mb-4 flex flex-wrap gap-2">
      <NativeSelect aria-label="Lọc bàn order" value={filter.table} onChange={(e) => setFilter({ ...filter, table: e.target.value })} wrapperClassName="w-full min-w-0 max-w-full sm:w-auto" className="w-full"><NativeSelectOption value="all">Tất cả bàn</NativeSelectOption>{(props.data.tables as Row[]).map((table) => <NativeSelectOption key={table.id} value={table.id}>{table.name}</NativeSelectOption>)}</NativeSelect>
      <NativeSelect aria-label="Lọc trạng thái order" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })} wrapperClassName="w-full min-w-0 max-w-full sm:w-auto" className="w-full"><NativeSelectOption value="all">Mọi trạng thái</NativeSelectOption>{["OPEN","COMPLETED","CANCELLED"].map((status) => <NativeSelectOption key={status} value={status}>{STATUS[status].label}</NativeSelectOption>)}</NativeSelect>
      <Input aria-label="Lọc ngày order" type="date" className="w-full bg-white sm:w-44" value={filter.date} onChange={(e) => setFilter({ ...filter, date: e.target.value })} />
    </div>
    {!orders.length ? <EmptyState icon={Coffee} title="Không có order phù hợp" description="Đổi bộ lọc hoặc thêm món cho bàn đang chơi." /> :
      <div className="grid gap-4 xl:grid-cols-2">{orders.map((order) => {
        const items = (props.data.orderItems as Row[]).filter((item) => item.order_id === order.id);
        const locked = order.status !== "OPEN" || (props.data.invoices as Row[]).some((invoice) => invoice.session_id === order.session_id && invoice.status !== "CANCELLED");
        return <Card key={order.id} className="gap-4"><CardHeader><div className="flex justify-between gap-3"><div><CardTitle>{order.table_name}</CardTitle><CardDescription className="mt-1">{order.code} · {dateTime(order.created_at)}</CardDescription><StatusBadge value={order.status} /></div><Badge variant="secondary">{money(items.filter((item) => item.status !== "CANCELLED").reduce((sum, item) => sum + Number(item.quantity) * Number(item.unit_price), 0))}</Badge></div></CardHeader>
          <CardContent className="space-y-2">{items.map((item) => <div key={item.id} className="flex flex-wrap items-center gap-2 rounded-xl border bg-white p-3">
            <div className="min-w-0 flex-1"><p className="text-sm font-medium">{item.product_name} × {item.quantity}</p><p className="text-xs text-muted-foreground">{money(item.quantity * item.unit_price)}{item.notes ? ` · ${item.notes}` : ""}</p></div>
            {!locked && ["PENDING","PREPARING"].includes(item.status) && <Button aria-label={`Sửa ${item.product_name}`} size="icon-sm" variant="ghost" onClick={() => edit(item)}><Pencil /></Button>}
            <NativeSelect aria-label={`Trạng thái ${item.product_name}`} disabled={locked || ["SERVED","CANCELLED"].includes(item.status)} size="sm" value={item.status} onChange={(e) => props.run("order.item.status", { itemId: String(item.id), status: e.target.value as (typeof ORDER_ITEM_STATUSES)[number] })} wrapperClassName="w-full min-w-0 max-w-full sm:w-32" className="w-full">
              {transitions[item.status].map((status) => <NativeSelectOption key={status} value={status}>{itemLabels[status]}</NativeSelectOption>)}
            </NativeSelect>
          </div>)}</CardContent>
        </Card>;
      })}</div>}
  </>;
}

function CustomersView(props: ShellProps & { permission: (code: string) => boolean }) {
  const [query, setQuery] = React.useState("");
  const allowed = (permission: string) => props.data.user.roleCode === "ADMIN" || props.data.user.permissions.includes(permission);
  const canManageCustomers = allowed("CUSTOMERS_MANAGE");
  const canManageMemberships = allowed("MEMBERSHIPS_MANAGE");
  const customers = (props.data.customers as Row[]).filter((customer) => `${customer.full_name} ${customer.phone ?? ""} ${customer.code}`.toLowerCase().includes(query.toLowerCase()));
  const edit = (row?: Row) => props.openForm({ title: row ? "Cập nhật khách hàng" : "Thêm khách hàng", fields: [{ key: "fullName", label: "Họ tên", required: true, value: row?.full_name }, { key: "phone", label: "Số điện thoại", value: row?.phone }, { key: "email", label: "Email", type: "email", value: row?.email }, { key: "notes", label: "Ghi chú", type: "textarea", value: row?.notes }], onSubmit: (values) => props.run("customer.save", { id: formId(row?.id), fullName: formString(values, "fullName"), phone: formOptional(values, "phone"), email: formOptional(values, "email"), notes: formOptional(values, "notes") }) });
  const membership = (row: Row) => props.openForm({ title: `Hội viên · ${row.full_name}`, fields: [{ key: "tierId", label: "Hạng thành viên", type: "select", required: true, options: (props.data.tiers as Row[]).map((tier) => ({ value: tier.id, label: `${tier.name} · giảm ${tier.discount_percent}%` })) }], onSubmit: (values) => props.run("membership.save", { customerId: String(row.id), tierId: formString(values, "tierId") }) });
  return <><SectionHeader title="Khách hàng & hội viên" description="Hồ sơ, hạng thành viên, điểm và ưu đãi thanh toán." actions={<><div className="relative w-full sm:w-auto"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Tìm khách hàng" value={query} onChange={(event) => setQuery(event.target.value)} className="w-full bg-white pl-9 sm:w-52" placeholder="Tìm khách hàng..." /></div>{canManageCustomers && <Button onClick={() => edit()}><Plus />Thêm khách</Button>}</>} />
    {!customers.length ? <EmptyState icon={UsersRound} title="Chưa có khách hàng" description="Tạo hồ sơ để liên kết lịch sử chơi, hội viên và ưu đãi." action={canManageCustomers ? <Button onClick={() => edit()}><Plus />Thêm khách hàng</Button> : undefined} /> : <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{customers.map((customer) => <Card key={customer.id} className="gap-4 py-5"><CardHeader className="px-5"><div className="flex items-start justify-between"><div className="flex min-w-0 items-center gap-3"><div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-emerald-100 font-semibold text-emerald-800">{customer.full_name.slice(0, 1).toUpperCase()}</div><div className="min-w-0"><CardTitle className="truncate">{customer.full_name}</CardTitle><CardDescription className="mt-1">{customer.code}</CardDescription></div></div>{customer.tier_name && <Badge className="bg-amber-100 text-amber-800">{customer.tier_name}</Badge>}</div></CardHeader><CardContent className="space-y-3 px-5"><div className="text-sm text-muted-foreground"><p>{customer.phone || "Chưa có số điện thoại"}</p><p>{customer.email || "Chưa có email"}</p></div>{customer.membership_id && <div><div className="mb-1 flex justify-between text-xs"><span>Điểm hội viên</span><span className="font-semibold">{customer.points}</span></div><Progress value={Math.min(100, Number(customer.points) % 100)} /></div>}<div className="flex gap-2">{canManageCustomers && <Button size="sm" variant="outline" onClick={() => edit(customer)}><Pencil />Cập nhật</Button>}{canManageMemberships && <Button size="sm" onClick={() => membership(customer)}><Sparkles />{customer.membership_id ? "Đổi hạng" : "Kích hoạt"}</Button>}</div></CardContent></Card>)}</div>}
  </>;
}

const PAYMENT_METHOD_NAMES: Record<string, string> = {
  CASH: "Tiền mặt",
  BANK_TRANSFER: "Chuyển khoản",
  CARD: "Thẻ / POS",
  EWALLET: "Ví điện tử",
};

function BillingView(props: ShellProps & { permission: (code: string) => boolean }) {
  const [receiptInvoiceId, setReceiptInvoiceId] = React.useState<string | null>(null);
  const [manualId, setManualId] = React.useState<string | null>(null);
  const allowed = (permission: string) => props.data.user.roleCode === "ADMIN" || props.data.user.permissions.includes(permission);
  const canManageInvoices = allowed("INVOICES_MANAGE");
  const canManagePayments = allowed("PAYMENTS_MANAGE");
  const unbilled = (props.data.sessions as Row[]).filter((session) => session.status === "CLOSED");
  const invoices = props.data.invoices as Row[];
  const target = props.checkout;
  const match = target && invoices.find(i => i.id === target.invoiceId && i.session_id === target.sessionId);
  const payInvoiceId = canManagePayments ? (target ? (match?.status === "ISSUED" ? target.invoiceId : null) : manualId) : null;
  const setPayInvoiceId = (id: string | null) => {
    props.onCheckout?.(null);
    setManualId(id);
  };
  const payments = (props.data.payments ?? []) as Row[];
  const paymentRequests = (props.data.paymentRequests ?? []) as Row[];
  const reviewRequests = paymentRequests.filter((req) => req.status === "REVIEW");
  const adjustments = (props.data.invoiceAdjustments ?? []) as Row[];
  const resolveReviewRequest = (req: Row) => props.openForm({
    title: `Đối soát yêu cầu SePay ${req.order_code}`,
    description: `Lý do cần đối soát: ${req.mismatch_reason || "Sai lệch IPN"}. Đóng đối soát sẽ chuyển trạng thái sang FAILED và ghi audit (không tự động ghi nhận tiền).`,
    submitLabel: "Xác nhận đóng đối soát",
    fields: [{ key: "note", label: "Ghi chú đối soát", type: "textarea", placeholder: "VD: Đã kiểm tra sao kê và hướng dẫn khách thanh toán lại", required: true }],
    onSubmit: async (values) => {
      const res = await fetch("/api/payments/sepay/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paymentRequestId: String(req.id), note: formString(values, "note") }),
      });
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(json?.error ?? "Không thể đóng đối soát yêu cầu SePay.");
      toast.success(`Đã đóng đối soát ${req.order_code}`);
      await props.reload();
    },
  });
  const openShift = ((props.data.shifts ?? []) as Row[]).find((shift) => shift.cashier_id === props.data.user.id && shift.status === "OPEN") ?? null;
  const create = (sessionId?: string) => props.openForm({ title: "Tạo hóa đơn", description: "Hệ thống lấy tiền bàn, order và tự áp dụng ưu đãi hội viên.", fields: [{ key: "sessionId", label: "Phiên đã kết thúc", type: "select", required: true, value: sessionId, options: unbilled.map((session) => ({ value: session.id, label: `${session.code} · ${session.table_name} · ${money(session.table_amount)}` })) }], onSubmit: (values) => props.run("invoice.create", { sessionId: formString(values, "sessionId") }) });
  const adjust = (invoice: Row) => props.openForm({ title: `Điều chỉnh ${invoice.code}`, description: "Áp dụng giảm giá / voucher hoặc phụ thu cho hóa đơn đang chờ thanh toán.", fields: [{ key: "type", label: "Loại", type: "select", required: true, value: "DISCOUNT", options: [{ value: "DISCOUNT", label: "Giảm giá / Voucher" }, { value: "SURCHARGE", label: "Phụ phí" }] }, { key: "amount", label: "Số tiền (nghìn đồng)", type: "money", min: 1, required: true }, { key: "description", label: "Lý do / Mã voucher", placeholder: "VD: Voucher BIDA20K hoặc phụ thu ngoài giờ", required: true }], onSubmit: (values) => props.run("invoice.adjust", { invoiceId: String(invoice.id), type: formString(values, "type") as (typeof INVOICE_ADJUSTMENT_TYPES)[number], amount: values.amount ?? "", description: formString(values, "description") }) });
  const split = (invoice: Row) => { const items = (props.data.invoiceItems as Row[]).filter((item) => item.invoice_id === invoice.id); props.openForm({ title: `Tách dòng khỏi ${invoice.code}`, description: "Dòng được chọn sẽ chuyển sang một hóa đơn mới để thanh toán riêng.", submitLabel: "Tách hóa đơn", fields: [{ key: "itemId", label: "Dòng cần tách", type: "select", required: true, options: items.map((item) => ({ value: item.id, label: `${item.description} · ${money(item.amount)}` })) }], onSubmit: (values) => props.run("invoice.split", { invoiceId: String(invoice.id), itemIds: [formString(values, "itemId")] }) }); };
  const cancel = (invoice: Row) => props.openForm({ title: `Hủy ${invoice.code}`, description: "Hóa đơn bị hủy sẽ không được tính vào báo cáo.", submitLabel: "Xác nhận hủy", fields: [{ key: "reason", label: "Lý do hủy", type: "textarea", required: true }], onSubmit: (values) => props.run("invoice.cancel", { invoiceId: String(invoice.id), reason: formString(values, "reason") }) });
  const mergeableInvoices = invoices.filter((item) => item.status === "ISSUED" && Number(item.paid_amount) === 0);
  return <><SectionHeader title="Hóa đơn & thanh toán" description="Lập hóa đơn, áp dụng giảm giá/voucher, tách/gộp và đối soát giao dịch." actions={canManageInvoices ? <Button onClick={() => create()} disabled={!unbilled.length}><Plus />Tạo hóa đơn</Button> : undefined} />
    {target && !payInvoiceId && <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border p-4">
      {match ? "Hóa đơn không còn chờ thanh toán hoặc bạn không có quyền thu tiền." : "Chưa tải được hóa đơn vừa lập. Hãy làm mới để kiểm tra."}
      <Button variant="outline" onClick={() => props.reload()}>Tải lại hóa đơn</Button>
      <Button variant="ghost" onClick={() => setPayInvoiceId(null)}>Đóng</Button>
    </div>}
    {canManagePayments && reviewRequests.length > 0 && <div role="alert" data-sepay-review-banner="true" className="mb-6 rounded-2xl border border-rose-200 bg-rose-50 p-4"><div className="flex items-start gap-3"><AlertTriangle className="mt-0.5 size-5 shrink-0 text-rose-700" /><div className="flex-1 space-y-2"><p className="font-medium text-rose-950">{reviewRequests.length} giao dịch SePay VietQR cần thu ngân đối soát (REVIEW)</p><p className="text-xs text-rose-900">Các callback lệch số tiền, tiền tệ, mã đơn hoặc đến muộn không được tự động cộng tiền vào hóa đơn.</p><div className="flex flex-wrap gap-2">{reviewRequests.map((req) => <Button key={req.id} size="sm" variant="outline" className="border-rose-300 bg-white text-rose-900" onClick={() => resolveReviewRequest(req)}>{req.order_code} · {money(req.expected_amount)} · {req.mismatch_reason || "REVIEW"}</Button>)}</div></div></div></div>}
    {canManageInvoices && unbilled.length > 0 && <div className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 p-4"><div className="flex items-start gap-3"><ReceiptText className="mt-0.5 size-5 text-amber-700" /><div className="flex-1"><p className="font-medium text-amber-950">{unbilled.length} phiên đã kết thúc chưa có hóa đơn</p><div className="mt-3 flex flex-wrap gap-2">{unbilled.map((session) => <Button key={session.id} size="sm" variant="outline" className="bg-white" onClick={() => create(session.id)}>{session.table_name} · {money(session.table_amount)}</Button>)}</div></div></div></div>}
    {!invoices.length ? <EmptyState icon={ReceiptText} title="Chưa có hóa đơn" description="Kết thúc một phiên chơi rồi tạo hóa đơn từ tiền bàn và order." /> : <Card className="gap-0 overflow-hidden py-0"><Table><TableHeader><TableRow><TableHead>Mã hóa đơn</TableHead><TableHead>Bàn / khách</TableHead><TableHead>Tổng tiền</TableHead><TableHead>Đã thu</TableHead><TableHead>Trạng thái</TableHead><TableHead className="text-right">Thao tác</TableHead></TableRow></TableHeader><TableBody>{invoices.map((invoice) => { const itemCount = (props.data.invoiceItems as Row[]).filter((item) => item.invoice_id === invoice.id).length; const hasPartialPayment = Number(invoice.paid_amount) > 0; return <TableRow key={invoice.id}><TableCell><p className="font-mono text-xs font-semibold">{invoice.code}</p><p className="text-xs text-muted-foreground">{dateTime(invoice.created_at)}</p></TableCell><TableCell><p>{invoice.table_name || "Hóa đơn tách/gộp"}</p><p className="text-xs text-muted-foreground">{invoice.customer_name || "Khách lẻ"}</p></TableCell><TableCell className="font-semibold">{money(invoice.total_amount)}</TableCell><TableCell><p>{money(invoice.paid_amount)}</p>{invoice.status === "ISSUED" && hasPartialPayment && <p className="text-[11px] text-amber-700">Còn {money(Number(invoice.total_amount) - Number(invoice.paid_amount))}</p>}</TableCell><TableCell><StatusBadge value={invoice.status} /></TableCell><TableCell><div className="flex justify-end gap-1"><Button size="sm" variant="ghost" onClick={() => setReceiptInvoiceId(String(invoice.id))}><ReceiptText />Phiếu</Button>{invoice.status === "ISSUED" && <>{canManageInvoices && itemCount > 1 && !hasPartialPayment && <Button size="sm" variant="ghost" onClick={() => split(invoice)}>Tách dòng</Button>}{canManageInvoices && <Button size="sm" variant="outline" onClick={() => adjust(invoice)}>Điều chỉnh</Button>}{canManageInvoices && !hasPartialPayment && <Button size="sm" variant="ghost" onClick={() => cancel(invoice)}>Hủy</Button>}{canManagePayments && <Button size="sm" onClick={() => setPayInvoiceId(String(invoice.id))}><CreditCard />Thanh toán</Button>}</>}</div></TableCell></TableRow>; })}</TableBody></Table></Card>}
    {canManageInvoices && mergeableInvoices.length >= 2 && <Card className="mt-6 gap-3 border-dashed py-4"><CardContent className="flex flex-col gap-3 px-4 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">Tách / gộp hóa đơn</p><p className="text-sm text-muted-foreground">Hỗ trợ thanh toán chung nhiều bàn hoặc chia theo dòng dịch vụ (áp dụng cho hóa đơn chưa thu tiền).</p></div><Button variant="outline" onClick={() => { const options = mergeableInvoices.map((item) => ({ value: item.id, label: `${item.code} · ${money(item.total_amount)}` })); props.openForm({ title: "Gộp hóa đơn", fields: [{ key: "targetInvoiceId", label: "Hóa đơn đích", type: "select", required: true, options }, { key: "sourceInvoiceId", label: "Hóa đơn cần gộp", type: "select", required: true, options }], onSubmit: (values) => props.run("invoice.merge", { targetInvoiceId: formString(values, "targetInvoiceId"), sourceInvoiceIds: [formString(values, "sourceInvoiceId")] }) }); }}>Gộp hóa đơn</Button></CardContent></Card>}
    {payments.length > 0 && <Card className="mt-6 gap-0 overflow-hidden py-0"><div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4"><div><h3 className="font-semibold">Sổ đối soát giao dịch thanh toán</h3><p className="text-xs text-muted-foreground">Phân biệt thu tiền mặt tại quầy, SePay VietQR và giao dịch bên ngoài xác nhận thủ công theo mã tham chiếu.</p></div><Badge variant="outline">{payments.length} giao dịch</Badge></div><Table><TableHeader><TableRow><TableHead>Hóa đơn</TableHead><TableHead>Phương thức</TableHead><TableHead>Hình thức ghi nhận</TableHead><TableHead>Mã tham chiếu</TableHead><TableHead>Số tiền</TableHead><TableHead>Thu ngân</TableHead><TableHead>Thời gian</TableHead></TableRow></TableHeader><TableBody>{payments.map((payment) => <TableRow key={payment.id}><TableCell className="font-mono text-xs font-semibold">{payment.invoice_code ?? payment.invoice_id}</TableCell><TableCell>{PAYMENT_METHOD_NAMES[String(payment.method)] ?? payment.method}</TableCell><TableCell><Badge variant="outline" className={payment.method === "CASH" ? "bg-emerald-50 text-emerald-800 border-emerald-200" : String(payment.idempotency_key ?? "").startsWith("sepay-ipn-") ? "bg-teal-50 text-teal-800 border-teal-200" : "bg-sky-50 text-sky-800 border-sky-200"}>{paymentChannelLabel(String(payment.method), payment.idempotency_key, payment.settlement_source)}</Badge></TableCell><TableCell className="font-mono text-xs">{payment.reference || "—"}</TableCell><TableCell className="font-semibold">{money(payment.amount)}</TableCell><TableCell>{payment.received_by_name || "-"}</TableCell><TableCell className="text-xs text-muted-foreground">{dateTime(payment.paid_at)}</TableCell></TableRow>)}</TableBody></Table></Card>}
    <InvoicePaymentDialog
      invoice={invoices.find((invoice) => String(invoice.id) === payInvoiceId) ?? null}
      payments={payInvoiceId ? payments.filter((payment) => String(payment.invoice_id) === payInvoiceId) : []}
      openShift={openShift} requireManualShift={props.data.user.roleCode === "CASHIER"} canConfigureBankQr={props.data.user.roleCode === "ADMIN"}
      open={Boolean(payInvoiceId)}
      onOpenChange={(open) => { if (!open) setPayInvoiceId(null); }}
      run={props.run}
      reload={props.reload}
    />
    <InvoiceReceiptDialog
      invoice={invoices.find((invoice) => String(invoice.id) === receiptInvoiceId) ?? null}
      items={receiptInvoiceId ? (props.data.invoiceItems as Row[]).filter((item) => String(item.invoice_id) === receiptInvoiceId) : []}
      adjustments={receiptInvoiceId ? adjustments.filter((adj) => String(adj.invoice_id) === receiptInvoiceId) : []}
      payments={receiptInvoiceId ? payments.filter((payment) => String(payment.invoice_id) === receiptInvoiceId) : []}
      open={Boolean(receiptInvoiceId)}
      onOpenChange={(open) => { if (!open) setReceiptInvoiceId(null); }}
    />
  </>;
}

function InventoryView(props: ShellProps) {
  const [lowOnly, setLowOnly] = React.useState(false);
  const products = (props.data.products as Row[]).filter((product) => product.track_stock);
  const lowStock = products.filter((product) => Number(product.stock_quantity) <= Number(product.min_stock));
  const visibleProducts = lowOnly ? lowStock : products;
  const move = (type: "IN" | "OUT" | "ADJUST") => props.openForm({ title: type === "IN" ? "Nhập kho" : type === "OUT" ? "Xuất kho" : "Điều chỉnh tồn", description: type === "ADJUST" ? "Nhập số lượng tồn thực tế mới." : undefined, fields: [{ key: "productId", label: "Hàng hóa", type: "select", required: true, options: products.map((product) => ({ value: product.id, label: `${product.name} · tồn ${product.stock_quantity} ${product.unit}` })) }, { key: "quantity", label: type === "ADJUST" ? "Tồn thực tế" : "Số lượng", type: "number", min: 0, step: 0.01, required: true }, ...(type === "IN" ? [{ key: "unitCost", label: "Giá nhập (nghìn đồng)", type: "money" as const, min: 0 }] : []), { key: "reason", label: "Lý do / chứng từ", type: "textarea" as const, required: true }], onSubmit: (values) => props.run("inventory.move", { productId: formString(values, "productId"), type: type as (typeof INVENTORY_MOVE_TYPES)[number], quantity: values.quantity ?? "", unitCost: values.unitCost, reason: formString(values, "reason") }) });
  const count = () => props.openForm({ title: "Kiểm kê nhanh", description: "Chọn một hàng hóa và nhập tồn thực tế. Hệ thống tự tạo bút toán điều chỉnh.", fields: [{ key: "productId", label: "Hàng hóa", type: "select", required: true, options: products.map((product) => ({ value: product.id, label: `${product.name} · hệ thống ${product.stock_quantity}` })) }, { key: "actualQuantity", label: "Tồn thực tế", type: "number", min: 0, step: 0.01, required: true }, { key: "notes", label: "Ghi chú", type: "textarea" }], onSubmit: (values) => props.run("stock.count", { items: [{ productId: formString(values, "productId"), actualQuantity: values.actualQuantity ?? "", notes: formOptional(values, "notes") }] }) });
  const replenish = (product: Row) => props.openForm({ title: `Bổ sung · ${product.name}`, fields: [{ key: "requestedQty", label: "Số lượng yêu cầu", type: "number", min: 0.01, step: 0.01, required: true, value: Math.max(1, Number(product.min_stock) * 2 - Number(product.stock_quantity)) }, { key: "unitCost", label: "Giá nhập / đơn vị (nghìn đồng)", type: "money", min: 0, value: product.cost_price ?? 0 }, { key: "supplierName", label: "Nhà cung cấp" }, { key: "note", label: "Ghi chú", type: "textarea" }], onSubmit: (values) => props.run("replenish.request", { productId: String(product.id), requestedQty: values.requestedQty ?? "", unitCost: values.unitCost, supplierName: formOptional(values, "supplierName"), note: formOptional(values, "note") }) });
  const requests = props.data.replenishmentRequests as Row[];
  const receive = (request: Row) => props.run("replenish.receive", { requestId: String(request.id) });
  const cancel = (request: Row) => props.run("replenish.cancel", { requestId: String(request.id) });
  return <><SectionHeader title="Kho & hàng hóa" description="Nhập, xuất, kiểm kê và cảnh báo tồn dưới định mức." actions={<><Button variant="outline" onClick={() => move("IN")}><PackagePlus />Nhập kho</Button><Button variant="outline" onClick={() => move("OUT")}><Archive />Xuất kho</Button><Button onClick={count}><ClipboardList />Kiểm kê</Button></>} />
    <div className="mb-4 flex items-center gap-2"><Checkbox checked={lowOnly} onCheckedChange={(checked) => setLowOnly(checked === true)} id="low-stock-filter" /><label htmlFor="low-stock-filter" className="cursor-pointer text-sm font-medium">Sắp hết ({lowStock.length})</label></div>
    <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{visibleProducts.map((product) => { const low = Number(product.stock_quantity) <= Number(product.min_stock); return <Card key={product.id} className={cn("gap-3 py-4", low && "border-rose-200 bg-rose-50/60")}><CardContent className="px-4"><div className="flex items-start justify-between"><div><p className="text-sm font-medium">{product.name}</p><p className="text-xs text-muted-foreground">{product.code} · {product.unit}</p></div>{low && <Badge variant="destructive">Sắp hết</Badge>}</div><p className="mt-4 text-2xl font-semibold">{product.stock_quantity}</p><p className="text-xs text-muted-foreground">Tồn tối thiểu: {product.min_stock}</p>{low && <Button size="sm" variant="outline" className="mt-3" onClick={() => replenish(product)}><PackagePlus />Bổ sung nhanh</Button>}</CardContent></Card>; })}</div>
    <Card className="mb-6 gap-0 overflow-hidden py-0"><div className="border-b px-5 py-4"><h3 className="font-semibold">Yêu cầu bổ sung</h3></div><Table><TableHeader><TableRow><TableHead>Mã</TableHead><TableHead>Hàng hóa</TableHead><TableHead>Số lượng</TableHead><TableHead>Nhà cung cấp</TableHead><TableHead>Người yêu cầu</TableHead><TableHead>Trạng thái</TableHead><TableHead /></TableRow></TableHeader><TableBody>{requests.length ? requests.map((row) => <TableRow key={row.id}><TableCell className="font-mono text-xs">{row.code}</TableCell><TableCell>{row.product_name}</TableCell><TableCell>{row.requested_qty} {row.unit}</TableCell><TableCell>{row.supplier_name || "-"}</TableCell><TableCell>{row.requested_by_name}</TableCell><TableCell><StatusBadge value={row.status} /></TableCell><TableCell><div className="flex gap-1">{["REQUESTED", "APPROVED"].includes(String(row.status)) && <><Button size="sm" onClick={() => receive(row)}>Nhận</Button><Button size="sm" variant="outline" onClick={() => cancel(row)}>Hủy</Button></>}</div></TableCell></TableRow>) : <TableRow><TableCell colSpan={7} className="h-16 text-center text-muted-foreground">Chưa có yêu cầu bổ sung</TableCell></TableRow>}</TableBody></Table></Card>
    <Card className="gap-0 overflow-hidden py-0"><div className="border-b px-5 py-4"><h3 className="font-semibold">Lịch sử nhập xuất</h3></div><Table><TableHeader><TableRow><TableHead>Thời gian</TableHead><TableHead>Mã</TableHead><TableHead>Hàng hóa</TableHead><TableHead>Loại</TableHead><TableHead>Số lượng</TableHead><TableHead>Sau giao dịch</TableHead><TableHead>Người thực hiện</TableHead></TableRow></TableHeader><TableBody>{(props.data.inventory as Row[]).map((row) => <TableRow key={row.id}><TableCell>{dateTime(row.created_at)}</TableCell><TableCell className="font-mono text-xs">{row.code}</TableCell><TableCell>{row.product_name}</TableCell><TableCell><Badge variant="outline">{row.type}</Badge></TableCell><TableCell>{row.quantity}</TableCell><TableCell>{row.after_quantity}</TableCell><TableCell>{row.created_by_name}</TableCell></TableRow>)}</TableBody></Table></Card>
  </>;
}

function ShiftsView(props: ShellProps & { permission: (code: string) => boolean }) {
  const canManageShifts = props.data.user.roleCode === "ADMIN" || props.data.user.permissions.includes("SHIFTS_MANAGE");
  const openShift = (props.data.shifts as Row[]).find((shift) => shift.cashier_id === props.data.user.id && shift.status === "OPEN");
  const open = () => props.openForm({ title: "Mở ca làm việc", fields: [{ key: "openingCash", label: "Tiền đầu ca (nghìn đồng)", type: "money", min: 0, required: true, value: 0 }, { key: "notes", label: "Ghi chú", type: "textarea" }], onSubmit: (values) => props.run("shift.open", { openingCash: values.openingCash, notes: formOptional(values, "notes") }) });
  const recordCash = (direction: "CASH_IN" | "CASH_OUT") => {
    if (!openShift) return;
    const shiftId = String(openShift.id);
    const idempotencyKey = crypto.randomUUID();
    props.openForm({
      title: direction === "CASH_IN" ? "Thu tiền ngoài hóa đơn" : "Chi tiền ngoài hóa đơn",
      description: `Xác nhận ghi sổ cho ca ${openShift.code}. Kiểm tra số tiền và lý do trước khi xác nhận.`,
      fields: [
        { key: "amount", label: "Số tiền (nghìn đồng)", type: "money", min: 1, step: 1, required: true },
        { key: "reason", label: "Lý do", type: "textarea", required: true },
      ],
      onSubmit: (values) => props.run("shift.cashMovement", { shiftId, direction, amount: values.amount ?? "", reason: formString(values, "reason"), idempotencyKey }),
    });
  };
  const close = () => props.openForm({ title: "Chốt ca", description: `Dự kiến két tiền mặt hiện tại: ${money(openShift?.current_expected_cash ?? openShift?.opening_cash ?? 0)}. Nhập tiền mặt thực tế để đối chiếu.`, fields: [{ key: "actualCash", label: "Tiền mặt thực tế (nghìn đồng)", type: "money", min: 0, required: true }, { key: "notes", label: "Ghi chú bàn giao", type: "textarea" }], onSubmit: async (values) => { const result = await props.run("shift.close", { actualCash: values.actualCash, notes: formOptional(values, "notes") }); toast.info(`Chênh lệch: ${money(result?.difference)}`); } });
  return <><SectionHeader title="Ca làm việc" description="Mở ca, theo dõi tiền mặt tại quầy và chốt đối soát cuối ca. Chuyển khoản/thẻ/ví điện tử được đối soát riêng và không cộng vào két tiền mặt." actions={canManageShifts ? (openShift ? <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => recordCash("CASH_IN")}>Thu tiền ngoài hóa đơn</Button>
      <Button variant="outline" onClick={() => recordCash("CASH_OUT")}>Chi tiền ngoài hóa đơn</Button>
      <Button onClick={close}><LockKeyhole />Chốt ca</Button>
    </div> : <Button onClick={open}><DoorOpen />Mở ca</Button>) : undefined} />
    <Card className={cn("mb-6 overflow-hidden border-0 text-white", openShift ? "bg-gradient-to-br from-[#0b6b55] to-[#123f35]" : "bg-gradient-to-br from-slate-600 to-slate-800")}><CardContent className="grid gap-6 px-6 py-7 sm:grid-cols-[1fr_auto] sm:items-center"><div><div className="mb-3 flex items-center gap-2"><Activity className="size-5" /><span className="text-sm font-medium text-white/70">Trạng thái cá nhân</span></div><h3 className="text-3xl font-semibold">{openShift ? "Ca đang mở" : "Chưa mở ca"}</h3><p className="mt-2 text-sm text-white/65">{openShift ? `Bắt đầu ${dateTime(openShift.opened_at)} · tiền đầu ca ${money(openShift.opening_cash)} · thu tiền mặt ${money(openShift.cash_payments_total ?? 0)}` : "Mở ca trước khi nhận thanh toán tiền mặt."}</p></div>{openShift && <div className="rounded-2xl bg-white/10 px-5 py-4 text-right"><p className="text-xs text-white/60">Mã ca · Dự kiến két hiện tại</p><p className="mt-1 font-mono font-semibold">{openShift.code}</p><p className="mt-1 text-lg font-semibold text-emerald-200">{money(openShift.current_expected_cash ?? openShift.opening_cash)}</p></div>}</CardContent></Card>
    <Card className="gap-0 overflow-hidden py-0"><Table><TableHeader><TableRow><TableHead>Mã ca</TableHead><TableHead>Thu ngân</TableHead><TableHead>Mở ca</TableHead><TableHead>Chốt ca</TableHead><TableHead>Đầu ca</TableHead><TableHead>Dự kiến</TableHead><TableHead>Thực tế</TableHead><TableHead>Chênh lệch</TableHead><TableHead>Trạng thái</TableHead></TableRow></TableHeader><TableBody>{(props.data.shifts as Row[]).map((row) => { const expectedDisplay = row.expected_cash ?? row.current_expected_cash; return <TableRow key={row.id}><TableCell className="font-mono text-xs">{row.code}</TableCell><TableCell>{row.cashier_name}</TableCell><TableCell>{dateTime(row.opened_at)}</TableCell><TableCell>{dateTime(row.closed_at)}</TableCell><TableCell>{money(row.opening_cash)}</TableCell><TableCell>{expectedDisplay == null ? "-" : money(expectedDisplay)}</TableCell><TableCell>{row.actual_cash == null ? "-" : money(row.actual_cash)}</TableCell><TableCell className={cn(Number(row.difference) !== 0 && "font-semibold text-rose-600")}>{row.difference == null ? "-" : money(row.difference)}</TableCell><TableCell><StatusBadge value={row.status} /></TableCell></TableRow>; })}</TableBody></Table></Card>
    <section className="mt-6 space-y-3" aria-labelledby="shift-cash-history">
      <h3 id="shift-cash-history" className="text-lg font-semibold">Lịch sử thu, chi ngoài hóa đơn</h3>
      <Card className="gap-0 overflow-hidden py-0">
        <Table><TableHeader><TableRow>
          <TableHead>Thời điểm</TableHead><TableHead>Mã ca</TableHead><TableHead>Loại</TableHead><TableHead>Số tiền</TableHead><TableHead>Lý do</TableHead><TableHead>Người ghi</TableHead>
        </TableRow></TableHeader><TableBody>
          {((props.data.shiftCashHistory ?? []) as Row[]).map((row) => <TableRow key={row.id}>
            <TableCell>{dateTime(row.created_at)}</TableCell><TableCell>{row.shift_code}</TableCell>
            <TableCell>{row.type === "CASH_IN" ? "Thu ngoài hóa đơn" : "Chi ngoài hóa đơn"}</TableCell>
            <TableCell>{money(row.amount)}</TableCell><TableCell className="whitespace-normal">{row.notes}</TableCell><TableCell>{row.actor_name}</TableCell>
          </TableRow>)}
          {!props.data.shiftCashHistory?.length && <TableRow><TableCell colSpan={6}>Chưa có khoản thu, chi ngoài hóa đơn.</TableCell></TableRow>}
        </TableBody></Table>
      </Card>
    </section>
  </>;
}


function AdminView(props: ShellProps) {
  const [tab, setTab] = React.useState("accounts");
  const allowed = (permission: string) => props.data.user.roleCode === "ADMIN" || props.data.user.permissions.includes(permission);
  const tabs = [
    { id: "accounts", title: "Tài khoản", show: allowed("USERS_MANAGE") },
    { id: "roles", title: "Phân quyền", show: allowed("ROLES_MANAGE") },
    { id: "floor", title: "Bàn & giá", show: allowed("TABLES_MANAGE") || allowed("PRICES_MANAGE") },
    { id: "catalog", title: "Danh mục", show: allowed("PRODUCTS_MANAGE") || allowed("MEMBERSHIPS_MANAGE") },
  ].filter((t) => t.show);
  const activeTab = tabs.some((t) => t.id === tab) ? tab : tabs[0]?.id;
  const areaOptions = (props.data.areas as Row[]).map((row) => ({ value: row.id, label: row.name }));
  const typeOptions = (props.data.tableTypes as Row[]).map((row) => ({ value: row.id, label: row.name }));
  const categoryOptions = (props.data.categories as Row[]).map((row) => ({ value: row.id, label: row.name }));
  const editArea = (row?: Row) => props.openForm({ title: row ? "Cập nhật khu vực" : "Thêm khu vực", fields: [{ key: "code", label: "Mã khu vực", required: true, value: row?.code }, { key: "name", label: "Tên khu vực", required: true, value: row?.name }, { key: "sortOrder", label: "Thứ tự", type: "number", value: row?.sort_order ?? 0 }, { key: "description", label: "Mô tả", type: "textarea", value: row?.description }], onSubmit: (values) => props.run("area.save", { id: formId(row?.id), code: formString(values, "code"), name: formString(values, "name"), sortOrder: values.sortOrder, description: formOptional(values, "description") }) });
  const editType = (row?: Row) => props.openForm({ title: row ? "Cập nhật loại bàn" : "Thêm loại bàn", fields: [{ key: "code", label: "Mã loại", required: true, value: row?.code }, { key: "name", label: "Tên loại bàn", required: true, value: row?.name }, { key: "baseHourlyRate", label: "Giá cơ bản (nghìn đồng/giờ)", type: "money", required: true, value: row?.base_hourly_rate }, { key: "color", label: "Màu nhận diện", type: "color", value: row?.color ?? "#16a085" }, { key: "description", label: "Mô tả", type: "textarea", value: row?.description }], onSubmit: (values) => props.run("tableType.save", { id: formId(row?.id), code: formString(values, "code"), name: formString(values, "name"), baseHourlyRate: values.baseHourlyRate, color: formOptional(values, "color"), description: formOptional(values, "description") }) });
  const editTable = (row?: Row) => props.openForm({ title: row ? "Cập nhật bàn" : "Thêm bàn", fields: [{ key: "code", label: "Mã bàn", required: true, value: row?.code }, { key: "name", label: "Tên bàn", required: true, value: row?.name }, { key: "areaId", label: "Khu vực", type: "select", required: true, value: row?.area_id, options: areaOptions }, { key: "tableTypeId", label: "Loại bàn", type: "select", required: true, value: row?.table_type_id, options: typeOptions }, { key: "sortOrder", label: "Thứ tự", type: "number", value: row?.sort_order ?? 0 }, { key: "notes", label: "Ghi chú", type: "textarea", value: row?.notes }], onSubmit: (values) => props.run("table.save", { id: formId(row?.id), code: formString(values, "code"), name: formString(values, "name"), areaId: formString(values, "areaId"), tableTypeId: formString(values, "tableTypeId"), sortOrder: values.sortOrder, notes: formOptional(values, "notes") }) });
  const editPrice = (row?: Row) => props.openForm({ title: row ? "Cập nhật bảng giá" : "Thêm khung giá", description: "Ngày áp dụng dùng bitmask: CN=1, T2=2, ... T7=64; tất cả ngày=127.", fields: [{ key: "name", label: "Tên khung giá", required: true, value: row?.name }, { key: "tableTypeId", label: "Loại bàn", type: "select", required: true, value: row?.table_type_id, options: typeOptions }, { key: "daysMask", label: "Mặt nạ ngày", type: "number", min: 1, required: true, value: row?.days_mask ?? 127 }, { key: "startMinute", label: "Phút bắt đầu trong ngày", type: "number", min: 0, value: row?.start_minute ?? 0 }, { key: "endMinute", label: "Phút kết thúc", type: "number", min: 1, value: row?.end_minute ?? 1440 }, { key: "hourlyRate", label: "Đơn giá (nghìn đồng/giờ)", type: "money", required: true, value: row?.hourly_rate }, { key: "priority", label: "Độ ưu tiên", type: "number", value: row?.priority ?? 0 }, { key: "effectiveFrom", label: "Hiệu lực từ", type: "datetime-local", value: localInput(row?.effective_from) }, { key: "effectiveTo", label: "Hiệu lực đến", type: "datetime-local", value: localInput(row?.effective_to) }], onSubmit: (values) => props.run("price.save", { id: formId(row?.id), name: formString(values, "name"), tableTypeId: formString(values, "tableTypeId"), daysMask: values.daysMask, startMinute: values.startMinute, endMinute: values.endMinute, hourlyRate: values.hourlyRate, priority: values.priority, effectiveFrom: values.effectiveFrom ? new Date(formString(values, "effectiveFrom")).toISOString() : null, effectiveTo: values.effectiveTo ? new Date(formString(values, "effectiveTo")).toISOString() : null }) });
  const editCategory = (row?: Row) => props.openForm({ title: row ? "Cập nhật nhóm sản phẩm" : "Thêm nhóm sản phẩm", fields: [{ key: "code", label: "Mã nhóm", required: true, value: row?.code }, { key: "name", label: "Tên nhóm", required: true, value: row?.name }, { key: "sortOrder", label: "Thứ tự", type: "number", value: row?.sort_order ?? 0 }], onSubmit: (values) => props.run("category.save", { id: formId(row?.id), code: formString(values, "code"), name: formString(values, "name"), sortOrder: values.sortOrder }) });
  const editProduct = (row?: Row) => props.openForm({ title: row ? "Cập nhật sản phẩm / dịch vụ" : "Thêm sản phẩm / dịch vụ", fields: [{ key: "code", label: "Mã", required: true, value: row?.code }, { key: "name", label: "Tên", required: true, value: row?.name }, { key: "categoryId", label: "Nhóm", type: "select", value: row?.category_id, options: categoryOptions }, { key: "kind", label: "Loại", type: "select", value: row?.kind ?? "PRODUCT", options: [{ value: "PRODUCT", label: "Hàng hóa" }, { value: "SERVICE", label: "Dịch vụ" }] }, { key: "unit", label: "Đơn vị", value: row?.unit ?? "phần" }, { key: "salePrice", label: "Giá bán (nghìn đồng)", type: "money", min: 0, required: true, value: row?.sale_price ?? 0 }, { key: "costPrice", label: "Giá vốn (nghìn đồng)", type: "money", min: 0, value: row?.cost_price ?? 0 }, { key: "minStock", label: "Tồn tối thiểu", type: "number", min: 0, step: 0.01, value: row?.min_stock ?? 0 }], onSubmit: (values) => props.run("product.save", { id: formId(row?.id), code: formString(values, "code"), name: formString(values, "name"), categoryId: formOptional(values, "categoryId"), kind: (formOptional(values, "kind") ?? "PRODUCT") as (typeof PRODUCT_KINDS)[number], unit: formOptional(values, "unit"), salePrice: values.salePrice ?? "", costPrice: values.costPrice, minStock: values.minStock, trackStock: values.kind !== "SERVICE" }) });
  const editTier = (row?: Row) => props.openForm({ title: row ? "Cập nhật hạng hội viên" : "Thêm hạng hội viên", fields: [{ key: "code", label: "Mã hạng", required: true, value: row?.code }, { key: "name", label: "Tên hạng", required: true, value: row?.name }, { key: "minPoints", label: "Điểm tối thiểu", type: "number", min: 0, value: row?.min_points ?? 0 }, { key: "discountPercent", label: "Giảm giá (%)", type: "number", min: 0, value: row?.discount_percent ?? 0 }], onSubmit: (values) => props.run("tier.save", { id: formId(row?.id), code: formString(values, "code"), name: formString(values, "name"), minPoints: values.minPoints, discountPercent: values.discountPercent }) });
  const invite = () => props.openForm({ title: "Mời nhân viên", description: "Mã mời chỉ hiển thị một lần và hết hạn sau 72 giờ.", submitLabel: "Tạo mã mời", fields: [{ key: "email", label: "Giới hạn email (không bắt buộc)", type: "email" }, { key: "roleId", label: "Vai trò", type: "select", required: true, options: (props.data.roles as Row[]).filter((role) => role.code !== "ADMIN").map((role) => ({ value: role.id, label: role.name })) }], onSubmit: async (values) => { const response = await props.run("user.invite", { email: formOptional(values, "email"), roleId: formString(values, "roleId") }); if (response?.invitationCode) { await navigator.clipboard?.writeText(response.invitationCode); toast.success(`Mã mời: ${response.invitationCode}`, { duration: 15000, description: "Đã sao chép vào bộ nhớ tạm." }); } } });
  const editUser = (row: Row) => props.openForm({ title: `Tài khoản · ${row.full_name}`, fields: [{ key: "fullName", label: "Họ tên", required: true, value: row.full_name }, { key: "phone", label: "Số điện thoại", value: row.phone }, { key: "roleId", label: "Vai trò", type: "select", required: true, value: row.role_id, options: (props.data.roles as Row[]).map((role) => ({ value: role.id, label: role.name })) }, { key: "status", label: "Trạng thái", type: "select", value: row.status, options: [{ value: "ACTIVE", label: "Hoạt động" }, { value: "LOCKED", label: "Khóa" }] }], onSubmit: (values) => props.run("user.update", { id: String(row.id), fullName: formString(values, "fullName"), phone: formOptional(values, "phone"), roleId: formString(values, "roleId"), status: (formOptional(values, "status") ?? "ACTIVE") as (typeof USER_STATUSES)[number] }) });
  return <><SectionHeader title="Quản trị hệ thống" description="Tài khoản, phân quyền, mặt bằng, bảng giá và danh mục vận hành." />
    <Tabs value={activeTab} onValueChange={setTab}><TabsList className="mb-5 max-w-full overflow-x-auto bg-white p-1">{tabs.map((t) => <TabsTrigger key={t.id} value={t.id}>{t.title}</TabsTrigger>)}</TabsList>
      <TabsContent value="accounts"><Card className="gap-0 overflow-hidden py-0"><div className="flex items-center justify-between border-b px-5 py-4"><div><h3 className="font-semibold">Tài khoản nhân viên</h3><p className="text-sm text-muted-foreground">Quản lý vai trò và trạng thái truy cập.</p></div><Button onClick={invite}><Plus />Mời nhân viên</Button></div><Table><TableHeader><TableRow><TableHead>Nhân viên</TableHead><TableHead>Email</TableHead><TableHead>Vai trò</TableHead><TableHead>Trạng thái</TableHead><TableHead>Lần cuối đăng nhập</TableHead><TableHead /></TableRow></TableHeader><TableBody>{(props.data.users as Row[]).map((row) => <TableRow key={row.id}><TableCell className="font-medium">{row.full_name}</TableCell><TableCell>{row.email}</TableCell><TableCell>{row.role_name}</TableCell><TableCell><StatusBadge value={row.status} /></TableCell><TableCell>{dateTime(row.last_login_at)}</TableCell><TableCell className="text-right"><Button size="icon-sm" variant="ghost" aria-label={`Chỉnh sửa tài khoản ${row.full_name}`} onClick={() => editUser(row)}><Pencil /></Button></TableCell></TableRow>)}</TableBody></Table></Card></TabsContent>
      <TabsContent value="roles"><RoleMatrix {...props} /></TabsContent>
      <TabsContent value="floor"><div className="grid gap-5 xl:grid-cols-2">{allowed("TABLES_MANAGE") && <AdminList title="Khu vực" rows={props.data.areas} columns={{ code: "Mã khu vực", name: "Tên khu vực" }} addLabel="Thêm khu vực" emptyHint="Thêm khu vực đầu tiên, ví dụ Tầng 1 hoặc Phòng VIP." onAdd={() => editArea()} onEdit={editArea} onDelete={(row) => props.run("area.delete", { id: row.id })} />}{allowed("PRICES_MANAGE") && <AdminList title="Loại bàn" rows={props.data.tableTypes} columns={{ code: "Mã loại", name: "Tên loại bàn", base_hourly_rate: "Giá cơ bản/giờ" }} addLabel="Thêm loại bàn" emptyHint="Tạo loại bàn và đặt giá mặc định cho mỗi giờ chơi." format={{ base_hourly_rate: money }} onAdd={() => editType()} onEdit={editType} onDelete={(row) => props.run("tableType.delete", { id: row.id })} />}{allowed("TABLES_MANAGE") && <AdminList title="Bàn bida" rows={props.data.tables} columns={{ code: "Mã bàn", name: "Tên bàn", area_name: "Khu vực", type_name: "Loại bàn" }} addLabel="Thêm bàn" emptyHint="Mỗi bàn cần có khu vực và loại bàn. Hãy tạo hai mục này trước khi thêm bàn." onAdd={() => editTable()} onEdit={editTable} onDelete={(row) => props.run("table.delete", { id: row.id })} />}{allowed("PRICES_MANAGE") && <AdminList title="Khung giá" rows={props.data.priceRules} columns={{ type_name: "Loại bàn", name: "Tên khung giá", hourly_rate: "Giá/giờ" }} addLabel="Thêm khung giá" emptyHint="Thêm khung giá nếu bạn muốn tính giá khác theo ngày hoặc giờ." format={{ hourly_rate: money }} onAdd={() => editPrice()} onEdit={editPrice} onDelete={(row) => props.run("price.delete", { id: row.id })} />}</div></TabsContent>
      <TabsContent value="catalog">{allowed("PRODUCTS_MANAGE") && <ProductImages editable products={(props.data.products as Row[]).map(row => ({ id: String(row.id), name: String(row.name) }))} />}<div className="grid gap-5 xl:grid-cols-2">{allowed("PRODUCTS_MANAGE") && <AdminList title="Nhóm sản phẩm" rows={props.data.categories} columns={{ code: "Mã nhóm", name: "Tên nhóm" }} addLabel="Thêm nhóm" emptyHint="Tạo nhóm để phân loại sản phẩm, ví dụ Đồ uống." onAdd={() => editCategory()} onEdit={editCategory} onDelete={(row) => props.run("category.delete", { id: row.id })} />}{allowed("PRODUCTS_MANAGE") && <AdminList title="Sản phẩm & dịch vụ" rows={props.data.products} columns={{ code: "Mã", name: "Tên sản phẩm, dịch vụ", sale_price: "Giá bán" }} addLabel="Thêm sản phẩm" emptyHint="Thêm món hoặc dịch vụ để nhân viên có thể chọn khi phục vụ." format={{ sale_price: money }} onAdd={() => editProduct()} onEdit={editProduct} onDelete={(row) => props.run("product.delete", { id: row.id })} />}{allowed("MEMBERSHIPS_MANAGE") && <AdminList title="Hạng hội viên" rows={props.data.tiers} columns={{ code: "Mã hạng", name: "Tên hạng", min_points: "Điểm tối thiểu", discount_percent: "Giảm giá (%)" }} addLabel="Thêm hạng" emptyHint="Tạo hạng hội viên để thiết lập ưu đãi theo điểm tích lũy." onAdd={() => editTier()} onEdit={editTier} />}</div></TabsContent>
    </Tabs>
  </>;
}

function AdminList({ title, addLabel, emptyHint, rows = [], columns: labels, format = {}, onAdd, onEdit, onDelete }: { title: string; addLabel: string; emptyHint: string; rows: Row[]; columns: Record<string, string>; format?: Record<string, (value: unknown) => string>; onAdd: () => void; onEdit: (row: Row) => void; onDelete?: (row: Row) => void }) {
  const columns = Object.keys(labels);
  return <Card className="min-w-0 gap-0 overflow-hidden py-0"><div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-4"><h3 className="font-semibold">{title}</h3><Button size="sm" onClick={onAdd}><Plus />{addLabel}</Button></div><Table aria-label={title}><TableHeader><TableRow>{columns.map((column) => <TableHead key={column} scope="col" className="whitespace-normal">{labels[column]}</TableHead>)}<TableHead scope="col"><span className="sr-only">Thao tác</span></TableHead></TableRow></TableHeader><TableBody>{rows.length ? rows.map((row) => <TableRow key={row.id}>{columns.map((column) => <TableCell key={column} className={format[column] ? "tabular-nums" : "whitespace-normal break-words"}>{format[column] ? format[column](row[column]) : String(row[column] ?? "-")}</TableCell>)}<TableCell><div className="flex justify-end gap-1"><Button size="icon-sm" variant="ghost" aria-label={`Sửa ${row.name ?? title}`} onClick={() => onEdit(row)}><Pencil /></Button>{onDelete && <Button size="icon-sm" variant="ghost" className="text-rose-600" aria-label={`Ngừng sử dụng ${row.name ?? title}`} onClick={() => onDelete(row)}><Archive /></Button>}</div></TableCell></TableRow>) : <TableRow><TableCell colSpan={columns.length + 1} className="h-24 px-4 text-center whitespace-normal text-muted-foreground">{emptyHint}</TableCell></TableRow>}</TableBody></Table></Card>;
}

function RoleMatrix(props: ShellProps) {
  const editableRoles = (props.data.roles as Row[]).filter((role) => role.code !== "ADMIN");
  const [roleId, setRoleId] = React.useState(editableRoles[0]?.id ?? "");
  const allPermissions = React.useMemo(() => { const map = new Map<string, Row>(); (props.data.permissionRows as Row[]).forEach((row) => map.set(row.code, row)); return [...map.values()]; }, [props.data.permissionRows]);
  const permissionsForRole = React.useCallback((nextRoleId: string) => new Set((props.data.permissionRows as Row[]).filter((row) => row.role_id === nextRoleId).map((row) => row.code)), [props.data.permissionRows]);
  const [selected, setSelected] = React.useState<Set<string>>(() => permissionsForRole(roleId));
  const modules = [...new Set(allPermissions.map((item) => item.module))];
  return <Card className="gap-5"><CardHeader><div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div><CardTitle>Ma trận phân quyền</CardTitle><CardDescription className="mt-1">Quyền được kiểm tra đồng thời tại giao diện và backend.</CardDescription></div><NativeSelect value={roleId} onChange={(event) => { const nextRoleId = event.target.value; setRoleId(nextRoleId); setSelected(permissionsForRole(nextRoleId)); }}>{editableRoles.map((role) => <NativeSelectOption key={role.id} value={role.id}>{role.name}</NativeSelectOption>)}</NativeSelect></div></CardHeader><CardContent className="space-y-5">{modules.map((module) => <div key={module}><p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{module}</p><div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{allPermissions.filter((item) => item.module === module).map((permission) => <label key={permission.code} className="flex cursor-pointer items-center gap-3 rounded-xl border bg-white p-3 text-sm transition hover:bg-emerald-50"><Checkbox checked={selected.has(permission.code)} onCheckedChange={(checked) => { const next = new Set(selected); if (checked) next.add(permission.code); else next.delete(permission.code); setSelected(next); }} /><span>{permission.name}</span></label>)}</div></div>)}<div className="flex justify-end"><Button onClick={() => props.run("role.permissions", { roleId, permissionCodes: [...selected] })}><ShieldCheck />Lưu phân quyền</Button></div></CardContent></Card>;
}

function AuditView(props: ShellProps) {
  const [query, setQuery] = React.useState("");
  const rows = (props.data.auditLogs as Row[]).filter((row) => `${row.action} ${row.summary} ${row.actor_name ?? ""}`.toLowerCase().includes(query.toLowerCase()));
  return <><SectionHeader title="Nhật ký hoạt động" description="Các thao tác quan trọng được lưu bất biến để truy vết." actions={<div className="relative w-full sm:w-auto"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Tìm trong nhật ký" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm trong nhật ký..." className="w-full bg-white pl-9 sm:w-64" /></div>} /><Card className="gap-0 overflow-hidden py-0"><Table><TableHeader><TableRow><TableHead>Thời gian</TableHead><TableHead>Người thực hiện</TableHead><TableHead>Hành động</TableHead><TableHead>Đối tượng</TableHead><TableHead>Nội dung</TableHead></TableRow></TableHeader><TableBody>{rows.map((row) => <TableRow key={row.id}><TableCell>{dateTime(row.created_at)}</TableCell><TableCell>{row.actor_name || "Hệ thống"}</TableCell><TableCell><Badge variant="outline" className="font-mono text-[10px]">{row.action}</Badge></TableCell><TableCell>{row.entity_type}{row.entity_id ? <span className="ml-1 text-xs text-muted-foreground">{String(row.entity_id).slice(-8)}</span> : null}</TableCell><TableCell className="max-w-md whitespace-normal">{row.summary}</TableCell></TableRow>)}</TableBody></Table></Card></>;
}

// Keep the encoded image within the existing single-row D1 storage budget.
async function prepareAvatar(file: File) {
  if (file.size <= MAX_STORED_AVATAR_BYTES) return file;
  const { isValidAvatarImage } = await import("@/lib/avatar-validation");
  if (!isValidAvatarImage(new Uint8Array(await file.arrayBuffer()), file.type)) {
    throw new Error("Ảnh không hợp lệ hoặc có cạnh vượt quá 4096 px.");
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Không thể xử lý ảnh đại diện.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob || blob.size > MAX_STORED_AVATAR_BYTES) throw new Error("Không thể tối ưu ảnh đại diện.");
    return new File([blob], "avatar.png", { type: blob.type });
  } finally {
    bitmap.close();
  }
}

function ProfileView(props: ShellProps) {
  const [uploading, setUploading] = React.useState(false);
  const uploadAvatar = async (file: File | undefined) => {
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size === 0 || file.size > MAX_AVATAR_BYTES) { toast.error(`Chọn ảnh PNG, JPEG hoặc WebP tối đa ${MAX_AVATAR_LABEL}.`); return; }
    setUploading(true);
    try {
      const form = new FormData(); form.set("image", await prepareAvatar(file));
      const response = await fetch("/api/profile/avatar", { method: "POST", body: form, credentials: "same-origin" });
      if (!response.ok) throw new Error(await response.text() || "Không lưu được ảnh đại diện.");
      props.onAvatarUpdated?.(); toast.success("Đã cập nhật ảnh đại diện.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Không lưu được ảnh đại diện."); }
    finally { setUploading(false); }
  };
  const edit = () => props.openForm({ title: "Cập nhật hồ sơ", fields: [{ key: "fullName", label: "Họ tên", required: true, value: props.data.user.fullName }, { key: "phone", label: "Số điện thoại", value: props.data.user.phone }], onSubmit: (values) => props.run("profile.update", { fullName: formString(values, "fullName"), phone: formOptional(values, "phone") }) });
  const password = () => props.openForm({ title: "Đổi mật khẩu", description: "Mật khẩu cần ít nhất 10 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt.", fields: [{ key: "currentPassword", label: "Mật khẩu hiện tại", type: "password", required: true }, { key: "newPassword", label: "Mật khẩu mới", type: "password", required: true }, { key: "confirmPassword", label: "Nhập lại mật khẩu mới", type: "password", required: true }], onSubmit: (values) => props.run("password.change", { currentPassword: formString(values, "currentPassword"), newPassword: formString(values, "newPassword"), confirmPassword: formString(values, "confirmPassword") }, false) });
  return <>
    <SectionHeader title="Hồ sơ cá nhân" description="Quản lý thông tin hiển thị và ảnh đại diện của tài khoản đang đăng nhập." />
    <div className="grid gap-5 lg:grid-cols-[332px_minmax(0,1fr)]">
      <Card className="border-[#e8e8df] bg-[#fffefa] text-center"><CardContent className="flex flex-col items-center px-6 py-4">
        <AvatarFace name={props.data.user.fullName} version={props.avatarVersion} className="size-28 border-4 border-white text-3xl shadow-lg" />
        <h3 className="mt-5 break-words text-xl font-semibold">{props.data.user.fullName}</h3>
        <p className="mt-1 text-sm text-[#536358]">{props.data.user.roleName} · Tài khoản đang hoạt động</p>
        <Label htmlFor="profile-avatar" className="mt-8 inline-flex min-h-10 cursor-pointer items-center rounded-xl border border-[#dce4d8] bg-[#fffefa] px-4 text-sm font-semibold text-[#254c36] hover:bg-[#eaf3ed]">Tải ảnh đại diện</Label>
        <Input id="profile-avatar" type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading} onChange={(event) => void uploadAvatar(event.target.files?.[0])} aria-label="Tải ảnh đại diện" className="sr-only" />
        <p className="mt-3 text-xs leading-5 text-[#536358]">PNG, JPEG hoặc WebP · tối đa {MAX_AVATAR_LABEL}, mỗi cạnh tối đa 4096 px<br />Ảnh trên 1 MB sẽ được tự động thu gọn trước khi lưu.</p>
        {uploading && <p role="status" className="mt-2 text-sm">Đang lưu ảnh...</p>}
      </CardContent></Card>
      <Card className="gap-0 border-[#e8e8df] bg-[#fffefa] py-0"><CardHeader className="flex flex-row items-center justify-between gap-3 border-b border-[#e8e8df] px-6 py-5"><div><CardTitle>Thông tin cá nhân</CardTitle><CardDescription className="mt-1">Cập nhật tên và số điện thoại liên hệ.</CardDescription></div><Button variant="outline" onClick={edit}><Pencil />Chỉnh sửa</Button></CardHeader><CardContent className="px-6 py-6"><div className="grid gap-x-8 gap-y-8 sm:grid-cols-2"><Info label="Họ và tên" value={props.data.user.fullName} /><Info label="Số điện thoại" value={props.data.user.phone || "Chưa cập nhật"} /><Info label="Email đăng nhập" value={props.data.user.email} /><Info label="Vai trò" value={props.data.user.roleName} /></div><div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-[#e8e8df] pt-6"><div><h3 className="font-semibold">Bảo mật tài khoản</h3><p className="mt-1 text-sm text-[#536358]">Quản lý mật khẩu và phiên đăng nhập.</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={password}><LockKeyhole />Đổi mật khẩu</Button><Button variant="outline" className="border-[#efd2bd] text-[#a15851]" onClick={props.logout}><LogOut />Đăng xuất</Button></div></div></CardContent></Card>
    </div>
  </>;
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><p className="text-xs font-medium text-muted-foreground">{label}</p><p className="mt-1 break-words text-sm font-semibold">{value}</p></div>;
}
