// The automatic jobs, sized for Cloudflare's free plan: each run must finish in 10 ms of computer
// time (waiting for downloads does not count), 50 downloads and 50 database calls.
// So each run does a small, fixed amount of work and the next run carries on.
import type { DB } from "../db/store";
import * as store from "../db/store";
import type { Fetcher } from "../lib/http";
import { congressForDate } from "../lib/util";
import { houseRollUrl, senateMenuUrl, senateVoteUrl } from "../sources/vote-shared";
import { addDays, floorScheduleUrl, mondayOf } from "../sources/floor-shared";
import type { JobResult } from "../lib/run";
import { LEGISLATORS_CSV_URL, parseFloorScheduleLite, parseHouseRollLite, parseLegislatorsCsv, parseSenateMenuLite, parseSenateVoteLite } from "./parse";
import { fetchBillBasics, type KeyedFetcher } from "./congress";

export interface LiteOptions {
  now?: Date;
  housePerRun?: number; // House votes saved per run
  senatePerRun?: number;
  billsPerRun?: number; // each bill is 1 or 2 downloads from Congress.gov
}

const isRoll = (body: string) => body.includes("<rollcall-vote");

// ---------------------------------------------------------------------------
// Members of Congress (daily). Small CSV file, quick to read.
export async function syncLegislatorsLite(db: DB, get: Fetcher): Promise<JobResult> {
  const res = await get(LEGISLATORS_CSV_URL);
  if (res.status !== 200) throw new Error(`Members download returned ${res.status}`);
  const people = parseLegislatorsCsv(res.body);
  if (people.length < 500) throw new Error(`Only ${people.length} members found; refusing to save a partial list`);
  await store.upsertLegislators(db, people);
  // Anyone no longer in the current list has left office.
  await db
    .prepare("UPDATE legislators SET in_office = 0 WHERE bioguide_id NOT IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(people.map((p) => p.bioguideId)))
    .run();
  await store.relinkSenateVotes(db);
  return { items: people.length, message: `${people.length} current members saved` };
}

// ---------------------------------------------------------------------------
// House votes. Newest first, so this week's votes appear within the hour; older ones fill in over time.
async function findLatestHouseRoll(get: Fetcher, year: number, known: number): Promise<number> {
  const exists = async (n: number) => n < 1 || isRoll((await get(houseRollUrl(year, n))).body);
  // Gallop forward from what we know, then narrow down.
  let lo = known; // exists
  let step = known ? 1 : 64;
  let hi = lo + step;
  while (await exists(hi)) {
    lo = hi;
    step *= 2;
    hi = lo + step;
    if (hi > 2000) break;
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await exists(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

export async function syncHouseVotesLite(db: DB, get: Fetcher, opts: LiteOptions = {}): Promise<JobResult> {
  const now = opts.now ?? new Date();
  const budget = opts.housePerRun ?? 2;
  const { startYear } = congressForDate(now);
  const years = [startYear + 1, startYear].filter((y) => y <= now.getUTCFullYear()); // current year first
  let saved = 0;
  let tried = 0;
  const notes: string[] = [];
  for (const year of years) {
    const key = `house:${year}:latest_roll`;
    const known = Number((await store.getState(db, key)) ?? 0);
    // Only look for brand-new votes in the current year; past years are finished.
    const latest = year === now.getUTCFullYear() || !known ? await findLatestHouseRoll(get, year, known) : known;
    if (latest !== known) await store.setState(db, key, String(latest));
    const have = await store.savedRollNumbers(db, `house-${year}-`);
    let missing = 0;
    for (let n = latest; n >= 1; n--) {
      if (have.has(n)) continue;
      missing++;
      if (tried >= budget) continue;
      tried++;
      const url = houseRollUrl(year, n);
      const res = await get(url);
      const rc = res.status === 200 ? parseHouseRollLite(res.body, year, url) : null;
      if (!rc) {
        notes.push(`${year}: roll ${n} not readable (${res.status})`);
        continue;
      }
      await store.saveRollCallCompact(db, rc);
      saved++;
      missing--;
    }
    notes.push(`${year}: latest roll ${latest}, ${missing} still to load`);
  }
  return { items: saved, message: `${saved} House votes saved (${notes.join("; ")})` };
}

// ---------------------------------------------------------------------------
// Senate votes. The Senate lists every vote number, so we load the newest missing ones first.
export async function syncSenateVotesLite(db: DB, get: Fetcher, opts: LiteOptions = {}): Promise<JobResult> {
  const now = opts.now ?? new Date();
  const budget = opts.senatePerRun ?? 3;
  const { congress, session } = congressForDate(now);
  const lis = await store.lisToBioguide(db);
  let saved = 0;
  const notes: string[] = [];
  for (const s of session === 2 ? [2, 1] : [1]) {
    const menu = await get(senateMenuUrl(congress, s));
    if (menu.status !== 200) {
      notes.push(`session ${s}: vote list unavailable (${menu.status})`);
      if (s === session) throw new Error(`Senate vote list unavailable (${menu.status}${menu.detail ? ` ${menu.detail}` : ""})`);
      continue;
    }
    const have = await store.savedRollNumbers(db, `senate-${congress}-${s}-`);
    const todo = parseSenateMenuLite(menu.body).filter((n) => !have.has(n)).reverse();
    for (const n of todo.slice(0, Math.max(0, budget - saved))) {
      const url = senateVoteUrl(congress, s, n);
      const res = await get(url);
      const rc = res.status === 200 ? parseSenateVoteLite(res.body, url) : null;
      if (!rc) {
        notes.push(`session ${s}: vote ${n} not posted yet (${res.status})`);
        continue;
      }
      rc.members = rc.members.map((m) => ({ ...m, memberId: lis.get(m.memberId) ?? `lis:${m.memberId}` }));
      await store.saveRollCallCompact(db, rc);
      saved++;
    }
    notes.push(`session ${s}: ${Math.max(0, todo.length - saved)} still to load`);
    if (saved >= budget) break;
  }
  return { items: saved, message: `${saved} Senate votes saved (${notes.join("; ")})` };
}

// ---------------------------------------------------------------------------
// The House's weekly floor schedule (hourly): this week, and next week once posted.
export async function syncFloorScheduleLite(db: DB, get: Fetcher, opts: LiteOptions = {}): Promise<JobResult> {
  const thisWeek = mondayOf(opts.now ?? new Date());
  const notes: string[] = [];
  const statuses: number[] = [];
  let items = 0;
  for (const week of [thisWeek, addDays(thisWeek, 7)]) {
    const url = floorScheduleUrl(week);
    const res = await get(url);
    statuses.push(res.status);
    const parsed = res.status === 200 ? parseFloorScheduleLite(res.body, url) : null;
    if (!parsed) {
      notes.push(`${week}: not posted (${res.status})`);
      continue;
    }
    const changed = await store.saveFloorWeek(db, parsed);
    items += parsed.items.length;
    notes.push(`${week}: ${parsed.items.length} items${changed ? "" : " (unchanged)"}`);
  }
  if (statuses.every((s) => s !== 200 && s !== 404)) throw new Error(`Floor schedule unavailable: ${notes.join("; ")}`);
  return { items, message: notes.join("; ") };
}

// ---------------------------------------------------------------------------
// Official bill details from Congress.gov, for the bills people will actually see.
export async function syncBillDetailsLite(db: DB, get: KeyedFetcher | null, opts: LiteOptions = {}): Promise<JobResult> {
  if (!get) return { items: 0, message: "Skipped: no CONGRESS_API_KEY secret set" };
  const week = mondayOf(opts.now ?? new Date());
  const ids = await store.billsNeedingDetails(db, week, 6, opts.billsPerRun ?? 6);
  let saved = 0;
  const notYet: string[] = [];
  for (const id of ids) {
    const b = await fetchBillBasics(id, get);
    if (!b) {
      notYet.push(id);
      await store.setState(db, `congress_gov_missing:${id}`, "1");
      continue;
    }
    await store.saveBillBasics(db, b);
    saved++;
  }
  return {
    items: saved,
    message: `${saved} bills updated${notYet.length ? `; not on Congress.gov yet: ${notYet.join(", ")}` : ""}`,
  };
}
