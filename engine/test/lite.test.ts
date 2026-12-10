// Free-plan engine: fast parsers must match the full parsers exactly, stay far under 10 ms,
// and the jobs must load newest votes first and store them compactly.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyMigrations, openLocalDb } from "../scripts/sqlite-db";
import { parseHouseRoll, parseSenateMenu, parseSenateVote, houseRollUrl, senateMenuUrl, senateVoteUrl } from "../src/sources/votes";
import { parseFloorSchedule } from "../src/sources/floor";
import {
  LEGISLATORS_CSV_URL, parseCsv, parseFloorScheduleLite, parseHouseRollLite, parseLegislatorsCsv, parseSenateMenuLite, parseSenateVoteLite,
} from "../src/lite/parse";
import { syncBillDetailsLite, syncFloorScheduleLite, syncHouseVotesLite, syncLegislatorsLite, syncSenateVotesLite } from "../src/lite/jobs";
import { handleApi } from "../src/api";
import type { Fetcher } from "../src/lib/http";

const fx = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const MISSING = fx("house-missing-roll.xml");

function fakeInternet(routes: Record<string, string>): Fetcher & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    return url in routes ? { status: 200, body: routes[url] } : { status: 404, body: "" };
  }) as Fetcher & { calls: string[] };
  f.calls = calls;
  return f;
}
function freshDb() {
  const db = openLocalDb();
  applyMigrations(db);
  return db;
}
function cpuMs(fn: () => unknown): number {
  for (let i = 0; i < 5; i++) fn();
  const t = performance.now();
  for (let i = 0; i < 20; i++) fn();
  return (performance.now() - t) / 20;
}

const CSV_HEADER =
  "last_name,first_name,middle_name,suffix,nickname,full_name,birthday,gender,type,state,district,senate_class,party,url,address,phone,contact_form,rss_url,twitter,twitter_id,facebook,youtube,youtube_id,mastodon,bioguide_id,thomas_id,opensecrets_id,lis_id,fec_ids,cspan_id,govtrack_id,votesmart_id,ballotpedia_id,washington_post_id,icpsr_id,wikipedia_id";
const CANTWELL =
  'Cantwell,Maria,,,,Maria Cantwell,1958-10-13,F,sen,WA,,1,Democrat,https://www.cantwell.senate.gov,511 Hart Senate Office Building Washington DC 20510,202-224-3441,https://www.cantwell.senate.gov/public/index.cfm/email-maria,http://www.cantwell.senate.gov/public/index.cfm/rss/feed,SenatorCantwell,117501995,senatorcantwell,SenatorCantwell,UCN52UDqKgvHRk39ncySrIMw,,C000127,00172,N00007836,S275,"S8WA00194,H2WA01054",26137,300018,27122,Maria Cantwell,,39310,Maria Cantwell';
const rep = (id: string, st: string, d: number) =>
  `Rep${id},Pat,,,,Pat Rep${id},1970-01-01,F,rep,${st},${d},,Independent,https://example.house.gov,,,,,,,,,,,${id},,,,,,,,,,,`;

