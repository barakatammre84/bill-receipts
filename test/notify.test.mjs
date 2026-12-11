import test from 'node:test';
import assert from 'node:assert/strict';
import { alertText, weeklyEmail, sendMail } from '../src/notify.js';

const rep = { bioguide_id: 'J1', full_name: 'Jane Q. Doe', chamber: 'house' };
const sen = { bioguide_id: 'S1', full_name: 'Sam Roe Jr.', chamber: 'senate' };
const vote = (id, title, p) => ({ vote_id: id, chamber: 'house', vote_date: '2026-12-10T14:00', question: 'On Passage', result: 'Passed',
  bill_label: 'H.R. 1', bill_title: title, source_url: 'https://clerk.house.gov/x', mine: [{ m: rep, p }, { m: sen, p: 'Nay' }] });

test('alert names the House member, their vote and asks the person', () => {
  const a = alertText([vote('house-2026-1', 'Stop Insider Trading Act', 'Yea'), vote('house-2026-2', 'Other', 'Nay')]);
  assert.equal(a.title, 'Rep. Doe voted Yes on H.R. 1');
  assert.match(a.body, /Would you have\?/);
  assert.match(a.body, /Plus 1 more vote\./);
  assert.equal(a.url, '/?utm_source=alert#week');
});

test('weekly email has subject, every vote, one-tap unsubscribe and the mailing address', () => {
  const env = { MAILING_ADDRESS: 'PO Box 1, Springfield, IL 62701' };
  const m = weeklyEmail(env, { email: 'a@b.co', token: 'tok' }, [rep, sen], [vote('house-2026-1', 'Stop Insider <Trading> Act', 'Yea')]);
  assert.equal(m.subject, 'Rep. Doe voted on 1 bill this week. Did they vote your way?');
  assert.equal(m.unsubscribeUrl, 'https://ourcivics.us/api/unsubscribe?t=tok');
  assert.match(m.html, /Stop Insider &lt;Trading&gt; Act/);
  assert.match(m.html, /Sen\. Roe: <b>No<\/b>/);
  assert.match(m.html, /PO Box 1, Springfield/);
  assert.match(m.text, /Unsubscribe: https:\/\/ourcivics\.us\/api\/unsubscribe\?t=tok/);
});

test('without the email service connected, nothing is sent', async () => {
  assert.deepEqual(await sendMail({}, { to: 'a@b.co', subject: 's', html: 'h', text: 't' }), { skipped: 'email service not connected yet' });
});

test('with the email service, one-click unsubscribe headers are added', async () => {
  let sent;
  const env = { EMAIL: { send: async (m) => { sent = m; return { messageId: 'm1' }; } } };
  const r = await sendMail(env, { to: 'a@b.co', subject: 's', html: 'h', text: 't', unsubscribeUrl: 'https://ourcivics.us/api/unsubscribe?t=x' });
  assert.equal(r.id, 'm1');
  assert.equal(sent.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.equal(sent.headers['List-Unsubscribe'], '<https://ourcivics.us/api/unsubscribe?t=x>');
});
