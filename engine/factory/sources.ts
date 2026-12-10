// More official sources for the fact engine. Each returns exact words with a link, never a summary.
//   - White House: Statements of Administration Policy (OMB), the President's official position.
//   - Committee reports (GovInfo): the minority party's written views, and CBO's estimate as printed in the report.
//   - Bill versions (GovInfo): what changed between one version and the next.
//   - USAspending.gov (Treasury): federal money spent in each congressional district.
import { normalizeBillRef } from "../src/lib/util";

const decode = (s: string) =>
  s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#8217;|&rsquo;/g, "’").replace(/&#8216;|&lsquo;/g, "‘")
    .replace(/&#8220;|&ldquo;/g, "“").replace(/&#8221;|&rdquo;/g, "”").replace(/&#8211;|&ndash;/g, "–").replace(/&#8212;|&mdash;/g, "—").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const plain = (html: string) => decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + " …" : s);

// ---------- White House: Statements of Administration Policy ----------

export const SAP_INDEX = "https://www.whitehouse.gov/omb/information-resources/legislative/statements-of-administration-policy/";

export interface Sap { billId: string | null; title: string; url: string; }

/** Every statement listed on the OMB page, with the bill it is about. */
export function parseSapIndex(html: string, congress: number): Sap[] {
  const out: Sap[] = [];
  for (const m of html.matchAll(/<a[^>]+href="([^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>/g)) {
    if (!/SAP/i.test(m[1])) continue;
    const title = plain(m[2]);
    // "H.R. 3495 – ...", "Senate Amendment to H.R. 2347 – ...", "S.J. Res. 221 – ..."
    const ref = /\b(H\.\s?R\.|S\.|H\.\s?J\.\s?Res\.|S\.\s?J\.\s?Res\.|H\.\s?Con\.\s?Res\.|S\.\s?Con\.\s?Res\.|H\.\s?Res\.|S\.\s?Res\.)\s?(\d+)/.exec(title);
    out.push({ billId: ref ? normalizeBillRef(`${ref[1]} ${ref[2]}`, congress) : null, title, url: m[1] });
  }
  return out;
}

/** The Administration's stated position, in its own words. */
export function sapPosition(text: string): { stance: string; quote: string } {
  const t = text.replace(/\s+/g, " ");
  const stance = /\bveto\b/i.test(t)
    ? "Veto threat"
    : /strongly opposes/i.test(t) ? "Strongly opposes"
    : /\bopposes\b/i.test(t) ? "Opposes"
    : /strongly supports/i.test(t) ? "Strongly supports"
    : /\bsupports\b/i.test(t) ? "Supports"
    : "Position stated";
  const start = t.search(/The Administration (?:strongly )?(?:supports|opposes)|The Administration/);
  const sentences = t.slice(Math.max(0, start)).split(/(?<=[.])\s+(?=[A-Z])/);
  return { stance, quote: clip(sentences.slice(0, 2).join(" "), 420) };
}

// ---------- Committee reports ----------

/** "H. Rept. 119-631" -> GovInfo HTML address. */
export function reportUrl(citation: string): string | null {
  const m = /([HS])\.\s?Rept\.\s?(\d+)-(\d+)/.exec(citation);
  return m ? `https://www.govinfo.gov/content/pkg/CRPT-${m[2]}${m[1].toLowerCase()}rpt${m[3]}/html/CRPT-${m[2]}${m[1].toLowerCase()}rpt${m[3]}.htm` : null;
}

export function reportCitations(billStatusXml: string): string[] {
  const block = /<committeeReports>([\s\S]*?)<\/committeeReports>/.exec(billStatusXml)?.[1] ?? "";
  return [...block.matchAll(/<citation>([^<]+)<\/citation>/g)].map((m) => m[1].trim());
}

/**
 * The minority party's (or any member's) written views at the end of a committee report, and the
 * Congressional Budget Office estimate the committee printed in it.
 */
export function reportViews(html: string): { views: { heading: string; quote: string }[]; cbo: string[] } {
  const text = decode(html.replace(/<[^>]+>/g, ""));
  const views: { heading: string; quote: string }[] = [];
  // Headings are centered capitals on their own line. The last match skips the table of contents.
  const heads = [...text.matchAll(/\n\s{6,}((?:MINORITY|DISSENTING|ADDITIONAL|SUPPLEMENTAL) VIEWS[^\n]*)\n/g)];
  const seen = new Set<string>();
  for (const h of heads) {
    const body = text.slice(h.index! + h[0].length, h.index! + h[0].length + 4000);
    const paras = body.split(/\n\s{4}(?=\S)/).map((p) => p.replace(/\s+/g, " ").trim()).filter((p) => p.length > 60 && !/^Pursuant to/.test(p));
    if (!paras.length || /^The Committee on .{0,40} submits/.test(paras[0])) continue;
    const quote = clip(paras.slice(0, 2).join(" "), 600);
    if (seen.has(quote)) continue;
    seen.add(quote);
    views.push({ heading: h[1].trim(), quote });
  }
  // CBO estimate as printed in the report (CBO's own site blocks automated readers).
  const cbo: string[] = [];
  // House reports: "CONGRESSIONAL BUDGET OFFICE COST ESTIMATE". Senate reports: "Estimated Costs" or "ESTIMATED COST OF LEGISLATION".
  const c = /\n\s{6,}(?:CONGRESSIONAL BUDGET OFFICE (?:COST )?ESTIMATE|CBO COST ESTIMATE|ESTIMATED COSTS?(?: OF (?:THE )?LEGISLATION)?)[ \t]*\n([\s\S]{0,6000})/i.exec(text);
  if (c) {
    const s = c[1].replace(/\s+/g, " ");
    const all = [...s.matchAll(/[^.]*\$[\d.,]+ (?:billion|million)[^.]*\./g)].map((m) => m[0].trim());
    // CBO's own bottom line ("CBO estimates ...") first.
    cbo.push(...all.sort((a, b) => Number(/CBO estimates/.test(b)) - Number(/CBO estimates/.test(a))).slice(0, 3));
  }
  return { views, cbo };
}

// ---------- What changed between two versions of a bill ----------

export interface VersionChange { kind: "added" | "removed" | "amounts" | "reworded"; where: string; heading: string; detail: string; }

interface Part { key: string; where: string; heading: string; text: string; }

/**
 * Splits bill text into small parts for comparing versions: each section, and in spending bills each
 * account (the centered headings such as "diplomatic programs").
 */
export function versionParts(raw: string): Part[] {
  // Reported bills print struck-out text between <DELETED> marks; it is not part of the bill as reported.
  const lines = raw.replace(/(?:&lt;|<)DELETED(?:&gt;|>)[\s\S]*?(?:&lt;|<)\/DELETED(?:&gt;|>)/g, " ").replace(/<[^>]+>/g, "\n").split(/\r?\n/).map(decode);
  const parts: Part[] = [];
  let division = "", title = "", heading = "", sec = "", buf: string[] = [];
  const flush = () => {
    const text = buf.join(" ").replace(/\s+/g, " ").trim();
    buf = [];
    if (text.length < 20) return;
    const where = [division && `Division ${division}`, title && `Title ${title}`, sec && `Sec. ${sec}`].filter(Boolean).join(", ") || "Opening text";
    parts.push({ key: `${division}|${title}|${heading.toLowerCase()}|${sec}`, where, heading, text });
  };
  for (const l of lines) {
    const t = l.trim();
    if (!t) continue;
    // Clerk's stamps and the back page are not part of any section.
    if (/^(Passed the (Senate|House)|Attest:|Calendar No\.|Union Calendar|House Calendar|\d+(st|nd|rd|th) CONGRESS|\d+(st|nd|rd|th) Session|\[Congressional Bills|\[From the U\.S\.|_{5,}|<all>|Secretary\.?$|Clerk\.?$|Reported (with|without)|Read twice|Referred to)/.test(t)) { flush(); heading = ""; sec = ""; continue; }
    let m;
    if ((m = /^DIVISION ([A-Z]{1,2})\b/.exec(t))) { flush(); division = m[1]; title = ""; heading = ""; sec = ""; continue; }
    if ((m = /^TITLE ([IVXLC]+)\b/.exec(t))) { flush(); title = m[1]; heading = ""; sec = ""; continue; }
    if ((m = /^(?:[`'‘]{0,2})SEC\. (\d+[A-Z]?)\. ?(.*)$/.exec(t))) { flush(); sec = m[1]; heading = m[2].replace(/\.$/, ""); buf.push(m[2]); continue; }
    // A centered line (about as much space on the left as is left over on the right of 72 columns).
    const indent = l.length - l.trimStart().length;
    const centered = indent >= 10 && Math.abs(indent - (72 - t.length) / 2) <= 6;
    if (centered && t.length < 90 && !/[.;:,]$/.test(t) && !/^[$(]/.test(t)) { flush(); heading = t; sec = ""; continue; }
    buf.push(t);
  }
  flush();
  return parts;
}

/** The words that differ between two versions of a section, as "was …; now …". Null when only spacing or quote marks differ. */
export function wordDiff(a: string, b: string): string | null {
  const norm = (t: string) => t.replace(/[`'‘’"“”]/g, "").replace(/-{2,}/g, " ").split(/\s+/).filter(Boolean);
  const x = norm(a), y = norm(b);
  let i = 0; while (i < x.length && i < y.length && x[i] === y[i]) i++;
  if (i === x.length && i === y.length) return null;
  let j = 0; while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
  const ctx = (w: string[], from: number, to: number) => { const s = Math.max(0, from - 4); return (s > 0 ? "…" : "") + w.slice(s, to).join(" ") + (to < w.length ? "…" : ""); };
  const was = x.slice(i, x.length - j), now = y.slice(i, y.length - j);
  const lim = (t: string) => (t.length > 160 ? t.slice(0, 157).replace(/\s+\S*$/, "") + "…" : t);
  const after = (w: string[]) => (i ? ` (after "${i > 6 ? "…" : ""}${w.slice(Math.max(0, i - 6), i).join(" ")}")` : "");
  if (!was.length) return `added: "${lim(now.join(" "))}"${after(y)}`;
  if (!now.length) return `cut: "${lim(was.join(" "))}"${after(x)}`;
  return `was: ${lim(ctx(x, i, x.length - j))}; now: ${lim(ctx(y, i, y.length - j))}`;
}

/** Parts added, removed, or with different dollar amounts, between an older and a newer text. */
export function compareVersions(olderRaw: string, newerRaw: string): VersionChange[] {
  let a = versionParts(olderRaw), b = versionParts(newerRaw);
  // When a later version wraps the original bill as "Division A", line it up with the original.
  const hasDiv = (ps: Part[]) => ps.some((p) => p.key.split("|")[0]);
  const unwrap = (ps: Part[]) => ps.map((p) => (p.key.startsWith("A|") ? { ...p, key: p.key.slice(1) } : p));
  if (!hasDiv(a) && hasDiv(b)) b = unwrap(b);
  if (hasDiv(a) && !hasDiv(b)) a = unwrap(a);
  const group = (ps: Part[]) => { const m = new Map<string, Part>(); for (const p of ps) { const e = m.get(p.key); m.set(p.key, e ? { ...e, text: e.text + " " + p.text } : p); } return m; };
  const ak = group(a), bk = group(b);
  const dollars = (t: string) => [...t.matchAll(/\$[\d,]+(?:\.\d+)?/g)].map((x) => x[0]);
  const out: VersionChange[] = [];
  // Skip headings that are really quoted text or the bill's front page.
  const real = (p: Part) => p.heading && p.where !== "Opening text" && !/^[`'‘"(\d$]/.test(p.heading);
  for (const [k, p] of bk) if (!ak.has(k) && real(p)) out.push({ kind: "added", where: p.where, heading: p.heading, detail: clip(p.text, 200) });
  for (const [k, p] of ak) if (!bk.has(k) && real(p)) out.push({ kind: "removed", where: p.where, heading: p.heading, detail: clip(p.text, 200) });
  for (const [k, p] of bk) {
    const old = ak.get(k);
    if (!old) continue;
    const before = dollars(old.text), after = dollars(p.text);
    const gone = before.filter((x) => !after.includes(x)), added = after.filter((x) => !before.includes(x));
    if (gone.length || added.length) { out.push({ kind: "amounts", where: p.where, heading: p.heading, detail: `${gone.length ? `was ${gone.slice(0, 3).join(", ")}` : ""}${gone.length && added.length ? "; " : ""}${added.length ? `now ${added.slice(0, 3).join(", ")}` : ""}` }); continue; }
    // Same section, different words: show the stretch that changed.
    if (real(p) && p.key.split("|")[3]) { const d = wordDiff(old.text, p.text); if (d) out.push({ kind: "reworded", where: p.where, heading: p.heading, detail: d }); }
  }
  return out;
}

// ---------- USAspending.gov: money spent in each district ----------

export const AWARD_GROUPS: Record<string, string[]> = {
  contracts: ["A", "B", "C", "D"],
  grants: ["02", "03", "04", "05"],
  direct_payments: ["06", "10"],
};

export function districtSpendingRequest(group: string, start: string, end: string) {
  return {
    scope: "place_of_performance",
    geo_layer: "district",
    filters: { time_period: [{ start_date: start, end_date: end }], award_type_codes: AWARD_GROUPS[group] },
  };
}

/** Merges USAspending results into { "IL-01": { contracts, grants, direct_payments, population } }. */
export function mergeDistrictSpending(byGroup: Record<string, { display_name: string; aggregated_amount: number; population: number | null }[]>) {
  const out: Record<string, Record<string, number | null>> = {};
  for (const [group, rows] of Object.entries(byGroup)) {
    for (const r of rows) {
      const d = (out[r.display_name] ||= { population: r.population ?? null });
      d[group] = Math.round(r.aggregated_amount);
    }
  }
  return out;
}
