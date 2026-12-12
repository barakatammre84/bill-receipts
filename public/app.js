import { findDistricts, savedDistricts, splitPrompt, wireSplitPrompt } from '/district.js';
import { humanToken } from '/human.js';
import { renderMoneyStrip } from '/money-strip.js';
import { moneyRecordsHtml } from '/money-record.js';
import { getLobbying, lobbyingHtml } from './influence.js';
import { districtFamilyHtml, getDistrictFamily } from './district-family.js';
import { saveToRecord, getRecord } from '/record-store.js';
import { openShareSheet } from '/share-sheet.js';
import { cheer, cheerHtml } from '/plain.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WORD = { yea: 'Yes', nay: 'No', unsure: 'Not sure' };
const PART_WORD = { yea: 'Support', nay: 'Oppose' };
const MIN_TALLY = 100; // don't show visitor totals until there are enough votes to mean anything

const sid = localStorage.getItem('sid') || (() => { const s = crypto.randomUUID(); localStorage.setItem('sid', s); return s; })();
const R = await (await fetch('/data/receipt.json')).json();
// The official roll call id ("house-2026-343"), the same id /api/lawmakers uses, so "My record" can match lawmakers.
const RECORD_ID = (() => { const m = String(R.house_vote_src || '').match(/evs\/(\d{4})\/roll0*(\d+)/); return m ? `house-${m[1]}-${m[2]}` : R.id; })();
const recordEntry = (choice) => ({ id: RECORD_ID, title: R.title, label: (R.official_name.match(/H\.R\. \d+/) || [''])[0], chamber: 'house',
  date: R.house.date, result: `${R.house.result} ${R.house.yes}-${R.house.no}`, choice, url: location.pathname });
const myVotes = JSON.parse(localStorage.getItem('votes:' + R.id) || '{}');
let zip = localStorage.getItem('zip') || '';
let tallies = {};

const post = (path, data) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const track = (name) => post('/api/event', { name, bill: R.id, sid }).catch(() => {});

// One-tap "Tag on X": opens the visitor's own X app with a prefilled post to the lawmaker's official account.
// Free public share link; we never post anything ourselves.
function xIntent(m) {
  const mine = myVotes.bill && myVotes.bill !== 'unsure' ? `I'd vote ${WORD[myVotes.bill]} on ${R.title.replace(/^The /, 'the ')}.` : `I'm following ${R.title.replace(/^The /, 'the ')}.`;
  const text = `@${m.x} As your constituent: ${mine} Receipt with sources:`;
  const url = `${location.origin}${location.pathname}?utm_source=x&utm_medium=tag&utm_campaign=${R.id}`;
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
}
// ---------- Fact labels ----------
// Every fact says what kind of source it comes from, strongest first. Tapping a label opens the source.
const LABELS = {
  bill_text: 'Bill text',
  vote_count: 'Official vote count',
  cbo: 'CBO estimate',
  crs: 'CRS summary',
  official_record: 'Official record',
  committee: 'Committee summary (majority party staff)',
  committee_release: 'Committee press release',
  own_words: 'In their own words',
  news: 'News report',
  white_house: 'White House statement',
  committee_report: 'Committee report',
};
// A fact's sources: the new list form, or the older single src/where/checked form.
const sourcesOf = (x) => x.sources || [{ label: x.label || (x.checked ? 'bill_text' : 'committee'), src: x.src, where: x.where }];
const chip = (s) => `<a class="src tag tag-${esc(s.label)}" href="${esc(s.src)}" target="_blank" rel="noopener">${esc(LABELS[s.label] || 'Source')}${s.where ? ' · ' + esc(s.where) : ''}</a>`;
const fmtDate = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const reportLink = (what) => `<a class="report" href="mailto:corrections@ourcivics.us?subject=${encodeURIComponent(`Problem with: ${what} (${R.title})`)}">Report a problem</a>`;
const srcLink = (x) => `<span class="facts">${sourcesOf(x).map(chip).join(' ')}${x.checked_on ? ` <span class="checked-on">Checked ${fmtDate(x.checked_on)}</span>` : ''} ${reportLink(x.short_title || x.text.slice(0, 60))}</span>`;
// Only facts that have been checked are shown (checked: false hides them).
const shown = (list) => list.filter((x) => x.checked !== false);
R.riders = shown(R.riders);

// ---------- Answer order ----------
// Online, people pick the first choice a little more often. So half of visitors see No (and Oppose)
// first, and half see Yes (and Support) first. The order is kept per device so it doesn't jump around.
const order = localStorage.getItem('order') || (() => { const o = Math.random() < 0.5 ? 'yes-first' : 'no-first'; localStorage.setItem('order', o); return o; })();
if (order === 'no-first') {
  for (const box of ['#billvote', '#partvote']) {
    const yes = $(`${box} [data-c="yea"]`), no = $(`${box} [data-c="nay"]`);
    yes.before(no);
  }
}

