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
import { familyLine, familyMoney } from "./household";
import { FEC_BULK, fecCycle, lobbyingFor, lobbySummary, ldaSearchUrl, parseCandidates, parseCommittees, pickCandidateId, topCommitteeGivers, candidateParties, ldaClientUrl, orgMatchName, orgSlug, orgYear, pacGivingByParty, parseCommitteeOrgs } from "./influence";
import { LEGISLATORS_URL } from "../src/sources/legislators";
import { acsUrl, DETAIL_VARS, familyFacts, parseAcs, SUBJECT_VARS } from "./census";
import { billLabel, makeBillId } from "../src/lib/util";
import { FOREIGN_AID_CSV, parseForeignAid } from "./money";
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
  page?: string; // the receipt page on the site
  bill: { congress: number; type: string; number: number };
  text_url: string; // the official text the receipt was checked against
  text_date?: string; // YYYY-MM-DD the voted text was posted (CBO estimates before this are for an older version)
  vote_date?: string; // YYYY-MM-DD of the House vote
  senate_vote?: string; // senate.gov roll call XML of the Senate's passage (or concurrence) vote
  senate_vote_date?: string; // YYYY-MM-DD of that vote
  public_law?: string; // e.g. "119-110" once signed; the receipt then leaves "Could become law"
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
  const family_money = familyMoney(sections);
  if (bill) notePriceTag(bill.billId, R.official_name ?? bill.title, price_tag);
  const failed = checks.filter((c) => !c.ok);
  const changed = save(join(OUT, `${t.id}.json`), {
    receipt: t.id,
    receipt_title: R.title,
    checked_against: { text_url: t.text_url, receipt_as_of: R.as_of },
    bill: billSummary(bill),
    sections: sections.length,
    family_line: familyLine(family_money),
    family_money,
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
    const family_money = s ? familyMoney(s.sections) : [];
    notePriceTag(it.billId!, it.title, price_tag);
    const entry = {
      bill: it.billId,
      legis_num: it.legisNum,
      title: it.title,
      category: it.category,
      text_url: textUrl,
      summary: billSummary(bill),
      sections: s?.sections.length ?? 0,
      family_line: familyLine(family_money),
      family_money,
      findings_summary: s ? summarize(s.findings) : [],
      findings: s?.findings ?? [],
      white_house,
      committee_reports: reports,
      versions,
      cbo_list,
      price_tag,
    };
    save(join(OUT, "bills", `${it.billId}.json`), entry);
    index.push({ bill: it.billId, legis_num: it.legisNum, title: it.title, cbo: (bill?.cbo ?? []).length, findings: entry.findings.length, text: !!raw, white_house: white_house.map((w) => w.stance), minority_views: reports.some((r) => r.views.length), version_changes: versions?.total ?? 0, cbo_estimate: cbo_list?.headline ?? null, family: familyLine(family_money), price: price_tag ? `${price_tag.headline} ${price_tag.what} (${price_tag.period})` : null });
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

// ---------- Every CBO price tag we have found, for lawmakers' money records ----------

const PRICE_FILE = join(OUT, "price-tags.json");
let priceStore: { note: string; bills: Record<string, any>; checked: Record<string, string> } | null = null;
function prices() {
  if (!priceStore) {
    try { priceStore = JSON.parse(readFileSync(PRICE_FILE, "utf8")); } catch {}
    priceStore ??= { note: "", bills: {}, checked: {} };
    priceStore.note = "CBO cost estimates found by the fact engine, by bill. Each comes from CBO's own sentences as printed in the committee report. Used to total the costs and savings of the bills each lawmaker voted on.";
  }
  return priceStore;
}
function notePriceTag(billId: string, title: string, tag: ReturnType<typeof pickPriceTag>) {
  const P = prices();
  P.checked[billId] = new Date().toISOString().slice(0, 10);
  if (!tag) return;
  P.bills[billId] = {
    title, headline: tag.headline, what: tag.what, period: tag.period, per_person: tag.per_person, source: tag.source,
    effects: tag.effects.map((e) => ({ what: e.what, change: e.change, amount: e.amount, period: e.period })),
  };
}

/** Looks up CBO estimates for bills that had recent roll-call votes, a few each run (each lookup reads 1-4 official pages). */
async function priceTagBackfill(max = 25) {
  const P = prices();
  const ids = new Set<string>();
  for (const chamber of ["house", "senate"]) {
    try { for (const v of await recentVotes(chamber)) if (v.bill_id && /^\d+-(hr|s|hjres|sjres)-\d+$/.test(v.bill_id)) ids.add(v.bill_id); }
    catch (e) { console.warn(`  votes list ${chamber}: ${String(e)}`); }
  }
  const monthAgo = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const todo = [...ids].filter((id) => !P.bills[id] && !(P.checked[id] && P.checked[id] > monthAgo)).slice(0, max);
  for (const id of todo) {
    const [congress, type, number] = id.split("-");
    const bill = await billStatus(Number(congress), type, Number(number));
    const reports = bill ? await committeeReports(bill.billId) : [];
    notePriceTag(id, bill?.title ?? id, pickPriceTag(reports, false));
  }
  console.log(`Price tags: ${Object.keys(P.bills).length} bills with a CBO figure; looked up ${todo.length} of ${ids.size} voted bills this run`);
}

// ---------- Foreign aid by country (ForeignAssistance.gov), once a day ----------

async function foreignAid() {
  const file = join(OUT, "foreign-aid.json");
  const today = new Date().toISOString().slice(0, 10);
  let old: any = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  if (old?.checked_on === today) return;
  try {
    const res = await fetch(FOREIGN_AID_CSV, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const csv = await res.text();
    if (!csv.startsWith('"Country Code"')) throw new Error("not the expected file");
    const A = parseForeignAid(csv);
    const lm = res.headers.get("last-modified");
    save(file, {
      note: "U.S. foreign aid paid out (disbursed), by country, from ForeignAssistance.gov, the official U.S. government foreign assistance dataset kept by the State Department. Covers economic and military aid from all agencies. Filled in automatically.",
      source: { label: "official_record", src: "https://foreignassistance.gov/data", where: "ForeignAssistance.gov, U.S. foreign aid by country" },
      data_updated: lm ? new Date(lm).toISOString().slice(0, 10) : null,
      checked_on: today,
      latest_complete: A.latest_complete,
      ...(A.so_far ? { so_far: { fiscal_year: A.so_far.fiscal_year, total: A.so_far.total } } : {}),
    });
    console.log(`Foreign aid: FY${A.latest_complete.fiscal_year} $${(A.latest_complete.total / 1e9).toFixed(1)}B across ${A.latest_complete.countries_count} countries`);
  } catch (e) { console.warn(`  Foreign aid not updated: ${String(e)}`); }
}

// ---------- Bills that could become law: passed one chamber (or both) but not signed yet ----------

const WAITING: Record<string, { label: string; next: string }> = {
  passed_house: { label: "Passed the House", next: "Waiting on the Senate" },
  passed_senate: { label: "Passed the Senate", next: "Waiting on the House" },
  passed_both: { label: "Passed the House and Senate", next: "Waiting on the President (or final agreement between the chambers)" },
};

/** A vote on passing a bill (not a procedural vote about it). House: "On Passage", "Suspend the Rules and Pass". Senate: "On the Joint Resolution H.J.Res. 213". */
const isPassageVote = (q: string) => /\bpass|conference report|concur|^On the (Joint )?Resolution\b|^On the Bill\b/i.test(q) && !/recommit|table|cloture|proceed|previous question|reconsider/i.test(q);

/** The latest roll calls from the site's public vote feed (or a saved copy, for local runs: VOTES_JSON=file). */
async function recentVotes(chamber: string): Promise<any[]> {
  if (process.env.VOTES_JSON) return JSON.parse(readFileSync(process.env.VOTES_JSON, "utf8"))[chamber] ?? [];
  const res = await fetch(`https://ourcivics.us/api/votes?chamber=${chamber}&limit=100`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) { console.warn(`  votes list ${chamber}: ${res.status}`); return []; }
  return ((await res.json()) as any).votes ?? [];
}

async function couldBecomeLaw(max = 60) {
  const file = join(OUT, "could-become-law.json");
  let old: any = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  const today = new Date().toISOString().slice(0, 10);
  const prev = new Map<string, any>((old?.bills ?? []).map((b: any) => [b.id, b]));
  const ids = new Set<string>();
  const passedBy = new Map<string, { house: string | null; senate: string | null }>();
  const enacted = new Set<string>();
  // Our own receipts: a House vote on a rule or amendment can carry the bill (e.g. H.Res. 1689 for H.R. 1520).
  for (const t of tracked) {
    const id = `${t.bill.congress}-${t.bill.type}-${t.bill.number}`;
    if (t.public_law) { enacted.add(id); continue; } // signed into law: not waiting on anyone
    ids.add(id);
    passedBy.set(id, { house: t.house_roll && t.vote_date ? t.vote_date : null, senate: t.senate_vote && t.senate_vote_date ? t.senate_vote_date : null });
  }
  for (const chamber of ["house", "senate"]) {
    try {
      const votes = await recentVotes(chamber);
      for (const v of votes) {
        if (!v.bill_id || !/^\d+-(hr|s|hjres|sjres)-\d+$/.test(v.bill_id)) continue;
        ids.add(v.bill_id);
        // The official status file can lag a few days behind the roll call, so trust a recorded passage vote too.
        if (isPassageVote(v.question ?? "") && /passed|agreed/i.test(v.result ?? "") && !/rejected|failed/i.test(v.result ?? "")) {
          const k = passedBy.get(v.bill_id) ?? { house: null, senate: null };
          if (!k[chamber as "house" | "senate"] || v.vote_date > k[chamber as "house" | "senate"]!) k[chamber as "house" | "senate"] = v.vote_date;
          passedBy.set(v.bill_id, k);
        }
      }
    } catch (e) { console.warn(`  votes list ${chamber}: ${String(e)}`); }
  }
  try { for (const b of JSON.parse(readFileSync(join(OUT, "week.json"), "utf8")).bills ?? []) if (/^\d+-(hr|s|hjres|sjres)-\d+$/.test(b.bill)) ids.add(b.bill); } catch {}
  if (!ids.size) return;
  const out: any[] = [];
  let looked = 0;
  for (const id of ids) {
    if (enacted.has(id)) continue;
    const p = prev.get(id);
    if (p?.checked_on === today || looked >= max) { if (p) out.push(p); continue; }
    looked++;
    const [congress, type, number] = id.split("-");
    const bill = await billStatus(Number(congress), type, Number(number));
    if (!bill) { if (p) out.push(p); continue; }
    const pv = passedBy.get(id);
    // A receipt's bill can be a reused "vehicle" number whose official history belongs to an older bill.
    const isReceipt = tracked.some((t) => `${t.bill.congress}-${t.bill.type}-${t.bill.number}` === id);
    let status = isReceipt ? "introduced" : bill.status;
    if (status !== "became_law" && status !== "vetoed" && pv) {
      const h = status === "passed_house" || status === "passed_both" || !!pv.house;
      const se = status === "passed_senate" || status === "passed_both" || !!pv.senate;
      status = h && se ? "passed_both" : h ? "passed_house" : se ? "passed_senate" : status;
    }
    const w = WAITING[status];
    if (!w) continue; // became law, vetoed, or not passed by either chamber
    const latestText = [...bill.textVersions].filter((x) => x.url).sort((a, b) => a.date.localeCompare(b.date)).pop();
    let family: string | null = p?.family ?? null;
    if (latestText && latestText.url !== p?.text_url) {
      const raw = await fetchBillText(htmlOf(latestText.url));
      if (raw) family = familyLine(familyMoney(splitSections(cleanBillText(raw))));
    }
    const tag = prices().bills[id] ?? null;
    const entry: any = {
      id, label: bill.label, title: bill.title, status, status_label: w.label, next: w.next,
      latest_action: { date: bill.latestActionDate, text: bill.latestActionText },
      ...(pv ? { recorded_passage: pv } : {}),
      price: tag ? { headline: tag.headline, what: tag.what, period: tag.period, per_person: tag.per_person, effects: tag.effects, source: tag.source } : null,
      cbo_on_file: bill.cbo.map((c) => ({ date: c.date, url: c.url })).slice(0, 2),
      family, text_url: latestText?.url ?? null, congress_gov: bill.congressGovUrl, checked_on: today,
    };
    if (isReceipt) {
      // Use our checked receipt (the voted text, its name, its CBO status), not the old bill's history.
      const t = tracked.find((x) => `${x.bill.congress}-${x.bill.type}-${x.bill.number}` === id)!;
      try {
        const R = JSON.parse(readFileSync(join(ROOT, t.receipt), "utf8"));
        const E = JSON.parse(readFileSync(join(OUT, `${t.id}.json`), "utf8"));
        Object.assign(entry, {
          title: R.official_name ?? R.title, receipt_url: t.page ?? null,
          latest_action: t.senate_vote_date
            ? { date: t.senate_vote_date, text: `Passed the Senate in a recorded vote on ${t.senate_vote_date}, after the House on ${t.vote_date}.`, src: t.senate_vote }
            : { date: t.vote_date, text: "Passed the House in a recorded vote.", src: t.house_roll },
          price: E.price_tag ? entry.price : null, cbo_on_file: [], cbo_note: E.cbo_list?.headline ?? null,
          family: E.family_line ?? null, text_url: t.text_url,
        });
      } catch {}
    }
    out.push(entry);
  }
  out.sort((a, b) => String(b.latest_action.date).localeCompare(String(a.latest_action.date)));
  save(file, {
    note: "Bills with a recorded vote that passed one chamber, or both, and are not law yet. From official bill status records (GovInfo BILLSTATUS). Cost from CBO's own sentences where we have them.",
    congress_ends: "2027-01-03",
    bills: out,
  });
  console.log(`Could become law: ${out.length} bills (${out.filter((b) => b.price).length} with a CBO figure); looked up ${looked}`);
}

// ---------- Campaign money (FEC bulk files), once a week ----------

async function unzipText(url: string): Promise<string | null> {
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(300_000) });
  if (!res.ok) { console.warn(`  ${url}: ${res.status}`); return null; }
  const dir = mkdtempSync(join(tmpdir(), "fec-"));
  const file = join(dir, "f.zip");
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return execFileSync("unzip", ["-p", file], { maxBuffer: 1024 * 1024 * 1024 }).toString("latin1");
}

async function campaignMoney() {
  const file = join(OUT, "campaign-money.json");
  let old: any = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  if (old?.checked_on && Date.now() - Date.parse(old.checked_on) < 6.5 * 864e5 && existsSync(join(OUT, "organization-pacs.json"))) return;
  try {
    const cycle = fecCycle(new Date());
    const U = FEC_BULK(cycle);
    const legRes = await fetch(LEGISLATORS_URL, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(60_000) });
    if (!legRes.ok) throw new Error(`legislators ${legRes.status}`);
    const people = (await legRes.json()) as any[];
    const candText = await unzipText(U.candidates);
    if (!candText) throw new Error("no candidates file");
    const cands = parseCandidates(candText);
    const pick = new Map<string, string>(); // bioguide → FEC candidate ID
    for (const p of people) {
      const term = p.terms?.[p.terms.length - 1];
      const id = pickCandidateId(p.id?.fec ?? [], term?.type === "sen" ? "senate" : "house", cands);
      if (id && p.id?.bioguide) pick.set(p.id.bioguide, id);
    }
    const cmText = (await unzipText(U.committees)) ?? "";
    const names = parseCommittees(cmText);
    const gifts = await unzipText(U.pacGifts);
    const top = gifts ? topCommitteeGivers(gifts, names, new Set(pick.values())) : new Map();
    if (gifts) organizationPacs(cmText, candText, gifts, cycle);
    const members: Record<string, any> = {};
    for (const [bio, cid] of pick) members[bio] = { ...cands.get(cid)!, top_committees: top.get(cid) ?? [] };
    save(file, {
      note: "Campaign money for each member of Congress in this two-year election cycle, from the Federal Election Commission's bulk data. Receipts are what the member's own campaign committee reported. Top committees are political action committees and other committees that gave directly to the campaign. Spending by outside groups for or against a member is not included.",
      cycle, checked_on: new Date().toISOString().slice(0, 10),
      source: { label: "official_record", src: `https://www.fec.gov/data/browse-data/?tab=bulk-data`, where: `Federal Election Commission, ${cycle - 1}-${cycle} bulk data` },
      members,
    });
    console.log(`Campaign money: ${Object.keys(members).length} members, cycle ${cycle}`);
  } catch (e) { console.warn(`  Campaign money not updated: ${String(e)}`); }
}

