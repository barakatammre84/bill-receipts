import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.document = { querySelector: () => null };
const { yourShare } = await import('../public/could-become-law.js');

test('your share is the yearly cost times your part of all federal taxes', () => {
  const price = { effects: [{ what: 'deficits', change: 'increase', amount: 10e9, period: '2027-2036' }] };
  // $1B a year; you pay $10,000 of $5,403B → about $1.85 a year
  const s = yourShare(price, { total: 10000, receipts_billions: 5403 });
  assert.equal(Math.round(s.perYear * 100) / 100, 1.85);
  assert.equal(s.saves, false);
  assert.equal(yourShare({ effects: [{ what: 'deficits', change: 'decrease', amount: 5e9, period: '2027-2031' }] }, { total: 10000, receipts_billions: 5000 }).saves, true);
  assert.equal(yourShare(price, null), null);
});
