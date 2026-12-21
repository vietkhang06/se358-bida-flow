import { AppError, assertSameOrigin, auditStatement, getRawDb, jsonNoStore, queryOne, randomToken, requireUser, sha256Hex } from "@/lib/server";
import { boundedJson, paymentApiError } from "@/lib/payment-api";
import { effectiveSettings } from "@/lib/payment-settings";
import { imageResponse, type ImageAsset } from "@/lib/image-assets";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request); const user=await requireUser(request,"PAYMENTS_MANAGE");
    const body=await boundedJson(request); const invoiceId=body.invoiceId;
    if (typeof invoiceId!=="string" || !await queryOne("SELECT id FROM invoices WHERE id=? AND status IN ('ISSUED','PAID')",invoiceId)) throw new AppError("Không tìm thấy hóa đơn.",404);
    const token=randomToken(32); const hash=await sha256Hex(token); const expiresAt=Date.now()+10*60*1000;
    const db=getRawDb();
    const results=await db.batch([
      db.prepare("DELETE FROM payment_display_sessions WHERE expires_at<=? OR revoked_at IS NOT NULL").bind(Date.now()),
      db.prepare(`INSERT INTO payment_display_sessions(token_hash,invoice_id,expires_at,created_by)
        SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM payment_display_sessions WHERE created_by=? AND expires_at>? AND revoked_at IS NULL)<20`)
        .bind(hash,invoiceId,expiresAt,user.id,user.id,Date.now()),
      auditStatement(request,user.id,"PAYMENT_DISPLAY_CREATED","INVOICE",invoiceId,"Mở màn hình thanh toán",undefined,{sql:"EXISTS(SELECT 1 FROM payment_display_sessions WHERE token_hash=?)",bindings:[hash]}),
    ]);
    if (!results[1].meta.changes) throw new AppError("Đã đạt giới hạn màn hình thanh toán.",429);
    return jsonNoStore({ok:true,data:{token,expiresAt,endpoint:"/api/payments/display",authorization:"Bearer"}});
  } catch(error) {return paymentApiError(error);}
}
async function displaySession(request: Request) {
  const token=request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) throw new AppError("Phiên hiển thị không hợp lệ hoặc đã hết hạn.",401);
  const session=await queryOne<{invoice_id:string;token_hash:string}>("SELECT invoice_id,token_hash FROM payment_display_sessions WHERE token_hash=? AND expires_at>? AND revoked_at IS NULL",await sha256Hex(token),Date.now());
  if (!session) throw new AppError("Phiên hiển thị không hợp lệ hoặc đã hết hạn.",401);
  return session;
}
export async function GET(request: Request) {
  try {
    const session=await displaySession(request);
    const invoice=await queryOne<{code:string;status:string;amount_due:number}>(`SELECT code,status,MAX(0,total_amount-(SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=invoices.id)) AS amount_due FROM invoices WHERE id=?`,session.invoice_id);
    if (!invoice) throw new AppError("Phiên hiển thị không khả dụng.",404);
    const settings=(await effectiveSettings()).settings;
    const pending=await queryOne<{order_code:string;expected_amount:number;status:string}>("SELECT order_code,expected_amount,status FROM payment_requests WHERE invoice_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1",session.invoice_id);
    const normalize=(value:string)=>value.replace(/[\s.-]/g,"").toUpperCase();
    const manualBank=settings.bank;
    // A SePay request must never display an unrelated manual bank account/QR.
    const bank=pending ? {
      name:settings.payeeBank,code:settings.payeeBank,accountNumber:settings.payeeAccount,accountHolder:"",
      active:Boolean(settings.payeeAccount && settings.payeeBank),
      qrImageId:normalize(manualBank.accountNumber)===normalize(settings.payeeAccount) && normalize(manualBank.code)===normalize(settings.payeeBank) ? manualBank.qrImageId : null,
    } : manualBank;
    if (new URL(request.url).searchParams.get("image")==="1") {
      const asset=bank.active && bank.qrImageId ? await queryOne<ImageAsset>("SELECT * FROM image_assets WHERE id=? AND purpose='BANK_QR' AND deleted_at IS NULL",bank.qrImageId) : null;
      if (!asset) throw new AppError("Chưa có ảnh QR.",404);
      return await imageResponse(asset);
    }
    return jsonNoStore({ok:true,data:{invoiceCode:invoice.code,amountDue:invoice.amount_due,paymentAmount:invoice.status === "PAID" ? 0 : Math.min(pending?.expected_amount ?? invoice.amount_due, invoice.amount_due),
      bank:bank.active?{name:bank.name,code:bank.code,accountNumber:bank.accountNumber,accountHolder:bank.accountHolder,hasQrImage:Boolean(bank.qrImageId)}:null,
      transferReference:pending?.order_code??invoice.code,paymentStatus:["PAID","CANCELLED"].includes(invoice.status) ? invoice.status : pending?.status === "PAID" ? "UNPAID" : pending?.status ?? "UNPAID",
    }});
  } catch(error) {return paymentApiError(error);}
}
export async function DELETE(request: Request) {
  try {
    assertSameOrigin(request); const user=await requireUser(request,"PAYMENTS_MANAGE");
    const body=await boundedJson(request); if(typeof body.invoiceId!=="string") throw new AppError("Thiếu hóa đơn.");
    await getRawDb().batch([
      getRawDb().prepare("UPDATE payment_display_sessions SET revoked_at=? WHERE invoice_id=?").bind(Date.now(),body.invoiceId),
      auditStatement(request,user.id,"PAYMENT_DISPLAY_REVOKED","INVOICE",body.invoiceId,"Đóng màn hình thanh toán"),
    ]);
    return new Response(null,{status:204});
  } catch(error) {return paymentApiError(error);}
}
