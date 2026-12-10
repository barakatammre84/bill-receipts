// The money strip: the same short "follow the money" box on every page.
// National numbers come from the U.S. Treasury via the fact engine (public/data/engine/federal-budget.json).
// A page can add its own line (for example, a bill's price tag) with data-money-extra on the strip element.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
const day = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
const big = (billions) => (Math.abs(billions) >= 1000 ? `$${(billions / 1000).toFixed(2)} trillion` : `$${Math.round(billions).toLocaleString('en-US')} billion`);

export async function renderMoneyStrip(box) {
  if (!box) return;
  const F = await fetch('/data/engine/federal-budget.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!F?.final) { box.hidden = true; return; }
  const y = F.year_to_date, f = F.final;
  const per = (f.outlays / f.receipts).toFixed(2);
  const lines = [];
  if (y) lines.push(`<li><b>This budget year so far</b> (Oct. 1, ${y.fiscal_year - 1} through ${day(y.record_date)}): spent ${big(y.outlays)}, collected ${big(y.receipts)}, borrowed ${big(y.deficit)}.</li>`);
  lines.push(`<li><b>Last full budget year (${f.fiscal_year}):</b> spent ${big(f.outlays)}, collected ${big(f.receipts)}. That is $${per} spent for every $1 collected.</li>`);
  if (F.debt) lines.push(`<li><b>Debt held by the public</b> on ${day(F.debt.record_date)}: $${F.debt.held_by_public.toFixed(2)} trillion.</li>`);
  const extra = box.dataset.moneyExtra ? `<p class="ms-extra">${box.dataset.moneyExtra}</p>` : '';
  const srcs = [y?.source || f.source, F.debt?.source].filter(Boolean)
    .map((s) => `<a class="src" href="${esc(s.src)}" target="_blank" rel="noopener">${esc(s.where)}</a>`).join(' ');
  box.innerHTML = `<p class="kicker">Follow the money</p>${extra}<ul class="ms-lines">${lines.join('')}</ul>
    ${box.dataset.moneyNoLink != null ? '' : '<a class="ms-go" href="/your-dollar.html">See where your own taxes went →</a>'}
    <p class="fine">Updated automatically from the U.S. Treasury. ${srcs}</p>`;
  box.hidden = false;
}

const box = document.querySelector('[data-money-strip]');
if (box) renderMoneyStrip(box);
