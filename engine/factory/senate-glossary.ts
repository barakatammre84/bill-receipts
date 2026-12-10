// The Senate's official glossary (senate.gov), copied word for word so every term has a definition.
// U.S. government text, free to reuse. The fact engine downloads it on its normal schedule and saves
// public/data/glossary-senate.json. Our own full explainers (public/data/glossary.json) always win.
//
// The page lists one term per paragraph, "term – definition", under letter headings. Extra lines after
// an entry ("For additional information...") belong to that entry.

export const SENATE_GLOSSARY_URL = "https://www.senate.gov/about/research-tools/glossary.htm";
const MIN_TERMS = 60; // fewer than this means the page changed shape; keep the last good copy instead

export type SenateTerm = { term: string; definition: string; see?: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…" };
const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENTITIES[e.toLowerCase()] ?? m;
});

/** Page HTML -> plain lines, one per paragraph or list item. */
export function htmlLines(html: string): string[] {
  const body = html.replace(/<(script|style|noscript|head|nav|header|footer)[\s\S]*?<\/\1>/gi, " ");
  return decode(body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|div|dt|dd|h[1-6]|tr|section)>/gi, "\n")
    .replace(/<\/?(a|span|em|strong|b|i|u|abbr)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " "))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").replace(/\s+([.,;:])/g, "$1").trim())
    .filter(Boolean);
}

// "term – definition": a short term (no sentence punctuation), then an en dash, em dash or spaced hyphen.
const ENTRY = /^([A-Za-z][A-Za-z0-9 ,.'’()/-]{0,70}?)\s+[–—]\s+(.+)$|^([A-Za-z][A-Za-z0-9 ,'’()/]{0,70}?)\s+-\s+(.+)$/;
const NOISE = /^(return to top|[A-Z]|skip to|back to top|glossary)$/i;

export function parseSenateGlossary(html: string): SenateTerm[] {
  const out: SenateTerm[] = [];
  let started = false;
  for (const line of htmlLines(html)) {
    if (NOISE.test(line)) { if (/^[A-Z]$/.test(line)) started = true; continue; }
    const m = ENTRY.exec(line);
    const term = (m?.[1] ?? m?.[3])?.trim();
    const def = (m?.[2] ?? m?.[4])?.trim();
    if (term && def && !/[.:;!?]$/.test(term) && term.split(" ").length <= 8) {
      started = true;
      const see = /^See (.+?)\.?$/i.exec(def)?.[1];
      out.push({ term, definition: def, ...(see ? { see } : {}) });
    } else if (started && out.length && line.length > 20 && /[.!?)"”]$/.test(line) && !/^(current senate committees|for additional information)/i.test(line)) {
      // Only full sentences count as a continuation; the site's menus and footers after the last entry don't.
      // A continuation line of the entry above (some entries run over more than one paragraph).
      const last = out[out.length - 1];
      if (last.definition.length < 1200) last.definition += " " + line;
    }
  }
  // The same term twice means a stray match; keep the first.
  const seen = new Set<string>();
  return out.filter((t) => { const k = t.term.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** True when the parse looks like the real glossary (enough terms, and some we know must be there). */
export function looksRight(terms: SenateTerm[]): boolean {
  const names = new Set(terms.map((t) => t.term.toLowerCase()));
  return terms.length >= MIN_TERMS && ["cloture", "filibuster", "veto"].every((n) => names.has(n));
}
