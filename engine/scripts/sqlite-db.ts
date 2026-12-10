// A stand-in for Cloudflare D1 that uses Node's built-in SQLite.
// Lets us run the real jobs on a laptop or in tests without a Cloudflare account.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DB, Stmt } from "../src/db/store";

class LocalStmt implements Stmt {
  constructor(private db: DatabaseSync, private sql: string, private values: unknown[] = []) {}
  bind(...values: unknown[]): Stmt {
    return new LocalStmt(this.db, this.sql, values);
  }
  private params(): any[] {
    return this.values.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v));
  }
  async run() {
    return this.db.prepare(this.sql).run(...this.params());
  }
  async all<T>() {
    return { results: this.db.prepare(this.sql).all(...this.params()) as T[] };
  }
  async first<T>() {
    return (this.db.prepare(this.sql).get(...this.params()) as T) ?? null;
  }
}

export function openLocalDb(file = ":memory:"): DB & { raw: DatabaseSync } {
  const db = new DatabaseSync(file);
  return {
    raw: db,
    prepare: (sql: string) => new LocalStmt(db, sql),
    // D1 runs a batch as one transaction; do the same.
    async batch(stmts: Stmt[]) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

export function applyMigrations(db: { raw: DatabaseSync }, dir = join(import.meta.dirname, "..", "migrations")): void {
  for (const f of readdirSync(dir).filter((f: string) => f.endsWith(".sql")).sort()) {
    db.raw.exec(readFileSync(join(dir, f), "utf8"));
  }
}
