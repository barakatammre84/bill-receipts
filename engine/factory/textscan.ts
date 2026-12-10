// Reads the official text of a bill and finds the details that are easy to miss.
//
// Ground rules (same as src/analysis/flags.ts):
//  1. No AI and no opinions. Every finding is a plain pattern applied the same way to every bill.
//  2. Every finding carries the exact words from the bill and where they are (division, section).
//  3. Explanations say what the words do. They never say whether that is good or bad.

export interface Section {
  division: string; // "C" or "" when the bill has no divisions
  divisionName: string;
  sec: string; // "412" or "" for text before the first section
  heading: string;
  text: string; // one line, spaces normalized
}

export interface Amount {
  value: number; // dollars
  raw: string; // "$1,134,246,575"
  where: string; // "Division D, Sec. 101"
}

export interface Finding {
  kind: string;
  label: string;
  explanation: string;
  where: string;
  heading: string;
  quote: string; // exact words from the bill, cut to a readable length
  detail?: string; // e.g. "December 31, 2026 → March 31, 2027"
}

// ---------- Cleaning ----------

/** Turns raw text from the bill (PDF text or GovInfo HTML/XML) into clean lines. */
export function cleanBillText(raw: string): string[] {
  const noTags = /<\/?[a-z][^>]*>/i.test(raw) ? raw.replace(/<[^>]+>/g, "\n").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#8217;|&rsquo;/g, "’").replace(/&#8216;|&lsquo;/g, "‘") : raw;
  const out: string[] = [];
  for (let line of noTags.split(/\r?\n/)) {
    // Printing-office page furniture: file paths, timestamps, page counters.
    if (/VerDate|^\s*[gG]:\\|^\s*[A-Z]:\\|\.xml \(\d+\|\d+\)|Jkt \d+|\(\d{1,2}:\d{2} [ap]\.m\.\)/.test(line)) continue;
    line = line.replace(/^\s*\d{1,2}\s+(?=\S)/, ""); // line numbers in the margin (1-25 on each page)
    if (/^\s*\d{1,4}\s*$/.test(line)) continue; // page numbers
    if (!line.trim()) continue;
    out.push(line.replace(/\s+/g, " ").trim());
  }
  // Join words split across lines ("ap- propriations").
  const joined: string[] = [];
  for (const l of out) {
    const prev = joined[joined.length - 1];
    if (prev && /[a-z]-$/.test(prev) && /^[a-z]/.test(l)) joined[joined.length - 1] = prev.slice(0, -1) + l;
    else joined.push(l);
  }
  return joined;
}

// ---------- Sections ----------

