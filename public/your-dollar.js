// "Where your federal taxes went": a personal taxpayer receipt. All math runs on this device (your-dollar-math.js).
import { estimateTaxes, taxReceipt } from '/your-dollar-math.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const num = (el) => Number(String(el.value).replace(/[^0-9.]/g, '')) || 0;
const LABELS = { cbo: 'CBO estimate', official_record: 'Official record' };
const chip = (s) => `<a class="src tag tag-${esc(s.label)}" href="${esc(s.src)}" target="_blank" rel="noopener">${esc(s.where || LABELS[s.label] || 'Source')}</a>`;

const B = await (await fetch('/data/budget-fy2026.json')).json();
// Newer official numbers, fetched from the U.S. Treasury by the fact engine (public/data/engine/federal-budget.json).
// If that file is missing or older, the hand-checked file above is used as is.
const L = await fetch('/data/engine/federal-budget.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
const fmtDate = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
if (L?.final && L.final.fiscal_year >= B.fiscal_year) {
  const f = L.final, fy = f.fiscal_year;
  B.fiscal_year = fy;
  B.period = `October 1, ${fy - 1} to September 30, ${fy}`;
  for (const x of [...B.spending, ...B.spending_negative]) if (f.functions[x.id] != null) x.amount = f.functions[x.id];
  B.spending.sort((a, b) => b.amount - a.amount);
  B.totals = { ...B.totals, outlays: f.outlays, receipts: f.receipts, deficit: f.deficit, sources: [f.source, ...B.totals.sources.filter((s) => s.label !== 'official_record')] };
  B.spending_sources = [f.source, ...B.spending_sources.filter((s) => !/treasury/i.test(s.where))];
  B.live = true;
}
if (L?.debt) B.debt_held_by_public = { amount: L.debt.held_by_public.toFixed(2), as_of: L.debt.record_date, sources: [L.debt.source] };
let mode = 'estimate', track = 'income';

$('#period').textContent = `Budget year ${B.fiscal_year} (${B.period}). Official figures from the U.S. Treasury, CBO and the IRS.` + (B.live ? ` Spending and debt numbers update automatically from the Treasury (last checked ${fmtDate(L.budget_checked_on)}).` : '');
$('#sources').innerHTML = [...B.spending_sources, ...B.taxes_2026.sources].map(chip).join(' ') + ` <span class="checked-on">Checked ${new Date(B.checked_on + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</span>`;
const t = B.totals;
$('#votedon').innerHTML = `<p><b>Does Congress vote on all of this every year?</b> No. Social Security, Medicare and Medicaid are paid under standing law unless Congress changes it. Interest must be paid. Defense and much of "everything else" are set by yearly funding bills, like the ones on our bill receipts.</p>`;

function taxes() {
  if (mode === 'known') return { income_tax: num($('#k-income')), social_security: num($('#k-ss')), medicare: num($('#k-med')) };
  return estimateTaxes(B.taxes_2026, { status: $('#status').value, wages1: num($('#wages1')), wages2: num($('#wages2')), kids: Math.min(20, num($('#kids'))) });
}

// Foreign aid by country (ForeignAssistance.gov), refreshed daily by the fact engine.
const AID = await fetch('/data/engine/foreign-aid.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
const bn = (n) => (Math.abs(n) >= 1e9 ? `$${(n / 1e9).toFixed(2)} billion` : `$${Math.round(n / 1e6).toLocaleString('en-US')} million`);
const POP = 341_800_000; // Census Bureau, Vintage 2025
const perPerson = (n) => { const p = n / POP; return p >= 1 ? `$${p.toFixed(2)}` : `${Math.max(1, Math.round(p * 100))}¢`; };
function aidHtml() {
  const A = AID?.latest_complete;
  if (!A) return '';
  const li = (c) => `<li><span>${esc(c.name)}</span><span>${bn(c.amount)} <small>(${perPerson(c.amount)} a person)</small></span></li>`;
  return `<div class="aid"><p class="rdetail"><b>U.S. foreign aid by country, budget year ${A.fiscal_year}</b>: ${bn(A.total)} paid out in all, to ${A.countries_count} countries plus worldwide programs.</p>
    <ol class="aidlist">${A.top.slice(0, 10).map(li).join('')}</ol>
    ${A.top.length > 10 ? `<details class="more"><summary>Next ${A.top.length - 10} countries</summary><ol class="aidlist" start="11">${A.top.slice(10).map(li).join('')}</ol></details>` : ''}
    <p class="rdetail">${A.countries_count - A.top.length} other countries: ${bn(A.other_countries)}. Worldwide and regional programs that don't name one country (such as global health and U.N. agencies): ${bn(A.regional_and_worldwide)}.</p>
    <p class="rdetail fine">"A person" is the amount divided by everyone in the U.S. This list counts economic and military aid from all agencies, including some paid from the defense budget, so it does not add up to the International affairs line above.${AID.so_far ? ` Budget year ${AID.so_far.fiscal_year} is still being reported by agencies (${bn(AID.so_far.total)} so far).` : ''} <a class="src" href="${esc(AID.source.src)}" target="_blank" rel="noopener">${esc(AID.source.where)}</a></p></div>`;
}

function render() {
  $('#w2box').hidden = $('#status').value !== 'married';
  const x = taxes();
  const r = taxReceipt(B, x);
  // Only the tax total is kept, and only on this device, so bill pages can show "your share" (could-become-law.js).
  const total = (x.income_tax || 0) + (x.social_security || 0) + (x.medicare || 0);
  if ($('#remember')?.checked && total > 0) localStorage.setItem('yd:taxes', JSON.stringify({ total: Math.round(total), receipts_billions: B.totals.receipts, fy: B.fiscal_year }));
  else localStorage.removeItem('yd:taxes');
  const words = B.set_by_words;
  const lines = (track === 'income' ? r.income : r.payroll);
  const paid = track === 'income' ? x.income_tax : x.social_security + x.medicare;
  const head = track === 'income' ? 'YOUR FEDERAL INCOME TAX' : 'YOUR PAYROLL TAXES (SOCIAL SECURITY AND MEDICARE)';
  const detail = Object.fromEntries(B.spending.map((x) => [x.id, x.detail]));
  detail.medicare_hi = 'Hospital, nursing facility and hospice care for people on Medicare, paid from the Medicare payroll tax.';
  const row = (l) => `<details class="rline"><summary class="line"><span>${esc(l.name)}<small>${esc(words[l.set_by] || '')}</small></span><span>${usd(l.amount)}</span></summary><p class="rdetail">${esc(detail[l.id] || '')}</p>${l.id === 'international' ? aidHtml() : ''}</details>`;
  const TOP = 6;
  const rest = lines.slice(TOP);
  $('#receipt').innerHTML = `<div class="head">${head} · BUDGET YEAR ${B.fiscal_year} · TAP A LINE FOR DETAILS</div>
    ${lines.slice(0, TOP).map(row).join('')}
    ${rest.length ? `<details class="more-lines"><summary class="line"><span>${rest.length} smaller categories<small>Tap to see them all</small></span><span>${usd(rest.reduce((s, l) => s + l.amount, 0))}</span></summary>${rest.map(row).join('')}</details>` : ''}
    <div class="line total"><span>TOTAL</span><span>${usd(paid)}</span></div>`;
  $('#tracknote').textContent = track === 'income'
    ? `Split in proportion to federal spending other than Social Security and the part of Medicare paid by the Medicare tax. Two categories brought money back ($${Math.abs(B.spending_negative.reduce((s, x) => s + x.amount, 0)).toFixed(0)} billion, such as agencies' payments into employee retirement funds and offshore oil and gas fees), so shares are of spending before that money is subtracted.`
    : 'By law, these taxes go to Social Security and to Medicare\'s hospital insurance.';
  $('#borrowed').innerHTML = `<p><b>Also true:</b> the government spent $${(t.outlays / 1000).toFixed(2)} trillion and collected $${(t.receipts / 1000).toFixed(2)} trillion. That is about <b>$${r.per_dollar.toFixed(2)} spent for every $1 collected</b>. The gap, $${(t.deficit / 1000).toFixed(2)} trillion, was borrowed (${r.borrowed_share}% of spending).`
    + (r.total > 0 ? ` At that rate, alongside your ${usd(r.total)} in taxes, about ${usd(r.borrowed_alongside)} more was spent and borrowed. That is the nationwide ratio, not a debt in your name.` : '')
    + ` Debt held by the public${B.debt_held_by_public.as_of ? ` on ${fmtDate(B.debt_held_by_public.as_of)}` : ''}: $${B.debt_held_by_public.amount} trillion.</p>`
    + (L?.year_to_date ? `<p><b>This budget year so far</b> (through ${fmtDate(L.year_to_date.record_date)}, ${L.year_to_date.months} month${L.year_to_date.months > 1 ? 's' : ''}): spent $${L.year_to_date.outlays.toLocaleString('en-US')} billion, collected $${L.year_to_date.receipts.toLocaleString('en-US')} billion, borrowed $${L.year_to_date.deficit.toLocaleString('en-US')} billion. ${chip({ ...L.year_to_date.source, where: 'Treasury, this year so far' })}</p>` : '')
    + `<p>${B.totals.sources.map(chip).join(' ')} ${chip(B.debt_held_by_public.sources[0])}</p>`;
}

$('#remember')?.addEventListener('change', render);
$$('[data-mode]').forEach((b) => b.addEventListener('click', () => {
  mode = b.dataset.mode;
  $$('[data-mode]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  $$('[data-show]').forEach((d) => { d.hidden = d.dataset.show !== mode; });
  render();
}));
$$('[data-track]').forEach((b) => b.addEventListener('click', () => {
  track = b.dataset.track;
  $$('[data-track]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  render();
}));
$('#taxform').addEventListener('input', render);
$('#taxform').addEventListener('submit', (e) => e.preventDefault());
render();
