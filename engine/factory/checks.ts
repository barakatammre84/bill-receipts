// Automatic checks on a published receipt. Nothing is changed here; the results are saved so a
// person can see at a glance what needs fixing before (or after) a receipt goes live.
import type { Amount, Section } from "./textscan";

export interface CheckResult {
  check: string;
  ok: boolean;
  message: string;
  fact?: string;
}

export const KNOWN_LABELS = ["bill_text", "vote_count", "cbo", "crs", "official_record", "committee", "committee_release", "own_words", "news"];

// Words that judge instead of describe. A match is a warning for a person to look at, not a ban.
export const LOADED_WORDS = [
  "historic", "radical", "extreme", "giveaway", "handout", "slush", "pork", "boondoggle", "common-sense", "commonsense",
  "reckless", "disastrous", "devastating", "outrageous", "shameful", "heroic", "landmark", "sweeping", "draconian",
  "job-killing", "woke", "socialist", "far-left", "far-right", "massive", "crippling", "gutting", "guts", "slashes", "bloated",
];

type Fact = { id?: string; text: string; short_text?: string; short_title?: string; src?: string; label?: string; checked?: boolean; sources?: { label: string; src: string; where?: string }[] };

const factName = (f: Fact) => f.short_title || f.id || f.text.slice(0, 50);
const labelsOf = (f: Fact) => (f.sources ? f.sources.map((s) => s.label) : [f.label || (f.checked ? "bill_text" : "committee")]);

/** "$1.13 billion", "$720 million", "$1,134,246,575" -> dollars and how precise the writer was. */
export function moneyInText(text: string): { raw: string; value: number; tolerance: number }[] {
  const out: { raw: string; value: number; tolerance: number }[] = [];
  for (const m of text.matchAll(/\$([\d,]+(?:\.(\d+))?)(?:\s+(billion|million))?/g)) {
    const mult = m[3] === "billion" ? 1e9 : m[3] === "million" ? 1e6 : 1;
    const decimals = m[2]?.length ?? 0;
    const value = Number(m[1].replace(/,/g, "")) * mult;
    // Rounded figures: "$1.13 billion" is right for anything from 1.125 to 1.135 billion.
    out.push({ raw: m[0], value, tolerance: mult === 1 ? 0.5 : (0.5 * mult) / 10 ** decimals });
  }
  return out;
}

/** Every dollar figure in a fact labeled "Bill text" must appear in the bill text. */
export function checkNumbers(facts: Fact[], amounts: Amount[], sections: Section[], percents: number[]): CheckResult[] {
  const results: CheckResult[] = [];
  const values = amounts.map((a) => a.value);
  // Totals people write by adding a few amounts in one section ("$22.0 billion more for shipbuilding").
  const sums: number[] = [];
  for (const s of sections) {
    const v = amounts.filter((a) => a.where === whereLabel(s)).map((a) => a.value);
    for (let i = 0; i < v.length; i++) { let t = 0; for (let j = i; j < Math.min(v.length, i + 6); j++) { t += v[j]; if (j > i) sums.push(t); } }
    // Differences written as "substituting $X for $Y" ("$805 million more").
    for (let i = 0; i + 1 < v.length; i++) sums.push(Math.abs(v[i] - v[i + 1]));
  }
  for (const f of facts) {
    if (!labelsOf(f).includes("bill_text")) continue;
    // A sentence credited to another source inside the same fact ("The committee summary puts...") is skipped.
    const own = [f.text, f.short_text ?? ""].join(" ").split(/(?<=\.)\s+/).filter((s) => !/committee summary|the committee puts|per the committee/i.test(s)).join(" ");
    for (const m of moneyInText(own)) {
      const exact = values.some((v) => Math.abs(v - m.value) <= m.tolerance);
      const added = !exact && sums.some((v) => Math.abs(v - m.value) <= m.tolerance);
      results.push({
        check: "numbers",
        ok: exact || added,
        fact: factName(f),
        message: exact ? `${m.raw} is in the bill text.` : added ? `${m.raw} matches a total or difference of amounts in one section of the bill text.` : `${m.raw} was not found in the bill text. Check it, or credit it to its real source.`,
      });
    }
    for (const m of own.matchAll(/([\d.]+)%/g)) {
      const ok = percents.includes(Number(m[1]));
      results.push({ check: "numbers", ok, fact: factName(f), message: ok ? `${m[1]}% is in the bill text.` : `${m[1]}% was not found in the bill text.` });
    }
  }
  return results;
}

function whereLabel(s: Section): string {
  return [s.division ? `Division ${s.division}` : "", s.sec ? `Sec. ${s.sec}` : ""].filter(Boolean).join(", ") || "Opening text";
}

/** Every fact has a link and a known label. */
export function checkSources(facts: Fact[]): CheckResult[] {
  return facts.map((f) => {
    const srcs = f.sources ?? [{ label: labelsOf(f)[0], src: f.src ?? "" }];
    const bad = srcs.filter((s) => !/^https:\/\//.test(s.src) || !KNOWN_LABELS.includes(s.label));
    return { check: "sources", ok: bad.length === 0, fact: factName(f), message: bad.length ? "Missing a source link or a known label." : "Has a source link and label." };
  });
}

/** Both sides get the same number of reasons and about the same space. */
export function checkBalance(why_yes: { text: string; label?: string }[], why_no: { text: string; label?: string }[]): CheckResult[] {
  const len = (l: { text: string }[]) => l.reduce((n, w) => n + w.text.length, 0);
  const a = len(why_yes), b = len(why_no);
  const ratio = Math.max(a, b) / Math.max(1, Math.min(a, b));
  const news = [...why_yes, ...why_no].filter((w) => w.label === "news").length;
  return [
    { check: "balance", ok: why_yes.length === why_no.length, message: `${why_yes.length} reasons for Yes, ${why_no.length} for No.` },
    { check: "balance", ok: ratio <= 1.5, message: `Yes reasons use ${a} characters, No reasons ${b}.` },
    { check: "balance", ok: news === 0, message: news ? `${news} reason(s) come from a news report, not a government page.` : "All reasons come from members' own statements." },
  ];
}

/** Flags judging words anywhere in the receipt's own writing. */
export function checkWording(texts: { name: string; text: string }[]): CheckResult[] {
  const out: CheckResult[] = [];
  for (const t of texts) {
    const hits = LOADED_WORDS.filter((w) => new RegExp(`\\b${w}\\b`, "i").test(t.text));
    if (hits.length) out.push({ check: "wording", ok: false, fact: t.name, message: `Uses judging words: ${hits.join(", ")}.` });
  }
  if (!out.length) out.push({ check: "wording", ok: true, message: "No judging words found." });
  return out;
}

/** True when Congress has acted since the receipt was last checked. */
export function checkFreshness(asOf: string, latestActionDate: string, latestActionText: string, textVersions: { date: string; type: string }[]): CheckResult[] {
  const out: CheckResult[] = [];
  if (latestActionDate && latestActionDate.slice(0, 10) > asOf) out.push({ check: "freshness", ok: false, message: `Congress acted on ${latestActionDate.slice(0, 10)}, after this receipt was checked (${asOf}): "${latestActionText}"` });
  const newer = textVersions.filter((v) => v.date && v.date.slice(0, 10) > asOf);
  if (newer.length) out.push({ check: "freshness", ok: false, message: `New bill text since ${asOf}: ${newer.map((v) => `${v.type} (${v.date.slice(0, 10)})`).join(", ")}` });
  if (!out.length) out.push({ check: "freshness", ok: true, message: `No new action or bill text since ${asOf}.` });
  return out;
}
