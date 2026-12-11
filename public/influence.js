// Who funds each lawmaker's campaign, and who lobbied on each bill. Official filings only, shown as filed.
// Data: /data/engine/campaign-money.json (Federal Election Commission) and /data/engine/lobbying.json
// (Lobbying Disclosure Act reports), both refreshed by the fact engine (engine/factory/influence.ts).
// Neutral by design: no industry labels, scores or rankings of lawmakers.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
const day = (iso) => { if (!iso) return ''; const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
export const money = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)} million` : `$${Math.round(n).toLocaleString('en-US')}`);
/** Same page id the fact engine uses (engine/factory/influence.ts orgSlug). */
export const orgSlug = (name) => String(name ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export const key = (label) => String(label || '').replace(/[^a-z0-9]/gi, '').toLowerCase();

const load = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
let campaign = null, lobby = null;
export const getCampaign = () => (campaign ??= load('/data/engine/campaign-money.json'));
export const getLobbying = () => (lobby ??= load('/data/engine/lobbying.json'));

/** Where a campaign's money came from, as filed with the FEC. Shares are of total receipts. */
export function campaignParts(c) {
  if (!c?.receipts) return [];
  const pct = (n) => Math.round((100 * n) / c.receipts);
  const parts = [['individual donors', c.individuals], ['political action committees and other committees', c.pacs], ['party committees', c.party], ['the candidate (own money and loans)', c.self]];
  return parts.filter(([, n]) => n > 0).map(([who, n]) => ({ who, amount: n, pct: pct(n) }));
}

/** One lawmaker's campaign money, for the lawmaker cards. '' when we have no FEC record for them. */
export function campaignHtml(member, D) {
  const c = D?.members?.[member.bioguide_id];
  if (!c?.receipts) return '';
  const parts = campaignParts(c);
  const rest = 100 - parts.reduce((t, p) => t + p.pct, 0);
  const top = (c.top_committees || []).map((t) => `<li>${esc(t.name)}: ${money(t.amount)}</li>`).join('');
  const fec = `https://www.fec.gov/data/candidate/${encodeURIComponent(c.cand_id)}/`;
  return `<p class="money"><b>Campaign money ${D.cycle - 1}–${String(D.cycle).slice(2)}:</b> raised ${money(c.receipts)}${c.through ? ` through ${day(c.through)}` : ''}${parts.length ? `: ${parts.map((p) => `${p.pct ? `${p.pct}%` : 'under 1%'} from ${p.who}`).join(', ')}` : ''}${rest >= 5 ? `, and ${rest}% from other sources such as transfers from other campaign committees, loans and refunds` : ''}.
    <a class="src" href="${esc(fec)}" target="_blank" rel="noopener">FEC</a></p>
    ${top ? `<details class="more"><summary>Committees that gave the most</summary><ul class="bullets">${top}</ul><p class="fine">Direct gifts to the campaign, as each giving committee reported them to the FEC. These can differ from the campaign's own totals above, which come from the campaign's reports.</p></details>` : ''}`;
}

/** Who lobbied on a bill: one line, with the organizations behind a tap. '' when nothing is on file. */
export function lobbyingHtml(bill) {
  if (!bill?.organizations) return '';
  const top = bill.top || [];
  const list = top.map((o) => `<li><a href="/org?o=${encodeURIComponent(orgSlug(o.client))}">${esc(o.client)}</a>: ${o.reports} report${o.reports > 1 ? 's' : ''} (<a href="${esc(o.latest_url)}" target="_blank" rel="noopener">latest</a>)${o.hired?.length ? `, through ${o.hired.map(esc).join(', ')}` : ''} <small>(${esc(o.issue)}, latest ${esc(o.latest_period)})</small></li>`).join('');
  const more = bill.organizations > top.length ? `<li>and ${bill.organizations - top.length} more</li>` : '';
  return `<p class="money"><b>Lobbying:</b> ${bill.organizations} organization${bill.organizations > 1 ? 's' : ''} named this bill in ${bill.reports} lobbying report${bill.reports > 1 ? 's' : ''}${bill.counted_from ? ` since this version was posted on ${day(bill.counted_from)}` : ''}.</p>
    <details class="more"><summary>Who lobbied (tap a name for its filings and to write to it)</summary><ul class="bullets">${list}${more}</ul>
    <p class="fine">From reports filed with the Secretary of the Senate and the Clerk of the House under the Lobbying Disclosure Act. Reports say an organization lobbied on the bill, not whether it was for or against it. One report can cover many bills, so its dollar total is not shown as spent on this one. Reports are due 20 days after each quarter ends, so recent lobbying appears later. Checked ${day(bill.checked_on)}.</p></details>`;
}

/** Lobbying entries by bill label ("H.R. 1520" → entry), for pages that only know the label. */
export async function lobbyingByLabel() {
  const L = await getLobbying();
  const out = {};
  for (const b of Object.values(L?.bills || {})) out[key(b.label)] = b;
  return out;
}
