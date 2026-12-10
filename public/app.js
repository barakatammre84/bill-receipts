const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WORD = { yea: 'Yes', nay: 'No', unsure: 'Not sure' };
const PART_WORD = { yea: 'Support', nay: 'Oppose' };
const MIN_TALLY = 100; // don't show visitor totals until there are enough votes to mean anything

const sid = localStorage.getItem('sid') || (() => { const s = crypto.randomUUID(); localStorage.setItem('sid', s); return s; })();
const R = await (await fetch('data/receipt.json')).json();
const myVotes = JSON.parse(localStorage.getItem('votes:' + R.id) || '{}');
let zip = localStorage.getItem('zip') || '';
let tallies = {};

const post = (path, data) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const track = (name) => post('/api/event', { name, bill: R.id, sid }).catch(() => {});
const srcLabel = (x) => (x.checked ? 'Source: bill text' : 'Source: committee summary');
const srcLink = (x) => `<a class="src" href="${esc(x.src)}" target="_blank" rel="noopener">${srcLabel(x)}${x.where ? ', ' + esc(x.where) : ''}</a>`;

// ---------- Static text ----------
$('#kicker').textContent = `The House voted ${R.house.date} · Updated ${R.as_of_label}`;
$('#question').textContent = R.question;
$('#summary').textContent = R.summary;
$('#yeslabel').textContent = R.yes_label;
const bulletsHtml = R.bullets.map((b) => `<li>${esc(b.text)}<br>${srcLink(b)}</li>`).join('');
$('#bullets').innerHTML = bulletsHtml;
$('#bullets2').innerHTML = bulletsHtml;
$('#process').innerHTML = R.process.map((p) => `<li><a href="${esc(p.src)}" target="_blank" rel="noopener">${esc(p.text)}</a></li>`).join('');
$('#official').textContent = R.official_name;
const whyList = (items) => items.map((w) => `<li>${esc(w.text)}<br><small>${esc(w.who)}</small> <a class="src" href="${esc(w.src)}" target="_blank" rel="noopener">Source</a></li>`).join('');
const whyHtml = `<h3>Why some voted Yes</h3><ul class="bullets">${whyList(R.why_yes)}</ul>
  <h3>Why some voted No</h3><ul class="bullets">${whyList(R.why_no)}</ul><p class="fine">${esc(R.why_note)}</p>`;
$('#why').innerHTML = whyHtml;
$('#why2').innerHTML = whyHtml;
$('#alsoin').innerHTML = R.also_in_bill.map((b) => `<li>${esc(b.text)}<br>${srcLink(b)}</li>`).join('');
$('#partrule').textContent = R.part_rule;
$('#partsheadline').textContent = `${R.riders.length} more parts of this bill`;
$('#asof').textContent = `Facts on this page were last checked ${R.as_of_label}.`;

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
function saveVote(item, choice) {
  if (choice) myVotes[item] = choice; else delete myVotes[item];
  localStorage.setItem('votes:' + R.id, JSON.stringify(myVotes));
  if (!choice) return;
  post('/api/vote', { bill: R.id, item, choice, sid, zip: zip || undefined })
    .then((res) => (res.ok ? res.json() : null))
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
  return `<div class="tear">Site visitors (${n}, not a scientific poll): ${pct(v.yea)}% Yes, ${pct(v.nay)}% No, ${pct(v.unsure)}% Not sure</div>`;
}
function compareHeadline() {
  const v = myVotes.bill, h = R.house.result === 'Passed' ? 'Yes' : 'No';
  if (v === 'unsure') return `You're not sure. The House said ${h}.`;
  return WORD[v] === h ? `You said ${WORD[v]}. So did the House.` : `You said ${WORD[v]}. The House said ${h}.`;
}