/**
 * PACs connected to organizations that lobbied on a bill we track, matched by the organization name the FEC lists for
 * the PAC, and what each PAC gave directly to candidates this cycle, by the candidate's party.
 */
function organizationPacs(cmText: string, candText: string, gifts: string, cycle: number) {
  let lob: any = null;
  try { lob = JSON.parse(readFileSync(join(OUT, "lobbying.json"), "utf8")); } catch { return; }
  const clients = new Map<string, string>(); // match name → slug
  for (const b of Object.values<any>(lob?.bills ?? {})) for (const o of b.top ?? []) { const m = orgMatchName(o.client); if (m) clients.set(m, orgSlug(o.client)); }
  const cmtes = parseCommitteeOrgs(cmText).filter((c) => clients.has(orgMatchName(c.connected)));
  const giving = pacGivingByParty(gifts, new Set(cmtes.map((c) => c.id)), candidateParties(candText));
  const orgs: Record<string, any[]> = {};
  for (const c of cmtes) {
    const slug = clients.get(orgMatchName(c.connected))!;
    const g = giving.get(c.id) ?? { dem: 0, rep: 0, other: 0, candidates: 0 };
    (orgs[slug] ??= []).push({ id: c.id, name: c.name, connected: c.connected, ...g, url: `https://www.fec.gov/data/committee/${c.id}/?cycle=${cycle}` });
  }
  save(join(OUT, "organization-pacs.json"), {
    note: "Political action committees that the Federal Election Commission lists as connected to an organization in our lobbying data, matched by name, and their direct gifts to candidates this cycle by the candidate's party.",
    cycle, checked_on: new Date().toISOString().slice(0, 10),
    source: { label: "official_record", src: "https://www.fec.gov/data/browse-data/?tab=bulk-data", where: `Federal Election Commission, ${cycle - 1}-${cycle} bulk data (committee master and committee-to-candidate files)` },
    orgs,
  });
  console.log(`Organization PACs: ${Object.keys(orgs).length} organizations, ${cmtes.length} PACs`);
}

