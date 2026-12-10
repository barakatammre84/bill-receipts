import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseForeignAid } from "../factory/money";

const csv = readFileSync(join(__dirname, "fixtures", "foreign-aid-sample.csv"), "utf8");

describe("Foreign aid by country (ForeignAssistance.gov)", () => {
  const A = parseForeignAid(csv, new Date("2026-12-10"), 2);
  it("uses the latest fully reported year, and keeps the newer partial year apart", () => {
    expect(A.latest_complete.fiscal_year).toBe(2025);
    expect(A.so_far?.fiscal_year).toBe(2026);
  });
  it("counts money paid out by country, with worldwide and regional programs apart", () => {
    expect(A.latest_complete.top.map((c) => c.name)).toEqual(["Ukraine", "Israel"]);
    expect(A.latest_complete.top[0].amount).toBe(6752933185);
    expect(A.latest_complete.other_countries).toBe(400599422); // budget requests are not money paid out
    expect(A.latest_complete.regional_and_worldwide).toBe(12653568487 + 423393699);
    expect(A.latest_complete.total).toBe(6752933185 + 3310792558 + 400599422 + 12653568487 + 423393699);
  });
});
