// Owner's view of the fact engine's output (public/data/engine/*.json, written by engine/factory/run.ts).
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAMES = { numbers: 'Numbers match the bill text', sources: 'Every fact has a source and label', balance: 'Both sides get equal space', wording: 'No judging words', freshness: 'Up to date with Congress' };
const json = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);

const receipts = ['hr1520-cr-dec2026'];
for (const id of receipts) {
  const E = await json(`/data/engine/${id}.json`);
  if (!E) continue;
  const byCheck = {};
  for (const c of E.checks.results) (byCheck[c.check] ||= []).push(c);
  const rows = Object.entries(byCheck).map(([k, list]) => {
    const bad = list.filter((c) => !c.ok);
    return `<tr><td>${esc(NAMES[k] || k)}</td><td class="${bad.length ? 'bad' : 'ok'}">${bad.length ? `${bad.length} to look at` : `All ${list.length} passed`}</td>
      <td>${bad.map((c) => `${c.fact ? `<b>${esc(c.fact)}:</b> ` : ''}${esc(c.message)}`).join('<br>')}</td></tr>`;
  }).join('');
  const found = E.findings_summary.map((g) => `<li>${esc(g.label)}: ${g.count}</li>`).join('');
  $('#receipts').insertAdjacentHTML('beforeend', `<div class="box"><h2>Receipt: ${esc(E.receipt_title || id)}</h2>
    ${E.stale ? '<p class="stale">Congress has acted since this receipt was checked. Update it.</p>' : ''}
    <p class="fine">Checked against <a href="${esc(E.checked_against.text_url)}" target="_blank" rel="noopener">the bill text</a> · receipt last checked ${esc(E.checked_against.receipt_as_of)} · ${E.sections} sections read</p>
    <table><tr><th>Check</th><th>Result</th><th>Details</th></tr>${rows}</table>
    <h3>Easy to miss in the bill text</h3><ul>${found}</ul></div>`);
}

const W = await json('/data/engine/week.json');
if (W) {
  $('#week').innerHTML = `<p class="fine">Week of ${esc(W.week)} · <a href="${esc(W.source)}" target="_blank" rel="noopener">House floor schedule</a></p>
  <table><tr><th>Bill</th><th>Easy-to-miss items</th><th>CBO cost estimates</th></tr>${W.bills.map((b) => `<tr><td><b>${esc(b.legis_num)}</b> ${esc(b.title)}</td><td>${b.text ? b.findings : 'Text not posted'}</td><td>${b.cbo}</td></tr>`).join('')}</table>`;
}