// ---------- Static text ----------
$('#kicker').textContent = `The House voted ${R.house.date} · Updated ${R.as_of_label}`;
$('#question').textContent = R.question;
$('#summary').textContent = R.summary;
$('#yeslabel').textContent = R.yes_label;
const bulletsHtml = shown(R.bullets).map((b) => `<li>${esc(b.text)}<br>${srcLink(b)}</li>`).join('');
$('#bullets').innerHTML = bulletsHtml;
$('#bullets2').innerHTML = bulletsHtml;
$('#process').innerHTML = R.process.map((p) => `<li>${esc(p.text)}<br>${chip({ label: p.label, src: p.src })}</li>`).join('');
$('#official').textContent = R.official_name;
const whyList = (items) => items.map((w) => `<li>${esc(w.text)}<br><small>${esc(w.who)}</small> ${chip({ label: w.label || 'own_words', src: w.src })}</li>`).join('');
const whyHtml = `<h3>Why some voted Yes</h3><ul class="bullets">${whyList(R.why_yes)}</ul>
  <h3>Why some voted No</h3><ul class="bullets">${whyList(R.why_no)}</ul><p class="fine">${esc(R.why_note)}</p>`;
$('#why').innerHTML = whyHtml;
$('#why2').innerHTML = whyHtml;
$('#alsoin').innerHTML = shown(R.also_in_bill).map((b) => `<li>${esc(b.text)}<br>${srcLink(b)}</li>`).join('');
$('#partrule').textContent = R.part_rule;
$('#partsheadline').textContent = `${R.riders.length} more parts of this bill`;
$('#asof').textContent = `Facts on this page were last checked ${R.as_of_label}.`;

// ---------- Where this bill is: House -> Senate -> President -> Law ----------
// Built from the receipt's status lines, so it can't drift from them.
{
  const stat = (label) => (R.status || []).find((x) => x.label === label)?.value || '';
  const passed = (v) => /^passed/i.test(v);
  const house = stat('House'), senate = stat('Senate'), pres = stat('President');
  const signed = /^signed/i.test(pres), vetoed = /^vetoed/i.test(pres);
  const steps = [
    { name: 'House', done: passed(house), note: passed(house) ? `Passed ${R.house.yes}–${R.house.no} · ${R.house.date}` : 'Not voted yet' },
    { name: 'Senate', done: passed(senate), note: passed(senate) ? 'Passed' : "Hasn't voted yet" },
    { name: 'President', done: signed, note: signed ? 'Signed' : vetoed ? 'Vetoed' : 'Signs it or vetoes it' },
    { name: 'Law', done: signed, note: signed ? 'It is law' : 'Only after all three' },
  ];
  const now = steps.findIndex((x) => !x.done);
  $('#stepper').innerHTML = steps
    .map((x, i) => `<li class="${x.done ? 'done' : i === now ? 'now' : ''}"${i === now ? ' aria-current="step"' : ''}><b>${esc(x.name)}</b>${esc(x.note)}</li>`)
    .join('');
}


// ---------- Easy to miss: what the automatic scan of the bill text found (engine/factory) ----------
fetch(`/data/engine/${R.id}.json`).then((r) => (r.ok ? r.json() : null)).then((E) => {
  if (!E) return;
  renderFamily(E);
  renderPriceTag(E);
  // The money strip at the bottom of every screen: this bill's cost first, then the national numbers.
  const strip = $('#moneystrip');
  if (strip) {
    const T = E.price_tag, L = E.cbo_list;
    const line = T ? `<b>This bill:</b> ${esc(T.headline)} ${esc(T.what)}, ${esc(T.period)} (≈ ${esc(T.per_person)} per person).`
      : L ? `<b>This bill:</b> ${esc(L.headline)}` : '';
    if (line) { strip.dataset.moneyExtra = line; renderMoneyStrip(strip); }
  }
  // Reasons from the House floor, picked by rule from the Congressional Record (engine/factory/debate.ts).
  const D = E.debate;
  if (D && D.yes?.length) {
    const q = (x) => `<li>"${esc(x.quote)}"<br><small>${esc(x.name)} (${esc(x.party)}-${esc(x.state)}), voted ${x.vote === 'Yea' || x.vote === 'Aye' ? 'Yes' : 'No'}</small> ${chip({ label: 'official_record', src: x.src, where: 'Congressional Record' })}</li>`;
    const floor = `<h3>On the House floor</h3><p class="fine">${esc(D.note)}</p>
      <h3>Voted Yes</h3><ul class="bullets">${D.yes.map(q).join('')}</ul><h3>Voted No</h3><ul class="bullets">${D.no.map(q).join('')}</ul>`;
    $('#why').insertAdjacentHTML('beforeend', floor);
    $('#why2').insertAdjacentHTML('beforeend', floor);
  }
  // Other official positions, quoted word for word: the White House, and the committee report's
  // minority or additional views and CBO's estimate as printed there (engine/factory/sources.ts).
  const pos = [];
  for (const w of E.white_house || []) pos.push(`<li><b>White House: ${esc(w.stance)}</b><br>"${esc(w.quote)}" ${chip({ label: 'white_house', src: w.url, where: w.date || '' })}</li>`);
  for (const c of E.committee_reports || []) {
    for (const v of c.views || []) pos.push(`<li><b>${esc(v.heading.charAt(0) + v.heading.slice(1).toLowerCase())}, ${esc(c.citation)}</b><br>"${esc(v.quote)}" ${chip({ label: 'committee_report', src: c.url, where: c.citation })}</li>`);
    if (c.cbo?.length) pos.push(`<li><b>Congressional Budget Office, as printed in ${esc(c.citation)}</b><br>"${esc(c.cbo[0])}" ${chip({ label: 'cbo', src: c.url, where: c.citation })}</li>`);
  }
  if (pos.length) {
    $('#hiddenlist').insertAdjacentHTML('beforebegin', `<h3>Other official positions</h3><ul class="bullets">${pos.join('')}</ul>`);
    $('#hidden').hidden = false;
  }
  if (!E.findings?.length) return;
  const textUrl = E.checked_against?.text_url;
  const groups = E.findings_summary.map((g) => {
    const items = E.findings.filter((f) => f.kind === g.kind);
    const li = items.map((f) => `<li><b>${esc(f.where)}</b>${f.heading ? ` · ${esc(f.heading.toLowerCase())}` : ''}${f.detail ? `<br>${esc(f.detail)}` : ''}<br><small>"${esc(f.quote)}"</small></li>`).join('');
    return `<details class="more"><summary>${esc(g.label)} (${g.count})</summary><p class="fine">${esc(items[0].explanation)}</p><ul class="bullets">${li}</ul>
      ${textUrl ? chip({ label: 'bill_text', src: textUrl, where: 'search for the section number' }) : ''}</details>`;
  }).join('');
  $('#hiddenlist').insertAdjacentHTML('beforeend', groups);
  $('#hidden').hidden = false;
}).catch(() => {});

