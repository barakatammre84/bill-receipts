// Tests use real files downloaded from the official sites (in test/fixtures).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { congressForDate, govinfoListingDate, houseDate, normalizeBillRef, senateDate, stripHtml } from "../src/lib/util";
import { parseHouseRoll, parseSenateMenu, parseSenateVote } from "../src/sources/votes";
import { parseBillStatus } from "../src/sources/billstatus";
import { computeFlags, countDistinctMeasures } from "../src/analysis/flags";
import { parseLegislators } from "../src/sources/legislators";

const fx = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const flagsOf = (file: string) => {
  const bill = parseBillStatus(fx(file), "https://example/" + file)!;
  return { bill, flags: computeFlags(bill), codes: computeFlags(bill).map((f) => f.flag).sort() };
};

describe("helpers", () => {
  it("normalizes the different ways bills are written", () => {
    expect(normalizeBillRef("H R 3838", 119)).toBe("119-hr-3838");
    expect(normalizeBillRef("H RES 682", 119)).toBe("119-hres-682");
    expect(normalizeBillRef("H J RES 1", 119)).toBe("119-hjres-1");
    expect(normalizeBillRef("S.Con.Res. 40", 119)).toBe("119-sconres-40");
    expect(normalizeBillRef("S. 5", 119)).toBe("119-s-5");
    expect(normalizeBillRef("QUORUM", 119)).toBeNull();
    expect(normalizeBillRef("PN1272-16", 119)).toBeNull();
  });

  it("knows which Congress and session a date is in", () => {
    expect(congressForDate(new Date("2026-12-09T12:00:00Z"))).toEqual({ congress: 119, session: 2, startYear: 2025 });
    expect(congressForDate(new Date("2025-02-01T12:00:00Z"))).toEqual({ congress: 119, session: 1, startYear: 2025 });
    expect(congressForDate(new Date("2027-01-02T12:00:00Z")).congress).toBe(119); // new Congress starts Jan 3
    expect(congressForDate(new Date("2027-01-05T12:00:00Z"))).toEqual({ congress: 120, session: 1, startYear: 2027 });
  });

  it("reads government date formats", () => {
    expect(houseDate("3-Jan-2025", "12:33")).toBe("2025-01-03T12:33");
    expect(senateDate("January 9, 2025,  02:54 PM")).toBe("2025-01-09T14:54");
    expect(senateDate("July 1, 2025,  12:05 AM")).toBe("2025-07-01T00:05");
    expect(govinfoListingDate("07-Dec-2026 21:04")).toBe("2026-12-07T21:04");
  });

  it("turns CRS summary HTML into plain text", () => {
    expect(stripHtml("<p><strong>Act</strong></p><p>This bill&nbsp;does X &amp; Y.</p>")).toBe("Act\nThis bill does X & Y.");
  });
});

describe("House votes", () => {
  it("parses a real roll call (final FY2026 NDAA vote, roll 320)", () => {
    const rc = parseHouseRoll(fx("house-2025-roll320.xml"), 2025, "u")!;
    expect(rc.voteId).toBe("house-2025-320");
    expect(rc.billId).toBe("119-s-1071");
    expect(rc.yea).toBe(312);
    expect(rc.nay).toBe(112);
    expect(rc.members.length).toBeGreaterThan(420);
    expect(rc.members[0].memberId).toMatch(/^[A-Z]\d{6}$/);
    expect(rc.members.filter((m) => m.position === "Yea" || m.position === "Aye").length).toBe(312);
  });

  it("treats the Clerk's 'missing roll' page as no vote", () => {
    expect(parseHouseRoll(fx("house-missing-roll.xml"), 2026, "u")).toBeNull();
  });
});

