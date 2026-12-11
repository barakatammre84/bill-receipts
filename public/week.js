import { moneyRecordsHtml } from '/money-record.js';
import { lobbyingByLabel, lobbyingHtml } from './influence.js';
import { districtFamilyHtml, getDistrictFamily } from './district-family.js';
import { findDistricts, savedDistricts, splitPrompt, wireSplitPrompt } from '/district.js';
import { humanToken } from '/human.js';
import { saveToRecord, getRecord, choiceOf, removeFromRecord } from '/record-store.js';
import { openShareSheet } from '/share-sheet.js';
import { plainQuestion, supermajorityNote, plainAction, cheer, cheerHtml } from '/plain.js';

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
  const note = supermajorityNote(v);
  return `<div class="vote"><b>${chamberName(v.chamber)} ${esc(passedWord(v.result))}${tally}</b> on ${day(v.vote_date)}.
    <span class="fine">${esc(plainQuestion(v.question))}.${note ? ' ' + esc(note) : ''}</span>
    <a class="src" href="${esc(v.source_url)}" target="_blank" rel="noopener">Official vote record</a>${yourVotes(v)}</div>`;
}

// ---------- Cast your own vote on any bill with a recorded vote ----------
const sid = localStorage.getItem('sid') || (() => { const x = crypto.randomUUID(); localStorage.setItem('sid', x); return x; })();
const post = (path, data) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const track = (name, bill) => post('/api/event', { name, bill, sid }).catch(() => {});
const order = localStorage.getItem('order') || 'yes-first';
const CHOICE = { yea: 'Yes', nay: 'No', unsure: 'Not sure' };
const SIDE = { Yea: 'yea', Aye: 'yea', Nay: 'nay', No: 'nay' };
const lastName = (n) => String(n || '').replace(/,?\s+(Jr\.|Sr\.|II|III|IV|V)$/, '').split(' ').pop();
const title = (m) => (m.chamber === 'senate' ? 'Sen.' : 'Rep.');

