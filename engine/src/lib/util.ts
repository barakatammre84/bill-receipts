// Small shared helpers. No network or database code in here, so it is easy to test.

export const BILL_TYPES = ["hr", "s", "hjres", "sjres", "hconres", "sconres", "hres", "sres"] as const;
export type BillType = (typeof BILL_TYPES)[number];

const LABELS: Record<BillType, string> = {
  hr: "H.R.",
  s: "S.",
  hjres: "H.J.Res.",
  sjres: "S.J.Res.",
  hconres: "H.Con.Res.",
  sconres: "S.Con.Res.",
  hres: "H.Res.",
  sres: "S.Res.",
};

export function billLabel(type: BillType, number: number | string): string {
  return `${LABELS[type]} ${number}`;
}

export function makeBillId(congress: number | string, type: string, number: number | string): string {
  return `${Number(congress)}-${type.toLowerCase()}-${Number(number)}`;
}

/**
 * Turn the many ways Congress writes a bill number into our ID.
 * Handles House Clerk style ("H R 3838", "H RES 682", "H J RES 1")
 * and Senate style ("H.R. 3838", "S.Con.Res. 40", "S. 5").
 * Returns null for things that are not bills (quorum calls, nominations like "PN1272-16", etc.).
 */
export function normalizeBillRef(raw: string | undefined | null, congress: number): string | null {
  if (!raw) return null;
  const compact = raw.toLowerCase().replace(/[\s.]/g, "");
  const m = compact.match(/^(hr|hres|hjres|hconres|s|sres|sjres|sconres)(\d+)$/);
  if (!m) return null;
  return makeBillId(congress, m[1], m[2]);
}

/** Which Congress is in session on a given date. The 119th runs Jan 3, 2025 – Jan 3, 2027. */
export function congressForDate(d: Date): { congress: number; session: number; startYear: number } {
  let year = d.getUTCFullYear();
  // A new Congress starts January 3 of odd years; Jan 1–2 still belong to the old one.
  if (d.getUTCMonth() === 0 && d.getUTCDate() < 3) year -= 1;
  const congress = Math.floor((year - 1789) / 2) + 1;
  const startYear = 1789 + (congress - 1) * 2;
  const session = year === startYear ? 1 : 2;
  return { congress, session, startYear };
}

/** CRS summaries arrive as HTML. Make them plain text. */
export function stripHtml(html: string | undefined | null): string {
  if (!html) return "";
  return html
    .replace(/<\/(p|li|h\d)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};
const pad = (n: number) => String(n).padStart(2, "0");

/** "3-Jan-2025" + "12:33" (House Clerk) -> "2025-01-03T12:33" */
export function houseDate(date: string, time24?: string): string | null {
  const m = date?.trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(Number(m[1]))}`;
  return time24 && /^\d{1,2}:\d{2}$/.test(time24) ? `${iso}T${time24.padStart(5, "0")}` : iso;
}

/** "January 9, 2025,  02:54 PM" (Senate) -> "2025-01-09T14:54" */
export function senateDate(s: string): string | null {
  const m = s?.trim().match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4}),?\s*(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!m) return null;
  let h = Number(m[4]);
  const ap = (m[6] || "").toUpperCase();
  if (ap === "PM" && h < 12) h += 12;
  if (ap === "AM" && h === 12) h = 0;
  return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${pad(Number(m[2]))}T${pad(h)}:${m[5]}`;
}

/** GovInfo listing time "07-Dec-2026 21:04" -> "2026-12-07T21:04" (sortable) */
export function govinfoListingDate(s: string): string | null {
  const m = s?.trim().match(/^(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2})$/);
  if (!m) return null;
  return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${m[1]}T${m[4]}:${m[5]}`;
}

/** Whole days between two ISO dates (date part only). */
export function daysBetween(a: string, b: string): number {
  const da = Date.parse(a.slice(0, 10) + "T00:00:00Z");
  const db = Date.parse(b.slice(0, 10) + "T00:00:00Z");
  return Math.round((db - da) / 86_400_000);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function toInt(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

/** Text of an XML node that may be a string or an object with "#text". */
export function text(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v).trim();
  if (typeof v === "object" && "#text" in (v as Record<string, unknown>)) return String((v as Record<string, unknown>)["#text"]).trim();
  return "";
}

/** Always get an array, even when the XML had zero or one item. */
export function arr<T = any>(v: T | T[] | undefined | null): T[] {
  if (v === undefined || v === null || (v as unknown) === "") return [];
  return Array.isArray(v) ? v : [v];
}
