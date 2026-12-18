#!/usr/bin/env node
/**
 * Fail-closed, schema-driven FK-topological SQLite/D1 data-dump ordering utility (BK-RC-05).
 *
 * Reads the authoritative table & foreign-key dependency graph directly from a schema SQL
 * dump via SQLite (`sqlite_master` + `PRAGMA foreign_key_list`), lexes multi-line SQL
 * statements accurately, rejects any unknown table or unsupported non-INSERT statement
 * (fail-closed), and outputs parent-before-child ordered INSERT statements safe for
 * `wrangler d1 execute <DB> --remote --file=...`.
 *
 * CLI usage:
 *   node scripts/d1-restore-order.mjs --schema backup_schema.sql --data backup_data.sql --out backup_data_ordered.sql
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const INTERNAL_METADATA_TABLES = new Set(["sqlite_sequence", "_cf_KV", "_cf_METADATA"]);

/**
 * Lexes SQL text into complete semicolon-terminated statements while properly handling
 * single-quoted strings (including escaped `''` and embedded newlines/semicolons),
 * double-quoted/backtick identifiers, `--` line comments, and `/* ... *\/` block comments.
 * Fails closed on unterminated strings, unterminated comments, or trailing unterminated SQL.
 */
export function splitSqlStatements(sql) {
  const statements = [];
  let buf = "";
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = i + 1 < n ? sql[i + 1] : "";

    // Line comment outside quotes
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < n && sql[i] !== "\n") i += 1;
      if (buf.length > 0 && !/\s$/.test(buf)) buf += " ";
      continue;
    }

    // Block comment outside quotes
    if (ch === "/" && next === "*") {
      i += 2;
      let closed = false;
      while (i < n - 1) {
        if (sql[i] === "*" && sql[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error("UNTERMINATED_SQL_COMMENT: Block comment /* ... */ is not closed.");
      }
      if (buf.length > 0 && !/\s$/.test(buf)) buf += " ";
      continue;
    }

    // Single-quoted string literal (supports '' escape and multi-line values)
    if (ch === "'") {
      buf += ch;
      i += 1;
      let closed = false;
      while (i < n) {
        const c = sql[i];
        buf += c;
        i += 1;
        if (c === "'") {
          if (i < n && sql[i] === "'") {
            buf += sql[i];
            i += 1;
          } else {
            closed = true;
            break;
          }
        }
      }
      if (!closed) {
        throw new Error("UNTERMINATED_SQL_STRING: Single-quoted SQL literal is not closed.");
      }
      continue;
    }

    // Double-quoted or backtick identifier
    if (ch === '"' || ch === "`") {
      const quote = ch;
      buf += ch;
      i += 1;
      let closed = false;
      while (i < n) {
        const c = sql[i];
        buf += c;
        i += 1;
        if (c === quote) {
          if (i < n && sql[i] === quote) {
            buf += sql[i];
            i += 1;
          } else {
            closed = true;
            break;
          }
        }
      }
      if (!closed) {
        throw new Error(`UNTERMINATED_SQL_IDENTIFIER: Quoted identifier (${quote}) is not closed.`);
      }
      continue;
    }

    // Statement terminator
    if (ch === ";") {
      const trimmed = buf.trim();
      if (trimmed.length > 0) {
        statements.push(`${trimmed};`);
      }
      buf = "";
      i += 1;
      continue;
    }

    buf += ch;
    i += 1;
  }

  const trailing = buf.trim();
  if (trailing.length > 0) {
    throw new Error(`TRAILING_UNTERMINATED_STATEMENT: Unterminated SQL found at end of dump: ${trailing.slice(0, 80)}`);
  }

  return statements;
}

/**
 * Derives a deterministic parent-before-child topological table order directly from
 * a SQLite/D1 schema SQL dump via `sqlite_master` and `PRAGMA foreign_key_list`.
 * Throws `CYCLIC_FK_DEPENDENCY` if a multi-table FK cycle exists.
 */
export function computeSchemaFkOrder(schemaSql) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(schemaSql);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all()
      .map((row) => String(row.name))
      .filter((name) => !INTERNAL_METADATA_TABLES.has(name));

    const tableSet = new Set(tables);
    const inDegree = new Map(tables.map((t) => [t, 0]));
    const childrenOf = new Map(tables.map((t) => [t, new Set()]));
    const parentsOf = new Map(tables.map((t) => [t, new Set()]));

    for (const table of tables) {
      const escaped = table.replace(/"/g, '""');
      const fks = db.prepare(`PRAGMA foreign_key_list("${escaped}")`).all();
      for (const fk of fks) {
        const parent = String(fk.table);
        if (parent === table) continue; // self-reference does not block table-level order
        if (!tableSet.has(parent)) {
          throw new Error(`MISSING_FK_PARENT_TABLE: Table "${table}" references unknown parent table "${parent}".`);
        }
        if (!parentsOf.get(table).has(parent)) {
          parentsOf.get(table).add(parent);
          childrenOf.get(parent).add(table);
          inDegree.set(table, inDegree.get(table) + 1);
        }
      }
    }

    // Kahn's algorithm with deterministic alphabetical tie-breaking
    const queue = tables.filter((t) => inDegree.get(t) === 0).sort((a, b) => a.localeCompare(b));
    const ordered = [];
    while (queue.length > 0) {
      const current = queue.shift();
      ordered.push(current);
      const nextReady = [];
      for (const child of childrenOf.get(current)) {
        const nextDeg = inDegree.get(child) - 1;
        inDegree.set(child, nextDeg);
        if (nextDeg === 0) nextReady.push(child);
      }
      if (nextReady.length > 0) {
        queue.push(...nextReady);
        queue.sort((a, b) => a.localeCompare(b));
      }
    }

    if (ordered.length !== tables.length) {
      const cycleTables = tables.filter((t) => !ordered.includes(t));
      throw new Error(`CYCLIC_FK_DEPENDENCY: Detected foreign key cycle involving tables: ${cycleTables.join(", ")}`);
    }

    return { tableOrder: ordered, tableSet };
  } finally {
    db.close();
  }
}