// The vote a person weighs in on: the bill's passage vote if there is one, else its newest recorded vote.
// Rules ("Providing for consideration of ...") only set debate terms for other bills, so they get no Yes/No box.
const isRule = (b) => /^providing for (the )?consideration/i.test(b.title || b.schedule_title || '');
function mainVote(b) {
  if (isRule(b)) return null;
  return b.votes.find((v) => /pass|suspend|agreeing to the resolution|concur|conference report/i.test(v.question || '')) || b.votes[0];
}
async function sendVote(vid, choice) {
  const data = { bill: vid, item: 'bill', choice, sid, zip: localStorage.getItem('zip') || undefined };
  let res = await post('/api/vote', data);
  if (res.status === 403) { const ts = await humanToken(); if (ts) res = await post('/api/vote', { ...data, ts }); }
  return res.ok;
}
// "You and Rep. Simon agreed" lines, from the lawmakers loaded for the person's ZIP code.
function agreeLines(v, choice) {
  if (!mine) return '<p class="hint">Type your ZIP code at the top of the page to see if your lawmakers agreed.</p>';
  const rec = mine.votes.find((x) => x.vote_id === v.vote_id);
  const rows = mine.members.filter((m) => rec?.positions?.[m.bioguide_id]).map((m) => {
    const p = rec.positions[m.bioguide_id], side = SIDE[p], who = `${title(m)} ${lastName(m.full_name)}`;
    if (!side) return `<li>${esc(who)}: ${esc(WORD[p] || p)}</li>`;
    if (choice === 'unsure') return `<li>${esc(who)} voted ${side === 'yea' ? 'Yes' : 'No'}</li>`;
    return `<li><b>${side === choice ? `You and ${esc(who)} agreed` : `You and ${esc(who)} disagreed`}</b></li>`;
  });
  return rows.length ? `<ul class="agree">${rows.join('')}</ul>` : '<p class="hint">Your lawmakers were not part of this vote.</p>';
}
function myVoteBox(b) {
  const v = mainVote(b);
  if (!v) return '';
  const choice = choiceOf(v.vote_id);
  if (!choice) {
    const yes = '<button type="button" class="btn primary small" data-c="yea">Yes</button>', no = '<button type="button" class="btn primary small" data-c="nay">No</button>';
    return `<div class="wkvote" data-vid="${esc(v.vote_id)}"><p class="ask">Would you have voted for it?</p>
      <div class="row">${order === 'no-first' ? no + yes : yes + no}</div><button type="button" class="link" data-c="unsure">Not sure</button></div>`;
  }
  const result = `${chamberName(v.chamber)} ${passedWord(v.result)}${v.yea != null ? ` ${v.yea} to ${v.nay}` : ''}`;
  return `<div class="wkvote done" data-vid="${esc(v.vote_id)}"><p><b>You said ${CHOICE[choice]}.</b> The ${esc(result)}.</p>${agreeLines(v, choice)}
    <div class="row"><button type="button" class="btn outline small wkshare">Share</button><button type="button" class="link wkchange">Change my vote</button></div></div>`;
}
function onVoteClick(e) {
  const box = e.target.closest('.wkvote'); if (!box) return;
  const vid = box.dataset.vid;
  const b = week?.bills.find((x) => x.votes.some((v) => v.vote_id === vid));
  if (!b) return;
  const v = mainVote(b);
  if (e.target.closest('.wkchange')) { removeFromRecord(vid); render(); updateRecordLink(); return; }
  if (e.target.closest('.wkshare')) { shareWeek(b, v); return; }
  const c = e.target.closest('[data-c]')?.dataset.c; if (!c) return;
  saveToRecord({ id: vid, title: b.title, label: b.label, chamber: v.chamber, date: v.vote_date, result: `${passedWord(v.result)} ${v.yea ?? ''}-${v.nay ?? ''}`, choice: c, url: '/#week' });
  sendVote(vid, c).catch(() => {});
  track('week_vote', vid);
  render();
  const fresh = document.querySelector(`.wkvote[data-vid="${CSS.escape(vid)}"]`);
  fresh?.insertAdjacentHTML('beforeend', cheerHtml(cheer(), esc));
  // Once per visit, a gentle way to come back: alerts when their lawmakers vote next.
  if (!sessionStorage.getItem('alertNudge')) {
    sessionStorage.setItem('alertNudge', '1');
    fresh?.insertAdjacentHTML('beforeend', '<p class="hint"><a href="/alerts">Get told when your lawmakers vote next</a></p>');
  }
  updateRecordLink();
}
function shareWeek(b, v) {
  const choice = choiceOf(v.vote_id) || 'unsure';
  const rec = mine?.votes.find((x) => x.vote_id === v.vote_id);
  const mem = (mine?.members || []).filter((m) => rec?.positions?.[m.bioguide_id]);
  const house = mem.filter((m) => m.chamber !== 'senate');
  const one = house.length === 1 ? house[0] : (mem.length === 1 ? mem[0] : null);
  const oneSide = one ? SIDE[rec.positions[one.bioguide_id]] : null;
  const name = b.title.length > 80 ? (b.label || 'this bill') : b.title;
  const headline = one && oneSide && choice !== 'unsure'
    ? `My ${one.chamber === 'senate' ? 'senator' : 'rep'} and I ${oneSide === choice ? 'agreed' : 'disagreed'} on ${name}`
    : choice === 'unsure' ? `I'm still deciding on ${name}` : `I'd vote ${CHOICE[choice]} on ${name}`;
  const rows = [['My vote', CHOICE[choice]]];
  for (const m of mem.slice(0, 3)) rows.push([`${title(m)} ${lastName(m.full_name)}`, WORD[rec.positions[m.bioguide_id]] || rec.positions[m.bioguide_id]]);
  rows.push([chamberName(v.chamber), `${passedWord(v.result)} ${v.yea ?? ''}-${v.nay ?? ''}`]);
  openShareSheet({
    card: () => ({ kicker: b.label ? `${b.label} · ${day(v.vote_date)}` : 'BILL RECEIPT', headline, rows, source: `${chamberName(v.chamber)} roll call, ${day(v.vote_date)} (official vote record)` }),
    caption: `${headline}. ${b.label || ''} with official sources:`.replace(/\s+/g, ' '),
    url: `${location.origin}/?utm_source=share&utm_medium=week#week`,
    event: 'share_week',
    track: (n) => track(n, v.vote_id),
  });
}
function updateRecordLink() {
  const a = document.querySelector('#recordlink'); if (!a) return;
  const n = getRecord().length;
  a.hidden = !n;
  document.querySelector('#recordcount').textContent = `My report card: ${n} vote${n === 1 ? "" : "s"}`;
}
updateRecordLink();
document.querySelector('#bills')?.addEventListener('click', onVoteClick);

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
  const latest = b.latest_action ? `<p class="fine">Latest step (${day(b.latest_action.date)}): ${esc(plainAction(b.latest_action.text) || b.latest_action.text)}</p>` : '';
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
    ${voted ? myVoteBox(b) : ''}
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
  // Three bills up front; the rest one tap away, so the page stays short.
  // Bills people can weigh in on come first; procedural rules and not-yet-voted bills follow.
  const canVote = (b) => b.votes.length > 0 && !isRule(b);
  const sorted = [...week.bills.filter(canVote), ...week.bills.filter((b) => !canVote(b))];
  const first = sorted.slice(0, 3), rest = sorted.slice(3);
  const wasOpen = document.querySelector('#morebills')?.open;
  $('#bills').innerHTML = first.map(billCard).join('')
    + (rest.length ? `<details class="more" id="morebills"${wasOpen ? ' open' : ''}><summary>${rest.length} more bill${rest.length === 1 ? '' : 's'} this week</summary><div class="stack">${rest.map(billCard).join('')}</div></details>` : '');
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
