// The fact engine's daily job. Runs for free on GitHub Actions (see .github/workflows/fact-engine.yml),
// because reading whole bills takes more computer time than Cloudflare's free plan allows.
//
// For each published receipt, and for each bill on the House floor this week, it:
//   1. downloads the official bill status (GovInfo) and the official bill text,
//   2. finds the details that are easy to miss (textscan.ts),
//   3. checks the receipt's numbers, sources, balance and wording, and whether it is out of date (checks.ts),
//      and checks the plain-language explainers (glossary.ts),
//   4. saves small JSON files under public/data/engine/ that the website reads.
//
// Usage (from engine/):  npx tsx factory/run.ts            all receipts + this week's floor
//                        npx tsx factory/run.ts receipts   receipts only
// Needs `pdftotext` (poppler-utils) for bill text that is only published as PDF.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { billStatusUrl, parseBillStatus, type ParsedBill } from "../src/sources/billstatus";
import { floorScheduleUrl, mondayOf, parseFloorSchedule } from "../src/sources/floor";
import { cleanBillText, extractAmounts, extractPercents, findHidden, splitSections, summarize, vehicleFinding, type Section } from "./textscan";
import { openTextUrl } from "./run-helpers";
import { findDebates, houseVotes, pickBothSides } from "./debate";
import { compareVersions, districtSpendingRequest, mergeDistrictSpending, parseSapIndex, reportCitations, reportUrl, reportViews, SAP_INDEX, sapPosition, type Sap, AWARD_GROUPS } from "./sources";
import { cboFeedUrl, cboSection, cboStatus, parseCboFeed, priceEffects, priceTag, categoryRequest, districtDetail, DETAIL_AWARD_TYPES, type CboListing } from "./money";
import { DEBT_URL, fiscalYearOf, MTS_LATEST_URL, mtsTable9Url, parseDebt, parseMtsTable9 } from "./money";
import { checkBalance, checkFreshness, checkNumbers, checkSources, checkWording, type CheckResult } from "./checks";
import { checkGlossary, type Glossary } from "./glossary";
import { looksRight, parseSenateGlossary, SENATE_GLOSSARY_URL, type SenateTerm } from "./senate-glossary";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const OUT = join(ROOT, "public/data/engine");
const UA = "OurCivics/0.1 (nonpartisan civic fact engine; https://github.com/barakatammre84/bill-receipts)";

interface TrackedReceipt {
  id: string;
  receipt: string; // path from the repo root
  bill: { congress: number; type: string; number: number };
  text_url: string; // the official text the receipt was checked against
  text_date?: string; // YYYY-MM-DD the voted text was posted (CBO estimates before this are for an older version)
  vote_date?: string; // YYYY-MM-DD of the House vote
  house_roll?: string; // House Clerk roll call XML for the vote
  debate_dates?: string[]; // days of floor debate (YYYY-MM-DD) to read in the Congressional Record
}

// ---------- Downloads ----------

