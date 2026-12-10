// Home page: the featured receipt card, email signup and visit tracking.
// The weekly list and the ZIP lookup come from week.js.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sid = localStorage.getItem('sid') || (() => { const s = crypto.randomUUID(); localStorage.setItem('sid', s); return s; })();
const post = (path, data) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const track = (name) => post('/api/event', { name, sid }).catch(() => {});

// Featured receipt: title and status come straight from the receipt file, so they never drift.
fetch('/data/receipt.json').then((r) => r.json()).then((R) => {
  $('#f-title').textContent = R.title;
  $('#f-sub').textContent = R.subtitle || '';
  $('#f-status').innerHTML = (R.status || [])
    .filter((s) => s.label === 'House' || s.label === 'Senate')
    .map((s) => `<span><b>${esc(s.label)}:</b> ${esc(s.value)}</span>`).join('');
  if (R.as_of_label) $('#f-asof').textContent = `Receipt last checked ${R.as_of_label}.`;
}).catch(() => {});

$('#signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#signupmsg');
  const res = await post('/api/signup', { email: $('#email').value }).catch(() => null);
  msg.hidden = false; msg.className = res?.ok ? 'ok' : 'err';
  msg.textContent = res?.ok ? "You're on the list. We'll email you when it's ready." : 'Something went wrong. Please try again.';
});

track('screen_home');
{
  const u = new URLSearchParams(location.search).get('utm_source');
  if (u && !sessionStorage.getItem('src')) {
    const s = ['x', 'bluesky', 'reddit', 'creator', 'email'].includes(u) ? u : 'other';
    sessionStorage.setItem('src', s);
    track('from_' + s);
  }
}