// ---------- The price tag: CBO's cost figure, or a plain note that there isn't one (engine/factory/money.ts) ----------
// "For your family": which household-money programs the bill's text names (engine/factory/household.ts).
function renderFamily(E) {
  const box = $('#family');
  if (!box || !E.family_money) return;
  const A = E.family_money;
  const textUrl = E.checked_against?.text_url;
  let html = '<p class="kicker">For your family</p>';
  if (!A.length) {
    html += '<p>The bill text does not name tax credits, food help, health coverage, Social Security, veterans\' benefits, housing help, student aid, child care, unemployment or government fees.</p>';
  } else {
    html += `<p><b>This bill touches:</b> ${A.map((a) => `${esc(a.label)} <small>(${a.programs.map((p) => esc(p.name)).join(', ')})</small>`).join(' · ')}</p>`;
    html += `<details class="more"><summary>Where the bill says it</summary>${A.map((a) => `<h3>${esc(a.label)}</h3><p class="fine">${esc(a.explanation)}</p><ul class="bullets">${a.programs.map((p) => `<li><b>${esc(p.name)}</b>: named in ${p.count} section${p.count > 1 ? 's' : ''}<br><small>${esc(p.where)}${p.heading ? ` · ${esc(p.heading.toLowerCase())}` : ''}: "${esc(p.quote)}"</small></li>`).join('')}</ul>`).join('')}
      ${textUrl ? chip({ label: 'bill_text', src: textUrl, where: 'Read the bill text' }) : ''}</details>`;
  }
  html += '<p class="fine">Found automatically by looking for the official names of these programs in the bill. Naming a program does not by itself say whether families gain or pay; the price tag below and the bill\'s own words show what changes.</p>';
  box.innerHTML = html;
  box.hidden = false;
  getLobbying().then((L) => {
    const line = lobbyingHtml(L?.bills?.[E.bill?.id]);
    if (line) box.insertAdjacentHTML('beforeend', `<h3>Who lobbied on it</h3>${line}`);
  });
}

function renderPriceTag(E) {
  const box = $('#pricetag');
  if (!box) return;
  const T = E.price_tag, L = E.cbo_list;
  let html = '<p class="kicker">The price tag</p>';
  if (T) {
    html += `<div class="pt-row"><div><b class="pt-big">${esc(T.headline)}</b><br><span class="fine">${esc(T.what)}, ${esc(T.period)}</span></div>
      <div class="pt-per"><b>≈ ${esc(T.per_person)}</b><br><span class="fine">per person in the U.S.</span></div></div>
      <ul class="bullets">${T.effects.map((e) => `<li>${esc(e.label)}</li>`).join('')}</ul>
      <p class="fine">About ${esc(T.per_year)} a year. ${esc(T.per_person_note)}</p>
      <span class="facts">${chip(T.source)} ${chip({ label: 'official_record', src: T.population.src, where: T.population.label })}</span>`;
  } else if (L) {
    const est = (L.estimates || [])[0];
    html += `<p><b>${esc(L.headline)}</b>${est ? ` <a href="${esc(est.url)}" target="_blank" rel="noopener">Read CBO's estimate</a>` : ''}</p>`;
    html += '<details class="more"><summary>Why there isn\'t one number here yet</summary>';
    if (L.weekly_summary) html += `<p class="fine">${chip({ label: 'cbo', src: L.weekly_summary.url, where: L.weekly_summary.title })}</p>`;
    for (const x of L.estimates || []) html += `<p class="fine">${chip({ label: 'cbo', src: x.url, where: `${x.date}: ${x.description}` })}</p>`;
    if (E.price_tag_note) html += `<p class="fine">${esc(E.price_tag_note)}</p>`;
    html += `<p class="fine">The Congressional Budget Office (CBO) estimates what most bills cost before Congress votes, but not always. Checked automatically against <a href="${esc(L.list_url)}" target="_blank" rel="noopener">CBO's list of cost estimates</a>${L.checked_on ? ` on ${fmtDate(L.checked_on)}` : ''}.</p></details>`;
  } else return;
  box.innerHTML = html;
  box.hidden = false;
}