async function get(url: string): Promise<Response | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(90_000) });
      if (res.ok) return res;
      console.warn(`  ${res.status} ${url}`);
      if (res.status < 500) return null;
    } catch (e) {
      console.warn(`  failed ${url}: ${String(e)}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return null;
}

/** Bill text as plain lines, from a PDF (via pdftotext) or an HTML/XML/text page. */
export async function fetchBillText(url: string): Promise<string | null> {
  const res = await get(url);
  if (!res) return null;
  if (/\.pdf($|\?)/i.test(url) || (res.headers.get("content-type") ?? "").includes("pdf")) {
    const dir = mkdtempSync(join(tmpdir(), "bill-"));
    const file = join(dir, "bill.pdf");
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    try {
      return execFileSync("pdftotext", ["-layout", file, "-"], { maxBuffer: 64 * 1024 * 1024 }).toString("utf8");
    } catch (e) {
      console.warn(`  pdftotext failed for ${url}: ${String(e)}`);
      return null;
    }
  }
  return await res.text();
}

async function billStatus(congress: number, type: string, number: number): Promise<ParsedBill | null> {
  const url = billStatusUrl(congress, type as any, number);
  const res = await get(url);
  if (!res) return null;
  const xml = await res.text();
  const bill = parseBillStatus(xml, url);
  if (bill) rawStatus.set(bill.billId, xml);
  return bill;
}
const rawStatus = new Map<string, string>();

// ---------- More official sources (sources.ts) ----------

let sapIndex: Sap[] | null = null;
async function whiteHouse(billId: string) {
  if (!sapIndex) {
    const res = await get(SAP_INDEX);
    sapIndex = res ? parseSapIndex(await res.text(), Number(billId.split("-")[0])) : [];
  }
  const hits = sapIndex.filter((s) => s.billId === billId);
  const out = [];
  for (const h of hits.slice(0, 3)) {
    const text = await fetchBillText(h.url);
    if (text) out.push({ title: h.title, url: h.url, ...sapPosition(text) });
  }
  return out;
}

async function committeeReports(billId: string) {
  const out = [];
  for (const citation of reportCitations(rawStatus.get(billId) ?? "").slice(0, 3)) {
    const url = reportUrl(citation);
    const res = url ? await get(url) : null;
    if (!res) continue;
    const html = await res.text();
    const { views, cbo } = reportViews(html);
    const section = cboSection(html);
    out.push({ citation, url, views, cbo, price_tag: section && !section.missing ? priceTag(priceEffects(section.text)) : null, cbo_missing_at_filing: section?.missing ?? null });
  }
  return out;
}

const htmlOf = (xmlUrl: string) => xmlUrl.replace(/\/xml\/(BILLS-[^/]+)\.xml$/, "/html/$1.htm");

async function versionChanges(bill: ParsedBill | null) {
  const v = [...(bill?.textVersions ?? [])].filter((x) => x.url).sort((a, b) => a.date.localeCompare(b.date));
  if (v.length < 2) return null;
  const [older, newer] = v.slice(-2);
  const [a, b] = [await get(htmlOf(older.url)), await get(htmlOf(newer.url))];
  if (!a || !b) return null;
  const changes = compareVersions(await a.text(), await b.text());
  return { from: { type: older.type, date: older.date.slice(0, 10), url: htmlOf(older.url) }, to: { type: newer.type, date: newer.date.slice(0, 10), url: htmlOf(newer.url) }, changes: changes.slice(0, 60), total: changes.length };
}

/** Last complete federal budget year (October to September) of spending in every district. */
async function districtSpending() {
  const now = new Date();
  const fy = now.getUTCMonth() >= 9 ? now.getUTCFullYear() : now.getUTCFullYear() - 1; // FY ends Sept 30
  const start = `${fy - 1}-10-01`, end = `${fy}-09-30`;
  const byGroup: Record<string, any[]> = {};
  for (const group of Object.keys(AWARD_GROUPS)) {
    try {
      const res = await fetch("https://api.usaspending.gov/api/v2/search/spending_by_geography/", {
        method: "POST", headers: { "content-type": "application/json", "User-Agent": UA }, body: JSON.stringify(districtSpendingRequest(group, start, end)), signal: AbortSignal.timeout(120_000),
      });
      if (res.ok) byGroup[group] = ((await res.json()) as any).results ?? [];
      else console.warn(`  USAspending ${group}: ${res.status}`);
    } catch (e) { console.warn(`  USAspending ${group}: ${String(e)}`); }
  }
  if (!Object.keys(byGroup).length) return;
  save(join(OUT, "district-spending.json"), {
    fiscal_year: fy, period: { start, end }, scope: "Place of performance (where the work is done)",
    source: "https://www.usaspending.gov/search", api: "https://api.usaspending.gov/api/v2/search/spending_by_geography/",
    note: "Contracts, grants and direct payments (such as Social Security and farm payments) recorded on USAspending.gov, the official source of federal spending data run by the Treasury Department. Loans are not included.",
    districts: mergeDistrictSpending(byGroup),
  });
  console.log(`District spending FY${fy}: ${Object.values(byGroup).map((r) => r.length).join("/")} districts`);
  await districtDetails(fy, start, end, mergeDistrictSpending(byGroup));
}

/** Top agencies and recipients in each district. About 1,300 requests, so it runs at most once a week (the data changes monthly). */
async function districtDetails(fy: number, start: string, end: string, totals: Record<string, Record<string, number | null>>) {
  const file = join(OUT, "district-detail.json");
  if (existsSync(file)) {
    const prev = JSON.parse(readFileSync(file, "utf8"));
    if (prev.fiscal_year === fy && Date.now() - Date.parse(prev.updated) < 7 * 86_400_000) { console.log("District detail: up to date"); return; }
  }
  const ask = async (category: "awarding_agency" | "recipient", types: string[], st: string, d: string, limit: number) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`https://api.usaspending.gov/api/v2/search/spending_by_category/${category}/`, {
          method: "POST", headers: { "content-type": "application/json", "User-Agent": UA }, body: JSON.stringify(categoryRequest(category, types, st, d, start, end, limit)), signal: AbortSignal.timeout(60_000),
        });
        if (res.ok) return (((await res.json()) as any).results ?? []).map((r: any) => ({ name: String(r.name ?? ""), amount: Number(r.amount) || 0 }));
        if (res.status < 500 && res.status !== 429) return null;
      } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 5000));
    }
    return null;
  };
  const districts: Record<string, ReturnType<typeof districtDetail>> = {};
  let failed = 0;
  for (const key of Object.keys(totals).sort()) {
    const [st, d] = key.split("-");
    if (!st || !d) continue;
    const [agencies, recipients, grantees] = [await ask("awarding_agency", DETAIL_AWARD_TYPES.agencies, st, d, 3), await ask("recipient", DETAIL_AWARD_TYPES.recipients, st, d, 5), await ask("recipient", DETAIL_AWARD_TYPES.grants, st, d, 10)];
    if (!agencies || !recipients || !grantees) { failed++; continue; }
    districts[key] = districtDetail(st, agencies, recipients, grantees, totals[key].grants ?? null);
    await new Promise((r) => setTimeout(r, 250)); // stay well under USAspending's limits
  }
  if (!Object.keys(districts).length) return;
  save(file, {
    fiscal_year: fy, period: { start, end }, updated: new Date().toISOString(),
    source: "https://www.usaspending.gov/search", api: "https://api.usaspending.gov/api/v2/search/spending_by_category/",
    note: "Top agencies count contracts, grants and direct payments. Top recipients count contracts and grants only (direct payments to people are not listed by name). Loans are left out because USAspending records a loan's expected cost to taxpayers, not the amount lent.",
    districts,
  });
  console.log(`District detail: ${Object.keys(districts).length} districts, ${failed} failed`);
}

