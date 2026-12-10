// Find someone's congressional district from a ZIP code or a street address.
// ZIP codes are looked up in files on this site. A street address goes to /api/district, which asks the
// U.S. Census Bureau's free geocoder and saves nothing. On this device we keep only the ZIP and district.
const zipTable = {};
async function fromZip(zip) {
  const k = zip.slice(0, 3);
  if (!zipTable[k]) {
    const res = await fetch(`/data/zip-${k}.json`);
    zipTable[k] = res.ok ? await res.json() : {};
  }
  return zipTable[k][zip] || null;
}

export const looksLikeZip = (s) => /^\d{5}$/.test(s.trim());

// Returns { districts: ['TX-37'], zip, exact, matched } or { error } with a message for the person.
export async function findDistricts(input) {
  const text = input.replace(/\s+/g, ' ').trim();
  if (looksLikeZip(text)) {
    const d = await fromZip(text);
    if (!d) return { error: `We couldn't find ZIP ${text}. PO box and business ZIP codes aren't in Census data. Try your street address instead.` };
    return remember({ districts: d, zip: text, exact: d.length === 1 });
  }
  if (text.length < 8 || !/\d/.test(text) || !/[a-z]/i.test(text)) {
    return { error: 'Type your ZIP code, or your street address with city and state (for example: 100 Main St, Springfield, IL).' };
  }
  let r = null;
  try {
    const res = await fetch('/api/district', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: text }) });
    r = res.ok ? await res.json() : null;
  } catch { r = null; }
  if (r?.found) return remember({ districts: [r.district], zip: r.zip, exact: true, matched: r.matched });
  // Fall back to the ZIP code inside the address, if there is one.
  const zipInText = text.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];
  if (zipInText) {
    const d = await fromZip(zipInText);
    if (d) return remember({ districts: d, zip: zipInText, exact: d.length === 1, note: r ? 'We couldn\'t match that exact address, so this uses your ZIP code.' : 'The address lookup is busy right now, so this uses your ZIP code.' });
  }
  return { error: r ? 'We couldn\'t find that address. Check the spelling and add your city and state, or ZIP code.' : 'The address lookup is busy right now. Try your ZIP code, or try again in a minute.' };
}

function remember(r) {
  if (r.zip) localStorage.setItem('zip', r.zip);
  if (r.exact) localStorage.setItem('district', JSON.stringify({ zip: r.zip, d: r.districts[0] }));
  else localStorage.removeItem('district');
  return r;
}

// What we found last time on this device, if anything.
export async function savedDistricts() {
  const zip = localStorage.getItem('zip');
  if (!zip) return null;
  try {
    const exact = JSON.parse(localStorage.getItem('district') || 'null');
    if (exact?.zip === zip && exact.d) return { districts: [exact.d], zip, exact: true };
  } catch { /* ignore */ }
  const d = await fromZip(zip);
  return d ? { districts: d, zip, exact: d.length === 1 } : null;
}

// The small "which one is yours?" form shown when a ZIP code covers more than one district.
export function splitPrompt(n) {
  return `<form class="card splitform">
    <label for="splitaddr">Your ZIP code is split between ${n} House districts. Type your street address to find yours.</label>
    <div class="row"><input id="splitaddr" autocomplete="street-address" placeholder="Street address, city, state" required>
    <button type="submit" class="btn primary small">Find mine</button></div>
    <p class="err" hidden></p>
    <p class="fine">Your address goes to the U.S. Census Bureau's free lookup to find your district. We don't save it. You can also <a href="https://ziplook.house.gov/" target="_blank" rel="noopener">confirm your district on house.gov</a>.</p>
  </form>`;
}
export function wireSplitPrompt(root, zip, onFound) {
  const form = root.querySelector('.splitform'); if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = form.querySelector('.err');
    const addr = form.querySelector('input').value;
    const r = await findDistricts(/\b\d{5}\b/.test(addr) ? addr : `${addr} ${zip}`);
    if (r.error) { err.textContent = r.error; err.hidden = false; return; }
    err.hidden = true;
    onFound(r);
  });
}
