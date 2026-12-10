import { moneyRecordsHtml } from '/money-record.js';
import { lobbyingByLabel, lobbyingHtml } from './influence.js';
import { districtFamilyHtml, getDistrictFamily } from './district-family.js';
import { findDistricts, savedDistricts, splitPrompt, wireSplitPrompt } from '/district.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WORD = { Yea: 'Yes', Aye: 'Yes', Nay: 'No', No: 'No', 'Not Voting': 'Did not vote', Present: 'Present' };
const PARTY = { Democrat: 'D', Republican: 'R', Independent: 'I' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => { if (!iso) return ''; const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return `${MONTHS[m - 1]} ${d}`; };
const chamberName = (c) => (c === 'senate' ? 'Senate' : 'House');
const passedWord = (r) => (/pass|agreed|confirmed/i.test(r) ? 'passed' : /fail|reject|not agreed/i.test(r) ? 'rejected' : (r || '').toLowerCase());

let week = null;
let money = {}, family = {}, lobbying = {}; // bill label → CBO cost line, from the fact engine (public/data/engine/week.json)
const key = (label) => String(label || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
let mine = null; // { members, votes }

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

function voteLine(v) {
  const tally = v.yea != null ? ` ${v.yea} to ${v.nay}` : '';
  return `<div class="vote"><b>${chamberName(v.chamber)} ${esc(passedWord(v.result))}${tally}</b> on ${day(v.vote_date)}.
    <span class="fine">${esc(v.question)}</span>
    <a class="src" href="${esc(v.source_url)}" target="_blank" rel="noopener">Official vote record</a>${yourVotes(v)}</div>`;
}

function yourVotes(v) {
  if (!mine) return '';
  const rec = mine.votes.find((x) => x.vote_id === v.vote_id);
  if (!rec) return '';
  return mine.members
    .filter((m) => rec.positions[m.bioguide_id])
    .map((m) => {
      const p = rec.positions[m.bioguide_id];
      const cls = p === 'Yea' || p === 'Nay' || p === 'Aye' || p === 'No' ? 'Yea' : 'other';
      return `<div class="yours"><span>${esc(m.full_name)} (${PARTY[m.party] || esc(m.party)})</span><span class="pill ${cls}">${esc(WORD[p] || p)}</span></div>`;
    })
    .join('');
}

function billCard(b) {
  const voted = b.votes.length > 0;
  // Passed by voice vote or unanimous consent this week: done, but there is no list of who voted how.
  const quietly = !voted && b.latest_action && week && b.latest_action.date >= week.week && /passed|agreed to/i.test(b.latest_action.text);
  const summary = b.summary
    ? `<details><summary>What it does (nonpartisan summary)</summary><p>${esc(b.summary)}</p><p class="fine">From the Congressional Research Service${b.summary_version ? `, ${esc(b.summary_version)}` : ''}.</p></details>`
    : '';
  const latest = b.latest_action ? `<p class="fine">Latest step (${day(b.latest_action.date)}): ${esc(b.latest_action.text)}</p>` : '';
  const links = [
    b.links.congress_gov && `<a href="${esc(b.links.congress_gov)}" target="_blank" rel="noopener">Congress.gov page</a>`,
    b.links.text && `<a href="${esc(b.links.text)}" target="_blank" rel="noopener">Text the House will vote on</a>`,
    `<a href="${esc(b.links.schedule)}" target="_blank" rel="noopener">House schedule</a>`,
  ].filter(Boolean).join('');
  return `<article class="card bill">
    <div class="meta"><span class="chip ${voted || quietly ? 'done' : ''}">${voted ? 'Voted' : quietly ? 'Passed, no roll call' : 'Coming up'}</span><span>${esc(b.label)}</span><span>·</span><span title="${esc(b.how.explanation)}">${esc(b.how.label)}</span>${b.topic ? `<span>·</span><span>${esc(b.topic)}</span>` : ''}</div>
    <h2>${esc(b.title)}</h2>
    ${voted ? '' : quietly ? '<p class="fine">Passed without a recorded vote, so there is no list of how each member voted.</p>' : `<p class="fine">${esc(b.how.explanation)}</p>`}
    ${money[key(b.label)] ? `<p class="money"><b>Cost:</b> ${esc(money[key(b.label)])}</p>` : ''}
    ${family[key(b.label)] ? `<p class="money"><b>For families, it touches:</b> ${esc(family[key(b.label)])}</p>` : ''}
    ${lobbyingHtml(lobbying[key(b.label)])}
    ${summary}
    ${latest}
    ${b.votes.map(voteLine).join('')}
    <div class="links">${links}</div>
  </article>`;
}

function render() {
  if (!week) return;
  $('#weeklabel').textContent = `Week of ${day(week.week)}`;
  const status = $('#status');
  if (!week.bills.length) {
    status.hidden = false;
    status.innerHTML = `<p>We're loading this week's schedule from the House. Check back in about an hour.</p>`;
  } else status.hidden = true;
  $('#bills').innerHTML = week.bills.map(billCard).join('');
  const others = week.other_votes || [];
  $('#othersbox').hidden = !others.length;
  $('#otherstitle').textContent = `${others.length} other vote${others.length === 1 ? '' : 's'} this week (Senate, nominations and more)`;
  $('#others').innerHTML = `<ul class="others">${others
    .map((v) => `<li>${esc(v.description || v.question)}${voteLine(v)}</li>`)
    .join('')}</ul>`;
}

function renderMine() {
  const box = $('#mine');
  if (!mine) { box.hidden = true; return; }
  box.hidden = false;
  if (!mine.members || !mine.members.length) { box.innerHTML = '<p class="hint">We\'re still loading the list of lawmakers for your area. Please check back soon.</p>'; return; }
  const names = mine.members.map((m) => `${esc(m.full_name)} (${PARTY[m.party] || esc(m.party)}, ${m.chamber === 'senate' ? 'Senate' : 'House'})`);
  const note = mine.note ? `<p class="hint">${esc(mine.note)}</p>` : '';
  box.innerHTML = `${note}<p class="hint">Showing votes for ${names.join(', ')}.</p>${mine.split ? splitPrompt(mine.districts.length) : ''}`;
  wireSplitPrompt(box, mine.zip, (r) => showMine(r).catch(() => {}));
  // Each lawmaker's money record: CBO's figures for the bills they voted on, added up (money-record.js).
  const shown = mine;
  getDistrictFamily().then((D) => { const html = districtFamilyHtml(mine.districts, D); if (html && mine === shown) box.insertAdjacentHTML('beforeend', html); });
  moneyRecordsHtml(mine.members).then((html) => { if (html && mine === shown) box.insertAdjacentHTML('beforeend', html); }).catch(() => {});
}

// r = { districts: ['TX-35', 'TX-37'], zip, exact, note } from district.js.
// A split ZIP code shows every House member it touches (plus the senators) until the person adds a street address.
async function showMine(r) {
  const since = week?.week || new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const parts = await Promise.all(r.districts.map((d) => {
    const [state, num] = d.split('-');
    return getJson(`/api/lawmakers?state=${state}&district=${num}&since=${since}`);
  }));
  const members = new Map(), votes = new Map();
  for (const p of parts) {
    for (const m of p.members || []) members.set(m.bioguide_id, m);
    for (const v of p.votes || []) {
      const prev = votes.get(v.vote_id);
      votes.set(v.vote_id, prev ? { ...prev, positions: { ...prev.positions, ...v.positions } } : v);
    }
  }
  // House members first, then senators, so a split ZIP code doesn't list them mixed together.
  const ordered = [...members.values()].sort((a, b) => (a.chamber === 'senate') - (b.chamber === 'senate'));
  mine = { members: ordered, votes: [...votes.values()], split: !r.exact, districts: r.districts, zip: r.zip, note: r.note };
  renderMine();
  render();
}

$('#zipform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#zipform button'); btn.disabled = true;
  try {
    const r = await findDistricts($('#zip').value);
    if (r.error) { $('#ziperr').textContent = r.error; $('#ziperr').hidden = false; return; }
    $('#ziperr').hidden = true;
    await showMine(r);
  } catch {
    $('#ziperr').textContent = 'Something went wrong. Please try again.'; $('#ziperr').hidden = false;
  } finally { btn.disabled = false; }
});

lobbyingByLabel().then((L) => { lobbying = L; render(); }).catch(() => {});

// Each bill's cost, from CBO, as found by the fact engine. Loads alongside the week; a miss just leaves the line out.
getJson('/data/engine/week.json').then((E) => {
  for (const b of E.bills || []) { money[key(b.legis_num)] = b.price ? `${b.price} (CBO estimate)` : b.cbo_estimate; if (b.family) family[key(b.legis_num)] = b.family; }
  render();
}).catch(() => {});

try {
  week = await getJson('/api/week');
  render();
} catch {
  $('#status').hidden = false;
  $('#status').innerHTML = '<p>We couldn\'t load this week\'s data just now. Please try again in a minute.</p>';
}
const saved = await savedDistricts();
if (saved) { $('#zip').value = saved.zip; showMine(saved).catch(() => {}); }
