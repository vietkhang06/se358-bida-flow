import { DatabaseSync } from "node:sqlite";
import { readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
const folder=path.join(root,".wrangler/state/v3/d1/miniflare-D1DatabaseObject");
if(!existsSync(folder))throw new Error("No active local D1 directory found; no state created.");
for(const name of readdirSync(folder).filter(n=>n.endsWith(".sqlite")&&n!=="metadata.sqlite")) {
  const file=path.join(folder,name);const db=new DatabaseSync(file,{readOnly:true});
  try {
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name);
    const migrations=tables.includes("d1_migrations")?db.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map(r=>r.name):[];
    const integrity=db.prepare("PRAGMA integrity_check").get().integrity_check;
    const foreignKeys=db.prepare("PRAGMA foreign_key_check").all().length;
    console.log(JSON.stringify({database:file,readOnly:true,migrations,integrity,foreignKeyViolations:foreignKeys,hasPaymentConfiguration:tables.includes("payment_configuration_versions"),backupExists:existsSync(path.join(root,".wrangler/state-backup-before-migrations-20261220"))}));
  } finally {db.close();}
}
