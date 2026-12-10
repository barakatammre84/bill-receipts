// The Senate glossary reader (engine/factory/senate-glossary.ts) on a small copy of the page's layout.
// Run with:  node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSenateGlossary } from '../engine/factory/senate-glossary.ts';

const html = readFileSync(new URL('./fixtures/senate-glossary-sample.html', import.meta.url), 'utf8');
const terms = parseSenateGlossary(html);
const by = Object.fromEntries(terms.map((t) => [t.term, t]));

test('reads "term – definition" lines, with any dash and HTML entities', () => {
  assert.equal(by['act'].definition, 'Legislation that has passed both houses of Congress and been approved by the president.');
  assert.match(by['veto'].definition, /^The procedure by which the president/);
  assert.equal(by['Calendar of Business'].definition, "The Senate's main calendar.");
});
test('keeps inline links as plain words and skips scripts, letters and footers', () => {
  assert.match(by['cloture'].definition, /deter a filibuster\. See Senate Rule XXII\.$/);
  assert.equal(terms.filter((t) => t.term === 'cloture').length, 1);
  assert.ok(!terms.some((t) => /return to top/i.test(t.term)));
});
test('joins a continuation paragraph and records "See" cross references', () => {
  assert.match(by['filibuster'].definition, /continuation paragraph/);
  assert.equal(by['lie on the table'].see, 'motion to table');
});
test('does not swallow the site menu after the last entry', () => {
  assert.equal(by['Calendar of Business'].definition, "The Senate's main calendar.");
});