describe("Senate votes", () => {
  it("parses a real Senate vote (vote 648, concur on S. 1071)", () => {
    const rc = parseSenateVote(fx("senate-119-1-648.xml"), "u")!;
    expect(rc.voteId).toBe("senate-119-1-648");
    expect(rc.billId).toBe("119-s-1071");
    expect(rc.yea).toBe(77);
    expect(rc.nay).toBe(20);
    expect(rc.members.length).toBe(100);
    expect(rc.members[0].memberId).toMatch(/^S\d{3}$/);
  });

  it("reads the Senate vote list", () => {
    const nums = parseSenateMenu(fx("senate-menu-119-2-sample.xml"));
    expect(nums).toEqual([297, 298, 299]);
  });
});

describe("bills and receipts (flags)", () => {
  it("catches a shell bill: S. 1071 filed as a veterans bill, became the FY2026 NDAA", () => {
    const { bill, flags, codes } = flagsOf("BILLSTATUS-119s1071.xml");
    expect(bill.billId).toBe("119-s-1071");
    expect(bill.status).toBe("became_law");
    expect(bill.title).toMatch(/National Defense Authorization Act for Fiscal Year 2026/);
    expect(bill.introducedTitle).toMatch(/disinter the remains/i);
    expect(codes).toEqual(["folded_in", "must_pass", "title_changed"]);
    // 13 titles listed, but "BUST Fentanyl Act" and its spelled-out name are the same act
    expect(flags.find((f) => f.flag === "folded_in")!.label).toBe("Includes 12 other named acts");
    // The Senate held recorded votes on the final version, so no "no recorded vote" flag.
    expect(codes).not.toContain("no_recorded_vote");
    // Every flag must carry evidence from the official record.
    for (const f of flags) expect(f.evidence.length).toBeGreaterThan(10);
  });

  it("flags the FY2026 omnibus: bundled, must-pass, passed 2 days after filing", () => {
    const { bill, codes, flags } = flagsOf("BILLSTATUS-119hr7148.xml");
    expect(bill.title).toBe("Consolidated Appropriations Act, 2026");
    expect(codes).toEqual(["folded_in", "must_pass", "quick_passage"]);
    expect(flags.find((f) => f.flag === "quick_passage")!.label).toBe("Passed 2 days after it was filed");
    expect(bill.foldedInTitles.length).toBeGreaterThanOrEqual(10);
  });

  it("flags a voice-vote suspension bill (H.R. 4463)", () => {
    const { codes, flags } = flagsOf("BILLSTATUS-119hr4463.xml");
    expect(codes).toContain("no_recorded_vote");
    expect(codes).toContain("suspension");
    expect(flags.find((f) => f.flag === "no_recorded_vote")!.evidence).toMatch(/voice vote/i);
    expect(codes).not.toContain("must_pass");
  });

  it("counts a nickname and its spelled-out name as one act", () => {
    expect(countDistinctMeasures(["SAFE Research Act", "Securing American Funding and Expertise from Adversarial Research Exploitation Act of 2025", "Coast Guard Authorization Act of 2025"])).toBe(2);
    expect(countDistinctMeasures(["SCREEN Act", "Shielding Children’s Retinas from Egregious Exposure on the Net Act"])).toBe(1);
    expect(countDistinctMeasures(["Lumbee Fairness Act"])).toBe(1);
  });

  it("keeps a clean CRS summary", () => {
    const { bill } = flagsOf("BILLSTATUS-119hr7148.xml");
    expect(bill.crsSummary).not.toMatch(/<\/?p>/);
  });
});

describe("legislators", () => {
  it("maps senators and House members and keeps only recent former members", () => {
    const people = [
      { id: { bioguide: "A000001", lis: "S001" }, name: { first: "A", last: "One" }, terms: [{ type: "sen", state: "WA", party: "Democrat", end: "2031-01-03" }] },
      { id: { bioguide: "B000002" }, name: { first: "B", last: "Two" }, terms: [{ type: "rep", state: "CA", district: 12, party: "Republican", end: "2025-01-03" }] },
    ];
    expect(parseLegislators(people).map((p) => p.chamber)).toEqual(["senate", "house"]);
    expect(parseLegislators(people, false, "2025-01-03").map((p) => p.bioguideId)).toEqual(["A000001"]);
  });
});
