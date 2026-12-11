import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { paycheckTaxes, nextPayday, previousPayday, paydayCalendar } from '../public/payday-math.js';
import { estimateTaxes } from '../public/your-dollar-math.js';
import { advancePayday } from '../src/notify.js';

const T = JSON.parse(readFileSync(new URL('../public/data/budget-fy2026.json', import.meta.url))).taxes_2026;

test('a $2,400 paycheck every two weeks is the yearly estimate on $62,400, split 26 ways', () => {
  const x = paycheckTaxes(T, { every: 'biweekly', gross: 2400, status: 'single', kids: 0 });
  const y = estimateTaxes(T, { status: 'single', wages1: 62400 });
  assert.equal(x.periods, 26);
  assert.ok(Math.abs(x.income_tax - y.income_tax / 26) < 0.01);
  assert.equal(x.social_security, 148.8); // 6.2% of 2,400
  assert.equal(x.medicare, 34.8);         // 1.45% of 2,400
  assert.equal(x.after, Math.round((2400 - x.total) * 100) / 100);
});

test('low pay shows no income tax but still payroll tax', () => {
  const x = paycheckTaxes(T, { every: 'monthly', gross: 1200, status: 'single' });
  assert.equal(x.income_tax, 0);
  assert.ok(x.social_security > 0);
});

test('payday dates move the right way', () => {
  assert.equal(nextPayday('2026-12-11', 'biweekly'), '2026-12-25');
  assert.equal(nextPayday('2026-12-11', 'weekly'), '2026-12-18');
  assert.equal(nextPayday('2026-12-01', 'semimonthly'), '2026-12-15');
  assert.equal(nextPayday('2026-12-15', 'semimonthly'), '2027-01-01');
  assert.equal(nextPayday('2027-01-31', 'monthly'), '2027-02-28');
  assert.equal(previousPayday('2026-12-11', 'biweekly'), '2026-11-27');
  assert.equal(previousPayday('2027-01-01', 'semimonthly'), '2026-12-15');
  for (const every of ['weekly', 'biweekly', 'semimonthly', 'monthly'])
    assert.equal(advancePayday('2026-12-15', every), nextPayday('2026-12-15', every)); // server and page agree
});

test('calendar reminder repeats on the right schedule', () => {
  const ics = paydayCalendar('2026-12-25', 'biweekly', 'https://ourcivics.us/payday');
  assert.match(ics, /DTSTART;VALUE=DATE:20261225/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;INTERVAL=2/);
  assert.match(paydayCalendar('2026-12-15', 'semimonthly', 'x'), /BYMONTHDAY=1,15/);
});
