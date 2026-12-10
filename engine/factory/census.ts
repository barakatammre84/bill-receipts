// Family facts for each congressional district, from the Census Bureau's American Community Survey (1-year).
// Needs a free key from api.census.gov (GitHub secret CENSUS_API_KEY). The key goes in the request only, never in logs or files.
//
// Shown next to the lawmakers for a ZIP code, so people can see who lives in the district a vote affects:
// incomes, poverty, food help, Social Security, veterans, health coverage and housing costs. All survey estimates.

export const ACS_BASE = "https://api.census.gov/data";

/** Detailed-table variables (acs/acs1). Each fact is a number or a share (part ÷ whole). Labels checked against the 2025 variable list. */
export const DETAIL_VARS = {
  population: "B01003_001E", // Total population
  median_income: "B19013_001E", // Median household income in the past 12 months
  poverty_whole: "B17001_001E", // People for whom poverty status is determined
  poverty_part: "B17001_002E", // ... below the poverty level
  snap_whole: "B22003_001E", // Households
  snap_part: "B22003_002E", // ... received Food Stamps/SNAP in the past 12 months
  ss_whole: "B19055_001E", // Households
  ss_part: "B19055_002E", // ... with Social Security income
  vet_whole: "B21001_001E", // Civilian population 18 and over
  vet_part: "B21001_002E", // ... veterans
  rent: "B25064_001E", // Median gross rent
  home_value: "B25077_001E", // Median home value (owner-occupied)
  tenure_whole: "B25003_001E", // Occupied homes
  tenure_owner: "B25003_002E", // ... owner occupied
  burden_whole: "B25070_001E", // Renter households (gross rent as a share of income)
  burden_50: "B25070_010E", // ... paying 50 percent or more of income in rent
  children: "B09001_001E", // Population under 18 years
} as const;

/** Subject-table variables (acs/acs1/subject). */
export const SUBJECT_VARS = { uninsured_pct: "S2701_C05_001E" } as const; // Percent uninsured, civilian noninstitutionalized population

const FIPS: Record<string, string> = {
  "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI",
  "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN",
  "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND", "39": "OH",
  "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA",
  "54": "WV", "55": "WI", "56": "WY", "72": "PR",
};

export function acsUrl(year: number, table: "detail" | "subject", vars: string[], geo: "district" | "nation", key: string): string {
  const path = table === "subject" ? `${year}/acs/acs1/subject` : `${year}/acs/acs1`;
  const where = geo === "district" ? "for=congressional%20district:*&in=state:*" : "for=us:1";
  return `${ACS_BASE}/${path}?get=${vars.join(",")}&${where}&key=${encodeURIComponent(key)}`;
}

// The Census API marks missing or suppressed estimates with large negative numbers (-666666666 and similar).
const val = (s: unknown): number | null => { const n = Number(s); return Number.isFinite(n) && n > -1e8 ? n : null; };

/** Rows (header first) → { "IL-01": { var: value } } for districts, or { US: {...} } for the nation. */
export function parseAcs(rows: unknown[][]): Record<string, Record<string, number | null>> {
  const [head, ...body] = rows as string[][];
  const iState = head.indexOf("state"), iCd = head.indexOf("congressional district"), iUs = head.indexOf("us");
  const out: Record<string, Record<string, number | null>> = {};
  for (const r of body) {
    let k: string | null = null;
    if (iCd >= 0 && iState >= 0) { const st = FIPS[r[iState]]; if (st) k = `${st}-${r[iCd]}`; }
    else if (iUs >= 0) k = "US";
    if (!k) continue;
    const vals: Record<string, number | null> = {};
    head.forEach((h, i) => { if (/^[BS]\d/.test(h)) vals[h] = val(r[i]); });
    out[k] = vals;
  }
  return out;
}

export interface FamilyFacts {
  population: number | null; children: number | null; median_income: number | null;
  poverty_pct: number | null; snap_pct: number | null; social_security_pct: number | null; veterans_pct: number | null;
  uninsured_pct: number | null; median_rent: number | null; median_home_value: number | null; owners_pct: number | null;
  rent_over_half_income_pct: number | null;
}

const share = (part: number | null | undefined, whole: number | null | undefined) =>
  part != null && whole ? Math.round((1000 * part) / whole) / 10 : null;

export function familyFacts(d: Record<string, number | null>, s: Record<string, number | null> = {}): FamilyFacts {
  const V = DETAIL_VARS;
  return {
    population: d[V.population] ?? null,
    children: d[V.children] ?? null,
    median_income: d[V.median_income] ?? null,
    poverty_pct: share(d[V.poverty_part], d[V.poverty_whole]),
    snap_pct: share(d[V.snap_part], d[V.snap_whole]),
    social_security_pct: share(d[V.ss_part], d[V.ss_whole]),
    veterans_pct: share(d[V.vet_part], d[V.vet_whole]),
    uninsured_pct: s[SUBJECT_VARS.uninsured_pct] ?? null,
    median_rent: d[V.rent] ?? null,
    median_home_value: d[V.home_value] ?? null,
    owners_pct: share(d[V.tenure_owner], d[V.tenure_whole]),
    rent_over_half_income_pct: share(d[V.burden_50], d[V.burden_whole]),
  };
}
