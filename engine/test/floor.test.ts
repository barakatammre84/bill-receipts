// House floor schedule: parser, job, the /api/week feed and the /api/lawmakers lookup.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { applyMigrations, openLocalDb } from "../scripts/sqlite-db";
import { addDays, billStatusUrlForId, floorScheduleUrl, mondayOf, parseFloorSchedule } from "../src/sources/floor";
import { processBillQueue, syncFloorSchedule, syncHouseVotes, type JobOptions } from "../src/jobs";
import { handleApi, plainCategory } from "../src/api";
import { statements } from "../src/db/sql-split";
import type { Fetcher } from "../src/lib/http";

const fx = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const WEEK_URL = "https://docs.house.gov/billsthisweek/20261207/20261207.xml";

function fakeInternet(routes: Record<string, string>, statuses: Record<string, number> = {}): Fetcher {
  return async (url: string) =>
    url in routes ? { status: 200, body: routes[url] } : { status: statuses[url] ?? 404, body: "" };
}
function freshDb() {
  const db = openLocalDb();
  applyMigrations(db);
  return db;
}
const opts = (now: string): JobOptions => ({ housePerRun: 5, senatePerRun: 5, billsPerRun: 10, now: new Date(now) });

describe("floor schedule parser", () => {
  it("reads every item with its plain bill ID, title, text link and category", () => {
    const week = parseFloorSchedule(fx("floor-2026-12-07-trimmed.xml"), WEEK_URL)!;
    expect(week.weekDate).toBe("2026-12-07");
    expect(week.congress).toBe(119);
    expect(week.items).toHaveLength(7);
    const farm = week.items.find((i) => i.itemId === "409948")!;
    expect(farm).toMatchObject({
      legisNum: "H.R. 11270",
      billId: "119-hr-11270",
      title: "Farm, Food, and National Security Act of 2026",
      docUrl: "https://docs.house.gov/billsthisweek/20261207/FFNSA26_01_xml.pdf",
      removedAt: null,
      categoryOrder: 4,
    });
    // Trailing spaces in the House's file are cleaned up
    expect(week.items.find((i) => i.itemId === "409879")!.legisNum).toBe("H.R. 8597");
    expect(week.items.find((i) => i.itemId === "409944")!.billId).toBe("119-hres-1684");
  });

  it("returns null for a page that is not a schedule", () => {
    expect(parseFloorSchedule("<!DOCTYPE html><html><body>Not found</body></html>", WEEK_URL)).toBeNull();
  });

  it("works out the week's Monday in Washington time and builds the House's file address", () => {
    expect(mondayOf(new Date("2026-12-09T23:00:00Z"))).toBe("2026-12-07"); // Wednesday
    expect(mondayOf(new Date("2026-12-13T23:00:00Z"))).toBe("2026-12-07"); // Sunday evening
    expect(mondayOf(new Date("2026-12-14T03:00:00Z"))).toBe("2026-12-07"); // still Sunday night in D.C.
    expect(mondayOf(new Date("2026-12-14T15:00:00Z"))).toBe("2026-12-14");
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(floorScheduleUrl("2026-12-07")).toBe(WEEK_URL);
    expect(billStatusUrlForId("119-hr-11270")).toBe("https://www.govinfo.gov/bulkdata/BILLSTATUS/119/hr/BILLSTATUS-119hr11270.xml");
  });

  it("gives plain-English names to the House's headings", () => {
    expect(plainCategory("Items that may be considered under suspension of the rules").label).toBe("Fast-track vote");
    expect(plainCategory("Items that may be considered pursuant to a rule").label).toBe("Full debate");
    expect(plainCategory("Items that may be considered").label).toBe("May come up");
  });
});

