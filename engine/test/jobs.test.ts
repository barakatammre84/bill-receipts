// Runs the real jobs against a local database, with the internet replaced by our saved files.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyMigrations, openLocalDb } from "../scripts/sqlite-db";
import { discoverBills, processBillQueue, syncHouseVotes, syncSenateVotes, type JobOptions } from "../src/jobs";
import type { Fetcher } from "../src/lib/http";
import { handleApi } from "../src/api";

const fx = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const opts: JobOptions = { housePerRun: 10, senatePerRun: 10, billsPerRun: 10, now: new Date("2025-12-20T12:00:00Z") };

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

describe("jobs", () => {
  it("saves House votes in order and stops at the first one not published yet", async () => {
    const db = freshDb();
    db.raw.exec("INSERT INTO sync_state VALUES ('house:2025:last_roll', '319', 'x')");
    const get = fakeInternet({
      "https://clerk.house.gov/evs/2025/roll320.xml": fx("house-2025-roll320.xml"),
      "https://clerk.house.gov/evs/2025/roll321.xml": fx("house-missing-roll.xml"),
    });
    const r = await syncHouseVotes(db, get, opts);
    expect(r.items).toBe(1);
    const row = db.raw.prepare("SELECT value FROM sync_state WHERE key = 'house:2025:last_roll'").get() as { value: string };
    expect(row.value).toBe("320");
    const n = db.raw.prepare("SELECT COUNT(*) AS n FROM member_votes WHERE vote_id = 'house-2025-320'").get() as { n: number };
    expect(n.n).toBeGreaterThan(420);
    // Running again does not duplicate anything
    await syncHouseVotes(db, get, opts);
    const again = db.raw.prepare("SELECT COUNT(*) AS n FROM roll_calls").get() as { n: number };
    expect(again.n).toBe(1);
  });

  it("maps Senate member IDs to official bioguide IDs", async () => {
    const db = freshDb();
    db.raw.exec(
      "INSERT INTO legislators (bioguide_id, lis_id, full_name, chamber, updated_at) VALUES ('B001230', 'S354', 'Tammy Baldwin', 'senate', 'x')",
    );
    db.raw.exec("INSERT INTO sync_state VALUES ('senate:119:1:last_vote', '647', 'x')");
    const menu = fx("senate-menu-119-2-sample.xml").replace(/00299/, "00648").replace(/00298/, "00647").replace(/00297/, "00646");
    const get = fakeInternet({
      "https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_1.xml": menu,
      "https://www.senate.gov/legislative/LIS/roll_call_votes/vote1191/vote_119_1_00648.xml": fx("senate-119-1-648.xml"),
    });
    const r = await syncSenateVotes(db, get, opts);
    expect(r.items).toBe(1);
    const baldwin = db.raw.prepare("SELECT member_id FROM member_votes WHERE name LIKE '%Baldwin%'").get() as { member_id: string };
    expect(baldwin.member_id).toBe("B001230");
    const other = db.raw.prepare("SELECT COUNT(*) AS n FROM member_votes WHERE member_id LIKE 'lis:%'").get() as { n: number };
    expect(other.n).toBe(99); // not in our tiny test member list
  });

  it("finds changed bills, downloads them, and serves them through the API", async () => {
    const db = freshDb();
    const base = "https://www.govinfo.gov/bulkdata/BILLSTATUS/119/s/BILLSTATUS-119s1071.xml";
    const listing = JSON.stringify({
      files: [
        { link: base, fileExtension: "xml", formattedLastModifiedTime: "18-Dec-2025 10:00" },
        { link: "https://www.govinfo.gov/bulkdata/BILLSTATUS/119/s/BILLSTATUS-119-s.zip", fileExtension: "zip", formattedLastModifiedTime: "18-Dec-2025 10:00" },
      ],
    });
    const routes: Record<string, string> = { [base]: fx("BILLSTATUS-119s1071.xml") };
    for (const t of ["hr", "s", "hjres", "sjres", "hconres", "sconres", "hres", "sres"]) {
      routes[`https://www.govinfo.gov/bulkdata/json/BILLSTATUS/119/${t}`] = t === "s" ? listing : JSON.stringify({ files: [] });
    }
    const get = fakeInternet(routes);

    expect((await discoverBills(db, get, opts)).items).toBe(1);
    expect((await processBillQueue(db, get, opts)).items).toBe(1);

    // Second discovery: same timestamp is re-queued but skipped without downloading again
    await discoverBills(db, get, opts);
    const before = get.calls.filter((u) => u === base).length;
    const r = await processBillQueue(db, get, opts);
    expect(r.message).toMatch(/1 unchanged/);
    expect(get.calls.filter((u) => u === base).length).toBe(before);

    const res = await handleApi(new Request("https://x/api/bills/119-s-1071"), db);
    const body = (await res.json()) as any;
    expect(body.bill.label).toBe("S. 1071");
    expect(body.receipts.map((f: any) => f.flag).sort()).toEqual(["folded_in", "must_pass", "title_changed"]);
    expect(Array.isArray(body.bill.actions)).toBe(true);
    expect(body.disclaimer).toMatch(/not affiliated/);

    const list = (await (await handleApi(new Request("https://x/api/bills?flag=title_changed"), db)).json()) as any;
    expect(list.bills[0].flags.length).toBe(3);
  });
});
