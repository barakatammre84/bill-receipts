import { test } from 'node:test';
import assert from 'node:assert/strict';
import { campaignHtml, campaignParts, lobbyingHtml } from '../public/influence.js';

test('campaign money shows where it came from as shares of the total, with no scores', () => {
  const c = { cand_id: 'H6XX00001', receipts: 1000000, individuals: 600000, pacs: 300000, party: 0, self: 50000, through: '2026-09-30', top_committees: [{ name: 'BUILDERS PAC', amount: 10000 }] };
  assert.deepEqual(campaignParts(c).map((p) => p.pct), [60, 30, 5]);
  const html = campaignHtml({ bioguide_id: 'X000001' }, { cycle: 2026, members: { X000001: c } });
  assert.match(html, /raised \$1\.0 million through Sept\. 30, 2026: 60% from individual donors/);
  assert.match(html, /BUILDERS PAC: \$10,000/);
  assert.match(html, /fec\.gov\/data\/candidate\/H6XX00001/);
  assert.equal(campaignHtml({ bioguide_id: 'nobody' }, { cycle: 2026, members: {} }), '');
});

test('lobbying line counts organizations and never shows report totals as spent on the bill', () => {
  const bill = { label: 'H.R. 1', checked_on: '2026-12-10', organizations: 3, reports: 5, top: [{ client: 'ACME <Corp>', reports: 2, hired: ['K ST LLC'], issue: 'Budget', latest_url: 'https://lda.gov/f/1', latest_period: '3rd Quarter 2026' }] };
  const html = lobbyingHtml(bill);
  assert.match(html, /3 organizations named this bill in 5 lobbying reports/);
  assert.match(html, /ACME &lt;Corp&gt;/);
  assert.match(html, /and 2 more/);
  assert.doesNotMatch(html, /\$/);
  assert.equal(lobbyingHtml(undefined), '');
});