// Facts from GAO and CBO about what stopgaps have cost before, on stopgap bills only.
fetch('/data/money-context.json').then((r) => (r.ok ? r.json() : null)).then((C) => {
  const ctx = C && Object.values(C).find((c) => new RegExp(c.match, 'i').test(`${R.title} ${R.official_name}`));
  if (!ctx || !$('#pricetag')) return;
  const list = `<details class="more"><summary>${esc(ctx.title)}</summary><p class="fine">${esc(ctx.intro)}</p>
    <ul class="bullets">${ctx.facts.map((f) => `<li>${esc(f.text)}<br>${srcLink(f)}</li>`).join('')}</ul></details>`;
  $('#pricetag').insertAdjacentHTML('afterend', list);
}).catch(() => {});

// ---------- Screens (the phone's back button works too) ----------
let screen = 0;
let partIndex = 0;
function show(n, push = true) {
  screen = n;
  $$('.screen').forEach((s) => { s.hidden = Number(s.dataset.screen) !== n; });
  $('#back').hidden = n === 0;
  if (push) history.pushState({ screen: n, partIndex }, '');
  render();
  window.scrollTo(0, 0);
  track('screen_' + n);
}
addEventListener('popstate', (e) => {
  const st = e.state || { screen: 0, partIndex: 0 };
  partIndex = st.partIndex || 0;
  show(st.screen || 0, false);
});
history.replaceState({ screen: 0, partIndex: 0 }, '');
$('#back').addEventListener('click', () => history.back());

// ---------- Voting ----------
async function sendVote(item, choice) {
  const data = { bill: R.id, item, choice, sid, zip: zip || undefined };
  let res = await post('/api/vote', data);
  if (res.status === 403) { // first vote from this browser: pass the bot check once, then retry
    const ts = await humanToken();
    if (ts) res = await post('/api/vote', { ...data, ts });
  }
  return res.ok ? res.json() : null;
}
function saveVote(item, choice) {
  if (choice) myVotes[item] = choice; else delete myVotes[item];
  localStorage.setItem('votes:' + R.id, JSON.stringify(myVotes));
  if (item === 'bill' && choice) saveToRecord(recordEntry(choice));
  if (!choice) return;
  sendVote(item, choice)
    .then((t) => { if (t) { tallies = t; render(); } })
    .catch(() => { /* offline: the vote is still saved in this browser */ });
}
$('#billvote').addEventListener('click', (e) => {
  const c = e.target.closest('button')?.dataset.c; if (!c) return;
  saveVote('bill', c);
  show(1);
});

// ---------- Receipt pieces ----------
const houseLine = () => `${R.house.result.toUpperCase()} ${R.house.yes}-${R.house.no}`;
function tallyLine() {
  const v = tallies.bill; if (!v) return '';
  const n = v.yea + v.nay + v.unsure;
  if (n < MIN_TALLY) return '';
  const pct = (x) => Math.round((x / n) * 100);
  return `<div class="tear">Site visitors (${n}, not a scientific poll): ${pct(v.yea)}% Yes, ${pct(v.nay)}% No, ${pct(v.unsure)}% Not sure. <a href="/trust.html#totals">How these totals work</a></div>`;
}
function compareHeadline() {
  const v = myVotes.bill, h = R.house.result === 'Passed' ? 'Yes' : 'No';
  if (v === 'unsure') return `You're not sure. The House said ${h}.`;
  return WORD[v] === h ? `You said ${WORD[v]}. So did the House.` : `You said ${WORD[v]}. The House said ${h}.`;
}