// ---------- CBO's list of cost estimates (money.ts) ----------

const cboLists = new Map<number, CboListing[]>();
async function cboList(congress: number): Promise<CboListing[]> {
  if (!cboLists.has(congress)) {
    const res = await get(cboFeedUrl(congress));
    cboLists.set(congress, res ? parseCboFeed(await res.text(), congress) : []);
    console.log(`CBO list, ${congress}th Congress: ${cboLists.get(congress)!.length} estimates`);
  }
  return cboLists.get(congress)!;
}

/** The price tag shown on a bill: CBO's figure from the committee report, unless the report is about an older version. */
function pickPriceTag(reports: { citation: string; url: string | null; price_tag: ReturnType<typeof priceTag> }[], olderVersion: boolean) {
  if (olderVersion) return null;
  const r = reports.find((x) => x.price_tag);
  return r ? { ...r.price_tag!, source: { label: "cbo", src: r.url, where: `as printed in ${r.citation}` } } : null;
}

// ---------- One bill ----------

interface Scan { sections: Section[]; findings: ReturnType<typeof findHidden>; }

function scan(raw: string, title: string): Scan {
  const sections = splitSections(cleanBillText(raw));
  return { sections, findings: findHidden(sections, title) };
}

function billSummary(b: ParsedBill | null) {
  if (!b) return null;
  return {
    id: b.billId,
    label: b.label,
    title: b.title,
    status: b.status,
    latest_action: { date: b.latestActionDate, text: b.latestActionText },
    sponsor: b.sponsorName,
    crs_summary: b.crsSummary.slice(0, 1500),
    crs_summary_version: b.crsSummaryVersion,
    cbo: b.cbo,
    text_versions: b.textVersions,
    congress_gov: b.congressGovUrl,
    source: b.sourceXmlUrl,
    source_updated: b.sourceUpdatedAt,
  };
}

function save(path: string, data: unknown): boolean {
  mkdirSync(dirname(path), { recursive: true });
  const next = JSON.stringify(data, null, 2) + "\n";
  if (existsSync(path) && readFileSync(path, "utf8") === next) return false;
  writeFileSync(path, next);
  return true;
}

// ---------- Floor debate (Congressional Record) ----------

