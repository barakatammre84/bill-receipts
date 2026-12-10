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
let mode = 'estimate', track = 'income';

$('#period').textContent = `Budget year ${B.fiscal_year} (${B.period}). Official figures from the U.S. Treasury, CBO and the IRS.`;
$('#sources').innerHTML = [...B.spending_sources, ...B.taxes_2026.sources].map(chip).join(' ') + ` <span class="checked-on">Checked ${new Date(B.checked_on + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</span>`;
const t = B.totals;
$('#votedon').innerHTML = `<p><b>Does Congress vote on all of this every year?</b> No. Social Security, Medicare and Medicaid are paid under standing law unless Congress changes it. Interest must be paid. Defense and much of "everything else" are set by yearly funding bills, like the ones on our bill receipts.</p>`;

function taxes() {
  if (mode === 'known') return { income_tax: num($('#k-income')), social_security: num($('#k-ss')), medicare: num($('#k-med')) };
  return estimateTaxes(B.taxes_2026, { status: $('#status').value, wages1: num($('#wages1')), wages2: num($('#wages2')), kids: Math.min(20, num($('#kids'))) });
}

function render() {
  $('#w2box').hidden = $('#status').value !== 'married';
  const x = taxes();
  const r = taxReceipt(B, x);
  const words = B.set_by_words;
  const lines = (track === 'income' ? r.income : r.payroll);
  const paid = track === 'income' ? x.income_tax : x.social_security + x.medicare;
  const head = track === 'income' ? 'YOUR FEDERAL INCOME TAX' : 'YOUR PAYROLL TAXES (SOCIAL SECURITY AND MEDICARE)';
  const detail = Object.fromEntries(B.spending.map((x) => [x.id, x.detail]));
  detail.medicare_hi = 'Hospital, nursing facility and hospice care for people on Medicare, paid from the Medicare payroll tax.';
  const row = (l) => `<details class="rline"><summary class="line"><span>${esc(l.name)}<small>${esc(words[l.set_by] || '')}</small></span><span>${usd(l.amount)}</span></summary><p class="rdetail">${esc(detail[l.id] || '')}</p></details>`;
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
    + ` Debt held by the public: $${B.debt_held_by_public.amount} trillion.</p><p>${B.totals.sources.map(chip).join(' ')} ${chip(B.debt_held_by_public.sources[0])}</p>`;
}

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
