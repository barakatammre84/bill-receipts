// "My values" page: the person's chosen issue areas and organizations (values-store.js, this device only), bills in
// those issues, their match with their lawmakers (record-store.js + /api/lawmakers), and the filed facts about
// their organizations (organizations.json). Facts side by side; no scores, ratings or advice.
import { getIssues, setIssues, getOrgs, toggleOrg, clearValues } from '/values-store.js';
import { getRecord, matchScore } from '/record-store.js';
import { savedDistricts } from '/district.js';
import { money } from '/influence.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PARTY = { Democrat: 'D', Republican: 'R', Independent: 'I' };
const KIND = { hr: 'house-bill', s: 'senate-bill', hjres: 'house-joint-resolution', sjres: 'senate-joint-resolution', hres: 'house-resolution', sres: 'senate-resolution', hconres: 'house-concurrent-resolution', sconres: 'senate-concurrent-resolution' };
const congressUrl = (id) => { const [c, t, n] = String(id).split('-'); return KIND[t] ? `https://www.congress.gov/bill/${c}th-congress/${KIND[t]}/${n}` : null; };
const sid = localStorage.getItem('sid') || '';
const track = (name) => fetch('/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, sid }) }).catch(() => {});

const D = await fetch('/data/engine/organizations.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
const orgs = D?.orgs || {};

// Bills, each with the issue areas named in lobbying reports on it, and who lobbied.
const bills = new Map();
for (const [slug, o] of Object.entries(orgs)) {
  for (const b of o.bills || []) {
    const e = bills.get(b.id) ?? { id: b.id, label: b.label, issues: new Set(), orgs: [] };
    if (b.issue) e.issues.add(b.issue);
    e.orgs.push(slug);
    bills.set(b.id, e);
  }
}
const allIssues = [...new Set([...bills.values()].flatMap((b) => [...b.issues]))].sort();

function renderIssues() {
  const mine = new Set(getIssues());
  const pills = allIssues.map((i) => `<label class="pill" style="cursor:pointer;display:inline-flex;gap:6px;align-items:center;padding:6px 10px">
    <input type="checkbox" value="${esc(i)}" ${mine.has(i) ? 'checked' : ''}> ${esc(i)}</label>`).join('');
  $('#issues').innerHTML = pills
    ? `<details class="more" style="width:100%"${mine.size ? '' : ' open'}><summary>${mine.size ? `Your issues: ${[...mine].map(esc).join(', ')} (tap to change)` : `Choose from ${allIssues.length} issue areas`}</summary><div class="row" style="flex-wrap:wrap;gap:8px;margin-top:8px">${pills}</div></details>`
    : '<p class="hint">Issue areas are loading from the latest lobbying reports.</p>';
}

function renderBills() {
  const mine = new Set(getIssues());
  const myOrgs = new Set(getOrgs());
  const list = [...bills.values()].filter((b) => [...b.issues].some((i) => mine.has(i)));
  $('#bills-card').hidden = !mine.size;
  $('#bills').innerHTML = list.length ? `<ul class="bullets">${list.map((b) => {
    const url = congressUrl(b.id);
    const yours = b.orgs.filter((s) => myOrgs.has(s)).map((s) => `<a href="/org?o=${encodeURIComponent(s)}">${esc(orgs[s].name)}</a>`);
    return `<li><b>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(b.label)}</a>` : esc(b.label)}</b> <small>(${[...b.issues].map(esc).join(', ')})</small>
      <br><small>${b.orgs.length} organization${b.orgs.length === 1 ? '' : 's'} named it in lobbying reports${yours.length ? `, including yours: ${yours.join(', ')}` : ''}.</small></li>`;
  }).join('')}</ul>` : '<p class="hint">No bills we follow have lobbying reports in these issue areas yet.</p>';
}

async function renderMatch() {
  const record = getRecord();
  const box = $('#match');
  if (!record.length) { box.innerHTML = '<p class="hint">Weigh in Yes or No on bills your lawmakers voted on, and we\'ll show how often they voted your way.</p><a class="btn primary" href="/#week">Weigh in on this week\'s bills</a>'; return; }
  const saved = await savedDistricts();
  if (!saved) { box.innerHTML = '<p class="hint">Add your ZIP code on <a href="/record">My report card</a> to see your match.</p>'; return; }
  const isoDates = record.map((x) => x.date).filter((d) => /^\d{4}-\d{2}-\d{2}/.test(d || '')).sort();
  const since = (isoDates[0] || new Date(Date.now() - 90 * 864e5).toISOString()).slice(0, 10);
  const parts = await Promise.all(saved.districts.map((d) => { const [st, n] = d.split('-'); return fetch(`/api/lawmakers?state=${st}&district=${n}&since=${since}`).then((x) => (x.ok ? x.json() : { members: [], votes: [] })); }));
  const members = new Map(), votesById = new Map();
  for (const p of parts) {
    for (const m of p.members || []) members.set(m.bioguide_id, m);
    for (const v of p.votes || []) { const prev = votesById.get(v.vote_id); votesById.set(v.vote_id, prev ? { ...prev, positions: { ...prev.positions, ...v.positions } } : v); }
  }
  const rows = [...members.values()].sort((a, b) => (a.chamber === 'senate') - (b.chamber === 'senate')).map((m) => ({ m, s: matchScore(record, votesById, m.bioguide_id) }));
  box.innerHTML = rows.map(({ m, s }) => `<p class="money"><b>${esc(m.full_name)} (${esc(PARTY[m.party] || m.party)})</b>: ${s.compared ? `voted your way on ${s.agreed} of ${s.compared} votes` : 'no shared votes yet'}.</p>`).join('')
    + `<p class="fine">Counts only votes where you said Yes or No and your lawmaker voted Yes or No. <a href="/record">See every vote</a>.</p>`;
}

function orgFacts(slug) {
  const o = orgs[slug];
  if (!o) return '';
  const pac = (o.pacs || []).reduce((t, p) => ({ dem: t.dem + p.dem, rep: t.rep + p.rep }), { dem: 0, rep: 0 });
  const L = o.lobbying;
  return `<div class="card stack" style="padding:12px">
    <div class="row" style="justify-content:space-between"><b><a href="/org?o=${encodeURIComponent(slug)}">${esc(o.name)}</a></b><button type="button" class="link rm" data-s="${esc(slug)}">Remove</button></div>
    <small>Lobbied on ${o.bills.map((b) => esc(b.label)).join(', ')}${L?.issues?.length ? `. Issue areas this year: ${L.issues.map(esc).join(', ')}` : ''}.</small>
    <small>${o.pacs?.length ? `PAC gifts to candidates this cycle: ${money(pac.dem)} to Democrats, ${money(pac.rep)} to Republicans.` : 'No PAC listed under this name with the FEC.'}</small>
  </div>`;
}

function renderOrgs() {
  const mine = getOrgs().filter((s) => orgs[s]);
  $('#myorgs').innerHTML = mine.length ? `<h3 style="margin:8px 0 0">Your list (${mine.length})</h3>${mine.map(orgFacts).join('')}` : '';
}

function search(q) {
  const t = q.trim().toLowerCase();
  const mine = new Set(getOrgs());
  const hits = t.length < 2 ? [] : Object.entries(orgs).filter(([, o]) => o.name.toLowerCase().includes(t)).slice(0, 8);
  $('#orgresults').innerHTML = hits.map(([s, o]) => `<li><button type="button" class="link add" data-s="${esc(s)}">${mine.has(s) ? 'On your list' : 'Add'}</button> ${esc(o.name)}</li>`).join('')
    || (t.length >= 2 ? '<li>No match in our lobbying data.</li>' : '');
}

$('#issues').addEventListener('change', () => {
  setIssues([...document.querySelectorAll('#issues input:checked')].map((i) => i.value));
  renderBills(); track('values_issue');
  const sum = document.querySelector('#issues summary'); const mine = getIssues();
  if (sum) sum.textContent = mine.length ? `Your issues: ${mine.join(', ')} (tap to change)` : `Choose from ${allIssues.length} issue areas`;
});
$('#orgsearch').addEventListener('input', (e) => search(e.target.value));
$('#orgresults').addEventListener('click', (e) => {
  const s = e.target.closest('.add')?.dataset.s; if (!s) return;
  if (!getOrgs().includes(s)) { toggleOrg(s); track('values_org'); }
  search($('#orgsearch').value); renderOrgs(); renderBills();
});
$('#myorgs').addEventListener('click', (e) => {
  const s = e.target.closest('.rm')?.dataset.s; if (!s) return;
  toggleOrg(s); renderOrgs(); renderBills(); search($('#orgsearch').value);
});
$('#clear').addEventListener('click', () => { clearValues(); $('#cleared').hidden = false; renderIssues(); renderBills(); renderOrgs(); });

renderIssues(); renderBills(); renderOrgs();
track('values_view');
renderMatch().catch(() => { $('#match').innerHTML = '<p class="hint">Couldn\'t load your lawmakers right now.</p>'; });
