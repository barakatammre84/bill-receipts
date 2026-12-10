// Fast, small parsers for the free Cloudflare plan, which allows only 10 ms of computer time per run.
// A general XML library needs about 12 ms for one House vote; these read only the parts we use
// and take well under 1 ms. Tests check that they give exactly the same answers as the full parsers.
import { houseDate, normalizeBillRef, senateDate, toInt } from "../lib/util";
import type { MemberVote, RollCall } from "../sources/vote-shared";
import type { FloorItem, FloorWeek } from "../sources/floor-shared";
import type { Legislator } from "../sources/legislators";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
}

/** Text of the first <name>...</name> in s ("" if missing or empty like <name/>). */
export function tag(s: string, name: string): string {
  const m = s.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]).trim() : "";
}

/** Value of an attribute inside one opening tag. */
export function attr(openTag: string, name: string): string | null {
  const m = openTag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decode(m[1]) : null;
}

function blocks(s: string, name: string): string[] {
  return s.match(new RegExp(`<${name}(?:\\s[^>]*)?>[\\s\\S]*?</${name}>`, "g")) ?? [];
}

// ---------- House Clerk roll call ----------
export function parseHouseRollLite(xml: string, year: number, sourceUrl: string): RollCall | null {
  if (!xml.includes("<rollcall-vote")) return null;
  const cut = xml.indexOf("<vote-data");
  const meta = cut > 0 ? xml.slice(0, cut) : xml;
  const congress = toInt(tag(meta, "congress")) ?? 0;
  const session = /^2/.test(tag(meta, "session")) ? 2 : 1;
  const rollNumber = toInt(tag(meta, "rollcall-num")) ?? 0;
  const timeTag = meta.match(/<action-time[^>]*>/)?.[0] ?? "";
  const totals = tag(meta, "totals-by-vote");
  const members: MemberVote[] = [];
  if (cut > 0) {
    const re = /<legislator([^>]*)>([^<]*)<\/legislator>\s*<vote>([^<]*)<\/vote>/g;
    for (const m of xml.slice(cut).matchAll(re)) {
      const id = attr(m[1], "name-id");
      if (!id) continue;
      members.push({
        memberId: id,
        position: decode(m[3]).trim(),
        name: attr(m[1], "unaccented-name") ?? decode(m[2]).trim(),
        party: attr(m[1], "party") ?? "",
        state: attr(m[1], "state") ?? "",
      });
    }
  }
  return {
    voteId: `house-${year}-${rollNumber}`,
    chamber: "house",
    congress,
    session,
    rollNumber,
    voteDate: houseDate(tag(meta, "action-date"), attr(timeTag, "time-etz") ?? undefined),
    question: tag(meta, "vote-question"),
    voteType: tag(meta, "vote-type"),
    result: tag(meta, "vote-result"),
    description: tag(meta, "vote-desc"),
    billId: normalizeBillRef(tag(meta, "legis-num"), congress),
    yea: toInt(tag(totals, "yea-total")),
    nay: toInt(tag(totals, "nay-total")),
    present: toInt(tag(totals, "present-total")),
    notVoting: toInt(tag(totals, "not-voting-total")),
    sourceUrl,
    members,
  };
}