const DIV_RE = /^(?:‘‘)?DIVISION ([A-Z]{1,2})\s*[—–-]\s*(.*)$/;
const SEC_RE = /^(?:[‘']{1,2})?SEC\. (\d+[A-Z]?)\.\s*(.*)$/;

/** Splits the bill into sections, remembering which division each is in. */
export function splitSections(lines: string[]): Section[] {
  const sections: Section[] = [];
  let division = "", divisionName = "";
  let cur: Section = { division, divisionName, sec: "", heading: "", text: "" };
  const parts: string[] = [];
  const flush = () => {
    cur.text = parts.join(" ").replace(/\s+/g, " ").trim();
    if (cur.text) sections.push(cur);
    parts.length = 0;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const d = DIV_RE.exec(l);
    if (d) {
      // The table of contents lists every division first; the real one is followed by text.
      flush();
      division = d[1];
      let name = d[2];
      // Division names can wrap onto the next line in capitals.
      while (i + 1 < lines.length && /^[A-Z0-9 ,’'—–-]+$/.test(lines[i + 1]) && !SEC_RE.test(lines[i + 1]) && !DIV_RE.test(lines[i + 1]) && !/^TITLE /.test(lines[i + 1])) name += " " + lines[++i];
      divisionName = titleCase(name.replace(/-\s+/g, "").trim());
      cur = { division, divisionName, sec: "", heading: "", text: "" };
      continue;
    }
    const s = SEC_RE.exec(l);
    if (s) {
      flush();
      // A heading in capitals may wrap onto following lines.
      let heading = s[2];
      let rest = "";
      const capsEnd = /^([A-Z0-9 ,’'()—–-]+\.)\s*(.*)$/.exec(heading);
      if (capsEnd) { heading = capsEnd[1]; rest = capsEnd[2]; }
      else if (/^[A-Z0-9 ,’'()—–-]+-?$/.test(heading) && heading.length > 3) {
        while (i + 1 < lines.length && /^[A-Z0-9 ,’'()—–.-]+$/.test(lines[i + 1])) {
          heading = heading.replace(/-$/, "") + (heading.endsWith("-") ? "" : " ") + lines[++i];
          if (heading.endsWith(".")) break;
        }
      } else { rest = heading; heading = ""; }
      cur = { division, divisionName, sec: s[1], heading: heading.replace(/\.$/, "").trim(), text: "" };
      parts.push(rest);
      continue;
    }
    parts.push(l);
  }
  flush();
  return sections;
}

const SMALL = new Set(["and", "of", "the", "for", "to", "in", "on", "a", "an"]);
function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]+/g, (w, i) => (i > 0 && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1)));
}

export function whereOf(s: Section): string {
  return [s.division ? `Division ${s.division}` : "", s.sec ? `Sec. ${s.sec}` : ""].filter(Boolean).join(", ") || "Opening text";
}

// ---------- Amounts ----------

export function extractAmounts(sections: Section[]): Amount[] {
  const out: Amount[] = [];
  for (const s of sections) {
    for (const m of s.text.matchAll(/\$\s?([\d,]+(?:\.\d+)?)(?:\s+(million|billion))?/g)) {
      const base = Number(m[1].replace(/,/g, ""));
      if (!Number.isFinite(base)) continue;
      const mult = m[2] === "billion" ? 1e9 : m[2] === "million" ? 1e6 : 1;
      out.push({ value: base * mult, raw: m[0], where: whereOf(s) });
    }
  }
  return out;
}

/** Percentages written in the bill ("1.864 percent"). */
export function extractPercents(sections: Section[]): number[] {
  const out: number[] = [];
  for (const s of sections) for (const m of s.text.matchAll(/([\d.]+) per-?\s?cent/g)) out.push(Number(m[1]));
  return out;
}

// ---------- Findings: the details that are easy to miss ----------

const Q = "[‘'’`\"]{0,2}";
const DATE = "(?:January|February|March|April|May|June|July|August|September|October|November|December) \\d{1,2}, \\d{4}";

interface Rule {
  kind: string;
  label: string;
  explanation: string;
  re: RegExp;
  detail?: (m: RegExpExecArray) => string;
}

const money = (s: string) => {
  const n = Number(s.replace(/[$,]/g, ""));
  return n >= 1e9 ? `$${+(n / 1e9).toFixed(2)} billion` : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)} million` : `$${n.toLocaleString("en-US")}`;
};

export const RULES: Rule[] = [
  {
    kind: "deadline_change",
    label: "Changes a deadline in another law",
    explanation: "Moves an end date written in an existing law, so a program or rule lasts longer (or ends sooner) than it would have.",
    re: new RegExp(`(?:striking ${Q}(${DATE})${Q}[^‘']{0,40}(?:and )?inserting ${Q}(${DATE})|substituting ${Q}(${DATE})${Q} for ${Q}(${DATE}))`, "g"),
    detail: (m) => (m[1] ? `${m[1]} → ${m[2]}` : `${m[4]} → ${m[3]}`),
  },
  {
    kind: "amount_change",
    label: "Changes a dollar amount in another law",
    explanation: "Rewrites a dollar figure in an existing law, such as a spending cap or a fund's balance.",
    re: new RegExp(`(?:striking ${Q}(\\$[\\d,]+)${Q}[^‘']{0,40}(?:and )?inserting ${Q}(\\$[\\d,]+)|substituting ${Q}(\\$[\\d,]+)${Q} for ${Q}(\\$[\\d,]+))`, "g"),
    detail: (m) => (m[1] ? `${money(m[1])} → ${money(m[2])}` : `${money(m[4])} → ${money(m[3])}`),
  },
  {
    kind: "override",
    label: "Applies even where other rules say otherwise",
    explanation: "Starts with \"notwithstanding\": this part wins over the bill's general rule or another law. Exceptions like this are often where specific programs get special treatment.",
    re: /Notwithstanding (?:section[s]? [\d, and]+(?: of this Act)?|any other provision of law)[^.]{0,220}/g,
  },
  {
    kind: "spending_limit",
    label: "Blocks money from being used for something",
    explanation: "Says \"none of the funds\" may be used for a purpose. These limits can carry policy changes inside a spending bill.",
    re: /None of the funds[^.]{0,220}/g,
  },
  {
    kind: "rescission",
    label: "Takes back money already approved",
    explanation: "Cancels (rescinds) money Congress approved earlier, often to offset new spending.",
    re: /[^.]{0,160}\b(?:are|is) hereby (?:permanently )?rescinded[^.]{0,60}/g,
  },
  {
    kind: "transfer",
    label: "Lets money move between accounts",
    explanation: "Lets an agency shift money from one account to another, so final spending can differ from the amounts listed.",
    re: /[^.]{0,120}may be transferred[^.]{0,120}/g,
  },
  {
    kind: "future_money",
    label: "Money for a future year",
    explanation: "Approves money now that only becomes available in a later budget year (an advance appropriation).",
    re: /(\$[\d,]+)[^.]{0,80}shall become available on (October 1, \d{4})/g,
    detail: (m) => `${money(m[1])} available ${m[2]}`,
  },
  {
    kind: "budget_rules",
    label: "Kept off budget scorecards",
    explanation: "Tells budget officials not to count these costs on the \"pay-as-you-go\" scorecards, or labels them emergency spending, so they don't trigger automatic cuts or count against limits.",
    re: /[^.]{0,120}(?:shall not be entered on (?:either|any) PAYGO scorecard|is designated by the Congress as being for an emergency requirement)[^.]{0,80}/g,
  },
  {
    kind: "classified",
    label: "Spending for secret (classified) programs",
    explanation: "Money for activities whose details are classified, so the public text does not say what it buys.",
    re: /[^.]{0,160}\bclassified (?:activities|programs|projects)[^.]{0,40}/g,
  },
];

/** The matched words, starting at a whole word, with "…" where we cut. */
function quoteAt(text: string, index: number, match: string): string {
  let q = match;
  if (index > 0 && /\w/.test(text[index - 1] ?? "") && /^\w/.test(q)) q = q.replace(/^\S*\s*/, "");
  q = q.replace(/^[\s,;:—–-]+/, "");
  const after = text[index + match.length] ?? "";
  if (after && after !== "." && !q.endsWith("…")) q = q.replace(/\s*\S*$/, "") + " …";
  return (index > 0 ? "… " : "") + clip(q);
}

const clip = (s: string, n = 280) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + " …" : s).trim();

/** Finds the easy-to-miss details, one finding per rule per section. */
export function findHidden(sections: Section[], officialTitle = ""): Finding[] {
  const out: Finding[] = [];
  for (const s of sections) {
    for (const r of RULES) {
      r.re.lastIndex = 0;
      const matches = [...s.text.matchAll(r.re)];
      if (!matches.length) continue;
      const details = r.detail ? [...new Set(matches.map((m) => r.detail!(m as RegExpExecArray)))] : [];
      out.push({
        kind: r.kind,
        label: r.label,
        explanation: r.explanation,
        where: whereOf(s),
        heading: s.heading,
        quote: quoteAt(s.text, matches[0].index ?? 0, matches[0][0]),
        ...(details.length ? { detail: details.slice(0, 6).join("; ") + (details.length > 6 ? `; and ${details.length - 6} more` : "") } : {}),
      });
    }
  }
  // Whole parts of the bill whose subject is not in the bill's official name.
  if (officialTitle) {
    const titleWords = new Set(words(officialTitle));
    const seen = new Set<string>();
    for (const s of sections) {
      if (!s.division || seen.has(s.division)) continue;
      seen.add(s.division);
      const w = words(s.divisionName);
      // A division made of extensions is covered by a title that says "Extensions".
      const heads = sections.filter((x) => x.division === s.division && x.heading);
      const mostlyExtensions = heads.length > 0 && heads.filter((x) => /^EXTENSION/i.test(x.heading)).length / heads.length >= 0.5;
      const coveredByExtensions = /extension/i.test(officialTitle) && (/extension/i.test(s.divisionName) || mostlyExtensions);
      if (w.length && !coveredByExtensions && !w.some((x) => titleWords.has(x))) {
        out.push({
          kind: "add_on",
          label: "A separate measure added to the bill",
          explanation: "This whole division is about a subject that is not in the bill's official name. Separate bills are often attached to must-pass bills this way.",
          where: `Division ${s.division}`,
          heading: s.divisionName,
          quote: `DIVISION ${s.division}—${s.divisionName.toUpperCase()}`,
        });
      }
    }
  }
  return out;
}

const STOP = new Set(["and", "of", "the", "for", "to", "in", "on", "a", "an", "act", "other", "matters", "miscellaneous", "further", "related", "agencies", "department", "extension", "extensions", "appropriations", "2025", "2026", "2027", "2028"]);
export function words(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/s$/, ""));
}

