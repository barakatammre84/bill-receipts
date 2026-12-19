// Reading level check for plain-language text (Flesch-Kincaid grade, simple syllable count).
// Usage:  npm run reading-level          -> grade of every line in the bill receipt
// Aim: summary and short texts at grade 8 or below; nothing above 10 on the main screens.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function syllables(word) {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const m = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, m ? m.length : 1);
}

/** Approximate U.S. school grade needed to read `text` easily. */
export function readingGrade(text) {
  // A sentence ends with . ! or ? (possibly followed by a closing quote or bracket) and then a space.
  const sentences = Math.max(1, (text.match(/[.!?]+["'”’)\]]*(\s|$)/g) || []).length);
  const words = text.split(/\s+/).filter((w) => /[a-z]/i.test(w));
  if (!words.length) return 0;
  const syl = words.reduce((a, w) => a + syllables(w), 0);
  return 0.39 * (words.length / sentences) + 11.8 * (syl / words.length) - 15.59;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const R = JSON.parse(readFileSync(new URL('../public/data/receipt.json', import.meta.url), 'utf8'));
  const rows = [
    ['Main screen', 'summary', R.summary],
    ...R.bullets.map((b, i) => ['Main screen', `bullet ${i + 1}`, b.text]),
    ...R.riders.map((r) => ['Parts', r.short_title || r.title, r.short_text]),
    ...R.why_yes.map((w) => ['Why yes', w.who, w.text]),
    ...R.why_no.map((w) => ['Why no', w.who, w.text]),
    ...R.also_in_bill.map((a, i) => ['Details', `also ${i + 1}`, a.text]),
  ];
  for (const [where, what, text] of rows) {
    const g = readingGrade(text);
    const flag = g > 10 ? '  <-- hard' : g > 8 ? '  <-- could be simpler' : '';
    console.log(`${g.toFixed(1).padStart(5)}  ${where.padEnd(12)} ${String(what).slice(0, 28).padEnd(28)}${flag}`);
  }
}
