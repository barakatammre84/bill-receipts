import { test } from 'node:test';
import assert from 'node:assert/strict';
import { districtFamilyHtml, districtKey } from '../public/district-family.js';

const D = { year: 2025, source: { src: 'https://data.census.gov/' }, nation: { median_income: 80000, poverty_pct: 12.1 },
  districts: { 'IL-01': { population: 760000, median_income: 75000, poverty_pct: 14.2, snap_pct: null }, 'WY-00': { median_income: 72000 }, 'DC-98': { median_income: 100000 } } };

test('finds districts in either spelling, including at-large seats and DC', () => {
  assert.equal(districtKey('IL-1', D.districts), 'IL-01');
  assert.equal(districtKey('WY-0', D.districts), 'WY-00');
  assert.equal(districtKey('DC-0', D.districts), 'DC-98');
  assert.equal(districtKey('IL-99', D.districts), null);
});

test('shows the district next to the U.S. figure and skips blanks', () => {
  const html = districtFamilyHtml(['IL-1'], D);
  assert.match(html, /IL district 1/);
  assert.match(html, /\$75,000<\/td><td class="fine">\$80,000/);
  assert.match(html, /14\.2%/);
  assert.doesNotMatch(html, /SNAP/);
  assert.equal(districtFamilyHtml(['ZZ-1'], D), '');
});
