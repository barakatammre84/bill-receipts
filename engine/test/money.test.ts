import { describe, expect, it } from "vitest";
import { cboSection, cboStatus, districtDetail, isStateAgency, parseCboFeed, priceEffects, priceTag, weekLabel } from "../factory/money";

const FEED = `<?xml version="1.0"?><response>
<item key="0"><Title>H.R. 5371, Continuing Appropriations and Extensions Act, 2026</Title><Date>Thu, 18 Sep 2025 10:53:00 -0400</Date><Link>https://www.cbo.gov/publication/61750</Link><Description>As Posted on the Website of the House Committee on Rules, September 16, 2025</Description><Bill_Number>H.R. 5371</Bill_Number></item>
<item key="1"><Title>Legislation considered under suspension of the Rules of the House of Representatives during the week of December 7, 2026</Title><Date>Mon, 07 Dec 2026 09:00:00 -0500</Date><Link>https://www.cbo.gov/publication/63000</Link><Description>Weekly</Description><Bill_Number></Bill_Number></item>
<item key="2"><Title>H.R. 1520, An old bill</Title><Date>Tue, 01 Apr 2025 09:00:00 -0400</Date><Link>https://www.cbo.gov/publication/61000</Link><Description>As reported</Description><Bill_Number> H. R. 1520</Bill_Number></item>
<item key="3"><Title>S. 12, Something &amp; More</Title><Date>Tue, 01 Apr 2025 09:00:00 -0400</Date><Link>https://www.cbo.gov/publication/61001</Link><Description>x</Description><Bill_Number></Bill_Number></item>
</response>`;

describe("CBO's list of cost estimates", () => {
  const L = parseCboFeed(FEED, 119);
  it("reads bill numbers, falling back to the title", () => {
    expect(L.map((l) => l.billId)).toEqual(["119-hr-5371", null, "119-hr-1520", "119-s-12"]);
    expect(L[0].date).toBe("2025-09-18");
    expect(L[3].title).toBe("S. 12, Something & More");
  });
  it("says whether CBO estimated the bill before the vote", () => {
    expect(cboStatus(L, "119-hr-5371", { voteDate: "2025-09-19", textDate: "2025-09-16" }).estimated_before_vote).toBe(true);
    expect(cboStatus(L, "119-hr-5371", { voteDate: "2025-09-17" }).headline).toMatch(/after the vote/);
    expect(cboStatus(L, "119-hr-9999", { voteDate: "2026-12-09" }).headline).toBe("No CBO cost estimate on CBO's list as of the vote.");
  });
  it("does not count an estimate of an older version under a reused bill number", () => {
    const s = cboStatus(L, "119-hr-1520", { voteDate: "2026-12-09", textDate: "2026-12-08" });
    expect(s.estimated_before_vote).toBe(false);
    expect(s.earlier_versions).toHaveLength(1);
    expect(s.headline).toMatch(/earlier, different version/);
  });
  it("points suspension bills to CBO's weekly summary", () => {
    expect(weekLabel("2026-12-07")).toBe("December 7, 2026");
    const s = cboStatus(L, "119-hr-7777", { suspensionWeek: "2026-12-07" });
    expect(s.weekly_summary?.url).toBe("https://www.cbo.gov/publication/63000");
    expect(s.headline).toMatch(/may be in it/);
  });
});

describe("price tag from CBO's own words", () => {
  const text = `Implementing the bill would increase spending subject to appropriation by $12 million and reduce direct spending by $8 million over the 2025-2035 period, CBO estimates. The budgetary effects fall within budget function 550.
  CBO estimates that enacting H.R. 2 would increase direct spending by $3.4 billion and increase revenues by $1.2 billion over the 2027–2036 period. On net, CBO estimates that enacting H.R. 2 would increase deficits by $2.2 billion over the 2027-2036 period. The bill would cost the agency a lot.`;
  const fx = priceEffects(text);
  it("reads every effect and its period", () => {
    expect(fx.map((e) => `${e.change} ${e.what} ${e.amount} ${e.period}`)).toEqual([
      "increase spending subject to appropriation 12000000 2025-2035",
      "decrease direct spending 8000000 2025-2035",
      "increase direct spending 3400000000 2027-2036",
      "increase revenues 1200000000 2027-2036",
      "increase deficits 2200000000 2027-2036",
    ]);
  });
  it("leads with CBO's deficit figure and gives a per-person share", () => {
    const tag = priceTag(fx)!;
    expect(tag.headline).toBe("+$2.2 billion");
    expect(tag.what).toBe("added to federal deficits");
    expect(tag.per_person).toBe("$6.44"); // 2.2e9 / 341.8e6
    expect(tag.per_year).toBe("$220 million");
  });
  it("ignores sentences that are not CBO's", () => {
    expect(priceEffects("The Committee believes the bill would increase direct spending by $5 billion over the 2027-2036 period.")).toEqual([]);
    expect(priceTag([])).toBeNull();
  });
  it("finds the estimate section and notices when CBO's estimate was not ready", () => {
    const toc = `Congressional Budget Office Estimate.............................     8\n`;
    const missing = `${toc}\n                  Congressional Budget Office Estimate\n\n    Pursuant to clause 3(c)(3) of rule XIII, at the time this report was filed, the cost estimate prepared by the Director of the Congressional Budget Office was not available.\n`;
    expect(cboSection(missing)).toEqual(expect.objectContaining({ missing: true }));
    const roman = `\n             VII. CONGRESSIONAL BUDGET OFFICE COST ESTIMATE\n\n    CBO estimates that enacting H.R. 3 would reduce deficits by $40 million over the 2027-2036 period.\n`;
    const s = cboSection(roman)!;
    expect(s.missing).toBe(false);
    expect(priceTag(priceEffects(s.text))!.headline).toBe("−$40 million");
  });
});

describe("district detail", () => {
  it("recognizes state offices but not universities or cities", () => {
    expect(isStateAgency("ILLINOIS STATE BOARD OF EDUCATION", "Illinois")).toBe(true);
    expect(isStateAgency("ILLINOIS DEPARTMENT OF TRANSPORTATION", "Illinois")).toBe(true);
    expect(isStateAgency("STATE OF ILLINOIS", "Illinois")).toBe(true);
    expect(isStateAgency("UNIVERSITY OF ILLINOIS", "Illinois")).toBe(false);
    expect(isStateAgency("CITY OF SPRINGFIELD", "Illinois")).toBe(false);
  });
  it("flags districts where most grant money goes to state offices", () => {
    const g = [{ name: "ILLINOIS STATE BOARD OF EDUCATION", amount: 689e6 }, { name: "ILLINOIS DEPARTMENT OF TRANSPORTATION", amount: 60e6 }, { name: "UNIVERSITY OF ILLINOIS", amount: 12e6 }];
    const d = districtDetail("IL", [{ name: "Department of Education", amount: 7e8 }], g, g, 800e6);
    expect(d.state_pass_through).toBe(true);
    expect(d.recipients[0].state_office).toBe(true);
    expect(districtDetail("IL", [], g.slice(2), g.slice(2), 800e6).state_pass_through).toBe(false);
  });
});