// ---------- ZIP lookup ----------
let members = null;
let districts = null;
async function ensureMembers() { members ??= await (await fetch('/data/members.json')).json(); }
let foundNote = '';
function memberRow(m, role) {
  const cls = m.v === 'Yea' || m.v === 'Nay' ? m.v : 'other';
  const label = m.v === 'Yea' ? 'Yes' : m.v === 'Nay' ? 'No' : m.v === 'Senate has not voted' ? 'Not voted yet' : m.v;
  return `<div class="member"><div><b>${esc(m.n)} (${esc(m.p)})</b><small>${esc(role)}</small></div><span class="pill ${cls}">${esc(label)}</span></div>`;
}
function houseMembers() {
  return (districts || []).map((d) => {
    const [st, n] = d.split('-');
    const where = n === '0' ? `${st} at-large` : `${st} district ${n}`;
    return { d, where, m: members.house[d] || { n: 'Seat vacant at the time of the vote', p: '-', v: 'No vote' } };
  });
}
function repHeadline() {
  if (!districts) return 'Share your receipt';
  const reps = houseMembers();
  if (reps.length > 1) {
    const mine = myVotes.bill;
    const parts = reps.filter(({ m }) => m.v === 'Yea' || m.v === 'Nay').map(({ m }) => `Rep. ${m.ln || m.n.split(' ').pop()} voted ${m.v === 'Yea' ? 'Yes' : 'No'}`);
    const you = mine === 'unsure' ? "You're still deciding." : `You said ${WORD[mine]}.`;
    return parts.length ? `${parts.join(', ')}. ${you} Which one is yours?` : `Your ZIP code has ${reps.length} House members.`;
  }
  if (!members.house[reps[0].d]) return 'That House seat was empty at the time of the vote.';
  const rv = reps[0].m.v, mine = myVotes.bill;
  const who = `Rep. ${reps[0].m.ln || reps[0].m.n.split(' ').pop()}`;
  if (rv !== 'Yea' && rv !== 'Nay') return `${who} did not vote on this bill.`;
  if (mine === 'unsure') return `${who} voted ${WORD[rv === 'Yea' ? 'yea' : 'nay']}. You're still deciding.`;
  return (rv === 'Yea') === (mine === 'yea') ? `You and ${who} agreed.` : `You and ${who} disagreed.`;
}
// Federal money spent in each district last budget year (USAspending.gov, written by the fact engine).
let spending = null, spendDetail = null;
fetch('/data/engine/district-spending.json').then((r) => (r.ok ? r.json() : null)).then((x) => { spending = x; if (districts) render(); }).catch(() => {});
fetch('/data/engine/district-detail.json').then((r) => (r.ok ? r.json() : null)).then((x) => { spendDetail = x; if (districts) render(); }).catch(() => {});
const title = (s) => s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\b(Of|And|The|For|In|Llc|Inc)\b/g, (w) => ({ Llc: 'LLC', Inc: 'Inc.' }[w] || w.toLowerCase()));
function detailHtml(key) {
  const x = spendDetail?.districts?.[key];
  if (!x) return '';
  const ag = x.agencies.map((a) => `${esc(a.name)} (${money(a.amount)})`).join(', ');
  const rc = x.recipients.map((r) => `<li>${esc(title(r.name))}: ${money(r.amount)}${r.state_office ? ' <small>(state office)</small>' : ''}</li>`).join('');
  const badge = x.state_pass_through ? `<p class="fine note-badge">At least ${Math.round(x.state_grant_share * 100)}% of the grant money counted here was paid to state government offices. States usually pass much of that on to cities, schools and programs statewide, so this district's grant total may include money spent elsewhere in the state.</p>` : '';
  return `${ag ? `<br><small>Top agencies: ${ag}</small>` : ''}${rc ? `<details class="more"><summary>Top recipients of grants and contracts</summary><ul class="bullets">${rc}</ul></details>` : ''}${badge}`;
}
const money = (n) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)} billion` : n >= 1e6 ? `$${Math.round(n / 1e6)} million` : `$${Math.round(n || 0).toLocaleString('en-US')}`);
function spendingNote() {
  if (!spending || !districts) return '';
  const rows = districts.map((d) => {
    const [st, n] = d.split('-');
    const key = n === '0' ? [`${st}-00`, `${st}-98`].find((k) => spending.districts[k]) : `${st}-${n.padStart(2, '0')}`;
    const x = spending.districts[key];
    if (!x) return '';
    const where = n === '0' ? `${st} at-large` : `${st} district ${n}`;
    return `<li><b>${esc(where)}:</b> ${money(x.direct_payments)} in direct payments (such as Social Security and farm payments), ${money(x.grants)} in grants, ${money(x.contracts)} in contracts${detailHtml(key)}</li>`;
  }).join('');
  if (!rows) return '';
  return `<h3>Federal money spent where you live</h3><p class="fine">Budget year ${spending.fiscal_year} (Oct 1, ${spending.fiscal_year - 1} to Sept 30, ${spending.fiscal_year}), counted where the work is done. Loans are not included, because USAspending records a loan's expected cost to taxpayers rather than the amount lent. Money arriving this year can come from laws passed in earlier years. Locations are as agencies report them, and some are less exact than others.</p>
    <ul class="bullets">${rows}</ul><p class="fine"><a class="src tag tag-vote_count" href="${esc(spending.source)}" target="_blank" rel="noopener">USAspending.gov (U.S. Treasury)</a> <a href="/your-dollar.html">Where your own federal taxes went</a></p>`;
}
function renderZip() {
  const out = $('#zipresult');
  if (!districts) { out.innerHTML = ''; return; }
  const house = houseMembers().map(({ where, m }) => memberRow(m, `House, ${where}`)).join('');
  const states = [...new Set(districts.map((d) => d.split('-')[0]))];
  const sen = states.flatMap((s) => (members.senate[s] || []).map((m) => memberRow(m, `Senate, ${s}`))).join('');
  const split = districts.length > 1 ? splitPrompt(districts.length) : '';
  const note = foundNote ? `<p class="hint">${esc(foundNote)}</p>` : '';
  out.innerHTML = `${note}<div class="card">${house}${sen}</div>${split}<p class="fine">House votes from <a href="${esc(R.house_vote_src)}" target="_blank" rel="noopener">House Clerk roll call 343</a>.</p>
    <details class="more" id="districtmore"><summary>More about your district: federal money, who lives here, your lawmakers' money</summary>${spendingNote()}<div id="whohere"></div><div id="moneyrecord"></div></details>`;
  // Each lawmaker's money record (money-record.js). The receipt's own member list has no IDs, so look them up.
  const asked = districts;
  Promise.all(districts.map((d) => { const [st, n] = d.split('-'); return fetch(`/api/lawmakers?state=${st}&district=${n}`).then((r) => (r.ok ? r.json() : { members: [] })); }))
    .then((parts) => { const m = new Map(); parts.forEach((p) => (p.members || []).forEach((x) => m.set(x.bioguide_id, x))); return moneyRecordsHtml([...m.values()].sort((a, b) => (a.chamber === 'senate') - (b.chamber === 'senate'))); })
    .then((html) => { if (html && districts === asked && $('#moneyrecord')) $('#moneyrecord').innerHTML = html; }).catch(() => {});
  getDistrictFamily().then((D) => { const html = districtFamilyHtml(asked, D); if (html && districts === asked && $('#whohere')) $('#whohere').innerHTML = html; });
  wireSplitPrompt(out, zip, (r) => { districts = r.districts; foundNote = ''; render(); });
}
$('#zipform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#zipform button'); btn.disabled = true;
  const r = await findDistricts($('#zip').value).finally(() => { btn.disabled = false; });
  if (r.error) { $('#ziperr').textContent = r.error; $('#ziperr').hidden = false; return; }
  $('#ziperr').hidden = true;
  await ensureMembers();
  zip = r.zip; districts = r.districts; foundNote = r.note || '';
  if (myVotes.bill) saveVote('bill', myVotes.bill); // attaches the ZIP area to the vote
  track('zip_lookup');
  show(2);
});
$('#skipzip').addEventListener('click', () => { districts = null; show(2); });