// ---------- Senate ----------
export function parseSenateMenuLite(xml: string): number[] {
  return [...xml.matchAll(/<vote_number>\s*(\d+)\s*<\/vote_number>/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
}

export function parseSenateVoteLite(xml: string, sourceUrl: string): RollCall | null {
  if (!xml.includes("<roll_call_vote")) return null;
  const cut = xml.indexOf("<members");
  const meta = cut > 0 ? xml.slice(0, cut) : xml;
  const congress = toInt(tag(meta, "congress")) ?? 0;
  const session = toInt(tag(meta, "session")) ?? 1;
  const rollNumber = toInt(tag(meta, "vote_number")) ?? 0;
  const doc = tag(meta, "document");
  const amendment = tag(meta, "amendment");
  const count = tag(meta, "count");
  const members: MemberVote[] = (cut > 0 ? blocks(xml.slice(cut), "member") : [])
    .map((m) => ({
      memberId: tag(m, "lis_member_id"),
      position: tag(m, "vote_cast"),
      name: `${tag(m, "first_name")} ${tag(m, "last_name")}`.trim(),
      party: tag(m, "party"),
      state: tag(m, "state"),
    }))
    .filter((m) => m.memberId);
  return {
    voteId: `senate-${congress}-${session}-${rollNumber}`,
    chamber: "senate",
    congress,
    session,
    rollNumber,
    voteDate: senateDate(tag(meta, "vote_date")),
    question: tag(meta, "vote_question_text") || tag(meta, "question"),
    voteType: tag(meta, "majority_requirement"),
    result: tag(meta, "vote_result_text") || tag(meta, "vote_result"),
    description: tag(meta, "vote_title") || tag(meta, "vote_document_text"),
    billId:
      normalizeBillRef(`${tag(doc, "document_type")}${tag(doc, "document_number")}`, congress) ??
      normalizeBillRef(tag(amendment, "amendment_to_document_number"), congress),
    yea: toInt(tag(count, "yeas")),
    nay: toInt(tag(count, "nays")),
    present: toInt(tag(count, "present")),
    notVoting: toInt(tag(count, "absent")),
    sourceUrl,
    members,
  };
}

// ---------- House floor schedule ----------
export function parseFloorScheduleLite(xml: string, sourceUrl: string): FloorWeek | null {
  const head = xml.match(/<floorschedule([^>]*)>/)?.[1];
  if (head === undefined) return null;
  const congress = Number(attr(head, "congress-num")) || 0;
  const weekDate = (attr(head, "week-date") ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekDate)) return null;
  const items: FloorItem[] = [];
  for (const cat of blocks(xml, "category")) {
    const open = cat.match(/<category([^>]*)>/)![1];
    const category = (attr(open, "type") ?? "").trim();
    const categoryOrder = Number(attr(open, "sort-order")) || 0;
    for (const it of blocks(cat, "floor-item")) {
      const itOpen = it.match(/<floor-item([^>]*)>/)![1];
      const legisNum = tag(it, "legis-num").replace(/\s+/g, " ");
      const fileTag = it.match(/<file\s[^>]*>/)?.[0] ?? "";
      const docUrl = attr(fileTag, "doc-url");
      const removed = (attr(itOpen, "remove-date") ?? "").trim();
      items.push({
        itemId: attr(itOpen, "id") ?? "",
        category,
        categoryOrder,
        itemOrder: Number(attr(itOpen, "sort-order")) || 0,
        legisNum,
        billId: normalizeBillRef(legisNum, congress),
        title: tag(it, "floor-text").replace(/\s+/g, " "),
        docUrl: docUrl ? docUrl.replace(/^http:\/\//, "https://") : null,
        addedAt: attr(itOpen, "add-date"),
        removedAt: removed || null,
      });
    }
  }
  return { weekDate, congress, updatedAt: attr(head, "update-date"), sourceUrl, items: items.filter((i) => i.itemId) };
}

// ---------- Members of Congress (CSV) ----------
export const LEGISLATORS_CSV_URL = "https://unitedstates.github.io/congress-legislators/legislators-current.csv";

/** Small CSV reader: handles quoted fields with commas and doubled quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1);
}

export function parseLegislatorsCsv(text: string): Legislator[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  const col = (name: string) => header.indexOf(name);
  const c = {
    first: col("first_name"), last: col("last_name"), full: col("full_name"), type: col("type"), state: col("state"),
    district: col("district"), party: col("party"), url: col("url"), bioguide: col("bioguide_id"), lis: col("lis_id"),
  };
  if (Object.values(c).some((i) => i < 0)) throw new Error("Members file has changed format; refusing to read it");
  return rows
    .filter((r) => r[c.bioguide])
    .map((r) => ({
      bioguideId: r[c.bioguide],
      lisId: r[c.lis] || null,
      firstName: r[c.first],
      lastName: r[c.last],
      fullName: r[c.full] || `${r[c.first]} ${r[c.last]}`,
      chamber: r[c.type] === "sen" ? ("senate" as const) : ("house" as const),
      party: r[c.party],
      state: r[c.state],
      district: r[c.type] === "sen" || r[c.district] === "" ? null : Number(r[c.district]),
      website: r[c.url] || null,
      inOffice: true,
      termEnd: null,
    }));
}
