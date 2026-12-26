import {createServer} from "node:http";
import {randomUUID} from "node:crypto";
import {pathToFileURL} from "node:url";

export function createSandboxProxy(workerPort = 5190) {
  const nonce=randomUUID();
  const path="/api/payments/sepay/ipn";
  const server=createServer(async(req,res)=>{
    let forwarded = false;
    if (req.method === "POST") {
      const start = Date.now();
      res.on("finish", () => console.log(JSON.stringify({
        at: new Date().toISOString(), ipnPath: req.url === path, status: res.statusCode,
        forwarded, elapsedMs: Date.now()-start,
      })));
    }
    res.setHeader("cache-control","no-store");
    const end=(code,msg="")=>{res.writeHead(code);res.end(msg)};
    if(req.url==="/health" && req.method==="GET")return end(200,nonce);
    if(req.method==="GET" && /^\/?\?sepay=(return|cancel|error)&order=[a-zA-Z0-9_.%-]+$/.test(req.url)){
      res.setHeader("Content-Type","text/plain; charset=utf-8");
      res.setHeader("Referrer-Policy","no-referrer");
      return end(200,"BidaFlow Sandbox — Vui lòng quay lại màn hình thu ngân để kiểm tra kết quả. Trang này không xác nhận thanh toán.");
    }
    if(req.url!==path)return end(404);
    if(req.method!=="POST")return end(405);
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]||""))return end(415);
    try{
      const parts=[];let size=0;
      for await(const part of req){size+=part.length;if(size>65536)return end(413);parts.push(part)}
      const headers={"content-type":req.headers["content-type"]};
      for(const k of ["x-secret-key","x-sepay-signature","x-sepay-timestamp","x-request-id","x-sepay-request-id","x-signature","x-webhook-timestamp"])if(req.headers[k])headers[k]=req.headers[k];
      forwarded = true;
      const r=await fetch(`http://127.0.0.1:${workerPort}`+path,{method:"POST",headers,body:Buffer.concat(parts),redirect:"error",signal:AbortSignal.timeout(10000)});
      await r.body?.cancel();
      res.setHeader("content-type","application/json");
      end(r.status,JSON.stringify({ok:r.ok}));
    }catch{end(503)}
  });
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  createSandboxProxy().listen(5191, "127.0.0.1");
}