// ---------- ZIP lookup ----------
let members = null;
let districts = null;
async function lookup(z) {
  members ??= await (await fetch('data/members.json')).json();
  const res = await fetch(`data/zip-${z.slice(0, 3)}.json`);
  const table = res.ok ? await res.json() : {};
  return table[z] || null;
}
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
  if (reps.length > 1) return `Your ZIP code has ${reps.length} House members. Here's how each voted.`;
  const rv = reps[0].m.v, mine = myVotes.bill;
  if (rv !== 'Yea' && rv !== 'Nay') return 'Your representative did not vote on this bill.';
  if (mine === 'unsure') return `Your representative voted ${WORD[rv === 'Yea' ? 'yea' : 'nay']}.`;
  return (rv === 'Yea') === (mine === 'yea') ? 'Your representative agreed with you.' : 'Your representative voted the other way.';
}
function renderZip() {
  const out = $('#zipresult');
  if (!districts) { out.innerHTML = ''; return; }
  const house = houseMembers().map(({ where, m }) => memberRow(m, `House, ${where}`)).join('');
  const states = [...new Set(districts.map((d) => d.split('-')[0]))];
  const sen = states.flatMap((s) => (members.senate[s] || []).map((m) => memberRow(m, `Senate, ${s}`))).join('');
  const split = districts.length > 1 ? `<p class="hint">Your street address decides which one is yours.</p>` : '';
  out.innerHTML = `<div class="card">${house}${sen}</div>${split}<p class="fine">House votes from <a href="${esc(R.house_vote_src)}" target="_blank" rel="noopener">House Clerk roll call 343</a>.</p>`;
}
$('#zipform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const z = $('#zip').value.trim();
  if (!/^\d{5}$/.test(z)) return;
  const found = await lookup(z);
  if (!found) {
    $('#ziperr').textContent = `We couldn't find ZIP ${z}. PO box and business ZIP codes aren't in Census data. Try your home ZIP.`;
    $('#ziperr').hidden = false;
    return;
  }
  $('#ziperr').hidden = true;
  zip = z; districts = found; localStorage.setItem('zip', z);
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

// ---------- Draw the current screen ----------
function render() {
  if (screen === 1) {
    $('#compare').textContent = compareHeadline();
    $('#minireceipt').innerHTML = `
      <div class="line"><span>YOU</span><b>${WORD[myVotes.bill].toUpperCase()}</b></div>
      <div class="line"><span>HOUSE</span><b>${houseLine()}</b></div>
      <div class="line muted"><span>SENATE</span><b>${esc(R.senate_status.toUpperCase())}</b></div>${tallyLine()}`;
    if (zip && !$('#zip').value) $('#zip').value = zip;
  }
  if (screen === 2) { $('#repheadline').textContent = repHeadline(); renderZip(); }
  if (screen === 3) {
    const r = R.riders[partIndex];
    $('#partcount').textContent = `Also in this bill · ${partIndex + 1} of ${R.riders.length}`;
    $('#dots').innerHTML = R.riders.map((_, i) => `<i class="${i <= partIndex ? 'on' : ''}"></i>`).join('');
    $('#parttitle').textContent = r.short_title;
    $('#parttext').textContent = r.short_text;
    $('#partsides').innerHTML = (r.sides || []).map((x) => `<p><b>${esc(x.label)}:</b> ${esc(x.text)} <a class="src" href="${esc(x.src)}" target="_blank" rel="noopener">Source</a></p>`).join('');
    $('#partfull').textContent = `${r.text}${r.where ? ` (${r.where})` : ''}`;
    $('#partfull').closest('details').open = false;
    $('#partsrc').href = r.src; $('#partsrc').textContent = srcLabel(r);
  }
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

// ---------- Share image ----------
function wrap(ctx, text, x, y, maxW, lh) {
  const words = text.split(' '); let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && line) { ctx.fillText(line, x, y); y += lh; line = w; } else line = t;
  }
  ctx.fillText(line, x, y); return y + lh;
}
function drawShare() {
  const c = $('#sharecanvas'), ctx = c.getContext('2d'), W = 1080, P = 80;
  const NAVY = '#0A3161', RED = '#B31942', INK = '#14213d', MUTED = '#4b5563';
  ctx.fillStyle = '#f4f6fa'; ctx.fillRect(0, 0, W, W);
  ctx.fillStyle = RED; ctx.fillRect(0, 0, W, 16);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(60, 60, W - 120, W - 120);
  ctx.textBaseline = 'top';
  ctx.font = '600 30px system-ui, sans-serif'; ctx.fillStyle = RED;
  ctx.fillText('BILL RECEIPT', P + 20, P + 20);
  ctx.fillStyle = INK; ctx.font = '700 60px system-ui, sans-serif';
  let y = wrap(ctx, R.question, P + 20, P + 70, W - 2 * P - 40, 68);
  ctx.setLineDash([14, 10]); ctx.strokeStyle = '#d7dde8'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(60, y + 24); ctx.lineTo(W - 60, y + 24); ctx.stroke(); ctx.setLineDash([]);
  y += 70;
  const line = (label, value, color = INK) => {
    ctx.font = '40px ui-monospace, Menlo, monospace'; ctx.fillStyle = INK; ctx.fillText(label, P + 20, y);
    ctx.font = '700 40px ui-monospace, Menlo, monospace'; ctx.fillStyle = color;
    const w = ctx.measureText(value).width; ctx.fillText(value, W - P - 20 - w, y); y += 66;
  };
  line('MY VOTE', WORD[myVotes.bill].toUpperCase(), NAVY);
  line('HOUSE', houseLine());
  line('SENATE', R.senate_status.toUpperCase(), MUTED);
  const riderVotes = R.riders.filter((r) => myVotes[r.id] === 'yea' || myVotes[r.id] === 'nay').slice(0, 5);
  if (riderVotes.length) {
    ctx.font = '600 26px system-ui, sans-serif'; ctx.fillStyle = MUTED;
    ctx.fillText('PARTS OF THE BILL: I SUPPORT OR OPPOSE', P + 20, y + 10); y += 56;
    for (const r of riderVotes) {
      ctx.font = '30px system-ui, sans-serif'; ctx.fillStyle = INK;
      let t = r.short_title; while (ctx.measureText(t).width > W - 2 * P - 220) t = t.slice(0, -2);
      ctx.fillText(t === r.short_title ? t : t + '…', P + 20, y);
      ctx.font = '700 30px ui-monospace, Menlo, monospace'; ctx.fillStyle = NAVY;
      const v = PART_WORD[myVotes[r.id]].toUpperCase(); ctx.fillText(v, W - P - 20 - ctx.measureText(v).width, y); y += 46;
    }
  }
  ctx.font = '24px system-ui, sans-serif'; ctx.fillStyle = MUTED;
  ctx.fillText(`Source: House Clerk roll call 343, ${R.house.date}, 2026 (clerk.house.gov)`, P + 20, W - P - 70);
  ctx.fillText('Vote on it yourself: ' + location.host, P + 20, W - P - 36);
  return c;
}
$$('.sharebtn').forEach((btn) => btn.addEventListener('click', async () => {
  const c = drawShare();
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const file = new File([blob], 'bill-receipt.png', { type: 'image/png' });
  track('share');
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'My bill receipt', url: location.href }); return; } catch { /* cancelled */ }
  }
  const img = $('#shareimg'); img.src = URL.createObjectURL(blob); img.hidden = false;
  btn.after(img);
  const a = document.createElement('a'); a.href = img.src; a.download = 'bill-receipt.png'; a.click();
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
