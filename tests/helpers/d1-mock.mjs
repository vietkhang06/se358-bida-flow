import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export function createMockD1(options = {}) {
  const maxBoundParameters = options.maxBoundParameters ?? 100;
  const sqlite = new DatabaseSync(":memory:");
  const drizzleDir = path.resolve(import.meta.dirname, "../../drizzle");
  const migrationFiles = fs
    .readdirSync(drizzleDir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort();
  for (const file of migrationFiles) {
    const schemaSql = fs.readFileSync(path.join(drizzleDir, file), "utf8");
    sqlite.exec(schemaSql);
  }

  function assertBindLimit(params) {
    if (params.length > maxBoundParameters) {
      throw new Error(`D1_ERROR: too many SQL variables (got ${params.length}, max ${maxBoundParameters})`);
    }
  }

  function wrapStatement(query, boundParams = []) {
    return {
      _query: query,
      _params: boundParams,
      bind(...params) {
        assertBindLimit(params);
        return wrapStatement(query, params);
      },
      async first() {
        assertBindLimit(boundParams);
        const stmt = sqlite.prepare(query);
        const normalized = boundParams.map((p) => (p === undefined ? null : p));
        const row = stmt.get(...normalized);
        return row ?? null;
      },
      async all() {
        assertBindLimit(boundParams);
        const stmt = sqlite.prepare(query);
        const normalized = boundParams.map((p) => (p === undefined ? null : p));
        const results = stmt.all(...normalized);
        return { results: results ?? [] };
      },
      async run() {
        assertBindLimit(boundParams);
        const stmt = sqlite.prepare(query);
        const normalized = boundParams.map((p) => (p === undefined ? null : p));
        const info = stmt.run(...normalized);
        return { success: true, meta: { changes: info.changes } };
      },
    };
  }

  const d1 = {
    prepare(query) {
      return wrapStatement(query);
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of statements) {
          assertBindLimit(stmt._params);
          const info = sqlite.prepare(stmt._query).run(...stmt._params.map((p) => (p === undefined ? null : p)));
          results.push({ success: true, meta: { changes: info.changes } });
        }
        sqlite.exec("COMMIT");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
    _raw: sqlite,
  };

  return d1;
}
