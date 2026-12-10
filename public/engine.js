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
    <h3>Price tag</h3><p>${E.price_tag ? `${esc(E.price_tag.headline)} ${esc(E.price_tag.what)} (${esc(E.price_tag.period)}), about ${esc(E.price_tag.per_person)} per person` : esc(E.cbo_list?.headline || 'Not checked yet')}</p>
    <h3>Easy to miss in the bill text</h3><ul>${found}</ul></div>`);
}

const W = await json('/data/engine/week.json');
const KIND = { added: 'New section', removed: 'Section taken out', amounts: 'Dollar amounts changed', reworded: 'Wording changed' };
async function billDetail(id) {
  const B = await json(`/data/engine/bills/${id}.json`);
  if (!B) return '<p class="fine">No details saved.</p>';
  const parts = [];
  for (const w of B.white_house || []) parts.push(`<p><b>White House: ${esc(w.stance)}</b> · "${esc(w.quote)}" <a href="${esc(w.url)}" target="_blank" rel="noopener">statement</a></p>`);
  for (const c of B.committee_reports || []) {
    const v = (c.views || []).map((x) => `<li><b>${esc(x.heading)}:</b> "${esc(x.quote)}"</li>`).join('');
    const cbo = (c.cbo || []).map((x) => `<li><b>CBO, as printed in the report:</b> "${esc(x)}"</li>`).join('');
    parts.push(`<p><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.citation)}</a>${v || cbo ? '' : ': no minority views or CBO figures found'}</p>${v || cbo ? `<ul>${v}${cbo}</ul>` : ''}`);
  }
  const V = B.versions;
  if (V) {
    const li = V.changes.map((c) => `<li><b>${esc(KIND[c.kind] || c.kind)}</b> · ${esc(c.where)}${c.heading ? ` · ${esc(c.heading.toLowerCase())}` : ''}<br><small>${esc(c.detail)}</small></li>`).join('');
    parts.push(`<p>Changes from <a href="${esc(V.from.url)}" target="_blank" rel="noopener">${esc(V.from.type)}</a> (${esc(V.from.date)}) to <a href="${esc(V.to.url)}" target="_blank" rel="noopener">${esc(V.to.type)}</a> (${esc(V.to.date)}): ${V.total ? `${V.total}` : 'none found'}</p>${li ? `<ul>${li}</ul>` : ''}${V.total > V.changes.length ? `<p class="fine">Showing the first ${V.changes.length}.</p>` : ''}`);
  }
  const f = (B.findings_summary || []).map((g) => `<li>${esc(g.label)}: ${g.count}</li>`).join('');
  if (f) parts.push(`<p>Easy to miss:</p><ul>${f}</ul>`);
  return parts.join('') || '<p class="fine">Nothing else found for this bill.</p>';
}
if (W) {
  const wh = (b) => (b.white_house?.length ? esc(b.white_house.join(', ')) : '-');
  $('#week').innerHTML = `<p class="fine">Week of ${esc(W.week)} · <a href="${esc(W.source)}" target="_blank" rel="noopener">House floor schedule</a></p>
  <table><tr><th>Bill</th><th>Easy-to-miss items</th><th>CBO cost estimates</th><th>White House</th><th>Minority views</th><th>Changes since last version</th></tr>${W.bills.map((b) => `<tr><td><details data-bill="${esc(b.bill)}"><summary><b>${esc(b.legis_num)}</b> ${esc(b.title)}</summary><div class="detail">Loading…</div></details></td><td>${b.text ? b.findings : 'Text not posted'}</td><td>${b.cbo}${b.cbo_estimate ? `<br><small>${esc(b.cbo_estimate)}</small>` : ''}${b.price ? `<br><b>${esc(b.price)}</b>` : ''}</td><td>${wh(b)}</td><td>${b.minority_views ? 'Yes' : '-'}</td><td>${b.version_changes ?? '-'}</td></tr>`).join('')}</table>`;
  for (const d of document.querySelectorAll('details[data-bill]')) {
    d.addEventListener('toggle', async () => { if (d.open && !d.dataset.loaded) { d.dataset.loaded = '1'; d.querySelector('.detail').innerHTML = await billDetail(d.dataset.bill); } });
  }
}