describe("fast parsers give the same answers as the full parsers", () => {
  it("House roll call", () => {
    const xml = fx("house-2025-roll320.xml");
    expect(parseHouseRollLite(xml, 2025, "u")).toEqual(parseHouseRoll(xml, 2025, "u"));
    expect(parseHouseRollLite(MISSING, 2025, "u")).toBeNull();
  });
  it("Senate vote and vote list", () => {
    const xml = fx("senate-119-1-648.xml");
    expect(parseSenateVoteLite(xml, "u")).toEqual(parseSenateVote(xml, "u"));
    const menu = fx("senate-menu-119-2-sample.xml");
    expect(parseSenateMenuLite(menu)).toEqual(parseSenateMenu(menu));
  });
  it("House floor schedule", () => {
    const xml = fx("floor-2026-12-07-trimmed.xml");
    expect(parseFloorScheduleLite(xml, "u")).toEqual(parseFloorSchedule(xml, "u"));
  });
  it("members CSV, including quoted fields with commas", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
    const [m] = parseLegislatorsCsv(`${CSV_HEADER}\r\n${CANTWELL}\r\n`);
    expect(m).toMatchObject({ bioguideId: "C000127", lisId: "S275", chamber: "senate", state: "WA", district: null, party: "Democrat" });
    const [r] = parseLegislatorsCsv(`${CSV_HEADER}\r\n${rep("Z000001", "AK", 0)}\r\n`);
    expect(r).toMatchObject({ chamber: "house", district: 0 });
  });
  it("each fits easily inside the free plan's 10 ms per run", () => {
    const house = fx("house-2025-roll320.xml");
    const senate = fx("senate-119-1-648.xml");
    const floor = fx("floor-2026-12-07-trimmed.xml");
    const t = {
      house: cpuMs(() => parseHouseRollLite(house, 2025, "u")),
      senate: cpuMs(() => parseSenateVoteLite(senate, "u")),
      floor: cpuMs(() => parseFloorScheduleLite(floor, "u")),
    };
    console.log("Fast parser time per file (ms):", t);
    expect(t.house).toBeLessThan(3);
    expect(t.senate).toBeLessThan(3);
    expect(t.floor).toBeLessThan(3);
  });
});

