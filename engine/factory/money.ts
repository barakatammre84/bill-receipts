// "Your Vote, Your Dollar": the money side of each bill and each district, from official sources only.
//   - CBO's list of cost estimates (www.cbo.gov/rss/<congress>congress-cost-estimates.xml): which bills CBO has
//     estimated, and when. The list itself is readable by machines; CBO's estimate pages are not, so the dollar
//     figures come from the estimate as printed in the committee report (sources.ts).
//   - The price tag: CBO's own sentences ("CBO estimates that enacting H.R. 1 would increase direct spending by
//     $3 billion over the 2027-2036 period") turned into numbers, plus a per-person figure.
//   - USAspending.gov: top agencies and top recipients in each congressional district.
import { normalizeBillRef } from "../src/lib/util";

/** U.S. resident population, July 1, 2025 (Census Bureau, Vintage 2025 estimates). */
export const US_POPULATION = { value: 341_800_000, as_of: "2025-07-01", src: "https://www.census.gov/newsroom/press-releases/2026/population-growth-slows.html", label: "Census Bureau, Vintage 2025 estimate" };

// ---------- CBO's list of cost estimates ----------

export const cboFeedUrl = (congress: number) => `https://www.cbo.gov/rss/${congress}congress-cost-estimates.xml`;

export interface CboListing { billId: string | null; title: string; date: string; url: string; description: string; }

const unxml = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, " ").trim();
const BILL_REF = /\b(H\.\s?R\.|S\.|H\.\s?J\.\s?Res\.|S\.\s?J\.\s?Res\.|H\.\s?Con\.\s?Res\.?|S\.\s?Con\.\s?Res\.?|H\.\s?Res\.|S\.\s?Res\.)\s?(\d+)\b/;

/** Every estimate on CBO's list for one Congress. The bill number field is sometimes empty, so the title is the fallback. */
export function parseCboFeed(xml: string, congress: number): CboListing[] {
  const out: CboListing[] = [];
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)) {
    const f = (tag: string) => unxml(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(m[1])?.[1] ?? "");
    const title = f("Title");
    const ref = BILL_REF.exec(f("Bill_Number")) ?? BILL_REF.exec(title);
    const when = new Date(f("Date"));
    out.push({
      billId: ref ? normalizeBillRef(`${ref[1]}${ref[2]}`, congress) : null,
      title,
      date: isNaN(when.getTime()) ? "" : when.toISOString().slice(0, 10),
      url: f("Link"),
      description: f("Description"),
    });
  }
  return out;
}

/**
 * Had CBO published a cost estimate for this bill by the vote? Estimates dated before the text that was voted on
 * are for an earlier version (common when the House reuses an old bill number as a "vehicle" for new text).
 */
export function cboStatus(listings: CboListing[], billId: string, opts: { voteDate?: string; textDate?: string; suspensionWeek?: string } = {}) {
  // Bills passed "under suspension" are often covered together in one weekly CBO summary that names no bill number.
  const weekly = opts.suspensionWeek ? listings.find((l) => /under suspension/i.test(l.title) && l.title.includes(weekLabel(opts.suspensionWeek!))) ?? null : null;
  const mine = listings.filter((l) => l.billId === billId).sort((a, b) => a.date.localeCompare(b.date));
  const forThisText = opts.textDate ? mine.filter((l) => l.date >= opts.textDate!) : mine;
  const earlier = mine.filter((l) => !forThisText.includes(l));
  const beforeVote = opts.voteDate ? forThisText.filter((l) => l.date <= opts.voteDate!) : forThisText;
  let headline: string;
  if (beforeVote.length) headline = opts.voteDate ? "CBO published a cost estimate before the vote." : "CBO has published a cost estimate.";
  else if (forThisText.length) headline = "CBO published its cost estimate after the vote.";
  else if (weekly) headline = "CBO covered this week's fast-track (suspension) bills in one summary; this bill may be in it.";
  else if (earlier.length) headline = "CBO's only cost estimate under this bill number is for an earlier, different version of the bill.";
  else headline = opts.voteDate ? "No CBO cost estimate on CBO's list as of the vote." : "No CBO cost estimate on CBO's list yet.";
  return { estimated_before_vote: beforeVote.length > 0, headline, estimates: forThisText, earlier_versions: earlier, weekly_summary: weekly };
}

