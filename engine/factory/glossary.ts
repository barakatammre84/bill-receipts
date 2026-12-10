// Automatic checks on the plain-language explainers (public/data/glossary.json).
// They run every time the fact engine runs, and on every change to the explainers.
//
// The rules, in plain words:
//   1. Every card links to at least one source, and every source is a government (.gov) page.
//   2. Every source carries a label people can read ("CRS report", "Senate.gov reference" ...).
//   3. Sentences stay short: none over 25 words, and an average of 20 or fewer per card.
//   4. No loaded words (the same list the receipts are checked against).
//   5. "Why people disagree" cards show both sides, each with its own source, at similar length.
//   6. Each term was checked within the last year.
//   7. No two terms claim the same word, so a tap always opens the right explainer.
//
// Usage (from engine/):  npx tsx factory/glossary.ts     prints the results; exits 1 if any rule fails
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOADED_WORDS, type CheckResult } from "./checks";

export const GLOSSARY_LABELS = ["crs_report", "gao", "senate_ref", "house_ref", "constitution", "party_committee", "bill_text", "vote_count", "cbo", "official_record"];
const MAX_WORDS = 25;
const MAX_AVERAGE = 20;
const MAX_AGE_DAYS = 365;

type Source = { label: string; src: string; where?: string };
type Side = { who: string; text: string; source: Source };
type Card = { kind: "what" | "matters" | "debate"; title: string; text?: string; points?: string[]; diagram?: string[]; sources?: Source[]; for?: Side; against?: Side; note?: string };
type Term = { id: string; term: string; match: string[]; short: string; checked_on: string; cards: Card[] };
export type Glossary = { updated: string; terms: Term[] };

export const sentences = (text: string) => text.split(/(?<=[.!?])\s+(?=[A-Z0-9"$])/).map((s) => s.trim()).filter(Boolean);
export const words = (s: string) => s.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;

function cardText(c: Card): string[] {
  const out = [c.text ?? "", ...(c.points ?? []), c.note ?? ""];
  if (c.for) out.push(c.for.text);
  if (c.against) out.push(c.against.text);
  return out.filter(Boolean);
}
function cardSources(c: Card): Source[] {
  return [...(c.sources ?? []), ...(c.for ? [c.for.source] : []), ...(c.against ? [c.against.source] : [])];
}
const isGov = (url: string) => { try { const u = new URL(url); return u.protocol === "https:" && /\.gov$/i.test(u.hostname); } catch { return false; } };

export function checkGlossary(g: Glossary, today = new Date()): CheckResult[] {
  const r: CheckResult[] = [];
  const add = (check: string, ok: boolean, message: string, fact?: string) => r.push({ check, ok, message, fact });
  const claimed = new Map<string, string>();
  for (const t of g.terms) {
    // 6. Freshness
    const age = (today.getTime() - new Date(t.checked_on + "T12:00:00Z").getTime()) / 864e5;
    add("glossary_fresh", Number.isFinite(age) && age <= MAX_AGE_DAYS, Number.isFinite(age) ? `Checked ${Math.floor(age)} days ago.` : "No checked date.", t.term);
    // 7. Each word belongs to one term
    for (const m of t.match) {
      const k = m.toLowerCase();
      const other = claimed.get(k);
      add("glossary_unique", !other, other ? `"${m}" is also claimed by ${other}.` : `"${m}" opens this explainer.`, t.term);
      claimed.set(k, t.term);
    }
    add("glossary_short", sentences(t.short).every((s) => words(s) <= MAX_WORDS), `One-line description: ${words(t.short)} words.`, t.term);
    for (const c of t.cards) {
      const name = `${t.term}: ${c.title}`;
      const srcs = cardSources(c);
      // 1 and 2. Sources
      add("glossary_sources", srcs.length > 0, `${srcs.length} source(s).`, name);
      for (const s of srcs) {
        add("glossary_gov", isGov(s.src), isGov(s.src) ? `${new URL(s.src).hostname}` : `Not a government page: ${s.src}`, name);
        add("glossary_label", GLOSSARY_LABELS.includes(s.label), GLOSSARY_LABELS.includes(s.label) ? `Label "${s.label}".` : `Unknown label "${s.label}".`, name);
      }
      // 3. Short sentences
      const all = cardText(c).flatMap(sentences);
      const long = all.filter((s) => words(s) > MAX_WORDS);
      add("glossary_sentences", long.length === 0, long.length ? `Too long (${words(long[0])} words): "${long[0]}"` : `${all.length} sentences, none over ${MAX_WORDS} words.`, name);
      const avg = all.length ? all.reduce((n, s) => n + words(s), 0) / all.length : 0;
      add("glossary_average", avg <= MAX_AVERAGE, `Average sentence: ${avg.toFixed(1)} words.`, name);
      // 4. Loaded words
      const text = [c.title, ...cardText(c)].join(" ");
      const hits = LOADED_WORDS.filter((w) => new RegExp(`\\b${w}\\b`, "i").test(text));
      add("glossary_wording", hits.length === 0, hits.length ? `Loaded word(s): ${hits.join(", ")}.` : "No loaded words.", name);
      // 5. Both sides
      if (c.kind === "debate") {
        const ok = !!(c.for?.text && c.against?.text && c.for.source && c.against.source);
        add("glossary_balance", ok, ok ? "Both sides shown, each with a source." : "A debate card needs both sides, each with a source.", name);
        if (ok) {
          const a = c.for!.text.length, b = c.against!.text.length;
          add("glossary_balance", Math.max(a, b) / Math.min(a, b) <= 1.6, `Sides use ${a} and ${b} characters.`, name);
        }
      }
    }
  }
  return r;
}

// Command line: check the file and print what needs a look.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const g: Glossary = JSON.parse(readFileSync(join(ROOT, "public/data/glossary.json"), "utf8"));
  const results = checkGlossary(g);
  const failed = results.filter((x) => !x.ok);
  for (const f of failed) console.log(`NEEDS A LOOK  ${f.fact}  [${f.check}]  ${f.message}`);
  console.log(`Explainers: ${g.terms.length} terms, ${results.length - failed.length} of ${results.length} checks passed.`);
  process.exit(failed.length ? 1 : 0);
}