// ---------- Lobbying on each bill (lda.gov), each bill once a day ----------

async function lobbying() {
  const file = join(OUT, "lobbying.json");
  let old: any = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  const today = new Date().toISOString().slice(0, 10);
  const bills: Record<string, any> = { ...(old?.bills ?? {}) };
  const want = new Map<string, { label: string; after?: string }>();
  for (const t of tracked) want.set(makeBillId(t.bill.congress, t.bill.type, t.bill.number), { label: billLabel(t.bill.type as any, t.bill.number), after: t.text_date });
  try { for (const b of JSON.parse(readFileSync(join(OUT, "week.json"), "utf8")).bills ?? []) if (b.bill && b.legis_num) want.set(b.bill, { label: b.legis_num }); } catch {}
  try { for (const b of JSON.parse(readFileSync(join(OUT, "could-become-law.json"), "utf8")).bills ?? []) if (!want.has(b.id)) want.set(b.id, { label: b.label }); } catch {}
  const year = new Date().getUTCFullYear();
  let asked = 0, stop = false;
  for (const [id, w] of want) {
    if (bills[id]?.checked_on === today || asked >= 120) continue;
    const filings = [];
    let ok = true;
    for (const y of [year, year - 1]) {
      let url: string | null = ldaSearchUrl(w.label, y);
      for (let page = 0; url && page < 12 && ok; page++) {
        asked++;
        try {
          const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(60_000) });
          if (res.status === 429) { ok = false; stop = true; console.warn("  lda.gov: rate limited; the rest wait for the next run"); break; }
          if (!res.ok) { ok = false; console.warn(`  lda.gov ${w.label}: ${res.status}`); break; }
          const j = (await res.json()) as any;
          filings.push(...lobbyingFor(j.results ?? [], w.label, w.after));
          url = j.next ?? null;
        } catch (e) { ok = false; console.warn(`  lda.gov ${w.label}: ${String(e)}`); }
        await new Promise((r) => setTimeout(r, 4000)); // anonymous use is limited to about 15 requests a minute
      }
    }
    if (stop) break;
    if (!ok) continue; // keep the last good count rather than save a partial one
    const summary = lobbySummary(filings);
    bills[id] = { label: w.label, checked_on: today, organizations: summary.length, reports: filings.length, top: summary.slice(0, 15), ...(w.after ? { counted_from: w.after } : {}) };
  }
  save(file, {
    note: "Organizations whose lobbying reports name each bill, from the Lobbying Disclosure Act database run by the Secretary of the Senate and the Clerk of the House. Reports are filed every three months, up to 20 days after each quarter ends, so recent lobbying shows up later.",
    source: { label: "official_record", src: "https://lda.gov/", where: "Lobbying Disclosure Act reports (Senate and House)" },
    bills,
  });
  console.log(`Lobbying: ${Object.keys(bills).length} bills, ${asked} lookups this run`);
}

