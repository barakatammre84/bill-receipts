// "Could become law": bills that passed the House or Senate (or both) and are not law yet, with what each would cost.
// Data: /data/engine/could-become-law.json (official bill status + recorded votes, CBO figures where we have them).
// "Your share" uses only the tax total the person chose to keep on this device on /your-dollar.html.

import { getLobbying, lobbyingHtml } from './influence.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
const day = (iso) => { if (!iso) return ''; const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
const usd = (n) => (n >= 1 ? `$${n.toFixed(n >= 100 ? 0 : 2)}` : `${Math.max(1, Math.round(n * 100))}¢`);

/** Your share of a bill's yearly cost, in proportion to the federal taxes you pay. */
export function yourShare(price, mine) {
  if (!price || !mine?.total || !mine.receipts_billions) return null;
  const e = price.effects.find((x) => x.what === 'deficits') || price.effects[0];
  if (!e) return null;
  const years = Number(String(e.period).split('-')[1]) - Number(String(e.period).split('-')[0]) + 1 || 10;
  const perYear = (e.change === 'increase' ? 1 : -1) * e.amount / years;
  return { perYear: perYear * (mine.total / (mine.receipts_billions * 1e9)), saves: perYear < 0 };
}

// The official status file can lag a few days behind a recorded vote; show whichever is newer.
function latestStep(b) {
  const rp = b.recorded_passage || {};
  const votes = [['House', rp.house], ['Senate', rp.senate]].filter(([, d]) => d).sort((x, y) => String(y[1]).localeCompare(String(x[1])));
  if (votes.length && String(votes[0][1]).slice(0, 10) > String(b.latest_action?.date || '')) return `Latest step (${day(votes[0][1])}): passed the ${votes[0][0]} in a recorded vote.`;
  return `Latest step (${day(b.latest_action?.date)}): ${esc(b.latest_action?.text)}`;
}

function card(b, mine, L) {
  const P = b.price;
  let cost;
  if (P) {
    const s = yourShare(P, mine);
    cost = `<p class="money"><b>Cost:</b> ${esc(P.headline)} ${esc(P.what)} (${esc(P.period)}), about ${esc(P.per_person)} per person in the U.S.
      ${s ? `<br><b>Your share:</b> about ${usd(Math.abs(s.perYear))} a year ${s.saves ? 'saved' : ''}, in proportion to the federal taxes you pay.` : ''}
      <a class="src" href="${esc(P.source?.src)}" target="_blank" rel="noopener">CBO</a></p>`;
  } else if (b.cbo_note) {
    cost = `<p class="money"><b>Cost:</b> ${esc(b.cbo_note)}</p>`;
  } else if (b.cbo_on_file?.length) {
    cost = `<p class="money"><b>Cost:</b> CBO has published an estimate. <a class="src" href="${esc(b.cbo_on_file[0].url)}" target="_blank" rel="noopener">Read CBO's estimate</a> <small>(we add the dollar figure here once it appears in an official report we can read)</small></p>`;
  } else cost = '<p class="money"><b>Cost:</b> No CBO cost estimate on file yet.</p>';
  return `<article class="card bill cbl">
    <div class="meta"><span class="chip ${b.status === 'passed_both' ? 'done' : ''}">${esc(b.status_label)}</span><span>${esc(b.label)}</span></div>
    <h3>${esc(b.title)}</h3>
    <p class="fine"><b>${esc(b.next)}.</b> ${latestStep(b)}</p>
    ${cost}
    ${b.family ? `<p class="money"><b>For families, it touches:</b> ${esc(b.family)}</p>` : ''}
    ${lobbyingHtml(L?.bills?.[b.id])}
    <div class="links">${b.receipt_url ? `<a href="${esc(b.receipt_url)}"><b>Read our bill receipt</b></a>` : ''}<a href="${esc(b.congress_gov)}" target="_blank" rel="noopener">Congress.gov page</a>${b.text_url ? `<a href="${esc(b.text_url)}" target="_blank" rel="noopener">Latest bill text</a>` : ''}</div>
  </article>`;
}

export async function renderCouldBecomeLaw(box) {
  const [D, L] = await Promise.all([fetch('/data/engine/could-become-law.json').then((r) => (r.ok ? r.json() : null)).catch(() => null), getLobbying()]);
  if (!box || !D?.bills?.length) return;
  let mine = null;
  try { mine = JSON.parse(localStorage.getItem('yd:taxes') || 'null'); } catch {}
  const bills = D.bills;
  const first = bills.slice(0, 3), rest = bills.slice(3);
  const ends = D.congress_ends ? `Bills that don't pass both the House and the Senate in the same form by ${day(D.congress_ends)}, when this Congress ends, have to start over.` : '';
  box.innerHTML = `<div><p class="kicker">Could become law</p><h2>Bills one vote or one signature away</h2></div>
    <p class="hint">${bills.length} bills have passed the House, the Senate, or both, and are not law yet. ${ends} ${mine ? '' : '<a href="/your-dollar.html">Add your taxes</a> to see your share of each cost (it stays on your device).'}</p>
    <div class="stack">${first.map((b) => card(b, mine, L)).join('')}</div>
    ${rest.length ? `<details class="more"><summary>${rest.length} more bills</summary><div class="stack">${rest.map((b) => card(b, mine, L)).join('')}</div></details>` : ''}
    <p class="fine">From official bill status records (GovInfo) and recorded votes. Cost figures are CBO's own, as printed in committee reports. Lobbying lines come from Lobbying Disclosure Act reports. "Your share" divides each year's cost by the share of all federal taxes you pay; for bills that add to deficits, that money is borrowed now and repaid later.</p>`;
  box.hidden = false;
}

const box = document.querySelector('#couldlaw');
if (box) renderCouldBecomeLaw(box);
