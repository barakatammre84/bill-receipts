import { describe, expect, it } from "vitest";
import { acsUrl, DETAIL_VARS as V, familyFacts, parseAcs, SUBJECT_VARS } from "../factory/census";

describe("Census district facts", () => {
  it("reads districts by state and number, and drops suppressed values", () => {
    const rows = [
      [V.median_income, V.poverty_whole, V.poverty_part, "state", "congressional district"],
      ["81234", "700000", "70000", "17", "01"],
      ["-666666666", "0", "0", "56", "00"],
      ["1", "1", "1", "99", "01"],
    ];
    const D = parseAcs(rows);
    expect(Object.keys(D)).toEqual(["IL-01", "WY-00"]);
    const f = familyFacts(D["IL-01"]);
    expect(f.median_income).toBe(81234);
    expect(f.poverty_pct).toBe(10);
    expect(familyFacts(D["WY-00"]).median_income).toBeNull();
    expect(familyFacts(D["WY-00"]).poverty_pct).toBeNull();
  });
  it("reads the nation and the subject table", () => {
    const N = parseAcs([[SUBJECT_VARS.uninsured_pct, "us"], ["8.2", "1"]]);
    expect(familyFacts({}, N.US).uninsured_pct).toBe(8.2);
    expect(acsUrl(2025, "subject", ["S2701_C05_001E"], "district", "k")).toBe("https://api.census.gov/data/2025/acs/acs1/subject?get=S2701_C05_001E&for=congressional%20district:*&in=state:*&key=k");
  });
});