/** "2026-12-07" -> "December 7, 2026", the way CBO names the week. */
export function weekLabel(iso: string): string {
  const d = new Date(iso + "T12:00:00Z");
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

// ---------- The price tag: CBO's sentences as numbers ----------

export interface Effect {
  what: "direct spending" | "revenues" | "deficits" | "spending subject to appropriation";
  change: "increase" | "decrease";
  amount: number; // dollars
  period: string; // "2027-2036"
  years: number;
  sentence: string;
}

const toDollars = (n: string, unit: string) => Math.round(parseFloat(n.replace(/,/g, "")) * (/billion/i.test(unit) ? 1e9 : /trillion/i.test(unit) ? 1e12 : 1e6));

/** CBO's effects on spending, revenues and deficits, read from its own sentences. Only exact CBO wording is used. */
export function priceEffects(cboText: string): Effect[] {
  const t = cboText.replace(/\s+/g, " ").replace(/[‐‑–—]/g, "-");
  const out: Effect[] = [];
  const seen = new Set<string>();
  const Q = "(?:about |roughly |approximately |less than |nearly |more than |an estimated )?";
  for (const s of t.split(/(?<=\.)\s+(?=[A-Z])/)) {
    if (!/\bCBO\b|\bJCT\b|Joint Committee on Taxation/.test(s)) continue;
    const p = /over the (\d{4})-(\d{4}) period/.exec(s);
    if (!p) continue;
    const period = `${p[1]}-${p[2]}`, years = Number(p[2]) - Number(p[1]) + 1;
    const add = (e: Omit<Effect, "period" | "years" | "sentence">) => {
      const k = `${e.what}|${e.change}|${period}`;
      if (!seen.has(k)) { seen.add(k); out.push({ ...e, period, years, sentence: s.trim() }); }
    };
    // "would increase spending subject to appropriation by $12 million and reduce direct spending by $8 million over the 2025-2035 period"
    for (const m of s.matchAll(new RegExp(`\\b(increase|decrease|reduce|raise|lower)\\s+(?:net |on-budget |federal )?(direct spending|revenues|deficits|spending subject to appropriation)\\s+by\\s+${Q}\\$([\\d.,]+)\\s+(million|billion|trillion)`, "gi"))) {
      const w = m[2].toLowerCase();
      const what: Effect["what"] = w.includes("deficit") ? "deficits" : w.includes("revenue") ? "revenues" : w.includes("appropriation") ? "spending subject to appropriation" : "direct spending";
      add({ what, change: /increase|raise/i.test(m[1]) ? "increase" : "decrease", amount: toDollars(m[3], m[4]) });
    }
    // "implementing the bill would cost $15 million over the 2027-2031 period" (spending that still needs a funding bill)
    for (const m of s.matchAll(new RegExp(`would cost\\s+${Q}\\$([\\d.,]+)\\s+(million|billion|trillion)`, "gi"))) {
      add({ what: "spending subject to appropriation", change: "increase", amount: toDollars(m[1], m[2]) });
    }
  }
  return out;
}

const DOLLARS = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} billion` : n >= 1e6 ? `$${Math.round(n / 1e6)} million` : `$${Math.round(n).toLocaleString("en-US")}`);
const PER = (n: number) => (n >= 100 ? `$${Math.round(n).toLocaleString("en-US")}` : n >= 1 ? `$${n.toFixed(2)}` : `${Math.max(1, Math.round(n * 100))} cents`);

/**
 * One headline number with a per-person share. Prefers CBO's own deficit figure; otherwise the spending figure.
 * The per-person share is a way to picture the size, not a bill anyone receives.
 */
export function priceTag(effects: Effect[]) {
  if (!effects.length) return null;
  const pick = effects.find((e) => e.what === "deficits") ?? [...effects].sort((a, b) => b.amount - a.amount)[0];
  const sign = pick.change === "increase" ? "+" : "−";
  const headlineWhat: Record<Effect["what"], string> = {
    deficits: pick.change === "increase" ? "added to federal deficits" : "cut from federal deficits",
    "direct spending": pick.change === "increase" ? "more spending set by law" : "less spending set by law",
    revenues: pick.change === "increase" ? "more federal revenue" : "less federal revenue",
    "spending subject to appropriation": "in spending, if Congress provides the money in funding bills",
  };
  const per = pick.amount / US_POPULATION.value;
  return {
    headline: `${sign}${DOLLARS(pick.amount)}`,
    what: headlineWhat[pick.what],
    period: pick.period,
    years: pick.years,
    per_year: DOLLARS(pick.amount / pick.years),
    per_person: PER(per),
    per_person_note: `${DOLLARS(pick.amount)} divided by ${US_POPULATION.value.toLocaleString("en-US")} people (${US_POPULATION.label}). A way to picture the size, not a bill anyone gets.`,
    effects: effects.map((e) => ({ ...e, label: `${e.change === "increase" ? "Increases" : "Decreases"} ${e.what} by ${DOLLARS(e.amount)} over ${e.period}` })),
    population: US_POPULATION,
  };
}

/**
 * The CBO estimate printed in a committee report. Headings vary ("VII. CONGRESSIONAL BUDGET OFFICE COST ESTIMATE",
 * "Congressional Budget Office Estimate", Senate "ESTIMATED COSTS"), and the table of contents repeats them with dots.
 * `missing` is true when the committee says CBO's estimate was not ready when it filed the report.
 */
export function cboSection(reportHtml: string): { text: string; missing: boolean } | null {
  const text = reportHtml.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  const head = /\n[ \t]{2,}(?:[IVXLC]+\.\s+|[A-Z0-9]{1,2}\.\s+)?(?:(?:Budget Authority and )?Congressional Budget Office(?: Cost)? Estimates?|CBO Cost Estimate|Estimated Costs?(?: of (?:the )?Legislation)?|Cost of (?:the )?Legislation)[ \t]*\n(?![^\n]*\.{4})/i;
  const m = head.exec(text);
  // Some reports split the heading over two lines; CBO's letter is still in the report, so read the whole report.
  if (!m) return /CBO estimates|, CBO estimates\./.test(text.replace(/\s+/g, " ")) ? { text, missing: false } : null;
  const body = text.slice(m.index + m[0].length, m.index + m[0].length + 8000);
  const opening = body.replace(/\s+/g, " ").slice(0, 700);
  const missing = /(?:not (?:been )?(?:available|received|made available)|requested but not received|was not available)/i.test(opening) && !/CBO estimates that/i.test(opening);
  return { text: body, missing };
}

// ---------- USAspending.gov: who the money in a district goes to ----------

export const DETAIL_AWARD_TYPES = {
  // Everything except loans (USAspending counts a loan's expected cost to taxpayers, not the loan amount, which confuses totals).
  agencies: ["A", "B", "C", "D", "02", "03", "04", "05", "06", "10"],
  // Grants and contracts only: direct payments to individuals are listed as "multiple recipients".
  recipients: ["A", "B", "C", "D", "02", "03", "04", "05"],
  grants: ["02", "03", "04", "05"],
};

export function categoryRequest(category: "awarding_agency" | "recipient", awardTypes: string[], state: string, district: string, start: string, end: string, limit = 5) {
  return {
    filters: { time_period: [{ start_date: start, end_date: end }], award_type_codes: awardTypes, place_of_performance_locations: [{ country: "USA", state, district_current: district }] },
    limit,
  };
}

/** State government offices (they receive statewide grants and pass them on, so they inflate the district they sit in). */
export function isStateAgency(name: string, stateName: string): boolean {
  const n = name.toUpperCase();
  const st = stateName.toUpperCase();
  if (/UNIVERSITY|COLLEGE|SCHOOL DISTRICT|HOSPITAL|COUNTY|CITY OF|TOWN OF|VILLAGE OF/.test(n)) return false;
  return n.startsWith(`STATE OF ${st}`) || n.startsWith(`COMMONWEALTH OF ${st}`) || n === st ||
    (n.includes(st) && /\b(DEPARTMENT|DEPT|STATE BOARD|OFFICE OF THE GOVERNOR|EXECUTIVE OFFICE|AUTHORITY|COMMISSION|AGENCY|DIVISION)\b/.test(n)) ||
    new RegExp(`^${st} STATE (DEPARTMENT|BOARD|OFFICE|AGENCY)`).test(n);
}

export const STATE_NAMES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine",
  MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada",
  NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia",
  WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico", GU: "Guam", VI: "Virgin Islands", AS: "American Samoa", MP: "Northern Mariana Islands",
};

/** Top agencies and recipients for one district, plus how much of its grant money went to state offices. */
export function districtDetail(state: string, agencies: { name: string; amount: number }[], recipients: { name: string; amount: number }[], grantRecipients: { name: string; amount: number }[], grantsTotal: number | null) {
  const stateName = STATE_NAMES[state] ?? state;
  const toState = grantRecipients.filter((r) => isStateAgency(r.name, stateName)).reduce((s, r) => s + r.amount, 0);
  const share = grantsTotal && grantsTotal > 0 ? toState / grantsTotal : 0;
  return {
    agencies: agencies.filter((a) => a.amount > 0).slice(0, 3).map((a) => ({ name: a.name, amount: Math.round(a.amount) })),
    recipients: recipients.filter((r) => r.amount > 0).slice(0, 5).map((r) => ({ name: r.name, amount: Math.round(r.amount), state_office: isStateAgency(r.name, stateName) })),
    // Over half of grant money went to state offices: they usually pass it on to the whole state.
    state_pass_through: share >= 0.5,
    state_grant_share: Math.round(share * 100) / 100,
  };
}

// ---------- U.S. Treasury: national spending, taxes and debt (updated automatically) ----------

export const FISCAL_API = "https://api.fiscaldata.treasury.gov/services/api/fiscal_service";
/** Monthly Treasury Statement, Table 9: receipts and outlays by budget function, fiscal year to date. */
export const mtsTable9Url = (recordDate: string) =>
  `${FISCAL_API}/v1/accounting/mts/mts_table_9?filter=record_date:eq:${recordDate}&fields=record_date,classification_desc,line_code_nbr,current_fytd_rcpt_outly_amt&page[size]=100`;
export const MTS_LATEST_URL = `${FISCAL_API}/v1/accounting/mts/mts_table_9?sort=-record_date&fields=record_date&page[size]=1`;
/** Debt to the Penny: published every business day. */
export const DEBT_URL = `${FISCAL_API}/v2/accounting/od/debt_to_penny?sort=-record_date&page[size]=1`;

/** Treasury line codes → the receipt's category ids (public/data/budget-fy2026.json). Line codes are stable; names can be reworded. */
export const MTS_LINES: Record<string, string> = {
  "140": "defense", "150": "international", "160": "science", "170": "energy", "180": "environment", "190": "agriculture",
  "200": "commerce", "210": "transportation", "220": "community", "230": "education", "240": "health", "250": "medicare",
  "260": "income_security", "270": "social_security", "280": "veterans", "290": "justice", "300": "government",
  "320": "interest", "330": "offsetting",
};

const billions = (s: string) => Math.round(parseFloat(s) / 1e8) / 10; // dollars → billions, 1 decimal

/** The budget year (Oct 1 – Sept 30) a Treasury record date falls in, and how many months of it are counted. */
export function fiscalYearOf(recordDate: string) {
  const [y, m] = recordDate.split("-").map(Number);
  return { fiscal_year: m >= 10 ? y + 1 : y, months: ((m - 10 + 12) % 12) + 1 };
}

/** Reads one month of Table 9. Throws if the categories don't add up to Treasury's own total (a safety check before publishing). */
export function parseMtsTable9(rows: { record_date: string; classification_desc: string; line_code_nbr: string; current_fytd_rcpt_outly_amt: string }[]) {
  if (!rows.length) throw new Error("Treasury returned no rows");
  const record_date = rows[0].record_date;
  const by = new Map(rows.map((r) => [r.line_code_nbr, r]));
  const amt = (code: string) => {
    const v = by.get(code)?.current_fytd_rcpt_outly_amt;
    if (v == null || v === "null" || Number.isNaN(parseFloat(v))) throw new Error(`Treasury line ${code} missing`);
    return v;
  };
  const functions: Record<string, number> = {};
  let sum = 0;
  for (const [code, id] of Object.entries(MTS_LINES)) { const v = amt(code); functions[id] = billions(v); sum += parseFloat(v); }
  const outlaysRaw = parseFloat(amt("340")), receiptsRaw = parseFloat(amt("120"));
  if (Math.abs(sum - outlaysRaw) > 1e9) throw new Error(`Categories add to ${sum}, Treasury total is ${outlaysRaw}`);
  const outlays = billions(amt("340")), receipts = billions(amt("120"));
  return { record_date, ...fiscalYearOf(record_date), outlays, receipts, deficit: Math.round((outlaysRaw - receiptsRaw) / 1e8) / 10, functions };
}

export function parseDebt(rows: { record_date: string; debt_held_public_amt: string; tot_pub_debt_out_amt: string }[]) {
  const r = rows[0];
  if (!r) throw new Error("Treasury returned no debt record");
  const t = (s: string) => Math.round(parseFloat(s) / 1e10) / 100; // dollars → trillions, 2 decimals
  return { record_date: r.record_date, held_by_public: t(r.debt_held_public_amt), total: t(r.tot_pub_debt_out_amt) };
}

// ---------- ForeignAssistance.gov: U.S. foreign aid by country ----------

/** The official U.S. foreign assistance dataset, country summary (all agencies, economic and military aid). Updated monthly. */
export const FOREIGN_AID_CSV = "https://foreignassistance.gov/static/us_foreign_aid_country.csv";

function csvRow(line: string): string[] {
  const out: string[] = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const isRegional = (name: string) => name === "World" || /\bRegion$/.test(name);

/** Money paid out (disbursements) by country for each budget year, plus the latest year that is fully reported. */
export function parseForeignAid(csv: string, now = new Date(), top = 25) {
  const lines = csv.replace(/\r/g, "").trim().split("\n");
  const head = csvRow(lines[0]);
  const col = (n: string) => head.indexOf(n);
  const [cCode, cName, cRegion, cType, cYear, cAmt] = ["Country Code", "Country Name", "Region Name", "Transaction Type Name", "Fiscal Year", "current_amount"].map(col);
  if ([cCode, cName, cType, cYear, cAmt].some((i) => i < 0)) throw new Error("ForeignAssistance.gov columns changed");
  const years = new Map<number, { code: string; name: string; region: string; amount: number }[]>();
  for (const l of lines.slice(1)) {
    const r = csvRow(l);
    if (r[cType] !== "Disbursements") continue;
    const fy = Number(r[cYear]), amount = Number(r[cAmt]);
    if (!fy || !Number.isFinite(amount)) continue;
    if (!years.has(fy)) years.set(fy, []);
    years.get(fy)!.push({ code: r[cCode], name: r[cName], region: r[cRegion], amount });
  }
  const summary = (fy: number) => {
    const rows = years.get(fy) ?? [];
    const countries = rows.filter((r) => !isRegional(r.name)).sort((a, b) => b.amount - a.amount);
    const regional = rows.filter((r) => isRegional(r.name)).reduce((s, r) => s + r.amount, 0);
    const total = rows.reduce((s, r) => s + r.amount, 0);
    const shown = countries.slice(0, top);
    return {
      fiscal_year: fy, total: Math.round(total), countries_count: countries.filter((c) => c.amount > 0).length,
      top: shown.map((c) => ({ code: c.code, name: c.name, region: c.region, amount: Math.round(c.amount) })),
      other_countries: Math.round(countries.slice(top).reduce((s, c) => s + c.amount, 0)),
      regional_and_worldwide: Math.round(regional),
    };
  };
  const fys = [...years.keys()].sort((a, b) => a - b);
  // Agencies report with a lag, so a budget year counts as complete once it ended (Sept 30) a full year ago.
  const nowFy = now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  const complete = [...fys].reverse().find((fy) => fy <= nowFy - 2) ?? fys[0];
  const latest = fys[fys.length - 1];
  return { latest_complete: summary(complete), ...(latest > complete ? { so_far: summary(latest) } : {}) };
}
