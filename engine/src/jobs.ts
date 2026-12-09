// The automatic jobs. Each one is safe to run again: it picks up from its last bookmark.
import type { DB } from "./db/store";
import * as store from "./db/store";
import type { Fetcher } from "./lib/http";
import { BILL_TYPES, congressForDate, govinfoListingDate } from "./lib/util";
import { LEGISLATORS_HISTORICAL_URL, LEGISLATORS_URL, parseLegislators } from "./sources/legislators";
import { houseRollUrl, parseHouseRoll, parseSenateMenu, parseSenateVote, senateMenuUrl, senateVoteUrl } from "./sources/votes";
import { parseBillStatus } from "./sources/billstatus";
import { computeFlags } from "./analysis/flags";
import { addDays, billStatusUrlForId, floorScheduleUrl, mondayOf, parseFloorSchedule } from "./sources/floor";

export interface JobOptions {
  housePerRun: number;
  senatePerRun: number;
  billsPerRun: number;
  now?: Date;
}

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

// ---------------------------------------------------------------------------
// 1. Members of Congress (daily)
export async function syncLegislators(db: DB, get: Fetcher, now = new Date()): Promise<JobResult> {
  const res = await get(LEGISLATORS_URL);
  if (res.status !== 200) throw new Error(`Legislators download returned ${res.status}`);
  const people = parseLegislators(JSON.parse(res.body));
  if (people.length < 500) throw new Error(`Only ${people.length} legislators found; refusing to save a partial list`);

  // Former members who served in this Congress (resigned, appointed elsewhere, died)
  const { startYear } = congressForDate(now);
  const hist = await get(LEGISLATORS_HISTORICAL_URL);
  const current = new Set(people.map((p) => p.bioguideId));
  const former =
    hist.status === 200
      ? parseLegislators(JSON.parse(hist.body), false, `${startYear}-01-03`).filter((p) => !current.has(p.bioguideId))
      : [];

  await store.upsertLegislators(db, [...former, ...people]);
  await store.relinkSenateVotes(db);
  return { items: people.length + former.length, message: `${people.length} current and ${former.length} former members saved` };
}

// ---------------------------------------------------------------------------
// 2. House roll-call votes (every 15 minutes)
export async function syncHouseVotes(db: DB, get: Fetcher, opts: JobOptions): Promise<JobResult> {
  const now = opts.now ?? new Date();
  const { startYear } = congressForDate(now);
  const years = [startYear, startYear + 1].filter((y) => y <= now.getUTCFullYear());
  let saved = 0;
  const notes: string[] = [];
  for (const year of years) {
    const key = `house:${year}:last_roll`;
    let last = Number((await store.getState(db, key)) ?? 0);
    while (saved < opts.housePerRun) {
      const url = houseRollUrl(year, last + 1);
      const res = await get(url);
      const rc = res.status === 200 ? parseHouseRoll(res.body, year, url) : null;
      if (!rc) break; // no newer vote published yet
      await store.saveRollCall(db, rc);
      last = rc.rollNumber;
      await store.setState(db, key, String(last));
      saved++;
    }
    notes.push(`${year}: through roll ${last}`);
  }
  return { items: saved, message: `${saved} House votes saved (${notes.join(", ")})` };
}

// ---------------------------------------------------------------------------
// 3. Senate roll-call votes (every 15 minutes)
export async function syncSenateVotes(db: DB, get: Fetcher, opts: JobOptions): Promise<JobResult> {
  const now = opts.now ?? new Date();
  const { congress, session } = congressForDate(now);
  const sessions = session === 2 ? [1, 2] : [1];
  const lis = await store.lisToBioguide(db);
  let saved = 0;
  const notes: string[] = [];
  for (const s of sessions) {
    const key = `senate:${congress}:${s}:last_vote`;
    const last = Number((await store.getState(db, key)) ?? 0);
    const menu = await get(senateMenuUrl(congress, s));
    if (menu.status !== 200) {
      notes.push(`session ${s}: vote list unavailable (${menu.status})`);
      continue;
    }
    const todo = parseSenateMenu(menu.body).filter((n) => n > last);
    let done = last;
    for (const n of todo) {
      if (saved >= opts.senatePerRun) break;
      const url = senateVoteUrl(congress, s, n);
      const res = await get(url);
      const rc = res.status === 200 ? parseSenateVote(res.body, url) : null;
      if (!rc) {
        // Listed but not posted yet, or the site asked us to slow down. Try again next run.
        notes.push(`session ${s}: paused at vote ${n} (site answered ${res.status})`);
        break;
      }
      // Senate files use their own member IDs; switch to the official bioguide IDs.
      rc.members = rc.members.map((m) => ({ ...m, memberId: lis.get(m.memberId) ?? `lis:${m.memberId}` }));
      await store.saveRollCall(db, rc);
      done = n;
      await store.setState(db, key, String(done));
      saved++;
      await new Promise((r) => setTimeout(r, 250)); // be polite to senate.gov
    }
    notes.push(`session ${s}: through vote ${done}`);
  }
  return { items: saved, message: `${saved} Senate votes saved (${notes.join(", ")})` };
}