// ---------- Parts, one card at a time ----------
function answerPart(choice) {
  saveVote(R.riders[partIndex].id, choice);
  if (partIndex < R.riders.length - 1) { partIndex += 1; history.replaceState({ screen: 3, partIndex }, ''); render(); }
  else show(4);
}
$('#goparts').addEventListener('click', () => { partIndex = 0; show(3); });
$('#partvote').addEventListener('click', (e) => {
  const c = e.target.closest('button')?.dataset.c; if (c) answerPart(c);
});
$('#skippart').addEventListener('click', () => answerPart(null));

// ---------- Send my vote to my lawmakers ----------
// The profile stays in this browser only (localStorage); nothing personal is sent to our server.
let profile = JSON.parse(localStorage.getItem('profile') || 'null');
let editingProfile = false;
const PF = ['first', 'last', 'street', 'city', 'zip', 'email'];

function partsSentence() {
  const keep = R.riders.filter((r) => myVotes[r.id] === 'yea').map((r) => r.short_title);
  const cut = R.riders.filter((r) => myVotes[r.id] === 'nay').map((r) => r.short_title);
  const out = [];
  if (keep.length) out.push(`Of the other parts in this bill, I support: ${keep.join('; ')}.`);
  if (cut.length) out.push(`I oppose: ${cut.join('; ')}.`);
  return out.join(' ');
}
function messageFor(m, chamber) {
  const v = myVotes.bill || 'unsure';
  const title = chamber === 'house' ? 'Representative' : 'Senator';
  const last = m.ln || m.n.replace(/,?\s+(Jr\.|Sr\.|II|III|IV|V)$/, '').split(' ').slice(-1)[0];
  const billNo = R.official_name.match(/H\.R\. \d+/)?.[0];
  const bill = `the stopgap funding bill${billNo ? ` (${billNo})` : ''} that keeps the government open until March 19`;
  const lines = [`Dear ${title} ${last},`, ''];
  lines.push(`I'm your constituent in ${profile.city}, ${profile.zip}. I'm writing about ${bill}.`, '');
  if (chamber === 'house' && (m.v === 'Yea' || m.v === 'Nay')) {
    const theirs = m.v === 'Yea' ? 'yes' : 'no';
    if (v === 'unsure') lines.push(`You voted ${theirs}. I'm still deciding, and I'd like to hear your reasons.`);
    else if ((v === 'yea') === (m.v === 'Yea')) lines.push(`I would have voted ${WORD[v].toLowerCase()}, and you voted ${theirs}. Thank you.`);
    else lines.push(`I would have voted ${WORD[v].toLowerCase()}, but you voted ${theirs}. I'd like to understand why.`);
  } else if (chamber === 'senate') {
    if (v === 'unsure') lines.push(`The Senate hasn't voted on this bill. I'm still deciding, and I'd like to know where you stand and why.`);
    else lines.push(`The Senate hasn't voted on this bill. I'd like you to ${v === 'yea' ? 'support' : 'oppose'} it, and to tell me how you plan to vote.`);
  } else {
    lines.push(v === 'unsure' ? `I'm still deciding on it, and I'd like to hear your view.` : `I would have voted ${WORD[v].toLowerCase()}.`);
  }
  const parts = partsSentence(); if (parts) lines.push('', parts);
  lines.push('', 'Sincerely,', `${profile.first} ${profile.last}`, profile.street, `${profile.city} ${profile.zip}`, profile.email);
  return lines.join('\n');
}
function fillProfileForm() {
  PF.forEach((k) => { $('#pf-' + k).value = profile?.[k] || (k === 'zip' ? zip : ''); });
}
async function renderSend() {
  await ensureMembers();
  const showForm = !profile || editingProfile;
  $('#profileform').hidden = !showForm;
  $('#sendlist').hidden = showForm;
  if (showForm) { fillProfileForm(); return; }
  if (!districts || zip !== profile.zip) {
    localStorage.setItem('zip', profile.zip);
    const r = await savedDistricts(); // reuses the exact district if we already found it for this ZIP
    districts = r?.districts || null;
    if (districts) zip = profile.zip;
  }
  if (!districts) {
    editingProfile = true; await renderSend();
    $('#pf-err').textContent = `We couldn't find ZIP ${profile.zip}. Try your home ZIP code.`; $('#pf-err').hidden = false;
    return;
  }
  const list = [
    ...houseMembers().filter(({ m }) => m.b).map(({ m, where }) => ({ m, chamber: 'house', role: `House, ${where}` })),
    ...[...new Set(districts.map((d) => d.split('-')[0]))].flatMap((st) => (members.senate[st] || []).map((m) => ({ m, chamber: 'senate', role: `Senate, ${st}` }))),
  ];
  $('#sendintro').textContent = districts.length > 1
    ? 'Your ZIP code has more than one House member. Send to the one for your street address, plus your senators.'
    : 'Tap a button to copy your message and open their official contact page. Paste it there and press send.';
  $('#recipients').innerHTML = list.map(({ m, role }, i) => `
    <div class="recip" data-i="${i}">
      <div class="who"><div><b>${esc(m.n)} (${esc(m.p)})</b><small>${esc(role)}</small></div></div>
      <details><summary>See or edit the message</summary><textarea aria-label="Message to ${esc(m.n)}"></textarea></details>
      <button type="button" class="btn primary copyopen">Copy and open their page</button>
      ${m.ph ? `<a class="btn outline callbtn" href="tel:+1${esc(m.ph.replace(/\D/g, ''))}">Call ${esc(m.ph)}</a>` : ''}
      ${m.x ? `<a class="btn outline xbtn" href="${esc(xIntent(m))}" target="_blank" rel="noopener">Tag @${esc(m.x)} on X</a>` : ''}
      <p class="done" hidden></p>
    </div>`).join('');
  $$('#recipients .recip').forEach((el) => {
    const { m, chamber } = list[Number(el.dataset.i)];
    $('textarea', el).value = messageFor(m, chamber);
    $('.copyopen', el).addEventListener('click', async () => {
      const text = $('textarea', el).value;
      let copied = false;
      try { await navigator.clipboard.writeText(text); copied = true; } catch { /* clipboard blocked */ }
      const done = $('.done', el); done.hidden = false;
      done.textContent = copied
        ? (m.cf ? 'Copied. Paste it into the message box on their page.' : m.url ? 'Copied. On their website, tap Contact, then paste it into the message box.' : 'Copied. Find their website on the official House page that opened, tap Contact, then paste it into the message box.')
        : 'Your browser blocked copying. Open "See or edit the message" and copy it by hand.';
      if (!copied) $('details', el).open = true;
      track('send_copy_open');
      // A few members have no website in the public dataset; send those people to the House's own lookup page.
      window.open(m.cf || m.url || (chamber === 'house' ? 'https://www.house.gov/representatives/find-your-representative' : 'https://www.senate.gov/senators/senators-contact.htm'), '_blank', 'noopener');
    });
    $('.callbtn', el)?.addEventListener('click', () => track('send_call'));
    $('.xbtn', el)?.addEventListener('click', () => track('send_x'));
  });
  $('#profileline').textContent = `Sending as ${profile.first} ${profile.last}, ${profile.city} ${profile.zip}.`;
}
$('#profileform').addEventListener('submit', (e) => {
  e.preventDefault();
  const p = {}; PF.forEach((k) => { p[k] = $('#pf-' + k).value.trim(); });
  if (!/^\d{5}$/.test(p.zip)) { $('#pf-err').textContent = 'Please enter a 5-digit ZIP code.'; $('#pf-err').hidden = false; return; }
  $('#pf-err').hidden = true;
  profile = p; editingProfile = false;
  if ($('#pf-save').checked) localStorage.setItem('profile', JSON.stringify(p));
  else localStorage.setItem('profile', 'null');
  renderSend();
});
$('#editprofile').addEventListener('click', () => { editingProfile = true; renderSend(); });
$('#forgetprofile').addEventListener('click', () => { localStorage.setItem('profile', 'null'); profile = null; renderSend(); });
$$('.gosend').forEach((b) => b.addEventListener('click', () => show(5)));

