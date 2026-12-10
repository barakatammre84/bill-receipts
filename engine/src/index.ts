// Bill Receipts — data engine (Cloudflare Worker)
//
// Runs on a schedule (see "triggers" in wrangler.jsonc) and keeps the database current with
// official bills, House and Senate votes, and members of Congress. Also serves a read-only API.
import type { DB } from "./db/store";
import { countRows } from "./db/store";
import { makeFetcher } from "./lib/http";
import { discoverBills, JobOptions, processBillQueue, runLogged, syncFloorSchedule, syncHouseVotes, syncLegislators, syncSenateVotes } from "./jobs";
import { handleApi } from "./api";
import { ensureSchema } from "./db/schema";

export interface Env {
  DB: D1Database;
  ADMIN_TOKEN?: string; // secret: lets you trigger a job by hand
  CONTACT?: string; // shown to government sites in our User-Agent
  HOUSE_PER_RUN?: string;
  SENATE_PER_RUN?: string;
  BILLS_PER_RUN?: string;
}

// Must match the "crons" list in wrangler.jsonc. Each schedule runs separately, so each one
// stays well inside Cloudflare's per-run limits (about 1,000 database queries on the paid plan).
const VOTES = "*/15 * * * *";
const BILLS = "*/5 * * * *";
const DISCOVER = "17 */3 * * *";
const DAILY = "41 9 * * *";
const SCHEDULE = "7 * * * *";

function options(env: Env): JobOptions {
  return {
    housePerRun: Number(env.HOUSE_PER_RUN ?? 40),
    senatePerRun: Number(env.SENATE_PER_RUN ?? 40),
    billsPerRun: Number(env.BILLS_PER_RUN ?? 60),
  };
}

export async function runJob(name: string, db: DB, env: Env) {
  const get = makeFetcher(env.CONTACT);
  const opts = options(env);
  switch (name) {
    case "legislators":
      return runLogged(db, name, () => syncLegislators(db, get));
    case "house_votes":
      return runLogged(db, name, () => syncHouseVotes(db, get, opts));
    case "senate_votes":
      return runLogged(db, name, () => syncSenateVotes(db, get, opts));
    case "discover_bills":
      return runLogged(db, name, () => discoverBills(db, get, opts));
    case "process_bills":
      return runLogged(db, name, () => processBillQueue(db, get, opts));
    case "floor_schedule":
      return runLogged(db, name, () => syncFloorSchedule(db, get, opts));
    default:
      return { ok: false, items: 0, message: `Unknown job "${name}"` };
  }
}

export default {
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const db = env.DB as unknown as DB;
    const work = async () => {
      await ensureSchema(db);
      switch (event.cron) {
        case DAILY:
          await runJob("legislators", db, env);
          return;
        case DISCOVER:
          await runJob("discover_bills", db, env);
          return;
        case SCHEDULE:
          await runJob("floor_schedule", db, env);
          return;
        case BILLS:
          await runJob("process_bills", db, env);
          return;
        case VOTES: {
          // On the very first run, load members and the bill list first.
          if ((await countRows(db, "legislators")) === 0) await runJob("legislators", db, env);
          const discovered = await db
            .prepare("SELECT COUNT(*) AS n FROM sync_log WHERE job = 'discover_bills' AND ok = 1")
            .first<{ n: number }>();
          if (!discovered?.n) await runJob("discover_bills", db, env);
          if ((await countRows(db, "floor_items")) === 0) await runJob("floor_schedule", db, env);
          await runJob("house_votes", db, env);
          await runJob("senate_votes", db, env);
          return;
        }
        default:
          console.warn(`No job is set up for schedule "${event.cron}"`);
      }
    };
    ctx.waitUntil(work());
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const db = env.DB as unknown as DB;
    const url = new URL(req.url);
    await ensureSchema(db);

    // Manual trigger: POST /admin/run?job=house_votes  with header  Authorization: Bearer <ADMIN_TOKEN>
    if (url.pathname === "/admin/run") {
      if (req.method !== "POST") return new Response("Use POST", { status: 405 });
      const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
      if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
      const result = await runJob(url.searchParams.get("job") ?? "", db, env);
      return Response.json(result, { status: result.ok ? 200 : 500 });
    }

    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Read-only API", { status: 405 });
    try {
      return await handleApi(req, db);
    } catch (e) {
      return Response.json({ error: "Server error", detail: String(e) }, { status: 500 });
    }
  },
};