// ---------------------------------------------------------------------------
// 4a. Find bills that changed (every 3 hours)
export async function discoverBills(db: DB, get: Fetcher, opts: JobOptions): Promise<JobResult> {
  const { congress } = congressForDate(opts.now ?? new Date());
  let queued = 0;
  for (const type of BILL_TYPES) {
    const key = `bills:${congress}:${type}:newest_seen`;
    const seen = (await store.getState(db, key)) ?? "";
    const res = await get(`https://www.govinfo.gov/bulkdata/json/BILLSTATUS/${congress}/${type}`);
    if (res.status !== 200) throw new Error(`GovInfo list for ${type} returned ${res.status}`);
    const files = (JSON.parse(res.body).files ?? []) as { link: string; fileExtension: string; formattedLastModifiedTime: string }[];
    let newest = seen;
    const changed: { url: string; modified: string }[] = [];
    for (const f of files) {
      if (f.fileExtension !== "xml") continue;
      const modified = govinfoListingDate(f.formattedLastModifiedTime);
      if (!modified) continue;
      // ">=" because GovInfo times only go to the minute; duplicates are skipped later.
      if (modified >= seen) changed.push({ url: f.link, modified });
      if (modified > newest) newest = modified;
    }
    await store.queueBillFiles(db, changed);
    if (newest) await store.setState(db, key, newest);
    queued += changed.length;
  }
  return { items: queued, message: `${queued} bill files queued for congress ${congress}` };
}

// 4b. Download and analyze queued bills (every 15 minutes, a batch at a time)
export async function processBillQueue(db: DB, get: Fetcher, opts: JobOptions): Promise<JobResult> {
  const batch = await store.nextQueuedBills(db, opts.billsPerRun);
  let saved = 0;
  let skipped = 0;
  const errors: string[] = [];
  const PARALLEL = 6;
  for (let i = 0; i < batch.length; i += PARALLEL) {
    await Promise.all(
      batch.slice(i, i + PARALLEL).map(async (q) => {
        try {
          if (q.have && q.have === q.modified) {
            await store.dequeueBill(db, q.url);
            skipped++;
            return;
          }
          const res = await get(q.url);
          if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
          const bill = parseBillStatus(res.body, q.url);
          if (!bill) throw new Error("not a bill status file");
          await store.saveBill(db, bill, computeFlags(bill), q.modified);
          saved++;
        } catch (e) {
          await store.markBillFailed(db, q.url);
          errors.push(`${q.url.split("/").pop()}: ${e instanceof Error ? e.message : e}`);
        }
      }),
    );
  }
  const left = Number((await db.prepare("SELECT COUNT(*) AS n FROM bill_queue WHERE attempts < 3").first<{ n: number }>())?.n ?? 0);
  const msg = `${saved} bills saved, ${skipped} unchanged, ${errors.length} errors, ${left} still queued`;
  if (errors.length && saved === 0 && skipped === 0) throw new Error(`${msg}. ${errors.slice(0, 5).join(" | ")}`);
  return { items: saved, message: errors.length ? `${msg}. ${errors.slice(0, 5).join(" | ")}` : msg };
}

// ---------------------------------------------------------------------------
// 5. The House's weekly floor schedule (hourly)
// Saves this week's plan (and next week's, once the House posts it, usually Friday), and moves
// the bills on it to the front of the download line so their details are ready first.
export async function syncFloorSchedule(db: DB, get: Fetcher, opts: JobOptions): Promise<JobResult> {
  const thisWeek = mondayOf(opts.now ?? new Date());
  const notes: string[] = [];
  let items = 0;
  const statuses: number[] = [];
  for (const week of [thisWeek, addDays(thisWeek, 7)]) {
    const url = floorScheduleUrl(week);
    const res = await get(url);
    statuses.push(res.status);
    const parsed = res.status === 200 ? parseFloorSchedule(res.body, url) : null;
    if (!parsed) {
      notes.push(`${week}: not posted (${res.status})`);
      continue;
    }
    await store.saveFloorWeek(db, parsed);
    const stale = await store.staleScheduledBills(db, parsed.weekDate, 6);
    await store.queuePriorityBills(db, stale.map(billStatusUrlForId));
    items += parsed.items.length;
    notes.push(`${week}: ${parsed.items.length} items, ${stale.length} bills queued first`);
  }
  // "Not posted yet" is normal (a 404, or a recess week). Anything else on both weeks means we were blocked.
  if (statuses.every((s) => s !== 200 && s !== 404)) throw new Error(`Floor schedule unavailable: ${notes.join("; ")}`);
  return { items, message: notes.join("; ") };
}
