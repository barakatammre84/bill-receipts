import { describe, expect, it } from "vitest";
import { candidateParties, orgMatchName, orgSlug, orgYear, pacGivingByParty, parseCommitteeOrgs } from "../factory/influence";

const pad = (vals: Record<number, string>, n = 22) => Array.from({ length: n }, (_, i) => vals[i] ?? "").join("|");

describe("organization names", () => {
  it("gives one page id per organization", () => {
    expect(orgSlug("ALTICOR INC")).toBe(orgSlug("ALTICOR INC."));
    expect(orgSlug("AT&T SERVICES, INC.")).toBe("at-and-t-services-inc");
  });
  it("matches a lobbying client to the FEC's connected organization without Inc./Corp.", () => {
    expect(orgMatchName("PFIZER, INC")).toBe(orgMatchName("Pfizer Inc."));
    expect(orgMatchName("The Boeing Company")).toBe(orgMatchName("BOEING CO"));
    expect(orgMatchName("PFIZER HOLDINGS")).not.toBe(orgMatchName("PFIZER INC"));
  });
});

describe("an organization's lobbying year", () => {
  const f = (o: Record<string, any>) => ({
    filing_year: 2026, filing_type: "Q1", filing_period: "first_quarter", filing_period_display: "1st Quarter (Jan 1 - Mar 31)",
    dt_posted: "2026-04-10", client: { name: "ACME CORP", general_description: "Maker of anvils", state: "OH" },
    registrant: { id: 1, name: "ACME CORP" }, income: null, expenses: "100000", lobbying_activities: [{ general_issue_code_display: "Taxation/Internal Revenue Code" }],
    filing_document_url: "https://lda.gov/f/1", ...o,
  });
  const results = [
    f({}),
    f({ dt_posted: "2026-05-01", expenses: "120000", filing_type: "1A", filing_document_url: "https://lda.gov/f/1a" }), // amendment replaces the original
    f({ filing_type: "Q2", filing_period: "second_quarter", filing_period_display: "2nd Quarter (Apr 1 - June 30)", dt_posted: "2026-07-15", expenses: "80000", filing_document_url: "https://lda.gov/f/2" }),
    f({ registrant: { id: 9, name: "K STREET PARTNERS" }, income: "30000", expenses: null, lobbying_activities: [{ general_issue_code_display: "Trade (Domestic/Foreign)" }] }),
    f({ filing_type: "RR", filing_period: "", registrant: { id: 8, name: "NEW FIRM LLC" } }), // registration, not a report
    f({ client: { name: "ACME CORPORATION OF AMERICA" } }), // a different client the name search also returned
  ];
  it("counts each report once and keeps its own spending apart from outside firms' income", () => {
    const y = orgYear(results, "ACME CORP.", 2026);
    expect(y.reports).toBe(3);
    expect(y.own_reports).toBe(2);
    expect(y.own_expenses).toBe(200000);
    expect(y.firms).toEqual([{ name: "K STREET PARTNERS", income: 30000 }]);
    expect(y.issues).toEqual(["Taxation/Internal Revenue Code", "Trade (Domestic/Foreign)"]);
    expect(y.described_as).toBe("Maker of anvils");
    expect(y.latest_url).toBe("https://lda.gov/f/2");
  });
});

describe("PAC giving by party", () => {
  it("reads PACs with a connected organization", () => {
    const cm = [
      pad({ 0: "C001", 1: "ACME CORP PAC", 9: "Q", 12: "C", 13: "ACME CORP" }, 15),
      pad({ 0: "C002", 1: "FRIENDS OF JANE", 9: "H" }, 15), // a campaign, not a PAC
      pad({ 0: "C003", 1: "NO ORG PAC", 9: "N" }, 15),
    ].join("\n");
    expect(parseCommitteeOrgs(cm)).toEqual([{ id: "C001", name: "ACME CORP PAC", connected: "ACME CORP", orgType: "C" }]);
  });
  it("splits direct gifts by the candidate's party", () => {
    const party = candidateParties([pad({ 0: "H1", 4: "DEM" }, 30), pad({ 0: "S2", 4: "REP" }, 30), pad({ 0: "H3", 4: "IND" }, 30)].join("\n"));
    const row = (cmte: string, tp: string, amt: string, cand: string, memo = "") => pad({ 0: cmte, 5: tp, 14: amt, 16: cand, 19: memo });
    const text = [row("C001", "24K", "5000", "H1"), row("C001", "24K", "2500", "S2"), row("C001", "24K", "1000", "H3"), row("C001", "24E", "90000", "H1"), row("C001", "24K", "999", "S2", "X"), row("C009", "24K", "7", "H1")].join("\n");
    expect(pacGivingByParty(text, new Set(["C001"]), party).get("C001")).toEqual({ dem: 5000, rep: 2500, other: 1000, candidates: 3 });
  });
});
