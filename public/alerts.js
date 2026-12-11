// Turn on phone/browser alerts and the weekly email. Used by /alerts, the report card and the home page.
// We send the server only what it needs to name your own lawmakers: your state and House district.
import { findDistricts, savedDistricts } from '/district.js';

const post = (path, data) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const sid = () => localStorage.getItem('sid') || '';
export const track = (name) => post('/api/event', { name, sid: sid() }).catch(() => {});

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

// 'ok' | 'ios-install' (iPhone: add to Home Screen first) | 'unsupported' | 'blocked'
export function pushSupport() {
  if (!('serviceWorker' in navigator)) return 'unsupported';
  if (!('PushManager' in window) || !('Notification' in window)) return isIos() && !installed() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return 'ok';
}

export async function pushIsOn() {
  if (pushSupport() !== 'ok') return false;
  const reg = await navigator.serviceWorker.getRegistration();
  return Boolean(await reg?.pushManager.getSubscription());
}

// The district we can use: { state, district } or { choices: ['IL-1','IL-6'] } when a ZIP spans districts.
export async function myDistrict() {
  const r = await savedDistricts();
  if (!r) return null;
  if (r.districts.length > 1) return { choices: r.districts };
  return parse(r.districts[0]);
}
export const parse = (d) => { const [state, n] = String(d).split('-'); return { state, district: Number(n) }; };
export async function districtFrom(input) {
  const r = await findDistricts(input);
  if (r.error) return { error: r.error };
  return r.districts.length > 1 ? { choices: r.districts } : parse(r.districts[0]);
}

const b64ToBytes = (s) => {
  const raw = atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export async function turnOnPush(d) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return { error: 'Alerts are blocked for this site. You can allow them in your browser or phone settings.' };
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;
  const { key } = await fetch('/api/push/key').then((r) => r.json());
  let sub = await reg.pushManager.getSubscription();
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  const res = await post('/api/push/subscribe', { endpoint: sub.endpoint, state: d.state, district: d.district });
  if (!res.ok) return { error: 'Something went wrong. Please try again in a minute.' };
  track('alerts_push_on');
  return { ok: true };
}

export async function turnOffPush() {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) { await post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
}

export async function emailSignup(email, d) {
  const res = await post('/api/subscribe', { email, state: d.state, district: d.district }).catch(() => null);
  if (!res) return { error: 'Something went wrong. Please try again.' };
  if (res.status === 429) return { error: 'Too many tries. Please wait a minute.' };
  const b = await res.json().catch(() => ({}));
  if (!res.ok) return { error: b.error === 'bad email' ? 'That email address doesn\'t look right.' : 'Something went wrong. Please try again.' };
  track('alerts_email');
  return {
    ok: true,
    message: b.status === 'already' ? "You're already getting the weekly email."
      : b.status === 'check' ? 'Almost done: check your inbox and tap the link to confirm.'
      : "You're on the list. We'll send a confirmation email when the weekly email starts.",
  };
}

export const IOS_STEPS = 'On iPhone and iPad, alerts work once Our Civics is on your Home Screen: tap the Share button, choose "Add to Home Screen", open Our Civics from there, and turn alerts on.';

// ---------- The "Get a heads-up" card ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const label = (d) => `${d.state}-${d.district === 0 ? 'At large' : d.district}`;

export async function mountAlerts(root, { heading = 'Get a heads-up when your lawmakers vote' } = {}) {
  let d = await myDistrict();
  const render = async () => {
    const support = pushSupport();
    const on = await pushIsOn().catch(() => false);
    let where = '';
    if (!d) where = `<form class="al-zip"><label for="al-zip">First, your ZIP code, so we know who your lawmakers are</label>
      <div class="row"><input id="al-zip" inputmode="numeric" autocomplete="postal-code" placeholder="ZIP code" required><button class="btn primary small">Next</button></div><p class="err" hidden></p></form>`;
    else if (d.choices) where = `<p>Your ZIP code covers more than one House district. Which is yours?</p><div class="row wrap">${d.choices.map((c) => `<button type="button" class="chipbtn al-pick" data-d="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      <p class="fine">Not sure? <a href="https://ziplook.house.gov/" target="_blank" rel="noopener">Check on house.gov</a>.</p>`;
    const ready = d && !d.choices;
    root.innerHTML = `<div class="card alerts">
      <h2>${esc(heading)}</h2>
      <p class="hint">When your representative or senators vote on a bill, we'll tell you how they voted, so you can say whether you agree. At most one alert a day, never overnight.</p>
      ${where}
      ${ready ? `<p class="fine">For ${esc(label(d))}. <button type="button" class="link al-change">Change</button></p>
      <div class="al-push">${
        on ? '<p class="ok"><b>Alerts are on.</b></p><button type="button" class="link al-off">Turn alerts off</button>'
        : support === 'ok' ? '<button type="button" class="btn primary al-on">Turn on alerts</button>'
        : support === 'ios-install' ? `<p class="notice">${esc(IOS_STEPS)}</p>`
        : support === 'blocked' ? '<p class="hint">Alerts are blocked for this site in your browser settings. The weekly email below works everywhere.</p>'
        : '<p class="hint">This browser can\'t show alerts. The weekly email below works everywhere.</p>'}
        <p class="err al-err" hidden></p></div>
      <form class="al-email">
        <label for="al-email">Or get one short email a week (nothing on quiet weeks)</label>
        <div class="row"><input id="al-email" type="email" autocomplete="email" placeholder="Your email" required><button class="btn outline small">Email me</button></div>
        <p class="al-msg" hidden></p>
      </form>` : ''}
      <p class="fine">We keep only your state and district (to name your lawmakers) and your email or this browser's alert address. Never your ZIP code, your name or how you voted. Stop any time.</p>
    </div>`;
    root.querySelector('.al-zip')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await districtFrom(root.querySelector('#al-zip').value);
      if (r.error) { const er = root.querySelector('.al-zip .err'); er.textContent = r.error; er.hidden = false; return; }
      d = r; render();
    });
    root.querySelectorAll('.al-pick').forEach((b) => b.addEventListener('click', () => {
      d = parse(b.dataset.d);
      localStorage.setItem('district', JSON.stringify({ zip: localStorage.getItem('zip'), d: b.dataset.d }));
      render();
    }));
    root.querySelector('.al-change')?.addEventListener('click', () => { d = null; render(); });
    root.querySelector('.al-on')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      const r = await turnOnPush(d).catch(() => ({ error: 'Something went wrong. Please try again.' }));
      if (r.error) { const er = root.querySelector('.al-err'); er.textContent = r.error; er.hidden = false; e.target.disabled = false; return; }
      render();
    });
    root.querySelector('.al-off')?.addEventListener('click', async () => { await turnOffPush().catch(() => {}); render(); });
    root.querySelector('.al-email')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = root.querySelector('.al-msg');
      const r = await emailSignup(root.querySelector('#al-email').value, d);
      msg.hidden = false; msg.className = `al-msg ${r.ok ? 'ok' : 'err'}`; msg.textContent = r.ok ? r.message : r.error;
    });
  };
  await render();
}
