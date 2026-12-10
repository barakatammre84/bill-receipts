import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billEffect, tally } from '../public/money-record.js';

const tags = {
  '119-hr-1': { title: 'A', headline: '+$2.0 billion', what: 'added to federal deficits', period: '2027-2036', source: { src: 'x' }, effects: [{ what: 'deficits', change: 'increase', amount: 2e9 }, { what: 'direct spending', change: 'increase', amount: 3e9 }] },
  '119-s-2': { title: 'B', headline: '+$50 million', what: 'in spending, if funded', period: '2027-2031', source: { src: 'y' }, effects: [{ what: 'spending subject to appropriation', change: 'increase', amount: 5e7 }] },
  '119-hr-3': { title: 'C', headline: '−$1.0 billion', what: 'less spending set by law', period: '2027-2036', source: { src: 'z' }, effects: [{ what: 'direct spending', change: 'decrease', amount: 1e9 }] },
};

test('a bill counts its deficit line, or direct spending alone, plus spending if funded', () => {
  assert.deepEqual(billEffect(tags['119-hr-1']), { deficits: 2e9, if_funded: 0 });
  assert.deepEqual(billEffect(tags['119-s-2']), { deficits: 0, if_funded: 5e7 });
  assert.deepEqual(billEffect(tags['119-hr-3']), { deficits: -1e9, if_funded: 0 });
});

test('adds up the last passage vote on each bill, Yes and No apart', () => {
  const votes = [
    { bill_id: '119-hr-1', question: 'On Motion to Recommit', position: 'Nay', vote_date: '2026-01-01' },
    { bill_id: '119-hr-1', question: 'On Passage', position: 'Yea', vote_date: '2026-01-01' },
    { bill_id: '119-s-2', question: 'On Motion to Suspend the Rules and Pass', position: 'Yea', vote_date: '2026-02-01' },
    { bill_id: '119-hr-3', question: 'On Passage', position: 'Nay', vote_date: '2026-03-01' },
    { bill_id: '119-hr-9', question: 'On Passage', position: 'Yea', vote_date: '2026-03-01' }, // no CBO figure
  ];
  const t = tally(votes, tags);
  assert.equal(t.counted, 3);
  assert.equal(t.yes.bills.length, 2);
  assert.equal(t.yes.deficits, 2e9);
  assert.equal(t.yes.if_funded, 5e7);
  assert.equal(t.no.deficits, -1e9);
});