// ---------- One fact page per organization that lobbied on a tracked bill ----------

async function organizations(maxRequests = 50) {
  const file = join(OUT, "organizations.json");
  let old: any = null, lob: any = null, pacs: any = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  try { lob = JSON.parse(readFileSync(join(OUT, "lobbying.json"), "utf8")); } catch { return; }
  try { pacs = JSON.parse(readFileSync(join(OUT, "organization-pacs.json"), "utf8")); } catch {}
  const orgs: Record<string, any> = {};
  for (const [id, b] of Object.entries<any>(lob?.bills ?? {})) {
    for (const o of b.top ?? []) {
      const slug = orgSlug(o.client);
      if (!slug) continue;
      const e = (orgs[slug] ??= { name: o.client, bills: [] });
      e.bills.push({ id, label: b.label, reports: o.reports, issue: o.issue, latest_url: o.latest_url, latest_period: o.latest_period, hired: o.hired ?? [] });
    }
  }
  const today = new Date().toISOString().slice(0, 10);
  const year = new Date().getUTCFullYear();
  for (const [slug, e] of Object.entries<any>(orgs)) {
    const prev = old?.orgs?.[slug];
    if (prev?.lobbying) { e.lobbying = prev.lobbying; e.checked_on = prev.checked_on; }
    if (pacs?.orgs?.[slug]) e.pacs = pacs.orgs[slug];
  }
  // Refresh each organization's yearly lobbying totals about once a week, most-mentioned first.
  const due = Object.entries<any>(orgs)
    .filter(([, e]) => !e.checked_on || Date.now() - Date.parse(e.checked_on) > 6.5 * 864e5)
    .sort((a, b) => b[1].bills.length - a[1].bills.length);
  let asked = 0;
  for (const [, e] of due) {
    if (asked >= maxRequests) break;
    const results: any[] = [];
    let url: string | null = ldaClientUrl(e.name, year), ok = true;
    for (let page = 0; url && page < 8; page++) {
      asked++;
      try {
        const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(60_000) });
        if (res.status === 429) { ok = false; asked = maxRequests; break; }
        if (!res.ok) { ok = false; console.warn(`  lda.gov ${e.name}: ${res.status}`); break; }
        const j = (await res.json()) as any;
        results.push(...(j.results ?? []));
        url = j.next ?? null;
      } catch (err) { ok = false; console.warn(`  lda.gov ${e.name}: ${String(err)}`); }
      await new Promise((r) => setTimeout(r, 4000));
    }
    if (!ok) continue;
    e.lobbying = orgYear(results, e.name, year);
    e.checked_on = today;
  }
  save(file, {
    note: "Each organization named in lobbying reports on a bill we track: the bills, its lobbying reports this year, and political action committees the FEC lists as connected to it. Reports say an organization lobbied on a bill, not whether it was for or against it.",
    sources: [
      { label: "official_record", src: "https://lda.gov/", where: "Lobbying Disclosure Act reports (Senate and House)" },
      { label: "official_record", src: "https://www.fec.gov/data/browse-data/?tab=bulk-data", where: "Federal Election Commission bulk data" },
    ],
    year, pacs_cycle: pacs?.cycle ?? null, pacs_checked_on: pacs?.checked_on ?? null,
    orgs,
  });
  console.log(`Organizations: ${Object.keys(orgs).length}, ${asked} lookups this run`);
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

