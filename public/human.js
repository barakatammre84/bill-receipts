// Cloudflare Turnstile bot check. Runs only when the site has a Turnstile key set up.
// Each browser passes it once, before its first vote; most people never see a puzzle.
let cfg = null;
let ready = null;
async function load() {
  cfg ??= await fetch('/api/config').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  if (!cfg.turnstile) return null;
  ready ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true; s.onload = () => resolve(window.turnstile); s.onerror = reject;
    document.head.appendChild(s);
  });
  return ready;
}

// Resolves with a one-time token, or null when the check is switched off.
export async function humanToken() {
  const ts = await load().catch(() => null);
  if (!ts) return null;
  let box = document.getElementById('humancheck');
  if (!box) { box = document.createElement('div'); box.id = 'humancheck'; box.className = 'humancheck'; document.body.appendChild(box); }
  box.innerHTML = '';
  return new Promise((resolve) => {
    ts.render(box, {
      sitekey: cfg.turnstile,
      appearance: 'interaction-only',
      callback: (t) => { box.innerHTML = ''; resolve(t); },
      'error-callback': () => resolve(null),
      'timeout-callback': () => resolve(null),
    });
  });
}
