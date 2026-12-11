// Payday receipt: what this paycheck paid in federal taxes, where that money goes, and what Congress did since the
// last payday. Everything typed here stays on this device (localStorage 'payday:v1'). Only an optional payday
// reminder date and how often is sent to the server, and only if the person turns on payday alerts.
import { paycheckTaxes, previousPayday, nextPayday, paydayCalendar, EVERY_WORDS } from '/payday-math.js';
import { taxReceipt } from '/your-dollar-math.js';
import { savedDistricts } from '/district.js';
import { getRecord } from '/record-store.js';
import { pushIsOn, pushSupport, mountAlerts, IOS_STEPS } from '/alerts.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (el) => Number(String(el.value).replace(/[^0-9.]/g, '')) || 0;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : ''; };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const sid = localStorage.getItem('sid') || (() => { const x = crypto.randomUUID(); localStorage.setItem('sid', x); return x; })();
const post = (p, d) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) });
const track = (name) => post('/api/event', { name, sid }).catch(() => {});

const B = await (await fetch('/data/budget-fy2026.json')).json();
// Newest Treasury totals from the fact engine, same as /your-dollar.
const L = await fetch('/data/engine/federal-budget.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (L?.final && L.final.fiscal_year >= B.fiscal_year) {
  const f = L.final;
  for (const x of [...B.spending, ...B.spending_negative]) if (f.functions[x.id] != null) x.amount = f.functions[x.id];
  B.spending.sort((a, b) => b.amount - a.amount);
  B.totals = { ...B.totals, outlays: f.outlays, receipts: f.receipts, deficit: f.deficit };
}
const T = B.taxes_2026;

const SAMPLE = { every: 'biweekly', gross: 2400, status: 'single', kids: 0, last: previousPayday(today(), 'biweekly') };
let saved = null;
try { saved = JSON.parse(localStorage.getItem('payday:v1') || 'null'); } catch { /* ignore */ }

function fill(v) {
  $('#every').value = v.every; $('#gross').value = v.gross ? Number(v.gross).toLocaleString('en-US') : '';
  $('#status').value = v.status; $('#kids').value = v.kids; $('#last').value = v.last || today();
}
const read = () => ({ every: $('#every').value, gross: num($('#gross')), status: $('#status').value, kids: Math.min(20, num($('#kids'))), last: $('#last').value || today() });

// Plain sentence for each line of the paycheck, so nobody needs to know the jargon.
const LINES = (x) => [
  ['Federal income tax (estimate)', x.income_tax, 'Goes to the U.S. Treasury. It pays for most of what the government does, from defense and veterans to interest on the national debt.'],
  ['Social Security tax (6.2%)', x.social_security, `Goes to the Social Security trust fund, which pays today's retirees, disabled workers and survivors. It stops on pay above $${T.social_security.wage_cap.toLocaleString('en-US')} a year.`],
  ['Medicare tax (1.45%)', x.medicare, 'Goes to Medicare\'s hospital insurance fund, which pays hospital stays for people 65 and older.'],
];

function render() {
  const v = read();
  const box = $('#result');
  if (!v.gross) { box.hidden = true; return; }
  box.hidden = false;
  const x = paycheckTaxes(T, v);
  const remember = $('#remember').checked;
  if (remember) {
    localStorage.setItem('payday:v1', JSON.stringify(v));
    // Lets "Could become law" show your share of a bill's cost (could-become-law.js).
    localStorage.setItem('yd:taxes', JSON.stringify({ total: Math.round(x.total * x.periods), receipts_billions: B.totals.receipts, fy: B.fiscal_year }));
  } else localStorage.removeItem('payday:v1');

  $('#taxlines').innerHTML = `<div class="head">THIS PAYCHECK · ${esc(EVERY_WORDS[v.every].toUpperCase())}</div>
    <div class="line"><span>Pay before taxes</span><span>${usd(x.gross)}</span></div>
    ${LINES(x).map(([n, a, why]) => `<details class="rline"><summary class="line"><span>${esc(n)}<small>Tap for where it goes</small></span><span>${usd(a)}</span></summary><p class="rdetail">${esc(why)}</p></details>`).join('')}
    <div class="line total"><span>FEDERAL TAXES THIS PAYCHECK</span><span>${usd(x.total)}</span></div>
    <p class="fine">About $${Math.round(x.total * x.periods).toLocaleString('en-US')} a year. State and local taxes, health insurance and retirement savings aren't included.</p>`;

  // Where this paycheck's federal income tax goes, using the same split as /your-dollar.
  const r = taxReceipt(B, { income_tax: x.income_tax * 100, social_security: 0, medicare: 0 }); // in cents, for small paychecks
  const top = r.income.slice(0, 5);
  const ratio = B.totals.outlays / B.totals.receipts;
  $('#where').innerHTML = x.income_tax > 0
    ? `<h2>Your ${usd(x.income_tax)} of income tax, split the way the government spends</h2>
      <div class="receipt">${top.map((l) => `<div class="line"><span>${esc(l.name)}</span><span>${usd(l.amount / 100)}</span></div>`).join('')}
      <div class="line"><span>Everything else</span><span>${usd((r.income.slice(5).reduce((s, l) => s + l.amount, 0)) / 100)}</span></div></div>
      <p class="hint">For every $1 the government collected, it spent about $${ratio.toFixed(2)}. The difference is borrowed. <a href="/your-dollar">See the full receipt</a></p>`
    : '<p class="hint">At this pay, the estimate shows no federal income tax, after the standard deduction and child credit. You still pay Social Security and Medicare tax.</p>';

  const since = v.last <= today() ? v.last : previousPayday(v.last, v.every);
  loadSince(since).catch(() => {});
  $('#next').textContent = `Your next payday: ${day(nextPayday(v.last, v.every))}.`;
}