// ---------- Who lives in each district (Census American Community Survey), checked once a week ----------

async function districtFamilies() {
  const key = process.env.CENSUS_API_KEY?.trim();
  if (!key) { console.log("Census: no CENSUS_API_KEY, skipped"); return; }
  const file = join(OUT, "district-family.json");
  let old: any = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  if (old?.checked_on && Date.now() - Date.parse(old.checked_on) < 6.5 * 864e5 && existsSync(join(OUT, "organization-pacs.json"))) return;
  const getRows = async (url: string) => {
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(120_000), redirect: "manual" });
    if (!res.ok) { console.warn(`  Census ${url.split("?")[0]}: HTTP ${res.status}${res.headers.get("location") ? ` -> ${res.headers.get("location")}` : ""}`); return null; } // 404: year not out yet; redirect: key refused
    return (await res.json()) as unknown[][];
  };
  const detail = Object.values(DETAIL_VARS) as string[], subject = Object.values(SUBJECT_VARS) as string[];
  try {
    const now = new Date().getUTCFullYear();
    for (const year of [now - 1, now - 2]) {
      const d = await getRows(acsUrl(year, "detail", detail, "district", key));
      if (!d) continue;
      const s = await getRows(acsUrl(year, "subject", subject, "district", key));
      const dn = await getRows(acsUrl(year, "detail", detail, "nation", key));
      const sn = await getRows(acsUrl(year, "subject", subject, "nation", key));
      const D = parseAcs(d), S = s ? parseAcs(s) : {}, N = dn ? parseAcs(dn).US : null, NS = sn ? parseAcs(sn).US : {};
      const districts: Record<string, any> = {};
      for (const k of Object.keys(D)) districts[k] = familyFacts(D[k], S[k]);
      if (Object.keys(districts).length < 400) throw new Error(`only ${Object.keys(districts).length} districts`);
      save(file, {
        note: `Who lives in each congressional district, from the Census Bureau's ${year} American Community Survey (1-year estimates). These are survey estimates with a margin of error, and some districts have no figure for a fact when too few people answered. Shares are of people (poverty, veterans age 18+, uninsured) or of households (food help, Social Security, homeowners, renters).`,
        year, checked_on: new Date().toISOString().slice(0, 10),
        source: { label: "official_record", src: `https://data.census.gov/`, where: `U.S. Census Bureau, American Community Survey ${year} 1-year estimates` },
        nation: N ? familyFacts(N, NS) : null,
        districts,
      });
      console.log(`Census: ${Object.keys(districts).length} districts, survey year ${year}`);
      return;
    }
    console.warn("  Census: no survey year found (or the key was refused)");
  } catch (e) { console.warn(`  Census not updated: ${String(e).replace(key, "[key]")}`); }
}

