// One organization's fact page: the tracked bills it named in lobbying reports, its lobbying this year, PACs the
// FEC lists as connected to it, how the person's own lawmakers voted on those bills, and a way to write to it.
// Data: /data/engine/organizations.json (fact engine: lda.gov + FEC bulk files). Facts as filed; no labels or scores.
import { money } from '/influence.js';
import { findDistricts, savedDistricts } from '/district.js';
import { hasOrg, toggleOrg } from '/values-store.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
const day = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? `${MONTHS[m[2] - 1]} ${Number(m[3])}, ${m[1]}` : ''; };
const WORD = { Yea: 'Yes', Aye: 'Yes', Nay: 'No', No: 'No', 'Not Voting': 'Did not vote', Present: 'Present' };
const lastName = (n) => String(n || '').replace(/,?\s+(Jr\.|Sr\.|II|III|IV|V)$/, '').split(' ').pop();
const KIND = { hr: 'house-bill', s: 'senate-bill', hjres: 'house-joint-resolution', sjres: 'senate-joint-resolution', hres: 'house-resolution', sres: 'senate-resolution', hconres: 'house-concurrent-resolution', sconres: 'senate-concurrent-resolution' };
const congressUrl = (id) => { const [c, t, n] = String(id).split('-'); return KIND[t] ? `https://www.congress.gov/bill/${c}th-congress/${KIND[t]}/${n}` : null; };
const sid = localStorage.getItem('sid') || '';
const track = (name) => fetch('/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, sid }) }).catch(() => {});

const slug = new URLSearchParams(location.search).get('o') || '';
const D = await fetch('/data/engine/organizations.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
const org = D?.orgs?.[slug];
let votesByBill = new Map(); // bill id → latest roll call with the person's lawmakers' positions
let members = [];

if (!org) {
  $('#org-name').textContent = 'Organization not found';
  $('#org-about').innerHTML = 'We only have pages for organizations named in lobbying reports on bills we follow. <a href="/#week">See this week\'s bills</a>.';
} else {
  document.title = `${org.name} | Who lobbied | Our Civics`;
  $('#org-name').textContent = org.name;
  const L = org.lobbying;
  $('#org-about').textContent = [L?.described_as ? `Describes itself in its lobbying reports as: ${L.described_as}.` : '', L?.state ? `Listed in ${L.state}.` : ''].filter(Boolean).join(' ');
  renderBills(); renderLobbying(); renderPacs(); setupLetter();
  const add = $('#addvalues');
  const label = () => { add.textContent = hasOrg(slug) ? 'On My values (tap to remove)' : 'Add to My values'; };
  add.hidden = false; label();
  add.addEventListener('click', () => { toggleOrg(slug); label(); track('org_values'); });
  $('#limits').hidden = false;
  track('org_view');
  const saved = await savedDistricts();
  if (saved) loadVotes(saved).catch(() => {}); else $('#zipform').hidden = false;
}

function renderBills() {
  $('#bills-card').hidden = false;
  $('#bills').innerHTML = `<ul class="bullets">${org.bills.map((b) => {
    const url = congressUrl(b.id);
    const v = votesByBill.get(b.id);
    const theirs = v ? members.filter((m) => v.positions?.[m.bioguide_id]).map((m) => `${m.chamber === 'senate' ? 'Sen.' : 'Rep.'} ${esc(lastName(m.full_name))}: <b>${esc(WORD[v.positions[m.bioguide_id]] || v.positions[m.bioguide_id])}</b>`).join(' · ') : '';
    return `<li><b>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(b.label)}</a>` : esc(b.label)}</b>: named in ${b.reports} report${b.reports > 1 ? 's' : ''}${b.hired?.length ? `, through ${b.hired.map(esc).join(', ')}` : ''}.
      <small>${esc(b.issue)}. <a href="${esc(b.latest_url)}" target="_blank" rel="noopener">Latest report (${esc(b.latest_period)})</a></small>
      ${theirs ? `<br><small>Your lawmakers on "${esc(v.question)}" (${esc(day(v.vote_date))}): ${theirs}</small>` : ''}</li>`;
  }).join('')}</ul>${members.length && !org.bills.some((b) => votesByBill.has(b.id)) ? '<p class="hint">None of these bills is among your lawmakers\' recent recorded votes.</p>' : ''}`;
}

function renderLobbying() {
  const L = org.lobbying;
  const box = $('#lobby-card');
  box.hidden = false;
  if (!L) { box.innerHTML = `<h2>Lobbying in ${D.year}</h2><p class="hint">We haven't read this organization's yearly reports yet. They are checked about once a week.</p>`; return; }
  const firms = L.firms.map((f) => `<li>${esc(f.name)}: ${f.income ? money(f.income) : 'under $5,000 or not listed'}</li>`).join('');
  box.innerHTML = `<h2>Lobbying in ${L.year}</h2>
    <p class="money">${L.reports} quarterly lobbying report${L.reports === 1 ? '' : 's'} filed for this organization so far this year${L.latest_url ? ` (<a href="${esc(L.latest_url)}" target="_blank" rel="noopener">latest</a>)` : ''}.</p>
    ${L.own_expenses != null ? `<p class="money"><b>Its own reports:</b> ${money(L.own_expenses)} in lobbying expenses.</p>` : ''}
    ${firms ? `<details class="more"${L.own_expenses == null ? ' open' : ''}><summary>Outside lobbying firms it hired (${L.firms.length})</summary><ul class="bullets">${firms}</ul><p class="fine">Income each firm reported from this organization.</p></details>` : ''}
    ${L.issues.length ? `<p><small>Issue areas named: ${L.issues.map(esc).join(', ')}.</small></p>` : ''}
    <p class="fine">From Lobbying Disclosure Act reports. Each report covers many bills and issues, so these totals are not spending on any one bill. ${L.own_expenses != null && firms ? "Don't add the two figures: an organization's own total can include what it paid outside firms. " : ''}Checked ${esc(day(org.checked_on))}.</p>`;
}

function renderPacs() {
  const box = $('#pac-card');
  box.hidden = false;
  const cyc = D.pacs_cycle ? `${D.pacs_cycle - 1}–${String(D.pacs_cycle).slice(2)}` : '';
  const why = '<p class="fine">Companies can\'t give money directly to federal candidates. A company or group can run a political action committee (PAC), funded by voluntary gifts from its employees or members, and the PAC can give to candidates. Gifts here are direct gifts to candidates\' campaigns, as each PAC reported them to the Federal Election Commission. Spending by outside groups for or against candidates is not included.</p>';
  if (!org.pacs?.length) {
    box.innerHTML = `<h2>PAC giving ${cyc}</h2><p class="hint">We found no political action committee that the FEC lists as connected to an organization with this exact name. <a href="https://www.fec.gov/data/committees/?q=${encodeURIComponent(org.name)}" target="_blank" rel="noopener">Search the FEC yourself</a>.</p>${why}`;
    return;
  }
  box.innerHTML = `<h2>PAC giving ${cyc}</h2>${org.pacs.map((p) => `<div class="stack">
      <p class="money"><b><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a></b> <small>(FEC lists it as connected to ${esc(p.connected)})</small></p>
      ${p.dem + p.rep + Math.max(p.other, 0) <= 0 ? '<p class="hint">No direct gifts to candidates reported so far this cycle.</p>' : `<table style="width:100%;border-collapse:collapse;font-size:15px"><tbody>
        <tr><td>To Democratic candidates</td><td>${money(p.dem)}</td></tr>
        <tr><td>To Republican candidates</td><td>${money(p.rep)}</td></tr>
        ${p.other > 0 ? `<tr><td>To other candidates</td><td>${money(p.other)}</td></tr>` : ''}
      </tbody></table>
      <small>${p.candidates} candidate${p.candidates === 1 ? '' : 's'} in all.</small>`}</div>`).join('')}
    ${why}<p class="fine">Matched by the organization name the FEC lists for each PAC. Checked ${esc(day(D.pacs_checked_on))}.</p>`;
}

function setupLetter() {
  $('#write').hidden = false;
  const bills = org.bills.map((b) => b.label);
  const list = bills.length > 1 ? `${bills.slice(0, -1).join(', ')} and ${bills.at(-1)}` : bills[0];
  const open = {
    thanks: `I'm writing to say thank you about your lobbying on ${list}.`,
    concern: `I'm writing to share a concern about your lobbying on ${list}.`,
    question: `I have a question about your lobbying on ${list}.`,
  };
  const facts = `Public lobbying reports filed under the Lobbying Disclosure Act name your organization as lobbying on ${bills.length > 1 ? 'these bills' : 'this bill'}: ${org.bills[0].latest_url}`;
  const fill = () => {
    const kind = document.querySelector('input[name=kind]:checked').value;
    $('#letter').value = `To ${org.name}:\n\n${open[kind]}\n\n[Write what you want to say here, in your own words.]\n\n${facts}\n\nSincerely,\n[Your name]`;
    update();
  };
  const update = () => {
    const subject = `About your lobbying on ${list}`;
    $('#mailto').href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent($('#letter').value)}`;
  };
  document.querySelectorAll('input[name=kind]').forEach((r) => r.addEventListener('change', fill));
  $('#letter').addEventListener('input', update);
  $('#mailto').addEventListener('click', () => track('org_letter_email'));
  $('#copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#letter').value); $('#copied').hidden = false; track('org_letter_copy'); } catch { /* ignore */ } });
  $('#contact').innerHTML = `Where to send it: the organization's own website usually lists a contact. For a public company, the mailing address is on the cover of its annual report at the <a href="https://www.sec.gov/cgi-bin/browse-edgar?company=${encodeURIComponent(org.name.replace(/[,.]/g, ' ').replace(/\b(INC|CORP|CORPORATION|LLC|CO|COMPANY)\b/gi, '').trim())}&type=10-K&owner=include&action=getcompany" target="_blank" rel="noopener">SEC's company search</a>. You can also share your view with your own lawmakers on This week.`;
  fill();
}

async function loadVotes(r) {
  const parts = await Promise.all(r.districts.map((d) => {
    const [st, n] = d.split('-');
    return fetch(`/api/lawmakers?state=${st}&district=${n}&since=2025-01-03`).then((x) => (x.ok ? x.json() : { members: [], votes: [] }));
  }));
  const ms = new Map();
  const want = new Set(org.bills.map((b) => b.id));
  for (const p of parts) {
    for (const m of p.members || []) ms.set(m.bioguide_id, m);
    for (const v of p.votes || []) { // newest first, so the first one seen per bill is the latest vote
      if (!want.has(v.bill_id)) continue;
      const prev = votesByBill.get(v.bill_id);
      if (!prev) votesByBill.set(v.bill_id, v);
      else if (prev.vote_id === v.vote_id) votesByBill.set(v.bill_id, { ...prev, positions: { ...prev.positions, ...v.positions } });
    }
  }
  members = [...ms.values()].sort((a, b) => (a.chamber === 'senate') - (b.chamber === 'senate'));
  $('#zipform').hidden = true;
  renderBills();
}

$('#zipform')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await findDistricts($('#zip').value);
  if (r.error) { $('#ziperr').textContent = r.error; $('#ziperr').hidden = false; return; }
  $('#ziperr').hidden = true;
  loadVotes(r).catch(() => {});
});
