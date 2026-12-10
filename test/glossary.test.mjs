// Keeps the tap-to-explain definitions short, neutral and easy to read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readingGrade } from '../scripts/reading-level.mjs';

const { terms } = JSON.parse(readFileSync(new URL('../public/data/glossary.json', import.meta.url), 'utf8'));

test('every word has an id, a name, words to underline and a definition', () => {
  const ids = new Set();
  for (const t of terms) {
    assert.ok(t.id && t.term && t.def, `incomplete entry: ${JSON.stringify(t)}`);
    assert.ok(!ids.has(t.id), `duplicate id ${t.id}`);
    ids.add(t.id);
    assert.ok(Array.isArray(t.match) && t.match.length > 0, `${t.id} has nothing to underline`);
  }
});

test('no two words claim the same text', () => {
  const owner = new Map();
  for (const t of terms) for (const m of t.match) {
    assert.ok(!owner.has(m), `"${m}" is listed under both ${owner.get(m)} and ${t.id}`);
    owner.set(m, t.id);
  }
});

test('definitions are short: 45 words or fewer', () => {
  for (const t of terms) {
    const n = t.def.split(/\s+/).length;
    assert.ok(n <= 45, `${t.id} definition is ${n} words`);
  }
});

test('definitions read at a high-school level (grade 10 or below)', () => {
  for (const t of terms) {
    const g = readingGrade(t.def);
    assert.ok(g <= 10, `${t.id} reads at grade ${g.toFixed(1)}: "${t.def}"`);
  }
});

test('definitions stay neutral: no judging words', () => {
  const judging = /\b(good|bad|great|terrible|wasteful|harmful|unfair|dangerous|reckless|corrupt|best|worst|should|must be stopped)\b/i;
  for (const t of terms) assert.ok(!judging.test(t.def), `${t.id} uses a judging word: "${t.def}"`);
});

test('"learn more" links go to official .gov sites', () => {
  for (const t of terms) if (t.learn) assert.match(new URL(t.learn).hostname, /\.gov$/, `${t.id} links to ${t.learn}`);
});