// ---------- What Congress did since your last payday ----------
let sinceShown = null;
async function loadSince(since) {
  if (sinceShown === since) return;
  sinceShown = since;
  const out = $('#since');
  out.innerHTML = `<h2>Since your last payday (${esc(day(since))})</h2><p class="hint">Loading...</p>`;
  const [D, dist] = await Promise.all([
    fetch('/data/engine/could-become-law.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    savedDistricts(),
  ]);
  const passed = (D?.bills || []).filter((b) => [b.recorded_passage?.house, b.recorded_passage?.senate].some((d) => d && d.slice(0, 10) >= since));
  const money = passed.filter((b) => b.family || b.price).slice(0, 4);
  let lawHtml = '';
  if (dist?.districts?.length === 1) {
    const [st, n] = dist.districts[0].split('-');
    const L2 = await fetch(`/api/lawmakers?state=${st}&district=${n}&since=${since}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const main = (L2?.votes || []).filter((v) => /pass|suspend|concur|conference report/i.test(v.question || ''));
    const done = new Set(getRecord().map((r) => r.id));
    const open = main.filter((v) => !done.has(v.vote_id)).length;
    lawHtml = main.length
      ? `<p><b>Your lawmakers cast ${main.length} vote${main.length === 1 ? '' : 's'} on bills.</b> ${open ? `${open} ${open === 1 ? 'is' : 'are'} waiting for your Yes or No.` : 'You weighed in on all of them.'}</p>
        <a class="btn primary" href="/record">${open ? 'Weigh in on my report card' : 'See my report card'}</a>`
      : '<p class="hint">Your lawmakers had no recorded votes on bills in that time.</p>';
  } else {
    lawHtml = '<p class="hint"><a href="/#week">Add your ZIP code</a> to see how your own lawmakers voted since payday.</p>';
  }
  out.innerHTML = `<h2>Since your last payday (${esc(day(since))})</h2>
    ${lawHtml}
    ${money.length ? `<h3>Bills that passed and touch family money</h3>${money.map((b) => `<div class="card">
      <b>${esc(b.label)}: ${esc(b.title)}</b>
      <p class="fine">${esc(b.status_label || '')}${b.next ? `. ${esc(b.next)}` : ''}</p>
      ${b.family ? `<p class="fine"><b>Touches:</b> ${esc(b.family)}</p>` : ''}
      ${b.price ? `<p class="fine"><b>Cost:</b> ${esc(b.price.headline)} ${esc(b.price.what)} (${esc(b.price.period)}). <a href="${esc(b.price.source?.src)}" target="_blank" rel="noopener">CBO</a></p>` : ''}
    </div>`).join('')}<p class="hint"><a href="/#couldlaw">See every bill that could become law</a></p>` : ''}`;
}

// ---------- Payday reminder ----------
async function renderRemind() {
  const v = read();
  const box = $('#remind');
  const on = await pushIsOn().catch(() => false);
  const support = pushSupport();
  box.innerHTML = `<h2>Get your receipt every payday</h2>
    <p class="hint">A reminder on payday morning that opens this page with your numbers. Your pay amount never leaves this device.</p>
    ${on ? '<button type="button" class="btn primary" id="paypush">Remind me with a phone alert</button>'
      : support === 'ios-install' ? `<p class="notice">${esc(IOS_STEPS)}</p>`
      : support === 'ok' ? '<p class="hint">Turn on alerts first (below), then come back to add payday.</p>' : ''}
    <button type="button" class="btn outline" id="paycal">Add to my calendar instead</button>
    <p class="al-msg" id="paymsg" hidden></p>
    <p class="fine">The phone alert sends us only your next payday date and how often you're paid, never how much. The calendar reminder never reaches us at all.</p>`;
  $('#paypush')?.addEventListener('click', async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    const res = sub ? await post('/api/push/payday', { endpoint: sub.endpoint, next: nextPayday(v.last, v.every), every: v.every }).catch(() => null) : null;
    const m = $('#paymsg'); m.hidden = false;
    m.className = `al-msg ${res?.ok ? 'ok' : 'err'}`;
    m.textContent = res?.ok ? `Done. Your next payday alert comes ${day(nextPayday(v.last, v.every))} in the morning.` : 'Something went wrong. Please try again.';
    if (res?.ok) track('payday_alert_on');
  });
  $('#paycal').addEventListener('click', () => {
    const ics = paydayCalendar(nextPayday(v.last, v.every), v.every, `${location.origin}/payday?utm_source=calendar`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
    a.download = 'our-civics-payday.ics'; a.click();
    track('payday_calendar');
  });
}

$('#sample').addEventListener('click', () => { fill(SAMPLE); $('#remember').checked = false; render(); renderRemind(); track('payday_sample'); });
$('#payform').addEventListener('input', () => { render(); });
$('#payform').addEventListener('change', () => { renderRemind(); });
$('#payform').addEventListener('submit', (e) => e.preventDefault());

fill(saved || { ...SAMPLE, gross: 0 });
$('#remember').checked = Boolean(saved) || !localStorage.getItem('payday:asked');
localStorage.setItem('payday:asked', '1');
render();
renderRemind();
mountAlerts($('#alerts')).catch(() => {});
track('payday_view');
