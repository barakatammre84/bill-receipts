// Who funds each lawmaker's campaign (FEC) and who lobbied on each bill (Lobbying Disclosure Act reports).
//
// Ground rules: official filings only, shown as filed. No industry labels or scores, which would be
// our own judgment; just who gave or lobbied, how much they reported, and a link to the filing.

// ---------- FEC bulk files (no key) ----------

export const FEC_BULK = (cycle: number) => {
  const yy = String(cycle).slice(2);
  return {
    candidates: `https://www.fec.gov/files/bulk-downloads/${cycle}/weball${yy}.zip`, // all candidates: totals
    committees: `https://www.fec.gov/files/bulk-downloads/${cycle}/cm${yy}.zip`, // committee names
    pacGifts: `https://www.fec.gov/files/bulk-downloads/${cycle}/pas2${yy}.zip`, // committee → candidate contributions
  };
};

/** The two-year election cycle a date falls in (2025-26 → 2026). */
export const fecCycle = (d: Date) => { const y = d.getUTCFullYear(); return y % 2 ? y + 1 : y; };

const num = (s: string | undefined) => { const n = Number(s); return Number.isFinite(n) ? n : 0; };

export interface CampaignTotals {
  cand_id: string; name: string; receipts: number; individuals: number; pacs: number; party: number;
  self: number; cash: number; debts: number; through: string | null;
}

/** All-candidates file (weball): pipe-separated, no header. Field order from fec.gov's file description. */
export function parseCandidates(text: string): Map<string, CampaignTotals> {
  const out = new Map<string, CampaignTotals>();
  for (const line of text.split(/\r?\n/)) {
    const f = line.split("|");
    if (f.length < 28 || !f[0]) continue;
    const end = f[27]; // CVG_END_DT, MM/DD/YYYY
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(end ?? "");
    out.set(f[0], {
      cand_id: f[0], name: f[1], receipts: num(f[5]), individuals: num(f[17]), pacs: num(f[25]), party: num(f[26]),
      self: num(f[11]) + num(f[12]), cash: num(f[10]), debts: num(f[16]), through: m ? `${m[3]}-${m[1]}-${m[2]}` : null,
    });
  }
  return out;
}

/** Committee master (cm): CMTE_ID|CMTE_NM|... */
export function parseCommittees(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) { const f = line.split("|"); if (f[0] && f[1]) out.set(f[0], f[1]); }
  return out;
}

/**
 * Committee-to-candidate gifts (pas2): direct contributions only (24K, and 24Z in-kind), not memo entries and not
 * independent spending for or against a candidate (24A/24E), which the candidate doesn't receive.
 * Returns the top givers per candidate.
 */
export function topCommitteeGivers(text: string, names: Map<string, string>, wanted: Set<string>, top = 5) {
  const sums = new Map<string, Map<string, number>>();
  for (const line of text.split(/\r?\n/)) {
    const f = line.split("|");
    if (f.length < 20) continue;
    const [cmte, , , , , tp] = f;
    const cand = f[16], memo = f[19];
    if (!wanted.has(cand) || memo === "X" || (tp !== "24K" && tp !== "24Z")) continue;
    const m = sums.get(cand) ?? new Map<string, number>();
    m.set(cmte, (m.get(cmte) ?? 0) + num(f[14]));
    sums.set(cand, m);
  }
  const out = new Map<string, { name: string; amount: number }[]>();
  for (const [cand, m] of sums) {
    out.set(cand, [...m].filter(([, a]) => a > 0).sort((a, b) => b[1] - a[1]).slice(0, top).map(([id, amount]) => ({ name: names.get(id) ?? id, amount: Math.round(amount) })));
  }
  return out;
}

/** Picks the member's FEC candidate ID for the seat they hold now (H… for House, S… for Senate). */
export function pickCandidateId(fecIds: string[], chamber: "house" | "senate", have: Map<string, unknown>): string | null {
  const letter = chamber === "senate" ? "S" : "H";
  return fecIds.find((id) => id.startsWith(letter) && have.has(id)) ?? null;
}

// ---------- Lobbying Disclosure Act reports (lda.gov, no key) ----------

export const LDA_API = "https://lda.gov/api/v1";
export const ldaSearchUrl = (billLabel: string, year: number) =>
  `${LDA_API}/filings/?filing_year=${year}&filing_specific_lobbying_issues=${encodeURIComponent(`"${billLabel}"`)}&page_size=25&format=json`; // the API returns at most 25 a page; follow `next` for more

/** "H.R. 1520" must appear as itself, not inside "H.R. 15201". */
export const mentions = (text: string, billLabel: string) =>
  new RegExp(`(^|[^\\w.])${billLabel.replace(/\./g, "\\.").replace(/\s+/g, "\\s?")}(?!\\d)`, "i").test(text);

export interface LobbyFiling {
  client: string; registrant: string; period: string; year: number; amount: number | null; url: string; issue: string; posted: string;
}

/** Filings whose own words name the bill, one entry per filing. */
export function lobbyingFor(results: any[], billLabel: string, postedAfter?: string): LobbyFiling[] {
  const out: LobbyFiling[] = [];
  for (const r of results ?? []) {
    const acts = (r.lobbying_activities ?? []).filter((a: any) => mentions(a.description ?? "", billLabel));
    if (!acts.length) continue;
    if (postedAfter && String(r.dt_posted ?? "").slice(0, 10) < postedAfter) continue;
    const amount = r.income != null ? Number(r.income) : r.expenses != null ? Number(r.expenses) : null;
    out.push({
      client: r.client?.name ?? "", registrant: r.registrant?.name ?? "", period: r.filing_period_display ?? "", year: r.filing_year,
      amount: Number.isFinite(amount) ? amount : null, url: r.filing_document_url ?? r.url, issue: acts[0].general_issue_code_display ?? "",
      posted: String(r.dt_posted ?? "").slice(0, 10),
    });
  }
  return out;
}

const same = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** One line per organization: how many reports named the bill, and the issue area. */
export function lobbySummary(filings: LobbyFiling[]) {
  const by = new Map<string, { client: string; reports: number; firms: Set<string>; issue: string; latest: LobbyFiling }>();
  for (const f of filings) {
    const k = f.client.toUpperCase();
    const e = by.get(k) ?? { client: f.client, reports: 0, firms: new Set<string>(), issue: f.issue, latest: f };
    e.reports++;
    if (f.registrant && same(f.registrant) !== same(f.client)) e.firms.add(f.registrant); // not when the organization filed for itself
    if (f.posted > e.latest.posted) e.latest = f;
    by.set(k, e);
  }
  return [...by.values()].sort((a, b) => b.reports - a.reports || a.client.localeCompare(b.client))
    .map((e) => ({ client: e.client, reports: e.reports, hired: [...e.firms].slice(0, 3), issue: e.issue, latest_url: e.latest.url, latest_period: `${e.latest.period} ${e.latest.year}` }));
}
