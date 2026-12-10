// A lawmaker's money record: the CBO cost estimates of the bills they voted Yes or No on, added up.
// Votes: /api/members/{id}/votes (official House Clerk and Senate records).
// Costs: /data/engine/price-tags.json (CBO's own sentences, found by the fact engine).
// Campaign money: /data/engine/campaign-money.json (FEC), see influence.js.
// Neutral by design: it shows costs and savings side by side and never scores or ranks anyone.

import { campaignHtml, getCampaign } from './influence.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PASSAGE = /\bpass|conference report|concur/i;
const NOT_PASSAGE = /recommit|table|cloture|reconsider|previous question/i;
const YES = new Set(['Yea', 'Aye', 'Yes']), NO = new Set(['Nay', 'No']);

const dollars = (n) => {
  const a = Math.abs(n), s = n < 0 ? '−' : '+';
  return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(a >= 1e10 ? 0 : 1)} billion` : a >= 1e6 ? `${s}$${Math.round(a / 1e6)} million` : `${s}$${Math.round(a).toLocaleString('en-US')}`;
};

/** One bill's effect in two kinds: deficits (law sets the spending or taxes) and spending only if Congress later funds it. */
export function billEffect(tag) {
  const out = { deficits: 0, if_funded: 0 };
  const sign = (e) => (e.change === 'increase' ? 1 : -1) * e.amount;
  const d = tag.effects.find((e) => e.what === 'deficits');
  if (d) out.deficits = sign(d);
  else {
    // Without CBO's deficit line, direct spending alone raises deficits and revenue alone lowers them.
    const ds = tag.effects.filter((e) => e.what === 'direct spending'), rv = tag.effects.filter((e) => e.what === 'revenues');
    if (ds.length && !rv.length) out.deficits = sign(ds[0]);
    if (rv.length && !ds.length) out.deficits = -sign(rv[0]);
  }
  const a = tag.effects.find((e) => e.what === 'spending subject to appropriation');
  if (a) out.if_funded = sign(a);
  return out;
}

/** Adds up a member's final votes (the last passage vote on each bill) on bills with a CBO figure. */
export function tally(votes, tags) {
  const last = new Map();
  for (const v of [...votes].sort((a, b) => String(a.vote_date).localeCompare(String(b.vote_date)))) {
    if (!v.bill_id || !tags[v.bill_id] || !PASSAGE.test(v.question || '') || NOT_PASSAGE.test(v.question || '')) continue;
    last.set(v.bill_id, v);
  }
  const side = () => ({ bills: [], deficits: 0, if_funded: 0 });
  const yes = side(), no = side();
  for (const [id, v] of last) {
    const s = YES.has(v.position) ? yes : NO.has(v.position) ? no : null;
    if (!s) continue;
    const e = billEffect(tags[id]);
    s.deficits += e.deficits; s.if_funded += e.if_funded;
    s.bills.push({ id, title: tags[id].title, headline: tags[id].headline, what: tags[id].what, period: tags[id].period, source: tags[id].source });
  }
  return { yes, no, counted: yes.bills.length + no.bills.length };
}

function sideLine(label, s) {
  if (!s.bills.length) return '';
  const parts = [];
  if (s.deficits) parts.push(`${dollars(s.deficits)} in deficits`);
  if (s.if_funded) parts.push(`${dollars(s.if_funded)} in spending if Congress later funds it`);
  const list = s.bills.map((b) => `<li>${esc(b.title)}: ${esc(b.headline)} ${esc(b.what)} (${esc(b.period)}) <a class="src" href="${esc(b.source?.src)}" target="_blank" rel="noopener">CBO</a></li>`).join('');
  return `<li><b>${label} ${s.bills.length} bill${s.bills.length > 1 ? 's' : ''}:</b> together ${parts.join(' and ') || 'no net cost or savings'}.
    <details class="more"><summary>See the bills</summary><ul class="bullets">${list}</ul></details></li>`;
}

let tagsPromise = null;
const voteCache = new Map();
const memberVotes = (id) => {
  if (!voteCache.has(id)) voteCache.set(id, fetch(`/api/members/${encodeURIComponent(id)}/votes?limit=500`).then((x) => (x.ok ? x.json() : null)).catch(() => null));
  return voteCache.get(id);
};
const getTags = () => (tagsPromise ??= fetch('/data/engine/price-tags.json').then((r) => (r.ok ? r.json() : { bills: {} })).catch(() => ({ bills: {} })));

/** HTML for a list of members ({ bioguide_id, full_name, party, chamber }). Empty string when we have nothing for them. */
export async function moneyRecordsHtml(members) {
  const [T, C] = await Promise.all([getTags(), getCampaign()]);
  const tags = T.bills || {};
  const haveTags = Object.keys(tags).length > 0;
  if (!haveTags && !C) return '';
  const rows = await Promise.all(members.map(async (m) => {
    const name = `${esc(m.full_name)}${m.party ? ` (${esc(m.party[0])})` : ''}`;
    const cash = campaignHtml(m, C);
    let votes = '';
    if (haveTags) {
      const r = await memberVotes(m.bioguide_id);
      const t = r ? tally(r.votes || [], tags) : null;
      if (t?.counted) votes = `<ul class="bullets">${sideLine('Voted Yes on', t.yes)}${sideLine('Voted No on', t.no)}</ul>`;
      else if (r) votes = '<p class="fine">No votes yet on bills with a CBO cost figure in our records.</p>';
    }
    if (!votes && !cash) return '';
    return `<div class="mr-one"><b>${name}</b>${votes}${cash}</div>`;
  }));
  const body = rows.join('');
  if (!body) return '';
  const intro = [
    haveTags ? 'What the Congressional Budget Office estimated for the bills each lawmaker voted Yes or No on, added up. "+" means more spending or larger deficits, "−" means savings. Only bills with a CBO figure in our records are counted, and the list grows each week.' : '',
    C ? "Campaign money is what each lawmaker's own campaign reported to the Federal Election Commission for this election cycle. Money that outside groups spent for or against them is not included." : '',
  ].filter(Boolean).join(' ');
  return `<section class="card money-record"><p class="kicker">Money record</p>
    <p class="fine">${intro}</p>
    ${body}</section>`;
}