// ---------- Main ----------

const only = process.argv[2];
const tracked: TrackedReceipt[] = JSON.parse(readFileSync(join(HERE, "receipts.json"), "utf8"));
const whole = only !== "receipts" && only !== "pending" && only !== "influence";
if (whole || only === "receipts") await senateGlossary();
if (only !== "pending" && only !== "influence") for (const t of tracked) await runReceipt(t);
if (whole || only === "receipts") { // The plain-language explainers (public/data/glossary.json): same rules every run.
  const results = checkGlossary(GLOSSARY);
  const failed = results.filter((c) => !c.ok);
  save(join(OUT, "glossary-checks.json"), { terms: GLOSSARY.terms.length, checks: { passed: results.length - failed.length, failed: failed.length, results: failed } });
  console.log(`Explainers: ${failed.length} of ${results.length} checks need a look`);
}
if (only === "pending") { await priceTagBackfill(40); await couldBecomeLaw(); }
if (only === "influence") { await lobbying(); await campaignMoney(); await organizations(); await districtFamilies(); }
if (whole) { await federalBudget(); await foreignAid(); await runFloor(); await priceTagBackfill(); await couldBecomeLaw(); await lobbying(); await campaignMoney(); await organizations(); await districtFamilies(); await districtSpending(); }
if (whole || only === "receipts") saveGlossaryGaps();
if (priceStore) save(PRICE_FILE, priceStore);
