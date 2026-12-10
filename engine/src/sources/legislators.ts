// Current members of Congress.
// Source: the public-domain unitedstates/congress-legislators dataset (maintained on GitHub,
// built from official House, Senate and Bioguide records).
export const LEGISLATORS_URL = "https://unitedstates.github.io/congress-legislators/legislators-current.json";
// Former members. Needed because members who resign or die mid-Congress still cast votes we store.
export const LEGISLATORS_HISTORICAL_URL = "https://unitedstates.github.io/congress-legislators/legislators-historical.json";

export interface Legislator {
  bioguideId: string;
  lisId: string | null;
  firstName: string;
  lastName: string;
  fullName: string;
  chamber: "house" | "senate";
  party: string;
  state: string;
  district: number | null;
  website: string | null;
  inOffice: boolean;
  termEnd: string | null;
}

/**
 * @param inOffice true for the current-members file.
 * @param endedOnOrAfter for the historical file: keep only people whose last term ended after this date (the Congress start).
 */
export function parseLegislators(json: unknown, inOffice = true, endedOnOrAfter?: string): Legislator[] {
  if (!Array.isArray(json)) return [];
  const out: Legislator[] = [];
  for (const p of json as any[]) {
    const term = p?.terms?.[p.terms.length - 1];
    if (!p?.id?.bioguide || !term) continue;
    if (endedOnOrAfter && !(term.end && term.end > endedOnOrAfter)) continue;
    out.push({
      bioguideId: p.id.bioguide,
      lisId: p.id.lis ?? null,
      firstName: p.name?.first ?? "",
      lastName: p.name?.last ?? "",
      fullName: p.name?.official_full ?? `${p.name?.first ?? ""} ${p.name?.last ?? ""}`.trim(),
      chamber: term.type === "sen" ? "senate" : "house",
      party: term.party ?? "",
      state: term.state ?? "",
      district: typeof term.district === "number" ? term.district : null,
      website: term.url ?? null,
      inOffice,
      termEnd: term.end ?? null,
    });
  }
  return out;
}