describe("free-plan jobs", () => {
  it("finds the latest House vote and loads newest first, a few per run, stored one row per vote", async () => {
    const db = freshDb();
    const roll = fx("house-2025-roll320.xml");
    // Pretend votes 1..5 exist in 2026 (all reuse the same file, renumbered).
    const routes: Record<string, string> = {};
    for (let n = 1; n <= 5; n++) routes[houseRollUrl(2026, n)] = roll.replace("<rollcall-num>320</rollcall-num>", `<rollcall-num>${n}</rollcall-num>`);
    const get = fakeInternet(routes);
    const now = new Date("2026-12-09T23:00:00Z");
    const r1 = await syncHouseVotesLite(db, get, { now, housePerRun: 2 });
    expect(r1.items).toBe(2);
    const ids = () => (db.raw.prepare("SELECT vote_id FROM roll_calls ORDER BY roll_number").all() as any[]).map((x) => x.vote_id);
    expect(ids()).toEqual(["house-2026-4", "house-2026-5"]);
    await syncHouseVotesLite(db, get, { now, housePerRun: 2 });
    await syncHouseVotesLite(db, get, { now, housePerRun: 2 });
    expect(ids()).toEqual(["house-2026-1", "house-2026-2", "house-2026-3", "house-2026-4", "house-2026-5"]);
    // Compact storage: nothing in the per-member table, everything in the row
    expect((db.raw.prepare("SELECT COUNT(*) n FROM member_votes").get() as any).n).toBe(0);
    const row = db.raw.prepare("SELECT positions_json, members_json FROM roll_calls WHERE vote_id = 'house-2026-5'").get() as any;
    expect(Object.keys(JSON.parse(row.positions_json)).length).toBe(JSON.parse(row.members_json).length);
    // A later run only checks for a new vote
    get.calls.length = 0;
    const r4 = await syncHouseVotesLite(db, get, { now, housePerRun: 2 });
    expect(r4.items).toBe(0);
    expect(get.calls.filter((u) => u.includes("/2026/"))).toEqual([houseRollUrl(2026, 6)]);
  });

  it("never downloads more than its budget, even when files fail", async () => {
    const db = freshDb();
    db.raw.exec("INSERT INTO sync_state VALUES ('house:2026:latest_roll', '50', 'x'), ('house:2025:latest_roll', '0', 'x')");
    const get = fakeInternet({});
    await syncHouseVotesLite(db, get, { now: new Date("2026-12-09T23:00:00Z"), housePerRun: 3 });
    expect(get.calls.filter((u) => u.includes("/2026/")).length).toBeLessThanOrEqual(1 + 3);
  });

  it("loads the newest Senate votes first and matches senators to official IDs", async () => {
    const db = freshDb();
    db.raw.exec(`INSERT INTO legislators (bioguide_id, lis_id, full_name, chamber, state, in_office, updated_at) VALUES ('C000127', 'S275', 'Maria Cantwell', 'senate', 'WA', 1, 'x')`);
    const vote = fx("senate-119-1-648.xml");
    const menu = `<vote_summary><votes><vote><vote_number>00002</vote_number></vote><vote><vote_number>00001</vote_number></vote></votes></vote_summary>`;
    const get = fakeInternet({
      [senateMenuUrl(119, 2)]: menu,
      [senateMenuUrl(119, 1)]: "<vote_summary><votes></votes></vote_summary>",
      [senateVoteUrl(119, 2, 1)]: vote.replace(/<vote_number>648<\/vote_number>/, "<vote_number>1</vote_number>").replace(/<session>1<\/session>/, "<session>2</session>"),
      [senateVoteUrl(119, 2, 2)]: vote.replace(/<vote_number>648<\/vote_number>/, "<vote_number>2</vote_number>").replace(/<session>1<\/session>/, "<session>2</session>"),
    });
    const r = await syncSenateVotesLite(db, get, { now: new Date("2026-12-09T23:00:00Z"), senatePerRun: 1 });
    expect(r.items).toBe(1);
    const row = db.raw.prepare("SELECT vote_id, positions_json FROM roll_calls").get() as any;
    expect(row.vote_id).toBe("senate-119-2-2");
    const pos = JSON.parse(row.positions_json);
    expect(Object.keys(pos)).toContain("C000127");
  });

  it("refuses to save a partial member list", async () => {
    const db = freshDb();
    const get = fakeInternet({ [LEGISLATORS_CSV_URL]: `${CSV_HEADER}\r\n${CANTWELL}\r\n` });
    await expect(syncLegislatorsLite(db, get)).rejects.toThrow(/partial/);
    const many = [CANTWELL, ...Array.from({ length: 520 }, (_, i) => rep(`X${String(i).padStart(6, "0")}`, "TX", (i % 38) + 1))];
    const ok = await syncLegislatorsLite(db, fakeInternet({ [LEGISLATORS_CSV_URL]: `${CSV_HEADER}\r\n${many.join("\r\n")}\r\n` }));
    expect(ok.items).toBe(521);
  });

  it("skips rewriting an unchanged schedule", async () => {
    const db = freshDb();
    const get = fakeInternet({ "https://docs.house.gov/billsthisweek/20261207/20261207.xml": fx("floor-2026-12-07-trimmed.xml") });
    const opts = { now: new Date("2026-12-09T23:00:00Z") };
    expect((await syncFloorScheduleLite(db, get, opts)).message).not.toContain("unchanged");
    expect((await syncFloorScheduleLite(db, get, opts)).message).toContain("(unchanged)");
  });

  it("fetches Congress.gov details for scheduled bills, with the key never in the address", async () => {
    const db = freshDb();
    await syncFloorScheduleLite(db, fakeInternet({ "https://docs.house.gov/billsthisweek/20261207/20261207.xml": fx("floor-2026-12-07-trimmed.xml") }), { now: new Date("2026-12-09T23:00:00Z") });
    const calls: string[] = [];
    const get = async (url: string) => {
      calls.push(url);
      if (url === "https://api.congress.gov/v3/bill/119/hr/8597?format=json")
        return { status: 200, body: JSON.stringify({ bill: { title: "Air Traffic Situational Awareness Enhancement Act", latestAction: { actionDate: "2026-12-08", text: "Placed on the Union Calendar, Calendar No. 795." }, legislationUrl: "https://www.congress.gov/bill/119th-congress/house-bill/8597", policyArea: { name: "Transportation and Public Works" }, sponsors: [{ bioguideId: "B001323", fullName: "Rep. Begich, Nicholas J. [R-AK-At Large]" }], summaries: { count: 1 } } }) };
      if (url === "https://api.congress.gov/v3/bill/119/hr/8597/summaries?format=json")
        return { status: 200, body: JSON.stringify({ summaries: [{ actionDesc: "Introduced in House", updateDate: "2026-12-01", text: "<p>This bill requires that the <strong>FAA</strong> install tools.</p>" }] }) };
      return { status: 404, body: "" };
    };
    const r = await syncBillDetailsLite(db, get, { now: new Date("2026-12-09T23:00:00Z"), billsPerRun: 10 });
    expect(r.items).toBe(1);
    expect(calls.every((u) => !/api_key/i.test(u))).toBe(true);
    const b = db.raw.prepare("SELECT label, title, crs_summary, sponsor_name FROM bills WHERE bill_id = '119-hr-8597'").get() as any;
    expect(b).toEqual({ label: "H.R. 8597", title: "Air Traffic Situational Awareness Enhancement Act", crs_summary: "This bill requires that the FAA install tools.", sponsor_name: "Rep. Begich, Nicholas J. [R-AK-At Large]" });
    // Bills not on Congress.gov yet are not asked for again on the next run
    calls.length = 0;
    await syncBillDetailsLite(db, get, { now: new Date("2026-12-09T23:00:00Z"), billsPerRun: 10 });
    expect(calls).toEqual([]);
    expect((await syncBillDetailsLite(db, null)).message).toMatch(/no CONGRESS_API_KEY/);
  });

  it("lawmakers and vote pages read the compact storage", async () => {
    const db = freshDb();
    db.raw.exec(`INSERT INTO legislators (bioguide_id, full_name, last_name, chamber, party, state, district, in_office, updated_at) VALUES
      ('A000370', 'Alma S. Adams', 'Adams', 'house', 'Democrat', 'NC', 12, 1, 'x')`);
    await syncHouseVotesLite(db, fakeInternet({ [houseRollUrl(2025, 1)]: fx("house-2025-roll320.xml").replace("<rollcall-num>320</rollcall-num>", "<rollcall-num>1</rollcall-num>") }), { now: new Date("2025-12-20T12:00:00Z") });
    const res = await handleApi(new Request("https://x.test/api/lawmakers?state=NC&district=12&since=2025-01-01"), db);
    const body = (await res.json()) as any;
    expect(body.votes).toHaveLength(1);
    expect(Object.keys(body.votes[0].positions)).toEqual(["A000370"]);
    const v = (await (await handleApi(new Request("https://x.test/api/votes/house-2025-1"), db)).json()) as any;
    expect(v.members.length).toBeGreaterThan(400);
    expect(v.vote.positions_json).toBeUndefined();
    const m = (await (await handleApi(new Request("https://x.test/api/members/A000370/votes"), db)).json()) as any;
    expect(m.votes).toHaveLength(1);
    const h = (await (await handleApi(new Request("https://x.test/api/health"), db)).json()) as any;
    expect(h.counts.member_votes).toBeGreaterThan(400);
  });
});

import { jobForTime } from "../src/lite/schedule";
describe("one 5-minute schedule takes turns between the jobs", () => {
  it("runs each job often enough", () => {
    const day: Record<string, number> = {};
    for (let i = 0; i < 288; i++) {
      const job = jobForTime(new Date(Date.UTC(2026, 11, 10, 0, i * 5)));
      day[job] = (day[job] ?? 0) + 1;
    }
    expect(day).toEqual({ house_votes: 144, senate_votes: 72, floor_schedule: 24, bill_details: 47, legislators: 1 });
    expect(jobForTime(new Date("2026-12-10T09:55:00Z"))).toBe("legislators");
    expect(jobForTime(new Date("2026-12-10T10:00:30Z"))).toBe("house_votes");
  });
});