// ---------- Draw the current screen ----------
function render() {
  if (screen === 1) {
    $('#compare').textContent = compareHeadline();
    $('#cheer1').innerHTML = cheerHtml(cheer(0), esc);
    $('#minireceipt').innerHTML = `
      <div class="line"><span>YOU</span><b>${WORD[myVotes.bill].toUpperCase()}</b></div>
      <div class="line"><span>HOUSE</span><b>${houseLine()}</b></div>
      <div class="line muted"><span>SENATE</span><b>${esc(R.senate_status.toUpperCase())}</b></div>${tallyLine()}`;
    if (zip && !$('#zip').value) $('#zip').value = zip;
  }
  if (screen === 2) {
    $('#repheadline').textContent = repHeadline(); renderZip();
    $('#cheer2').innerHTML = cheerHtml(cheer(), esc);
  }
  if (screen === 3) {
    const r = R.riders[partIndex];
    $('#partcount').textContent = `Also in this bill · ${partIndex + 1} of ${R.riders.length}`;
    $('#dots').innerHTML = R.riders.map((_, i) => `<i class="${i <= partIndex ? 'on' : ''}"></i>`).join('');
    $('#parttitle').textContent = r.short_title;
    $('#parttext').textContent = r.short_text;
    $('#partsides').innerHTML = (r.sides || []).map((x) => `<p><b>${esc(x.label)}:</b> ${esc(x.text)} ${chip({ label: x.label_kind || 'own_words', src: x.src })}</p>`).join('');
    $('#partfull').textContent = `${r.text}${r.where ? ` (${r.where})` : ''}`;
    $('#partfull').closest('details').open = false;
    $('#partsrc').innerHTML = srcLink(r);
  }
  if (screen === 5) renderSend();
  if (screen === 4) {
    const answered = R.riders.filter((r) => myVotes[r.id] === 'yea' || myVotes[r.id] === 'nay');
    const kept = answered.filter((r) => myVotes[r.id] === 'yea').length;
    const rep = districts && districts.length === 1 ? houseMembers()[0].m.v : null;
    $('#finalreceipt').innerHTML = `
      <span class="head">BILL RECEIPT · ${esc(R.title.toUpperCase())}</span>
      <div class="line"><span>MY VOTE</span><b>${WORD[myVotes.bill].toUpperCase()}</b></div>
      <div class="line"><span>HOUSE</span><b>${houseLine()}</b></div>
      ${rep === 'Yea' || rep === 'Nay' ? `<div class="line"><span>MY REP</span><b>${rep === 'Yea' ? 'YES' : 'NO'}</b></div>` : ''}
      <div class="line tear"><span>Parts I support</span><b>${answered.length ? `${kept} of ${answered.length}` : 'Skipped'}</b></div>`;
  }
}

