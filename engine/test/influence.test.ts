import { describe, expect, it } from "vitest";
import { fecCycle, lobbyingFor, lobbySummary, mentions, parseCandidates, parseCommittees, pickCandidateId, topCommitteeGivers } from "../factory/influence";

const pad = (vals: Record<number, string>, n = 30) => Array.from({ length: n }, (_, i) => vals[i] ?? "").join("|");

describe("FEC bulk files", () => {
  const weball = [
    pad({ 0: "H6XX00001", 1: "DOE, JANE", 5: "1500000.50", 10: "200000", 11: "1000", 12: "5000", 16: "0", 17: "900000", 25: "400000", 26: "15000", 27: "09/30/2026" }),
    pad({ 0: "S6YY00002", 1: "ROE, RICHARD", 5: "8000000" }),
  ].join("\n");
  it("reads candidate totals", () => {
    const c = parseCandidates(weball);
    const d = c.get("H6XX00001")!;
    expect(d.receipts).toBeCloseTo(1500000.5);
    expect(d.individuals).toBe(900000);
    expect(d.pacs).toBe(400000);
    expect(d.party).toBe(15000);
    expect(d.self).toBe(6000);
    expect(d.through).toBe("2026-09-30");
    expect(pickCandidateId(["S4ZZ", "H6XX00001"], "house", c)).toBe("H6XX00001");
    expect(pickCandidateId(["H6XX00001"], "senate", c)).toBeNull();
  });
  it("adds up direct committee gifts only", () => {
    const names = parseCommittees("C001|BUILDERS PAC|x\nC002|NURSES PAC|y");
    const row = (cmte: string, tp: string, amt: string, cand: string, memo = "") => pad({ 0: cmte, 5: tp, 14: amt, 16: cand, 19: memo }, 22);
    const text = [
      row("C001", "24K", "5000", "H6XX00001"),
      row("C001", "24K", "2500", "H6XX00001"),
      row("C002", "24K", "3000", "H6XX00001"),
      row("C002", "24E", "90000", "H6XX00001"), // outside spending: not a gift to the campaign
      row("C002", "24K", "9999", "H6XX00001", "X"), // memo entry
      row("C001", "24K", "1000", "H6OTHER"),
    ].join("\n");
    const top = topCommitteeGivers(text, names, new Set(["H6XX00001"]));
    expect(top.get("H6XX00001")).toEqual([{ name: "BUILDERS PAC", amount: 7500 }, { name: "NURSES PAC", amount: 3000 }]);
    expect(top.has("H6OTHER")).toBe(false);
  });
  it("knows the election cycle", () => {
    expect(fecCycle(new Date("2025-03-01"))).toBe(2026);
    expect(fecCycle(new Date("2026-12-10"))).toBe(2026);
  });
});

describe("lobbying reports", () => {
  const filing = (client: string, firm: string, desc: string, posted: string) => ({
    client: { name: client }, registrant: { name: firm }, filing_period_display: "3rd Quarter (Jul 1 - Sep 30)", filing_year: 2026,
    income: "20000.00", expenses: null, filing_document_url: `https://lda.gov/filings/public/filing/${client}/print/`, dt_posted: posted,
    lobbying_activities: [{ description: desc, general_issue_code_display: "Budget/Appropriations" }],
  });
  it("matches the bill number exactly", () => {
    expect(mentions("H.R. 1520, continuing appropriations", "H.R. 1520")).toBe(true);
    expect(mentions("HR 1520 and others", "H.R. 1520")).toBe(false);
    expect(mentions("H.R.1520", "H.R. 1520")).toBe(true);
    expect(mentions("H.R. 15201", "H.R. 1520")).toBe(false);
  });
  it("keeps one line per organization and drops old reports for reused bill numbers", () => {
    const results = [
      filing("ACME CORP", "ACME CORP", "Issues related to H.R. 1520", "2026-10-20T10:00:00"),
      filing("ACME CORP", "K STREET LLC", "H.R. 1520, funding", "2026-11-01T10:00:00"),
      filing("CITY OF X", "LAW FIRM", "H.R. 15201 only", "2026-10-20T10:00:00"),
      filing("OLD CO", "OLD CO", "H.R. 1520 (original version)", "2025-04-20T10:00:00"),
    ];
    const f = lobbyingFor(results, "H.R. 1520", "2026-09-01");
    expect(f.map((x) => x.client)).toEqual(["ACME CORP", "ACME CORP"]);
    const s = lobbySummary(f);
    expect(s).toHaveLength(1);
    expect(lobbySummary(lobbyingFor([filing("ALTICOR INC", "ALTICOR INC.", "H.R. 1520", "2026-10-01")], "H.R. 1520"))[0].hired).toEqual([]);
    expect(s[0]).toMatchObject({ client: "ACME CORP", reports: 2, hired: ["K STREET LLC"], issue: "Budget/Appropriations" });
  });
});
