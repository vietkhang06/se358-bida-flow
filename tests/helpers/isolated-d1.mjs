import { getPlatformProxy } from "wrangler";
import { mkdtemp, writeFile, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export async function isolatedD1() {
  const directory=await mkdtemp(join(tmpdir(),"bidaflow-phase1-d1-"));
  const configPath=join(directory,"wrangler.json");
  await writeFile(configPath,JSON.stringify({name:"bidaflow-phase1-test",compatibility_date:"2026-05-15",d1_databases:[{binding:"DB",database_name:"phase1-test",database_id:crypto.randomUUID()}]}));
  let proxy;
  const start=async()=>{proxy=await getPlatformProxy({configPath,persist:{path:join(directory,"state")},remoteBindings:false});return proxy.env.DB;};
  try {
    const db=await start(); const migrations=new URL("../../drizzle/",import.meta.url);
    for(const name of (await readdir(migrations)).filter(n=>/^\d+_.*\.sql$/.test(n)).sort()) {
      const sql=await readFile(new URL(name,migrations),"utf8");
      await db.batch(sql.split("--> statement-breakpoint").filter(p=>p.trim()).map(p=>db.prepare(p)));
    }
    return {db,async restart(){await proxy.dispose();return start();},async dispose(){await proxy.dispose();const target=resolve(directory);if(!target.startsWith(resolve(tmpdir())+"\\")&&!target.startsWith(resolve(tmpdir())+"/"))throw new Error("Unsafe temporary cleanup target");await rm(target,{recursive:true,force:true});}};
  } catch(error) {await proxy?.dispose();throw error;}
}
