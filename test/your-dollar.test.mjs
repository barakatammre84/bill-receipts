import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { estimateTaxes, splitDollars, taxReceipt } from '../public/your-dollar-math.js';

const B = JSON.parse(readFileSync(new URL('../public/data/budget-fy2026.json', import.meta.url)));
const T = B.taxes_2026;

test('2026 income tax, single, $75,000 in wages', () => {
  // Taxable $58,900: 10% of 12,400 + 12% of 38,000 + 22% of 8,500 = 1,240 + 4,560 + 1,870
  const r = estimateTaxes(T, { status: 'single', wages1: 75000 });
  assert.equal(r.taxable, 58900);
  assert.equal(r.income_tax, 7670);
  assert.equal(r.social_security, 4650);
  assert.equal(r.medicare, 1088); // 1,087.50 rounded
});

test('married, two kids, $70,000 + $50,000', () => {
  // Taxable $87,800: 2,480 + 12% of 63,000 = 10,040; minus 2 x 2,200 credit = 5,640
  const r = estimateTaxes(T, { status: 'married', wages1: 70000, wages2: 50000, kids: 2 });
  assert.equal(r.income_tax, 5640);
  assert.equal(r.social_security, 7440);
});

test('Social Security tax stops at the wage cap; extra Medicare tax above the limit', () => {
  const r = estimateTaxes(T, { status: 'single', wages1: 300000 });
  assert.equal(r.social_security, Math.round(0.062 * 184500));
  assert.equal(r.medicare, Math.round(0.0145 * 300000 + 0.009 * 100000));
});

test('child credit shrinks above the income limit and never goes below zero tax', () => {
  const low = estimateTaxes(T, { status: 'single', wages1: 20000, kids: 3 });
  assert.equal(low.income_tax, 0);
  const high = estimateTaxes(T, { status: 'single', wages1: 210000, kids: 1 });
  const none = estimateTaxes(T, { status: 'single', wages1: 210000, kids: 0 });
  assert.equal(none.income_tax - high.income_tax, 2200 - 10 * 50);
});

test('lines always add up to the total', () => {
  const parts = splitDollars(1001, [{ weight: 1 }, { weight: 1 }, { weight: 1 }]);
  assert.equal(parts.reduce((s, x) => s + x.amount, 0), 1001);
});

test('two tracks: income tax never goes to Social Security', () => {
  const r = taxReceipt(B, { income_tax: 10000, social_security: 4650, medicare: 1088 });
  assert.ok(!r.income.some((x) => x.id === 'social_security'));
  assert.equal(r.income.reduce((s, x) => s + x.amount, 0), 10000);
  assert.equal(r.payroll[0].amount, 4650);
  assert.equal(r.income[0].id, 'interest'); // the largest line once Social Security is left out
  const base = B.spending.filter((x) => x.payroll_funded !== 'all').reduce((s, x) => s + x.amount - (typeof x.payroll_funded === 'number' ? x.payroll_funded : 0), 0);
  assert.ok(Math.abs(r.income[0].amount - 10000 * 1051.8 / base) <= 1);
  assert.equal(r.income.length, 16);
  assert.equal(r.per_dollar, 1.37);
  assert.equal(r.borrowed_share, 26.9);
});
