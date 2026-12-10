// The data engine running inside the main bill-receipts Worker, on Cloudflare's free plan.
// The schedule lives in the main wrangler.jsonc; each schedule runs one small job.
import type { DB } from "../db/store";
import { countRows } from "../db/store";
import { ensureSchema } from "../db/schema";
import { makeFetcher } from "../lib/http";
import { runLogged } from "../lib/run";
import { handleApi } from "../api";
import { makeCongressFetcher } from "./congress";
import { handleRelay, RELAY_PATH } from "./relay";
import { syncBillDetailsLite, syncFloorScheduleLite, syncHouseVotesLite, syncLegislatorsLite, syncSenateVotesLite } from "./jobs";

export interface EngineEnv {
  DB: D1Database;
  CONGRESS_API_KEY?: string;
}

import { CRON, jobForTime } from "./schedule";
export { CRON, jobForTime };

export const ENGINE_API_PATHS = /^\/api\/(health|week|lawmakers|bills|votes|members|flags)(\/|$)/;

export async function runEngineJob(name: string, env: EngineEnv) {
  const db = env.DB as unknown as DB;
  await ensureSchema(db);
  const get = makeFetcher();
  // Until members are loaded, Senate votes can't be matched to people, so load them first.
  if (name !== "legislators" && (await countRows(db, "legislators")) === 0) {
    console.log(`${name}: loading members of Congress first`);
    name = "legislators";
  }
  switch (name) {
    case "legislators":
      return runLogged(db, name, () => syncLegislatorsLite(db, get));
    case "house_votes":
      return runLogged(db, name, () => syncHouseVotesLite(db, get));
    case "senate_votes":
      return runLogged(db, name, () => syncSenateVotesLite(db, get));
    case "floor_schedule":
      return runLogged(db, name, () => syncFloorScheduleLite(db, get));
    case "bill_details":
      return runLogged(db, name, () =>
        syncBillDetailsLite(db, env.CONGRESS_API_KEY ? makeCongressFetcher(env.CONGRESS_API_KEY) : null),
      );
    default:
      return { ok: false, items: 0, message: `Unknown job "${name}"` };
  }
}

export async function engineScheduled(cron: string, scheduledTime: number, env: EngineEnv): Promise<void> {
  if (cron !== CRON) {
    console.warn(`No job is set up for schedule "${cron}"`);
    return;
  }
  const job = jobForTime(new Date(scheduledTime));
  const r = await runEngineJob(job, env);
  console.log(`${job}: ${r.ok ? "ok" : "FAILED"}: ${r.message}`);
}

export async function engineFetch(req: Request, env: EngineEnv): Promise<Response> {
  const db = env.DB as unknown as DB;
  await ensureSchema(db);
  return handleApi(req, db);
}

export { RELAY_PATH };

/** POST from the GitHub Action that relays official Senate vote files (see relay.ts). */
export async function engineRelay(req: Request, env: EngineEnv): Promise<Response> {
  const db = env.DB as unknown as DB;
  await ensureSchema(db);
  return handleRelay(req, db);
}