describe("floor schedule job and weekly feed", () => {
  it("saves the week, marks dropped items, and moves its bills to the front of the download line", async () => {
    const db = freshDb();
    db.raw.exec(`INSERT INTO bill_queue (source_xml_url, file_modified, queued_at) VALUES ('https://example.gov/old-bill.xml', '2026-12-09T10:00', 'x')`);
    const xml = fx("floor-2026-12-07-trimmed.xml").replace(
      '<floor-item id="409878" add-date="2026-12-02T17:20:36.387" remove-date=""',
      '<floor-item id="409878" add-date="2026-12-02T17:20:36.387" remove-date="2026-12-08T10:00:00"',
    );
    const r = await syncFloorSchedule(db, fakeInternet({ [WEEK_URL]: xml }), opts("2026-12-09T23:00:00Z"));
    expect(r.items).toBe(7);
    expect(r.message).toContain("2026-12-14: not posted (404)");

    const removed = db.raw.prepare("SELECT removed_at FROM floor_items WHERE item_id = '409878'").get() as { removed_at: string };
    expect(removed.removed_at).toBe("2026-12-08T10:00:00");
    // 7 items, 1 dropped -> 6 bills queued ahead of the older file
    const q = db.raw.prepare("SELECT source_xml_url, priority FROM bill_queue ORDER BY priority DESC, file_modified DESC").all() as any[];
    expect(q.filter((x) => x.priority === 1)).toHaveLength(6);
    expect(q.at(-1).source_xml_url).toBe("https://example.gov/old-bill.xml");

    // Running again replaces the week instead of adding duplicates
    await syncFloorSchedule(db, fakeInternet({ [WEEK_URL]: xml }), opts("2026-12-09T23:30:00Z"));
    expect((db.raw.prepare("SELECT COUNT(*) n FROM floor_items").get() as any).n).toBe(7);
  });

  it("fails loudly when the House site blocks us, so the health page shows it", async () => {
    const db = freshDb();
    const blocked = fakeInternet({}, { [WEEK_URL]: 403, "https://docs.house.gov/billsthisweek/20261214/20261214.xml": 403 });
    await expect(syncFloorSchedule(db, blocked, opts("2026-12-09T23:00:00Z"))).rejects.toThrow(/unavailable/);
  });

  it("serves this week's bills with details, votes and plain labels", async () => {
    const db = freshDb();
    await syncFloorSchedule(db, fakeInternet({ [WEEK_URL]: fx("floor-2026-12-07-trimmed.xml") }), opts("2026-12-09T23:00:00Z"));
    // One scheduled bill gets its official details; one gets a recorded vote this week.
    const ndaaUrl = billStatusUrlForId("119-s-1071");
    db.raw.exec(`INSERT INTO floor_items (item_id, week_date, category, category_order, item_order, legis_num, bill_id, title, source_url, synced_at)
                 VALUES ('x1', '2026-12-07', 'Items that may be considered pursuant to a rule', 4, 9, 'S. 1071', '119-s-1071', 'Test', '${WEEK_URL}', 'x')`);
    db.raw.exec(`INSERT INTO bill_queue (source_xml_url, file_modified, queued_at, priority) VALUES ('${ndaaUrl}', 'x', 'x', 2)`);
    await processBillQueue(db, fakeInternet({ [ndaaUrl]: fx("BILLSTATUS-119s1071.xml") }), opts("2026-12-09T23:00:00Z"));
    db.raw.exec(`INSERT INTO roll_calls (vote_id, chamber, congress, session, roll_number, vote_date, question, result, bill_id, yea, nay, source_url, synced_at)
                 VALUES ('house-2026-346', 'house', 119, 2, 346, '2026-12-09T17:49', 'On Motion to Suspend the Rules and Pass', 'Passed', '119-hr-8597', 296, 126, 'https://clerk.house.gov/evs/2026/roll346.xml', 'x'),
                        ('senate-119-2-299', 'senate', 119, 2, 299, '2026-12-09T11:54', 'On the Motion to Proceed', 'Rejected', '119-sconres-40', 40, 58, 'https://www.senate.gov/x.xml', 'x'),
                        ('house-2026-300', 'house', 119, 2, 300, '2026-11-20T10:00', 'Q', 'Passed', '119-hr-8597', 1, 1, 'https://clerk.house.gov/evs/2026/roll300.xml', 'x')`);

    const res = await handleApi(new Request("https://engine.test/api/week"), db);
    const body = (await res.json()) as any;
    expect(body.week).toBe("2026-12-07");
    expect(body.bills).toHaveLength(8);
    // The bill voted on this week comes first, with only this week's vote
    expect(body.bills[0].label).toBe("H.R. 8597");
    expect(body.bills[0].how.label).toBe("Fast-track vote");
    expect(body.bills[0].votes.map((v: any) => v.vote_id)).toEqual(["house-2026-346"]);
    const ndaa = body.bills.find((b: any) => b.bill_id === "119-s-1071");
    expect(ndaa.details_ready).toBe(true);
    expect(ndaa.summary.length).toBeLessThanOrEqual(605);
    expect(ndaa.flags.map((f: any) => f.flag)).toContain("must_pass");
    const farm = body.bills.find((b: any) => b.bill_id === "119-hr-11270");
    expect(farm).toMatchObject({ details_ready: false, title: "Farm, Food, and National Security Act of 2026", summary: null });
    // Votes this week on bills not on the House schedule (like Senate votes) are listed separately
    expect(body.other_votes.map((v: any) => v.vote_id)).toEqual(["senate-119-2-299"]);
  });

  it("finds a person's lawmakers by state and district and lists how each voted", async () => {
    const db = freshDb();
    db.raw.exec(`INSERT INTO legislators (bioguide_id, lis_id, full_name, last_name, chamber, party, state, district, in_office, updated_at) VALUES
      ('A000370', NULL, 'Alma S. Adams', 'Adams', 'house', 'Democrat', 'NC', 12, 1, 'x'),
      ('F000450', NULL, 'Virginia Foxx', 'Foxx', 'house', 'Republican', 'NC', 5, 1, 'x'),
      ('T000476', 'S384', 'Thom Tillis', 'Tillis', 'senate', 'Republican', 'NC', NULL, 1, 'x'),
      ('B001305', 'S429', 'Ted Budd', 'Budd', 'senate', 'Republican', 'NC', NULL, 1, 'x')`);
    const get = fakeInternet({
      "https://clerk.house.gov/evs/2025/roll320.xml": fx("house-2025-roll320.xml"),
      "https://clerk.house.gov/evs/2025/roll321.xml": fx("house-missing-roll.xml"),
    });
    db.raw.exec("INSERT INTO sync_state VALUES ('house:2025:last_roll', '319', 'x')");
    await syncHouseVotes(db, get, opts("2025-12-20T12:00:00Z"));

    const res = await handleApi(new Request("https://engine.test/api/lawmakers?state=nc&district=12&since=2025-01-01"), db);
    const body = (await res.json()) as any;
    expect(body.members.map((m: any) => m.bioguide_id).sort()).toEqual(["A000370", "B001305", "T000476"]);
    expect(body.votes).toHaveLength(1);
    expect(Object.keys(body.votes[0].positions)).toEqual(["A000370"]);

    const bad = await handleApi(new Request("https://engine.test/api/lawmakers?state=North"), db);
    expect(bad.status).toBe(400);
  });
});

describe("self-setup of the database", () => {
  it("splits every migration file into statements that run cleanly on an empty database", () => {
    const db = openLocalDb();
    const dir = join(import.meta.dirname, "..", "migrations");
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      for (const s of statements(readFileSync(join(dir, f), "utf8"))) db.raw.exec(s);
    }
    const tables = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[]).map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(["bills", "roll_calls", "member_votes", "floor_items", "bill_queue"]));
  });
});
