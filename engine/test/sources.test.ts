import { describe, expect, it } from "vitest";
import { compareVersions, mergeDistrictSpending, parseSapIndex, reportCitations, reportUrl, reportViews, sapPosition, wordDiff } from "../factory/sources";

describe("White House statements", () => {
  it("reads the bill from each link on the OMB page", () => {
    const html = `<a href="https://www.whitehouse.gov/wp-content/uploads/2026/07/SAP-HR3495.pdf">H.R. 3495 – Example Act</a>
      <a href="https://www.whitehouse.gov/wp-content/uploads/2026/06/SAP-S-Amdt.pdf">Senate Amendment to H.R. 2347 – Other Act</a>
      <a href="https://www.whitehouse.gov/other.pdf">Not a statement</a>`;
    const s = parseSapIndex(html, 119);
    expect(s).toHaveLength(2);
    expect(s[0].billId).toBe("119-hr-3495");
    expect(s[1].billId).toBe("119-hr-2347");
  });
  it("names the stance from the Administration's own words", () => {
    expect(sapPosition("The Administration supports House passage of H.R. 3495.").stance).toBe("Supports");
    expect(sapPosition("The Administration strongly opposes H.R. 1. If presented, the President would veto it.").stance).toBe("Veto threat");
    expect(sapPosition("The Administration opposes the bill.").stance).toBe("Opposes");
    expect(sapPosition("Some preamble. The Administration supports passage. It does X. And Y.").quote).toBe("The Administration supports passage. It does X.");
  });
});

describe("committee reports", () => {
  it("builds GovInfo links and finds report numbers", () => {
    expect(reportUrl("H. Rept. 119-631")).toBe("https://www.govinfo.gov/content/pkg/CRPT-119hrpt631/html/CRPT-119hrpt631.htm");
    expect(reportUrl("S. Rept. 119-139")).toContain("CRPT-119srpt139");
    expect(reportCitations("<committeeReports><committeeReport><citation>H. Rept. 119-1</citation></committeeReport></committeeReports>")).toEqual(["H. Rept. 119-1"]);
  });
  it("quotes minority views and CBO's bottom line", () => {
    const html = `<pre>
                         MINORITY VIEWS

    We oppose this bill because it cuts rural hospital funding by a large amount without hearings.
    It also removes oversight of the program for the next five years and more.

                         Estimated Costs

    The bill would set aside $15 million each year from existing amounts. CBO estimates that the bill would cost $4 million over the 2026-2031 period.
</pre>`;
    const r = reportViews(html);
    expect(r.views[0].heading).toBe("MINORITY VIEWS");
    expect(r.views[0].quote).toMatch(/^We oppose this bill/);
    expect(r.cbo[0]).toMatch(/^CBO estimates/);
  });
});

describe("bill versions", () => {
  const v1 = `<pre>
SEC. 2. DEFINITIONS.
    In this Act the term \`\`Secretary'' means the Secretary of the Interior.
SEC. 3. GRANTS.
    The Secretary shall make grants of $5,000,000 to States for parks.
                       Calendar No. 12
</pre>`;
  const v2 = `<pre>
SEC. 2. DEFINITIONS.
    In this Act the term \`\`Secretary'' means the Secretary of Agriculture.
SEC. 3. GRANTS.
    The Secretary shall make grants of $7,000,000 to States for parks.
SEC. 4. REPORT.
    Not later than 1 year after enactment, the Secretary shall report to Congress.
Passed the Senate June 18, 2025.
</pre>`;
  it("finds added sections, changed amounts and changed words, and ignores the clerk's stamps", () => {
    const c = compareVersions(v1, v2);
    expect(c.find((x) => x.kind === "added")?.heading).toBe("REPORT");
    expect(c.find((x) => x.kind === "amounts")?.detail).toBe("was $5,000,000; now $7,000,000");
    expect(c.find((x) => x.kind === "reworded")?.detail).toMatch(/was: .*Interior.*; now: .*Agriculture/);
    expect(c.some((x) => /Passed|Calendar/.test(x.detail))).toBe(false);
  });
  it("leaves out text a committee struck", () => {
    const reported = `<pre>
SEC. 2. REPORT.
    Not later than &lt;DELETED&gt;2 years&lt;/DELETED&gt; 18 months after enactment, the Secretary shall report.
</pre>`;
    const passed = reported.replace(/&lt;DELETED&gt;2 years&lt;\/DELETED&gt; /, "");
    expect(compareVersions(reported, passed)).toEqual([]);
  });
  it("reports nothing when only quote marks or spacing differ", () => {
    expect(wordDiff("the ``map'' means", "the “map”  means")).toBeNull();
    expect(compareVersions(v1, v1)).toEqual([]);
  });
});

describe("district spending", () => {
  it("merges contracts, grants and payments per district", () => {
    const m = mergeDistrictSpending({
      contracts: [{ display_name: "IL-01", aggregated_amount: 10.4, population: 700 }],
      grants: [{ display_name: "IL-01", aggregated_amount: 5.6, population: 700 }],
    });
    expect(m["IL-01"]).toEqual({ population: 700, contracts: 10, grants: 6 });
  });
});