async function floorDebate(t: TrackedReceipt) {
  if (!t.house_roll || !t.debate_dates?.length) return null;
  const roll = await get(t.house_roll);
  if (!roll) return null;
  const votes = houseVotes(await roll.text());
  const pages: { granule: ReturnType<typeof findDebates>[number]; html: string }[] = [];
  const found: string[] = [];
  for (const day of t.debate_dates) {
    const mods = await get(`https://www.govinfo.gov/metadata/pkg/CREC-${day}/mods.xml`);
    const xml = mods ? await mods.text() : "";
    // GovInfo sends a missing day to an error page, so check that this really is the Record's index.
    if (!/<mods[\s>]/.test(xml)) continue; // the Record is usually posted a day or two after the debate
    found.push(day);
    for (const g of findDebates(xml, t.bill.type, t.bill.number)) {
      const html = await get(g.htm);
      if (html) pages.push({ granule: g, html: await html.text() });
    }
  }
  if (!found.length) return { record_posted: false, note: "The Congressional Record for the debate has not been posted yet.", yes: [], no: [], pages: [] };
  return { record_posted: true, ...pickBothSides(pages, votes), pages: pages.map((p) => ({ title: p.granule.title, src: p.granule.htm, speakers: p.granule.speakers.length })) };
}

// ---------- Receipts ----------

async function runReceipt(t: TrackedReceipt): Promise<void> {
  console.log(`Receipt ${t.id}`);
  const R = JSON.parse(readFileSync(join(ROOT, t.receipt), "utf8"));
  const bill = await billStatus(t.bill.congress, t.bill.type, t.bill.number);
  const raw = await fetchBillText(t.text_url);
  if (!raw) { console.warn("  no bill text; skipped"); return; }
  tallyTerms(raw);
  const { sections, findings } = scan(raw, R.official_name ?? bill?.title ?? "");
  const vehicle = bill ? vehicleFinding(bill.label, bill.introducedTitle, R.official_name ?? "") : null;
  if (vehicle) findings.unshift(vehicle);
  const amounts = extractAmounts(sections);
  const facts = [...R.bullets, ...R.riders, ...R.also_in_bill];
  const checks: CheckResult[] = [
    ...checkNumbers(facts, amounts, sections, extractPercents(sections)),
    ...checkSources(facts),
    ...checkBalance(R.why_yes ?? [], R.why_no ?? []),
    ...checkWording([
      { name: "summary", text: R.summary }, { name: "question", text: R.question },
      ...facts.map((f: any) => ({ name: f.short_title || f.id || f.text.slice(0, 40), text: `${f.text} ${f.short_text ?? ""}` })),
    ]),
    ...(bill ? checkFreshness(R.as_of, bill.latestActionDate, bill.latestActionText, bill.textVersions) : []),
  ];
  const debate = await floorDebate(t);
  const billId = bill?.billId ?? "";
  const white_house = billId ? await whiteHouse(billId) : [];
  const reports = billId ? await committeeReports(billId) : [];
  const listings = await cboList(t.bill.congress);
  const cbo_list = billId && listings.length ? cboStatus(listings, billId, { voteDate: t.vote_date, textDate: t.text_date }) : null;
  // A "vehicle" bill reuses an old number for new text, so its committee report (and CBO figure) is about the old text.
  const price_tag = pickPriceTag(reports, !!vehicle);
  const failed = checks.filter((c) => !c.ok);
  const changed = save(join(OUT, `${t.id}.json`), {
    receipt: t.id,
    receipt_title: R.title,
    checked_against: { text_url: t.text_url, receipt_as_of: R.as_of },
    bill: billSummary(bill),
    sections: sections.length,
    findings_summary: summarize(findings),
    findings,
    checks: { passed: checks.length - failed.length, failed: failed.length, results: checks },
    stale: checks.some((c) => c.check === "freshness" && !c.ok),
    debate,
    white_house,
    committee_reports: reports,
    cbo_list: cbo_list && { ...cbo_list, list_url: cboFeedUrl(t.bill.congress), checked_on: new Date().toISOString().slice(0, 10) },
    price_tag,
    price_tag_note: vehicle ? "This bill number was reused for new text, so the committee report and any CBO figure under it describe the old text, not what was voted on." : null,
  });
  console.log(`  ${sections.length} sections, ${findings.length} findings, ${failed.length} of ${checks.length} checks need a look${changed ? "" : " (no change)"}`);
}

// ---------- This week's floor ----------

