// The glossary page: every plain-language explainer, then the Senate's official glossary, with a search box.
// Tapping a word opens the same explainer sheet as on bill pages (public/explain.js).
import { glossary } from '/explain.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const terms = (glossary?.terms || []).slice().sort((a, b) => a.term.localeCompare(b.term));
const full = terms.filter((t) => !t.senate), senate = terms.filter((t) => t.senate);
const preview = (t) => (t.short || t.cards[0].text || '').slice(0, 140) + ((t.short || t.cards[0].text || '').length > 140 ? '…' : '');
const item = (t) => `<li data-q="${esc((t.term + ' ' + (t.match || []).join(' ') + ' ' + preview(t)).toLowerCase())}">
  <span class="term" role="button" tabindex="0" data-term="${esc(t.id)}" aria-haspopup="dialog">${esc(t.term)}</span><br><span class="fine">${esc(preview(t))}</span></li>`;
$('#full').innerHTML = full.map(item).join('');
$('#senate').innerHTML = senate.length ? senate.map(item).join('') : '<li class="fine">The Senate\'s glossary is added automatically within a day.</li>';
$('#fullcount').textContent = `(${full.length})`;
$('#senatecount').textContent = senate.length ? `(${senate.length})` : '';
$('#q').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  let shown = 0;
  for (const li of document.querySelectorAll('.gl-list li[data-q]')) { const ok = !q || li.dataset.q.includes(q); li.hidden = !ok; shown += ok; }
  $('#none').hidden = shown > 0;
});
