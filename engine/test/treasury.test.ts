import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fiscalYearOf, MTS_LINES, parseDebt, parseMtsTable9 } from "../factory/money";

const fx = (f: string) => JSON.parse(readFileSync(join(__dirname, "fixtures", f), "utf8")).data;

describe("U.S. Treasury numbers", () => {
  it("knows which budget year a date falls in", () => {
    expect(fiscalYearOf("2026-09-30")).toEqual({ fiscal_year: 2026, months: 12 });
    expect(fiscalYearOf("2026-10-31")).toEqual({ fiscal_year: 2027, months: 1 });
    expect(fiscalYearOf("2027-03-31")).toEqual({ fiscal_year: 2027, months: 6 });
  });
  it("reads the full budget year (matches the hand-checked FY2026 figures)", () => {
    const b = parseMtsTable9(fx("mts-table9-2026-09-30.json"));
    expect(b).toMatchObject({ fiscal_year: 2026, months: 12, outlays: 7395.8, receipts: 5403.3, deficit: 1992.5 });
    expect(b.functions).toMatchObject({ social_security: 1667.1, medicare: 1072.6, interest: 1051.8, defense: 965.2, offsetting: -155, commerce: -15.5 });
    expect(Object.keys(b.functions)).toHaveLength(Object.keys(MTS_LINES).length);
  });
  it("reads this budget year so far", () => {
    const b = parseMtsTable9(fx("mts-table9-2026-10-31.json"));
    expect(b).toMatchObject({ fiscal_year: 2027, months: 1, outlays: 773, receipts: 368.9, deficit: 404.1 });
  });
  it("refuses numbers that don't add up to Treasury's total", () => {
    const rows = fx("mts-table9-2026-09-30.json").map((r: any) => (r.line_code_nbr === "140" ? { ...r, current_fytd_rcpt_outly_amt: "1" } : r));
    expect(() => parseMtsTable9(rows)).toThrow(/add to/);
    expect(() => parseMtsTable9(fx("mts-table9-2026-09-30.json").filter((r: any) => r.line_code_nbr !== "250"))).toThrow(/missing/);
  });
  it("reads the daily debt", () => {
    expect(parseDebt(fx("debt-to-penny.json"))).toEqual({ record_date: "2026-12-08", held_by_public: 33.04, total: 40.83 });
  });
});
