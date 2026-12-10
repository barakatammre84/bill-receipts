// "Who lives here": family facts for each congressional district, next to the national figure.
// Data: /data/engine/district-family.json (Census Bureau American Community Survey, written by the fact engine).
// Facts only: no rankings, and no claims about what any vote did to these numbers.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const pct = (n) => `${n}%`;

// [field, label, format]
export const FACTS = [
  ['median_income', 'Typical household income (median)', usd],
  ['poverty_pct', 'People below the poverty line', pct],
  ['snap_pct', 'Households getting food help (SNAP)', pct],
  ['social_security_pct', 'Households getting Social Security', pct],
  ['veterans_pct', 'Adults who are veterans', pct],
  ['uninsured_pct', 'People without health insurance', pct],
  ['owners_pct', 'Households that own their home', pct],
  ['median_rent', 'Typical monthly rent (median)', usd],
  ['rent_over_half_income_pct', 'Renter households paying half their income or more in rent', pct],
];

/** "IL-1" or "IL-01" → the Census key ("IL-01"; at-large seats are "-00", DC and territories "-98"). */
export function districtKey(d, all) {
  const [st, n] = String(d).split('-');
  if (n === '0' || n === '00') return [`${st}-00`, `${st}-98`].find((k) => all[k]) || null;
  const k = `${st}-${String(n).padStart(2, '0')}`;
  return all[k] ? k : null;
}

export function districtFamilyHtml(districts, D) {
  if (!D?.districts || !districts?.length) return '';
  const blocks = districts.map((d) => {
    const key = districtKey(d, D.districts);
    if (!key) return '';
    const x = D.districts[key], N = D.nation || {};
    const [st, n] = key.split('-');
    const where = n === '00' || n === '98' ? `${st} (whole state)` : `${st} district ${Number(n)}`;
    const rows = FACTS.filter(([f]) => x[f] != null).map(([f, label, fmt]) =>
      `<tr><th scope="row">${esc(label)}</th><td>${fmt(x[f])}</td><td class="fine">${N[f] != null ? fmt(N[f]) : ''}</td></tr>`).join('');
    if (!rows) return '';
    return `<h3>${esc(where)}${x.population ? ` <small class="fine">· about ${Math.round(x.population / 1000).toLocaleString('en-US')},000 people</small>` : ''}</h3>
      <table class="fam"><thead><tr><th></th><th>Here</th><th>U.S.</th></tr></thead><tbody>${rows}</tbody></table>`;
  }).join('');
  if (!blocks) return '';
  return `<section class="card district-family"><p class="kicker">Who lives here</p>
    <p class="fine">Families in your district, so you can see who the programs on each bill reach. ${esc(D.year)} survey estimates from the Census Bureau.</p>
    ${blocks}
    <p class="fine">American Community Survey ${esc(D.year)} 1-year estimates. Survey figures have a margin of error, and a blank means too few people answered to report it. Districts follow the lines in place for the 119th Congress. <a class="src" href="${esc(D.source?.src)}" target="_blank" rel="noopener">Census Bureau</a></p></section>`;
}

let cache = null;
export const getDistrictFamily = () => (cache ??= fetch('/data/engine/district-family.json').then((r) => (r.ok ? r.json() : null)).catch(() => null));
