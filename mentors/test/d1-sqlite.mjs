// Minimal Cloudflare D1 stand-in for local tests, backed by node:sqlite (in memory by default).
// Supports what worker.js uses: prepare(sql).bind(...).first() / .run() / .all(), and batch([...]).
// The tables come straight from db/schema.sql (including mentor_intakes.photo_expires_at), so the test DB can't drift from it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function makeD1(file = ":memory:") {
  const db = new DatabaseSync(file);
  db.exec(fs.readFileSync(path.join(root, "db/schema.sql"), "utf8"));
  const stmt = (sql, args = []) => ({
    bind(...a) {
      // Like D1: undefined is not a bindable value.
      if (a.some(x => x === undefined)) throw new Error("D1_TYPE_ERROR: undefined bind");
      return stmt(sql, a);
    },
    async first(col) { const r = db.prepare(sql).get(...args); return r === undefined ? null : col ? r[col] : { ...r }; },
    async run() { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    async all() { return { success: true, results: db.prepare(sql).all(...args).map(r => ({ ...r })) }; },
  });
  // Like D1's batch(): the statements run in order inside one transaction; if one fails, none are applied.
  async function batch(list) {
    db.exec("BEGIN");
    try { const out = []; for (const s of list) out.push(await s.run()); db.exec("COMMIT"); return out; }
    catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  return { DB: { prepare: sql => stmt(sql), batch }, sqlite: db };
}