async function runFloor(): Promise<void> {
  const week = mondayOf(new Date());
  const url = floorScheduleUrl(week);
  console.log(`Floor schedule ${url}`);
  const res = await get(url);
  const fw = res ? parseFloorSchedule(await res.text(), url) : null;
  if (!fw) { console.warn("  no schedule this week"); return; }
  const items = fw.items.filter((i) => !i.removedAt && i.billId).slice(0, 40);
  const index = [];
  for (const it of items) {
    const [congress, type, number] = it.billId!.split("-");
    const bill = await billStatus(Number(congress), type, Number(number));
    const textUrl = it.docUrl ? openTextUrl(it.docUrl) : null;
    const raw = textUrl ? await fetchBillText(textUrl) : null;
    if (raw) tallyTerms(raw);
    const s = raw ? scan(raw, bill?.title ?? it.title) : null;
    const white_house = await whiteHouse(it.billId!);
    const reports = bill ? await committeeReports(bill.billId) : [];
    const versions = await versionChanges(bill);
    const listings = await cboList(Number(congress));
    const cbo_list = listings.length ? cboStatus(listings, it.billId!, { suspensionWeek: /suspension/i.test(it.category) ? week : undefined }) : null;
    const price_tag = pickPriceTag(reports, false);
    const entry = {
      bill: it.billId,
      legis_num: it.legisNum,
      title: it.title,
      category: it.category,
      text_url: textUrl,
      summary: billSummary(bill),
      sections: s?.sections.length ?? 0,
      findings_summary: s ? summarize(s.findings) : [],
      findings: s?.findings ?? [],
      white_house,
      committee_reports: reports,
      versions,
      cbo_list,
      price_tag,
    };
    save(join(OUT, "bills", `${it.billId}.json`), entry);
    index.push({ bill: it.billId, legis_num: it.legisNum, title: it.title, cbo: (bill?.cbo ?? []).length, findings: entry.findings.length, text: !!raw, white_house: white_house.map((w) => w.stance), minority_views: reports.some((r) => r.views.length), version_changes: versions?.total ?? 0, cbo_estimate: cbo_list?.headline ?? null, price: price_tag ? `${price_tag.headline} ${price_tag.what} (${price_tag.period})` : null });
    console.log(`  ${it.legisNum}: ${entry.findings.length} findings${raw ? "" : " (no text)"}`);
  }
  save(join(OUT, "week.json"), { week, source: url, schedule_updated: fw.updatedAt, bills: index });
}

// ---------- U.S. Treasury: national totals for the taxpayer receipt ----------

const TREASURY_SOURCE = { label: "official_record", where: "U.S. Treasury, Monthly Treasury Statement (Table 9)" };

async function treasuryJson(url: string): Promise<any[] | null> {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
      if (res.ok) return ((await res.json()) as any).data ?? [];
      console.warn(`  Treasury ${res.status}: ${url}`);
    } catch (e) { console.warn(`  Treasury: ${String(e)}`); }
    await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
  return null;
}

/** Latest finished budget year + this budget year so far (monthly) and the debt (daily). Keeps the old file if anything fails a check. */
async function federalBudget() {
  const file = join(OUT, "federal-budget.json");
  let old: any = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  const out: any = { ...(old ?? {}), note: "Filled in automatically from the U.S. Treasury's Fiscal Data service. Spending and taxes update monthly (about the 8th business day); the debt updates every business day." };
  try {
    const latest = (await treasuryJson(MTS_LATEST_URL))?.[0]?.record_date as string | undefined;
    if (!latest) throw new Error("no latest Monthly Treasury Statement");
    const { fiscal_year, months } = fiscalYearOf(latest);
    const finalDate = months === 12 ? latest : `${fiscal_year - 1}-09-30`;
    const finalRows = await treasuryJson(mtsTable9Url(finalDate));
    if (!finalRows) throw new Error("final year download failed");
    out.final = { ...parseMtsTable9(finalRows), source: { ...TREASURY_SOURCE, src: mtsTable9Url(finalDate) } };
    if (months < 12) {
      const ytdRows = await treasuryJson(mtsTable9Url(latest));
      if (ytdRows) out.year_to_date = { ...parseMtsTable9(ytdRows), source: { ...TREASURY_SOURCE, src: mtsTable9Url(latest) } };
    } else delete out.year_to_date;
    out.budget_checked_on = new Date().toISOString().slice(0, 10);
  } catch (e) { console.warn(`  Treasury budget not updated: ${String(e)}`); }
  try {
    const rows = await treasuryJson(DEBT_URL);
    if (rows) { out.debt = { ...parseDebt(rows), source: { label: "official_record", where: "U.S. Treasury, Debt to the Penny", src: DEBT_URL } }; out.debt_checked_on = new Date().toISOString().slice(0, 10); }
  } catch (e) { console.warn(`  Treasury debt not updated: ${String(e)}`); }
  if (!out.final && !out.debt) return;
  save(file, out);
  console.log(`Treasury: FY${out.final?.fiscal_year} final, ${out.year_to_date ? `FY${out.year_to_date.fiscal_year} through ${out.year_to_date.record_date}` : "no year-to-date"}, debt ${out.debt?.record_date}`);
}