/**
 * When the bill number was introduced as a different bill and its text was later replaced
 * (a "vehicle"), the official record under that number describes the original bill.
 */
export function vehicleFinding(billLabel: string, introducedTitle: string, currentName: string): Finding | null {
  const a = new Set(words(introducedTitle));
  if (!a.size || !currentName || words(currentName).some((w) => a.has(w))) return null;
  return {
    kind: "vehicle",
    label: "Uses another bill's number",
    explanation: `${billLabel} was introduced as a different bill. Its text was replaced with this one, so older records filed under ${billLabel} describe the original bill, not this one.`,
    where: billLabel,
    heading: "",
    quote: introducedTitle,
    detail: `Introduced as: ${introducedTitle}`,
  };
}

/** Counts by kind, for a short summary line. */
export function summarize(findings: Finding[]): { kind: string; label: string; count: number }[] {
  const m = new Map<string, { kind: string; label: string; count: number }>();
  for (const f of findings) {
    const e = m.get(f.kind) ?? { kind: f.kind, label: f.label, count: 0 };
    e.count++;
    m.set(f.kind, e);
  }
  // Most telling first: changed numbers and add-ons before routine wording.
  const order = ["vehicle", "amount_change", "add_on", "classified", "rescission", "budget_rules", "future_money", "deadline_change", "override", "spending_limit", "transfer"];
  return [...m.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}
