import { POST as action } from "@/app/api/action/route";
import { AppError, assertSameOrigin, jsonNoStore, queryOne, requireUser } from "@/lib/server";
import { boundedJson, paymentApiError } from "@/lib/payment-api";

export type CheckoutTarget = { sessionId: string; invoiceId: string };
async function existing(sessionId: string) {
  return queryOne<{id:string}>("SELECT id FROM invoices WHERE session_id=? AND status<>'CANCELLED'",sessionId);
}
export async function POST(request: Request) {
  try {
    assertSameOrigin(request); await requireUser(request,"INVOICES_MANAGE");
    const input=await boundedJson(request); const sessionId=input.sessionId;
    if (typeof sessionId!=="string" || sessionId.length>128) throw new AppError("Thiếu phiên chơi.");
    const session=await queryOne<{status:string}>("SELECT status FROM play_sessions WHERE id=?",sessionId);
    if(!session) throw new AppError("Không tìm thấy phiên chơi.",404);
    const recovered=await existing(sessionId);
    if(recovered) return jsonNoStore({ok:true,data:{sessionId,invoiceId:recovered.id} satisfies CheckoutTarget});
    const invoke=(name:string)=>action(new Request(new URL("/api/action",request.url),{
      method:"POST",headers:request.headers,body:JSON.stringify({action:name,payload:{sessionId}}),
    }));
    if (session.status!=="CLOSED") {
      const closed=await invoke("session.end");
      if(!closed.ok) {
        const latest=await queryOne<{status:string}>("SELECT status FROM play_sessions WHERE id=?",sessionId);
        if(latest?.status!=="CLOSED") return closed;
      }
    }
    const created=await invoke("invoice.create");
    const invoice=await existing(sessionId);
    if(invoice) return jsonNoStore({ok:true,data:{sessionId,invoiceId:invoice.id} satisfies CheckoutTarget});
    // A CLOSED session remains recoverable by repeating the same request.
    return created;
  } catch(error) {return paymentApiError(error);}
}
export async function GET(request: Request) {
  try {
    await requireUser(request,"INVOICES_VIEW"); const sessionId=new URL(request.url).searchParams.get("sessionId");
    if(!sessionId) throw new AppError("Thiếu phiên chơi.");
    const invoice=await existing(sessionId); if(!invoice) throw new AppError("Phiên chưa có hóa đơn.",404);
    return jsonNoStore({ok:true,data:{sessionId,invoiceId:invoice.id} satisfies CheckoutTarget});
  } catch(error) {return paymentApiError(error);}
}
