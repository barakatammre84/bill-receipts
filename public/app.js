const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LABEL = { yea: 'Yea', nay: 'Nay', unsure: 'Unsure' };

const sid = localStorage.getItem('sid') || (() => { const s = crypto.randomUUID(); localStorage.setItem('sid', s); return s; })();
const R = await (await fetch('data/receipt.json')).json();
const myVotes = JSON.parse(localStorage.getItem('votes:' + R.id) || '{}');
let zip = localStorage.getItem('zip') || '';

const badge = (checked) => checked
  ? '<span class="badge ok" title="Compared to the bill text">✓ checked</span>'
  : '<span class="badge pending" title="From the official committee summary; still being checked against the bill text">summary</span>';
const srcLink = (url, where) => `<a class="src" href="${esc(url)}" target="_blank" rel="noopener">Source${where ? ': ' + esc(where) : ''}</a>`;

// ---------- Receipt ----------
$('#asof').textContent = new Date(R.as_of + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
$('#title').textContent = R.title;
$('#subtitle').textContent = R.subtitle;
$('#official').textContent = R.official_name;
$('#status').innerHTML = R.status.map((s) => `<dt>${esc(s.label)}</dt><dd><a href="${esc(s.src)}" target="_blank" rel="noopener">${esc(s.value)}</a></dd>`).join('');
$('#bullets').innerHTML = R.bullets.map((b) => `<li>${esc(b.text)} ${badge(b.checked)}${srcLink(b.src, b.where)}</li>`).join('');
$('#process').innerHTML = R.process.map((p) => `<li><a href="${esc(p.src)}" target="_blank" rel="noopener">${esc(p.text)}</a></li>`).join('');
$('#money').textContent = R.money;
$('#clerklink').href = R.house_vote_src;

// ---------- Riders ----------
$('#riders').innerHTML = R.riders.map((r) => `
  <div class="rider">
    <h3>${esc(r.title)} ${badge(r.checked)}</h3>
    <p>${esc(r.text)}${srcLink(r.src, r.where)}</p>
    <div class="vote" data-item="${esc(r.id)}"></div>
    <div class="tally" data-tally="${esc(r.id)}"></div>
  </div>`).join('');

// ---------- Voting ----------
document.querySelectorAll('.vote').forEach((box) => {
  const item = box.dataset.item;
  box.setAttribute('role', 'group');
  box.innerHTML = ['yea', 'nay', 'unsure'].map((c) => `<button type="button" data-c="${c}" aria-pressed="${myVotes[item] === c}">${LABEL[c]}</button>`).join('');
  box.addEventListener('click', async (e) => {
    const c = e.target.closest('button')?.dataset.c; if (!c) return;
    myVotes[item] = c; localStorage.setItem('votes:' + R.id, JSON.stringify(myVotes));
    box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.c === c));
    refreshShare(); renderZip();
    try {
      const res = await fetch('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bill: R.id, item, choice: c, sid, zip: zip || undefined }) });
      if (res.ok) renderTallies(await res.json());
    } catch { /* offline: vote is still saved in this browser */ }
  });
});

function renderTallies(t) {
  document.querySelectorAll('[data-tally]').forEach((el) => {
    const item = el.dataset.tally, v = t[item];
    if (!myVotes[item] || !v) { el.innerHTML = ''; return; }
    const n = v.yea + v.nay + v.unsure, pct = (x) => Math.round((x / n) * 100);
    el.innerHTML = `Visitors so far (${n}): ${pct(v.yea)}% Yea · ${pct(v.nay)}% Nay · ${pct(v.unsure)}% Unsure
      <div class="bar"><span style="width:${pct(v.yea)}%"></span><span style="width:${pct(v.nay)}%"></span><span style="width:${pct(v.unsure)}%"></span></div>`;
  });
}
fetch('/api/tally?bill=' + R.id).then((r) => r.ok ? r.json() : {}).then(renderTallies).catch(() => {});