const ALLOWED_WRAPPER_RE = /^(?:PRAGMA\s+(?:defer_foreign_keys|foreign_keys)\s*=\s*(?:ON|OFF|TRUE|FALSE|0|1)|BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?|COMMIT(?:\s+TRANSACTION)?);$/i;
const INSERT_TABLE_RE = /^INSERT\s+(?:OR\s+(?:ABORT|FAIL|IGNORE|REPLACE|ROLLBACK)\s+)?INTO\s+(?:"((?:[^"]|"")+)"|`((?:[^`]|``)+)`|([A-Za-z_][A-Za-z0-9_]*))\s*(?:\(|VALUES\b|DEFAULT\s+VALUES\b|SELECT\b)/i;

/**
 * Validates and reorders a `--no-schema` data SQL dump according to the authoritative
 * FK dependency graph of `schemaSql`. Fails closed on any unsupported SQL statement,
 * malformed SQL syntax, or table absent from `schemaSql`.
 */
export function orderDataSqlBySchemaFk(schemaSql, dataSql) {
  const { tableOrder, tableSet } = computeSchemaFkOrder(schemaSql);
  const rank = new Map(tableOrder.map((t, idx) => [t, idx]));
  const statements = splitSqlStatements(dataSql);

  const buckets = new Map(tableOrder.map((t) => [t, []]));
  const statementCountsByTable = {};
  let skippedWrapperStatements = 0;
  let skippedInternalStatements = 0;
  let acceptedInsertCount = 0;

  for (const stmt of statements) {
    if (ALLOWED_WRAPPER_RE.test(stmt)) {
      skippedWrapperStatements += 1;
      continue;
    }

    const match = stmt.match(INSERT_TABLE_RE);
    if (!match) {
      throw new Error(
        `UNSUPPORTED_SQL_STATEMENT: Refusing non-INSERT statement in data dump: ${stmt.slice(0, 120)}`,
      );
    }

    const rawTable = match[1]
      ? match[1].replace(/""/g, '"')
      : match[2]
        ? match[2].replace(/``/g, "`")
        : match[3];

    if (INTERNAL_METADATA_TABLES.has(rawTable)) {
      skippedInternalStatements += 1;
      continue;
    }

    if (!tableSet.has(rawTable) || !rank.has(rawTable)) {
      throw new Error(
        `UNKNOWN_TABLE_IN_DUMP: Data dump inserts into table "${rawTable}" which does not exist in the provided schema.`,
      );
    }

    buckets.get(rawTable).push(stmt);
    statementCountsByTable[rawTable] = (statementCountsByTable[rawTable] ?? 0) + 1;
    acceptedInsertCount += 1;
  }

  const orderedStatements = [];
  for (const table of tableOrder) {
    const list = buckets.get(table);
    if (list && list.length > 0) {
      orderedStatements.push(...list);
    }
  }

  if (orderedStatements.length !== acceptedInsertCount) {
    throw new Error(
      `STATEMENT_COUNT_MISMATCH: Expected ${acceptedInsertCount} ordered INSERT statements, produced ${orderedStatements.length}.`,
    );
  }

  const orderedSql = orderedStatements.length > 0 ? `${orderedStatements.join("\n")}\n` : "";
  const sha256 = crypto.createHash("sha256").update(orderedSql, "utf8").digest("hex");

  return {
    orderedSql,
    tableOrder,
    tablesWithData: tableOrder.filter((t) => (statementCountsByTable[t] ?? 0) > 0),
    statementCountsByTable,
    totalStatements: orderedStatements.length,
    skippedWrapperStatements,
    skippedInternalStatements,
    sha256,
  };
}

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const schemaPath = readArg("--schema");
  const dataPath = readArg("--data");
  const outPath = readArg("--out");
  if (!schemaPath || !dataPath || !outPath) {
    console.error("Usage: node scripts/d1-restore-order.mjs --schema <backup_schema.sql> --data <backup_data.sql> --out <backup_data_ordered.sql>");
    process.exit(2);
  }
  const schemaSql = fs.readFileSync(path.resolve(schemaPath), "utf8");
  const dataSql = fs.readFileSync(path.resolve(dataPath), "utf8");
  const result = orderDataSqlBySchemaFk(schemaSql, dataSql);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(path.resolve(outPath), result.orderedSql, "utf8");
  console.log(
    JSON.stringify(
      {
        schemaPath: path.resolve(schemaPath),
        dataPath: path.resolve(dataPath),
        outPath: path.resolve(outPath),
        schemaTableCount: result.tableOrder.length,
        tablesWithData: result.tablesWithData,
        statementCountsByTable: result.statementCountsByTable,
        totalStatements: result.totalStatements,
        skippedWrapperStatements: result.skippedWrapperStatements,
        skippedInternalStatements: result.skippedInternalStatements,
        sha256: result.sha256,
      },
      null,
      2,
    ),
  );
}