// ---------- Glossary: the Senate's official definitions, and which words still need a full explainer ----------

const GLOSSARY: Glossary = JSON.parse(readFileSync(join(ROOT, "public/data/glossary.json"), "utf8"));
const SENATE_FILE = join(ROOT, "public/data/glossary-senate.json");
let senateTerms: SenateTerm[] = existsSync(SENATE_FILE) ? JSON.parse(readFileSync(SENATE_FILE, "utf8")).terms ?? [] : [];

async function senateGlossary(): Promise<void> {
  console.log(`Senate glossary ${SENATE_GLOSSARY_URL}`);
  const res = await get(SENATE_GLOSSARY_URL);
  if (!res) { console.warn("  not downloaded; keeping the last copy"); return; }
  const terms = parseSenateGlossary(await res.text());
  if (!looksRight(terms)) { console.warn(`  page layout looks different (${terms.length} terms); keeping the last copy`); return; }
  senateTerms = terms;
  const changed = save(SENATE_FILE, {
    about: "The U.S. Senate's glossary, copied word for word by the fact engine (engine/factory/senate-glossary.ts). Public domain U.S. government text.",
    source: SENATE_GLOSSARY_URL,
    terms,
  });
  console.log(`  ${terms.length} terms${changed ? " (updated)" : " (no change)"}`);
}

// How often each glossary word appears in the bill text the engine reads this run.
const termCounts = new Map<string, { count: number; bills: number }>();
function tallyTerms(text: string): void {
  const words = [...GLOSSARY.terms.flatMap((t) => t.match), ...senateTerms.map((t) => t.term)];
  for (const w of words) {
    const re = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi");
    const n = text.match(re)?.length ?? 0;
    if (!n) continue;
    const k = w.toLowerCase();
    const c = termCounts.get(k) ?? { count: 0, bills: 0 };
    c.count += n; c.bills += 1;
    termCounts.set(k, c);
  }
}

// Words everyone already knows, or that appear in every bill; not worth a full explainer.
const EVERYDAY = new Set(["act", "bill", "committee", "session", "amendment", "class", "member", "resolution", "vote", "law"]);

/** Senate terms that show up in this run's bills but have no full explainer yet, most frequent first. */
function saveGlossaryGaps(): void {
  const covered = new Set(GLOSSARY.terms.flatMap((t) => [t.term, ...t.match].map((w) => w.toLowerCase())));
  const gaps = senateTerms
    .filter((t) => !covered.has(t.term.toLowerCase()) && !t.see && !EVERYDAY.has(t.term.toLowerCase()))
    .map((t) => ({ term: t.term, ...(termCounts.get(t.term.toLowerCase()) ?? { count: 0, bills: 0 }) }))
    .filter((g) => g.count > 0)
    .sort((a, b) => b.bills - a.bills || b.count - a.count)
    .slice(0, 25);
  const full = GLOSSARY.terms.map((t) => ({ term: t.term, count: t.match.reduce((n, w) => n + (termCounts.get(w.toLowerCase())?.count ?? 0), 0) }));
  save(join(OUT, "glossary-gaps.json"), {
    about: "Words from the Senate glossary that appear in the bills the engine read, but have no full plain-language explainer yet. Write the top ones next.",
    next_to_write: gaps,
    full_explainers_seen: full.sort((a, b) => b.count - a.count),
  });
  console.log(`Glossary: ${senateTerms.length} Senate terms, ${gaps.length} common words still need a full explainer`);
}

// ---------- Main ----------

const only = process.argv[2];
const tracked: TrackedReceipt[] = JSON.parse(readFileSync(join(HERE, "receipts.json"), "utf8"));
await senateGlossary();
for (const t of tracked) await runReceipt(t);
{ // The plain-language explainers (public/data/glossary.json): same rules every run.
  const results = checkGlossary(GLOSSARY);
  const failed = results.filter((c) => !c.ok);
  save(join(OUT, "glossary-checks.json"), { terms: GLOSSARY.terms.length, checks: { passed: results.length - failed.length, failed: failed.length, results: failed } });
  console.log(`Explainers: ${failed.length} of ${results.length} checks need a look`);
}
if (only !== "receipts") { await federalBudget(); await runFloor(); await districtSpending(); }
saveGlossaryGaps();
