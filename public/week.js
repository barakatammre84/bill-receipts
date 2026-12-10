const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WORD = { Yea: 'Yes', Aye: 'Yes', Nay: 'No', No: 'No', 'Not Voting': 'Did not vote', Present: 'Present' };
const PARTY = { Democrat: 'D', Republican: 'R', Independent: 'I' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => { if (!iso) return ''; const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return `${MONTHS[m - 1]} ${d}`; };
const chamberName = (c) => (c === 'senate' ? 'Senate' : 'House');
const passedWord = (r) => (/pass|agreed|confirmed/i.test(r) ? 'passed' : /fail|reject|not agreed/i.test(r) ? 'rejected' : (r || '').toLowerCase());

let week = null;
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
  box.innerHTML = `<p class="hint">Showing votes for ${names.join(', ')}.${mine.split ? ' Your ZIP code covers more than one House district, so we picked the first. Your street address decides which is yours.' : ''}</p>`;
}

async function lookupZip(z) {
  const res = await fetch(`/data/zip-${z.slice(0, 3)}.json`);
  const table = res.ok ? await res.json() : {};
  return table[z] || null;
}

async function loadMine(z) {
  const districts = await lookupZip(z);
  if (!districts) {
    $('#ziperr').textContent = `We couldn't find ZIP ${z}. PO box and business ZIP codes aren't in Census data. Try your home ZIP.`;
    $('#ziperr').hidden = false;
    return;
  }
  $('#ziperr').hidden = true;
  const [state, num] = districts[0].split('-');
  const since = week?.week || new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  mine = await getJson(`/api/lawmakers?state=${state}&district=${num}&since=${since}`);
  mine.split = districts.length > 1;
  localStorage.setItem('zip', z);
  renderMine();
  render();
}

$('#zipform').addEventListener('submit', (e) => {
  e.preventDefault();
  const z = $('#zip').value.trim();
  if (/^\d{5}$/.test(z)) loadMine(z).catch(() => { $('#ziperr').textContent = 'Something went wrong. Please try again.'; $('#ziperr').hidden = false; });
});

try {
  week = await getJson('/api/week');
  render();
} catch {
  $('#status').hidden = false;
  $('#status').innerHTML = '<p>We couldn\'t load this week\'s data just now. Please try again in a minute.</p>';
}
const saved = localStorage.getItem('zip');
if (saved) { $('#zip').value = saved; loadMine(saved).catch(() => {}); }
