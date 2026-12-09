// Sets up the database tables on first run, so a brand-new database needs no manual commands.
// Each file in migrations/ is applied once, in order, and remembered in the "schema_migrations" table.
// (This does the same thing as `wrangler d1 migrations apply`, which also still works.)
import m0001 from "../../migrations/0001_init.sql";
import m0002 from "../../migrations/0002_floor_schedule.sql";
import m0003 from "../../migrations/0003_compact_votes.sql";
import type { DB } from "./store";
import { statements } from "./sql-split";

export const MIGRATIONS: [string, string][] = [
  ["0001_init.sql", m0001],
  ["0002_floor_schedule.sql", m0002],
  ["0003_compact_votes.sql", m0003],
];

let ready: Promise<void> | null = null;

export function ensureSchema(db: DB): Promise<void> {
  ready ??= apply(db).catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

async function apply(db: DB): Promise<void> {
  await db.prepare("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)").run();
  // A database set up earlier with `wrangler d1 migrations apply` already has these tables; record that instead of re-running.
  const wrangler = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'")
    .first<{ name: string }>();
  const done = new Set(
    (await db.prepare("SELECT name FROM schema_migrations").all<{ name: string }>()).results.map((r) => r.name),
  );
  if (wrangler) {
    for (const r of (await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>()).results) done.add(r.name);
  }
  for (const [name, sql] of MIGRATIONS) {
    if (done.has(name)) continue;
    await db.batch([
      ...statements(sql).map((s) => db.prepare(s)),
      db.prepare("INSERT OR REPLACE INTO schema_migrations (name, applied_at) VALUES (?, ?)").bind(name, new Date().toISOString()),
    ]);
  }
}