// ---------- ZIP lookup ----------
let members = null;
async function lookup(z) {
  members ??= await (await fetch('data/members.json')).json();
  const res = await fetch(`data/zip-${z.slice(0, 3)}.json`);
  const table = res.ok ? await res.json() : {};
  return table[z] || null;
}
function memberRow(m, role) {
  const cls = m.v === 'Yea' || m.v === 'Nay' ? m.v : 'other';
  return `<div class="member"><div>${esc(m.n)} (${esc(m.p)})<small>${esc(role)}</small></div><span class="pill ${cls}">${esc(m.v)}</span></div>`;
}
async function renderZip() {
  const out = $('#zipresult');
  if (!zip) { out.innerHTML = ''; return; }
  const districts = await lookup(zip);
  if (!districts) { out.innerHTML = `<p class="err">We couldn't find ZIP ${esc(zip)}. Some ZIP codes used only for PO boxes or businesses aren't in Census data. Try your home ZIP.</p>`; return; }
  const mine = myVotes.bill ? `<div class="you">You: <b>${LABEL[myVotes.bill]}</b> on the whole bill</div>` : '<div class="you">Vote above to see your vote next to theirs.</div>';
  const split = districts.length > 1 ? `<p class="hint">ZIP ${esc(zip)} crosses ${districts.length} House districts, so we show each member. Your address decides which one is yours.</p>` : '';
  const house = districts.map((d) => {
    const m = members.house[d];
    const [st, n] = d.split('-'); const label = n === '0' ? `${st} at-large` : `${st} district ${n}`;
    return m ? memberRow(m, `House, ${label}`) : memberRow({ n: 'Seat vacant at the time of the vote', p: '-', v: 'No vote' }, `House, ${label}`);
  }).join('');
  const states = [...new Set(districts.map((d) => d.split('-')[0]))];
  const sen = states.flatMap((s) => (members.senate[s] || []).map((m) => memberRow(m, `Senate, ${s}`))).join('');
  out.innerHTML = mine + split + house + sen;
}
$('#zipform').addEventListener('submit', (e) => {
  e.preventDefault();
  const z = $('#zip').value.trim();
  if (!/^\d{5}$/.test(z)) return;
  zip = z; localStorage.setItem('zip', z);
  fetch('/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'zip_lookup', bill: R.id, sid }) }).catch(() => {});
  renderZip();
});
if (zip) { $('#zip').value = zip; renderZip(); }

// ---------- Share image ----------
function refreshShare() {
  const b = $('#sharebtn');
  b.disabled = !myVotes.bill;
  b.textContent = myVotes.bill ? 'Make my receipt image' : 'Vote first to make your image';
}
refreshShare();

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
  ctx.fillStyle = '#eef1f4'; ctx.fillRect(0, 0, W, W);
  ctx.fillStyle = '#fffdf7'; ctx.fillRect(60, 60, W - 120, W - 120);
  ctx.fillStyle = '#1b1f23'; ctx.textBaseline = 'top';
  ctx.font = '600 30px system-ui, sans-serif'; ctx.fillStyle = '#5b6470';
  ctx.fillText('BILL RECEIPT', P + 20, P + 20);
  ctx.fillStyle = '#1b1f23'; ctx.font = '700 64px system-ui, sans-serif';
  let y = wrap(ctx, R.title, P + 20, P + 70, W - 2 * P - 40, 72);
  ctx.font = '36px system-ui, sans-serif'; ctx.fillStyle = '#5b6470';
  y = wrap(ctx, R.subtitle, P + 20, y + 4, W - 2 * P - 40, 44);
  ctx.setLineDash([14, 10]); ctx.strokeStyle = '#c5cad1'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(60, y + 30); ctx.lineTo(W - 60, y + 30); ctx.stroke(); ctx.setLineDash([]);
  y += 80;
  const col = { yea: '#15803d', nay: '#b91c1c', unsure: '#6b7280' };
  const line = (label, value, color) => {
    ctx.font = '40px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#1b1f23'; ctx.fillText(label, P + 20, y);
    ctx.font = '700 40px ui-monospace, Menlo, monospace'; ctx.fillStyle = color;
    const w = ctx.measureText(value).width; ctx.fillText(value, W - P - 20 - w, y); y += 70;
  };
  line('MY VOTE', LABEL[myVotes.bill].toUpperCase(), col[myVotes.bill]);
  line('HOUSE', 'PASSED 344-74', '#1b1f23');
  line('SENATE', 'NOT YET VOTED', '#6b7280');
  const riderVotes = R.riders.filter((r) => myVotes[r.id]).slice(0, 5);
  if (riderVotes.length) {
    ctx.font = '600 26px system-ui, sans-serif'; ctx.fillStyle = '#5b6470';
    ctx.fillText('MY VOTES ON THE PARTS INSIDE IT', P + 20, y + 10); y += 56;
    for (const r of riderVotes) {
      ctx.font = '30px system-ui, sans-serif'; ctx.fillStyle = '#1b1f23';
      let t = r.title; while (ctx.measureText(t).width > W - 2 * P - 220) t = t.slice(0, -2);
      ctx.fillText(t === r.title ? t : t + '…', P + 20, y);
      ctx.font = '700 30px ui-monospace, Menlo, monospace'; ctx.fillStyle = col[myVotes[r.id]];
      const v = LABEL[myVotes[r.id]].toUpperCase(); ctx.fillText(v, W - P - 20 - ctx.measureText(v).width, y); y += 46;
    }
  }
  ctx.font = '24px system-ui, sans-serif'; ctx.fillStyle = '#5b6470';
  ctx.fillText('Source: House Clerk roll call 343, Dec 9, 2026 (clerk.house.gov)', P + 20, W - P - 70);
  ctx.fillText('Vote on it yourself: ' + location.host, P + 20, W - P - 36);
  return c;
}
$('#sharebtn').addEventListener('click', async () => {
  const c = drawShare();
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const file = new File([blob], 'bill-receipt.png', { type: 'image/png' });
  fetch('/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'share', bill: R.id, sid }) }).catch(() => {});
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'My bill receipt', url: location.href }); return; } catch { /* cancelled */ }
  }
  const img = $('#shareimg'); img.src = URL.createObjectURL(blob); img.hidden = false;
  const a = document.createElement('a'); a.href = img.src; a.download = 'bill-receipt.png'; a.click();
});

// ---------- Signup and pre-order ----------
$('#signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#signupmsg');
  const res = await fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: $('#email').value }) }).catch(() => null);
  msg.hidden = false; msg.className = res?.ok ? 'ok' : 'err';
  msg.textContent = res?.ok ? "You're on the list." : 'Something went wrong. Please try again.';
});
$('#preorder').addEventListener('click', () => {
  $('#preordermsg').hidden = false;
  fetch('/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'preorder_click', bill: R.id, sid }) }).catch(() => {});
});
