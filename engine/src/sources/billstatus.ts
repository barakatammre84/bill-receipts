// Parser for official bill status files from GovInfo (GPO + Library of Congress).
// Example: https://www.govinfo.gov/bulkdata/BILLSTATUS/119/hr/BILLSTATUS-119hr3838.xml
import { parseXml } from "../lib/xml";
import { arr, billLabel, BILL_TYPES, BillType, makeBillId, stripHtml, text, toInt } from "../lib/util";

export interface BillAction {
  date: string;
  code: string; // Library of Congress action code, e.g. "8000" = passed House
  type: string; // IntroReferral | Committee | Floor | President | BecameLaw | ...
  source: string; // which office recorded it
  text: string;
  rolls: { chamber: string; roll: number; url: string }[];
}

export interface ParsedBill {
  billId: string;
  congress: number;
  type: BillType;
  number: number;
  label: string;
  title: string;
  introducedTitle: string;
  introducedTitles: string[];
  introducedDate: string;
  originChamber: string;
  sponsorBioguide: string;
  sponsorName: string;
  cosponsorCount: number;
  policyArea: string;
  latestActionDate: string;
  latestActionText: string;
  status: string;
  crsSummary: string;
  crsSummaryVersion: string;
  foldedInTitles: string[];
  actions: BillAction[]; // oldest first
  cbo: { date: string; title: string; url: string; description: string }[];
  textVersions: { type: string; date: string; url: string }[];
  related: { billId: string; title: string; relationships: string[] }[];
  congressGovUrl: string;
  sourceXmlUrl: string;
  sourceUpdatedAt: string;
}

export function billStatusUrl(congress: number, type: BillType, number: number): string {
  return `https://www.govinfo.gov/bulkdata/BILLSTATUS/${congress}/${type}/BILLSTATUS-${congress}${type}${number}.xml`;
}

/** Work out where a bill stands, from official action codes (with text as a backup). */
export function deriveStatus(actions: BillAction[], type: BillType): string {
  const has = (codes: string[], re?: RegExp) =>
    actions.some((a) => codes.includes(a.code) || (re ? re.test(a.text) : false));
  if (has(["36000", "41000"], /^Became (Public|Private) Law/i)) return "became_law";
  if (has(["31000"], /^Vetoed by President/i)) return "vetoed";
  const house = has(["8000"]);
  const senate = has(["17000"]);
  if (house && senate) return "passed_both";
  if (house) return type === "hres" ? "agreed_house" : "passed_house";
  if (senate) return type === "sres" ? "agreed_senate" : "passed_senate";
  if (has(["5000", "14000"])) return "reported";
  return "introduced";
}

export function parseBillStatus(xml: string, sourceXmlUrl: string): ParsedBill | null {
  const doc = parseXml(xml);
  const b = doc?.billStatus?.bill;
  if (!b) return null;

  const congress = toInt(text(b.congress)) ?? 0;
  const type = text(b.type).toLowerCase() as BillType;
  if (!BILL_TYPES.includes(type)) return null;
  const number = toInt(text(b.number)) ?? 0;

  // Titles
  const titles = arr(b.titles?.item).map((t: any) => ({ type: text(t.titleType), title: text(t.title) }));
  const display = titles.find((t) => t.type === "Display Title")?.title || text(b.title);
  const introShort = titles.filter((t) => /^Short Title\(s\) as Introduced$/i.test(t.type)).map((t) => t.title);
  const introOfficial = titles.filter((t) => /^Official Title as Introduced$/i.test(t.type)).map((t) => t.title);
  const introducedTitles = [...introShort, ...introOfficial];
  const foldedInTitles = [
    ...new Set(titles.filter((t) => /for portions of this bill/i.test(t.type)).map((t) => t.title)),
  ];

  // Actions, oldest first
  const actions: BillAction[] = arr(b.actions?.item)
    .map((a: any) => ({
      date: text(a.actionDate),
      code: text(a.actionCode),
      type: text(a.type),
      source: text(a.sourceSystem?.name),
      text: text(a.text),
      rolls: arr(a.recordedVotes?.recordedVote).map((r: any) => ({
        chamber: text(r.chamber),
        roll: toInt(text(r.rollNumber)) ?? 0,
        url: text(r.url),
      })),
    }))
    .reverse();

  // Nonpartisan CRS summary: take the most recent one
  const summaries = arr(b.summaries?.summary).sort((x: any, y: any) =>
    text(x.updateDate).localeCompare(text(y.updateDate)),
  );
  const latestSummary: any = summaries[summaries.length - 1];

  const sponsor: any = arr(b.sponsors?.item)[0] ?? {};

  return {
    billId: makeBillId(congress, type, number),
    congress,
    type,
    number,
    label: billLabel(type, number),
    title: display,
    introducedTitle: introShort[0] || introOfficial[0] || display,
    introducedTitles,
    introducedDate: text(b.introducedDate),
    originChamber: text(b.originChamber),
    sponsorBioguide: text(sponsor.bioguideId),
    sponsorName: text(sponsor.fullName),
    cosponsorCount: arr(b.cosponsors?.item).length,
    policyArea: text(b.policyArea?.name),
    latestActionDate: text(b.latestAction?.actionDate),
    latestActionText: text(b.latestAction?.text),
    status: deriveStatus(actions, type),
    crsSummary: latestSummary ? stripHtml(text(latestSummary.text)) : "",
    crsSummaryVersion: latestSummary ? text(latestSummary.actionDesc) : "",
    foldedInTitles,
    actions,
    cbo: arr(b.cboCostEstimates?.item).map((c: any) => ({
      date: text(c.pubDate),
      title: text(c.title),
      url: text(c.url),
      description: text(c.description),
    })),
    textVersions: arr(b.textVersions?.item).map((v: any) => ({
      type: text(v.type),
      date: text(v.date),
      url: text(arr(v.formats?.item)[0]?.url),
    })),
    related: arr(b.relatedBills?.item).map((r: any) => ({
      billId: makeBillId(text(r.congress), text(r.type), text(r.number)),
      title: text(r.title),
      relationships: arr(r.relationshipDetails?.item).map((d: any) => `${text(d.type)} (identified by ${text(d.identifiedBy)})`),
    })),
    congressGovUrl: text(b.legislationUrl),
    sourceXmlUrl,
    sourceUpdatedAt: text(b.updateDate),
  };
}