// ---------- Share (share-sheet.js): result first, the person's own take and words, facts kept sourced ----------
function partyAgreement() {
  if (!members?.house) return '';
  const c = { D: { y: 0, n: 0 }, R: { y: 0, n: 0 } };
  for (const m of Object.values(members.house)) { const k = c[m.p]; if (!k) continue; if (m.v === 'Yea') k.y++; else if (m.v === 'Nay') k.n++; }
  const side = (k) => (k.y > k.n ? 'Yes' : 'No');
  if (!(c.D.y + c.D.n) || !(c.R.y + c.R.n) || side(c.D) !== side(c.R)) return '';
  const s = side(c.D), pick = (k) => (s === 'Yes' ? k.y : k.n);
  return `Most House Democrats (${pick(c.D)} of ${c.D.y + c.D.n}) and most House Republicans (${pick(c.R)} of ${c.R.y + c.R.n}) voted ${s}.`;
}
function shareSpec() {
  const mine = myVotes.bill || 'unsure';
  const title = R.title.replace(/^The /, 'the ');
  const reps = districts ? houseMembers().filter(({ m }) => m.b) : [];
  const one = reps.length === 1 && (reps[0].m.v === 'Yea' || reps[0].m.v === 'Nay') ? reps[0].m : null;
  const who = one ? `Rep. ${one.ln || one.n.split(' ').pop()}` : '';
  let headline;
  if (one && mine !== 'unsure') headline = `My rep and I ${(one.v === 'Yea') === (mine === 'yea') ? 'agreed' : 'disagreed'} on ${title}`;
  else if (mine === 'unsure') headline = `I'm still deciding on ${title}`;
  else headline = `I'd vote ${WORD[mine]} on ${title}`;
  const rows = [['My vote', WORD[mine]]];
  for (const { m } of reps.slice(0, 2)) rows.push([`Rep. ${m.ln || m.n.split(' ').pop()}`, m.v === 'Yea' ? 'Yes' : m.v === 'Nay' ? 'No' : 'Did not vote']);
  rows.push(['House', houseLine()], ['Senate', R.senate_status, true]);
  const answered = R.riders.filter((r) => myVotes[r.id] === 'yea' || myVotes[r.id] === 'nay');
  if (answered.length) rows.push(['Parts I support', `${answered.filter((r) => myVotes[r.id] === 'yea').length} of ${answered.length}`]);
  const caption = one && mine !== 'unsure'
    ? `I'd vote ${WORD[mine]} on ${title}. ${who} voted ${one.v === 'Yea' ? 'Yes' : 'No'}. The receipt, with official sources:`
    : `${headline}. The receipt, with official sources:`;
  return { headline, rows, caption };
}
$$('.sharebtn').forEach((btn) => btn.addEventListener('click', async () => {
  await ensureMembers().catch(() => {});
  const spec = shareSpec();
  const agree = partyAgreement();
  openShareSheet({
    card: () => ({ kicker: 'BILL RECEIPT', headline: spec.headline, rows: spec.rows, agree, source: `House Clerk roll call 343, ${R.house.date}, 2026 (clerk.house.gov)` }),
    caption: spec.caption,
    url: `${location.origin}${location.pathname}?utm_source=share&utm_medium=receipt`,
    onSend: () => show(5),
    event: 'share',
    track,
  });
}));

// ---------- Signup and pre-order ----------
$('#signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#signupmsg');
  const res = await post('/api/signup', { email: $('#email').value }).catch(() => null);
  msg.hidden = false; msg.className = res?.ok ? 'ok' : 'err';
  msg.textContent = res?.ok ? "You're on the list." : 'Something went wrong. Please try again.';
});
$('#preorder').addEventListener('click', () => { $('#preordermsg').hidden = false; track('preorder_click'); });

$('#restart').addEventListener('click', () => { partIndex = 0; districts = null; show(0); });

fetch('/api/tally?bill=' + R.id).then((r) => (r.ok ? r.json() : {})).then((t) => { tallies = t; }).catch(() => {});
track('screen_0');
// Votes cast before "My record" existed join the record too.
if (myVotes.bill && !getRecord().some((x) => x.id === RECORD_ID)) saveToRecord(recordEntry(myVotes.bill));

// ---------- Where visitors came from (tracked links from our own posts) ----------
{
  const u = new URLSearchParams(location.search).get('utm_source');
  if (u && !sessionStorage.getItem('src')) {
    const s = ['x', 'bluesky', 'reddit', 'creator', 'email'].includes(u) ? u : 'other';
    sessionStorage.setItem('src', s);
    track('from_' + s);
  }
}
