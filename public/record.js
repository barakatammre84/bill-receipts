// "My record" page: the person's own votes (record-store.js, this device only) and a match score with each of
// their lawmakers, from the official roll calls served by /api/lawmakers.
import { getRecord, removeFromRecord, clearRecord, matchScore } from '/record-store.js';
import { findDistricts, savedDistricts } from '/district.js';
import { openShareSheet } from '/share-sheet.js';
import { cheer, cheerHtml } from '/plain.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHOICE = { yea: 'Yes', nay: 'No', unsure: 'Not sure' };
const WORD = { Yea: 'Yes', Aye: 'Yes', Nay: 'No', No: 'No', 'Not Voting': 'Did not vote', Present: 'Present' };
const PARTY = { Democrat: 'D', Republican: 'R', Independent: 'I' };
const lastName = (n) => String(n || '').replace(/,?\s+(Jr\.|Sr\.|II|III|IV|V)$/, '').split(' ').pop();
const title = (m) => (m.chamber === 'senate' ? 'Sen.' : 'Rep.');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ''); return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : (d || ''); };
const sid = localStorage.getItem('sid') || '';
const track = (name) => fetch('/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, sid }) }).catch(() => {});

let record = getRecord();
let law = null; // { members, votesById }

function renderList() {
  const box = $('#list');
  $('#list-wrap').hidden = !record.length;
  $('#rec-empty').hidden = record.length > 0;
  $('#rec-title').textContent = record.length
    ? `You've weighed in on ${record.length} vote${record.length === 1 ? '' : 's'}`
    : 'Your votes, and how your lawmakers matched them';
  box.innerHTML = record.map((r) => {
    const v = law?.votesById.get(r.id);
    const theirs = v ? law.members.filter((m) => v.positions?.[m.bioguide_id]).map((m) => {
      const p = v.positions[m.bioguide_id];
      return `<span class="pill ${p === 'Yea' || p === 'Nay' || p === 'Aye' || p === 'No' ? 'Yea' : 'other'}">${esc(title(m))} ${esc(lastName(m.full_name))}: ${esc(WORD[p] || p)}</span>`;
    }).join(' ') : '';
    return `<article class="card rec-item">
      <div class="meta">${r.label ? `<span>${esc(r.label)}</span><span>·</span>` : ''}<span>${esc(fmtDay(r.date))}</span></div>
      <b>${esc(r.title)}</b>
      <p class="rec-mine">You said <b>${CHOICE[r.choice] || esc(r.choice)}</b>. ${r.result ? `${r.chamber === 'senate' ? 'Senate' : 'House'}: ${esc(r.result)}.` : ''}</p>
      ${theirs ? `<div class="rec-theirs">${theirs}</div>` : ''}
      <div class="row"><a class="link" href="${esc(r.url || '/#week')}">Open</a><button type="button" class="link rec-del" data-id="${esc(r.id)}">Remove</button></div>
    </article>`;
  }).join('');
}

function renderMatches() {
  const box = $('#matches');
  if (!law || !record.length) { box.hidden = true; return; }
  const rows = law.members.map((m) => ({ m, s: matchScore(record, law.votesById, m.bioguide_id) }));
  box.hidden = false;
  box.innerHTML = `<h2>How often they voted your way</h2>` + rows.map(({ m, s }) => {
    const pct = s.compared ? Math.round((s.agreed / s.compared) * 100) : 0;
    return `<div class="card match">
      <div class="match-top"><div><b>${esc(m.full_name)} (${esc(PARTY[m.party] || m.party)})</b><small>${m.chamber === 'senate' ? 'Senate' : 'House'}, ${esc(m.state)}${m.chamber === 'house' ? `-${m.district}` : ''}</small></div>
      <b class="match-num">${s.compared ? `${s.agreed} of ${s.compared}` : 'No shared votes yet'}</b></div>
      ${s.compared ? `<div class="bar" role="img" aria-label="${pct}% agreement"><i style="width:${pct}%"></i></div>` : ''}
      ${s.missed ? `<p class="fine">Did not vote or voted Present on ${s.missed} of your votes.</p>` : ''}
    </div>`;
  }).join('') + (rows.some((r) => r.s.compared) ? '<button type="button" class="btn primary" id="sharematch">Share my match</button>' : '<p class="hint">Vote on bills your lawmakers voted on to build your match.</p>');
  $('#sharematch')?.addEventListener('click', shareMatch);
}

function shareMatch() {
  const rows = law.members.map((m) => ({ m, s: matchScore(record, law.votesById, m.bioguide_id) })).filter((r) => r.s.compared);
  const house = rows.find((r) => r.m.chamber !== 'senate') || rows[0];
  const headline = `I agreed with ${title(house.m) === 'Rep.' ? 'my representative' : 'my senator'} on ${house.s.agreed} of ${house.s.compared} votes`;
  openShareSheet({
    card: () => ({
      kicker: 'MY MATCH',
      headline,
      rows: rows.slice(0, 4).map(({ m, s }) => [`${title(m)} ${lastName(m.full_name)}`, `${s.agreed} of ${s.compared}`]),
      source: 'House Clerk and Senate roll call votes',
      cta: `See your own match: ${location.host}`,
    }),
    caption: `${headline}. See how often your own lawmakers vote your way:`,
    url: `${location.origin}/?utm_source=share&utm_medium=match#week`,
    event: 'share_match',
    track,
  });
}

async function loadLawmakers(r) {
  const isoDates = record.map((x) => x.date).filter((d) => /^\d{4}-\d{2}-\d{2}/.test(d || '')).sort();
  const floor = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
  const since = isoDates[0] && isoDates[0] < floor ? isoDates[0].slice(0, 10) : floor;
  const parts = await Promise.all(r.districts.map((d) => {
    const [st, n] = d.split('-');
    return fetch(`/api/lawmakers?state=${st}&district=${n}&since=${since}`).then((x) => (x.ok ? x.json() : { members: [], votes: [] }));
  }));
  const members = new Map(), votesById = new Map();
  for (const p of parts) {
    for (const m of p.members || []) members.set(m.bioguide_id, m);
    for (const v of p.votes || []) {
      const prev = votesById.get(v.vote_id);
      votesById.set(v.vote_id, prev ? { ...prev, positions: { ...prev.positions, ...v.positions } } : v);
    }
  }
  law = { members: [...members.values()].sort((a, b) => (a.chamber === 'senate') - (b.chamber === 'senate')), votesById };
  $('#zipform').hidden = true;
  renderMatches(); renderList();
}

$('#list').addEventListener('click', (e) => {
  const id = e.target.closest('.rec-del')?.dataset.id; if (!id) return;
  record = removeFromRecord(id); renderList(); renderMatches();
});
$('#clear').addEventListener('click', () => { clearRecord(); record = []; $('#cleared').hidden = false; renderList(); renderMatches(); });
$('#zipform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await findDistricts($('#zip').value);
  if (r.error) { $('#ziperr').textContent = r.error; $('#ziperr').hidden = false; return; }
  $('#ziperr').hidden = true;
  loadLawmakers(r).catch(() => {});
});

renderList();
if (record.length) $('#rec-cheer').innerHTML = cheerHtml(cheer(1), esc);
track('record_view');
const saved = await savedDistricts();
if (saved) loadLawmakers(saved).catch(() => {}); else if (record.length) $('#zipform').hidden = false;
