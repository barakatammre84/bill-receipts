import type { DB } from "../db/store";
import * as store from "../db/store";

export interface JobResult {
  items: number;
  message: string;
}

/** Runs a job and records how it went in sync_log. Never throws. */
export async function runLogged(db: DB, name: string, fn: () => Promise<JobResult>): Promise<JobResult & { ok: boolean }> {
  const id = await store.logStart(db, name);
  try {
    const r = await fn();
    await store.logFinish(db, id, true, r.items, r.message);
    return { ok: true, ...r };
  } catch (e) {
    const message = e instanceof Error ? `${e.message}` : String(e);
    await store.logFinish(db, id, false, 0, message);
    return { ok: false, items: 0, message };
  }
}

