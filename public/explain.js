// Plain-language explainers. Words Congress uses ("stopgap", "roll call vote", "cloture" ...) get a
// dotted underline wherever they appear on the page. Tapping one opens 2-3 short cards:
// what it is, what to know, and (where people disagree) both sides, each with a government source.
//
// The words and cards live in /data/glossary.json and are checked automatically (engine/factory/glossary.ts).
// Nobody marks words by hand: this file finds them in whatever text the page shows, including text
// added later (new screens, new parts of a bill). Only the first time a word appears in each section
// is underlined, so pages don't fill up with underlines.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LABELS = {
  crs_report: 'CRS report',
  gao: 'GAO report',
  senate_ref: 'Senate.gov',
  house_ref: 'House.gov',
  constitution: 'U.S. Constitution',
  party_committee: 'Party policy committee',
  bill_text: 'Bill text',
  vote_count: 'Official vote count',
  cbo: 'CBO estimate',
  official_record: 'Official record',
};
const KIND = { what: 'Plain-language explainer', matters: 'What to know', debate: 'Why people disagree', senate: 'Official Senate definition' };
// Never underline inside these: links, buttons, form fields, source chips, or the share image.
const SKIP = 'a, button, input, textarea, select, option, label, summary, script, style, canvas, small, .term, .src, .tag, .facts, .receipt, .no-explain, #hiddenlist, dialog';
// A word is underlined once per screen.
const SCOPE = '.screen, .card, main, body';

let G = null;
try { G = await (await fetch('/data/glossary.json')).json(); } catch { /* offline: the page works without explainers */ }
// The Senate's own glossary, downloaded word for word by the fact engine. Our full explainers win where both exist.
let S = [];
try { S = (await (await fetch('/data/glossary-senate.json')).json()).terms || []; } catch { /* not downloaded yet */ }
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
if (G?.terms) {
  const covered = new Set(G.terms.flatMap((t) => [t.term, ...t.match].map((w) => w.toLowerCase())));
  const def = new Map(S.map((t) => [t.term.toLowerCase(), t]));
  for (const t of S) {
    if (covered.has(t.term.toLowerCase())) continue;
    const target = t.see ? def.get(t.see.toLowerCase()) : null; // "lie on the table: See motion to table"
    G.terms.push({
      id: 'senate-' + t.term.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      term: cap(t.term),
      senate: true,
      // Only terms of two or more words are underlined on pages ("unanimous consent", "point of order");
      // single words like "bill" or "act" are too common. All of them are on the glossary page.
      match: t.term.includes(' ') ? [t.term] : [],
      cards: [{ kind: 'senate', title: cap(t.term), text: target ? `Same as \u201c${target.term}\u201d: ${target.definition}` : t.definition,
        sources: [{ label: 'senate_ref', src: 'https://www.senate.gov/about/research-tools/glossary.htm', where: 'Senate glossary' }] }],
    });
  }
}
export const glossary = G;

if (G?.terms?.length) {
  const byPhrase = new Map();
  for (const t of G.terms) for (const m of t.match) if (!byPhrase.has(m.toLowerCase())) byPhrase.set(m.toLowerCase(), t);
  // Longest phrases first, so "budget reconciliation" wins over "reconciliation".
  const phrases = [...byPhrase.keys()].sort((a, b) => b.length - a.length);
  const RE = new RegExp(`\\b(${phrases.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'gi');
  const byId = new Map(G.terms.map((t) => [t.id, t]));

  function linkTerms(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (!n.nodeValue.trim() || n.parentElement?.closest(SKIP) || n.parentElement?.closest('[hidden]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue;
      const parent = node.parentElement;
      const scope = parent.closest(SCOPE);
      RE.lastIndex = 0;
      let m, last = 0;
      while ((m = RE.exec(text))) {
        const t = byPhrase.get(m[1].toLowerCase());
        if (!t || scope.querySelector(`.term[data-term="${t.id}"]`)) continue;
        // A span (not a button) so the word wraps with the text around it, like any other word.
        const b = document.createElement('span');
        b.setAttribute('role', 'button');
        b.tabIndex = 0;
        b.className = 'term';
        b.dataset.term = t.id;
        b.setAttribute('aria-haspopup', 'dialog');
        b.title = 'What does this mean?';
        b.textContent = m[1];
        // The text before the word, then the word; both go in front of what's left of the text.
        parent.insertBefore(document.createTextNode(text.slice(last, m.index)), node);
        parent.insertBefore(b, node);
        last = m.index + m[1].length;
      }
      if (last) node.nodeValue = text.slice(last);
    }
  }

  // ---------- The explainer sheet ----------
  const sheet = document.createElement('dialog');
  sheet.className = 'explain';
  sheet.setAttribute('aria-labelledby', 'explain-title');
  document.body.append(sheet);
  let term = null, at = 0;
  const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  const stopSpeaking = () => { if (canSpeak) speechSynthesis.cancel(); };

  const chip = (s) => `<a class="src tag tag-${esc(s.label)}" href="${esc(s.src)}" target="_blank" rel="noopener">${esc(LABELS[s.label] || 'Source')}${s.where ? ' · ' + esc(s.where) : ''}</a>`;
  const fmtDate = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const side = (label, s) => `<div class="side"><b>${esc(label)}: ${esc(s.who)}</b><p>${esc(s.text)}</p>${chip(s.source)}</div>`;

  function cardHtml(c) {
    let body = '';
    if (c.text) body += `<p>${esc(c.text)}</p>`;
    if (c.diagram?.length) body += `<ol class="flow" aria-label="How it goes, step by step">${c.diagram.map((d, i) => `<li${i === 1 ? ' class="mid"' : ''}>${esc(d)}</li>`).join('')}</ol>`;
    if (c.points?.length) body += `<ul>${c.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
    if (c.kind === 'senate') body += `<p class="fine">This is the Senate's own wording, copied from its glossary. We haven't written a plain-language explainer for this word yet.</p>`;
    if (c.kind === 'debate') body += side('For', c.for) + side('Against', c.against) + (c.note ? `<p class="fine">${esc(c.note)}</p>` : '');
    const srcs = c.sources?.length ? `<p class="srcs">${c.sources.map(chip).join(' ')}</p>` : '';
    return `<p class="kicker">${esc(KIND[c.kind] || '')}</p><h2 id="explain-title">${esc(c.title)}</h2>${body}${srcs}`;
  }
  function speakText(c) {
    return [c.title, c.text, ...(c.points || []), c.for && `For. ${c.for.who}. ${c.for.text}`, c.against && `Against. ${c.against.who}. ${c.against.text}`, c.note].filter(Boolean).join('. ');
  }
  function render() {
    stopSpeaking();
    const n = term.cards.length, c = term.cards[at];
    const report = `mailto:corrections@ourcivics.us?subject=${encodeURIComponent(`Problem with the explainer: ${term.term}`)}`;
    sheet.innerHTML = `<div class="sheet-in">
      <div class="grab" aria-hidden="true"></div>
      <div class="top-row">
        <span class="dots" aria-label="Card ${at + 1} of ${n}">${term.cards.map((_, i) => `<i${i <= at ? ' class="on"' : ''}></i>`).join('')}</span>
        ${canSpeak ? '<button type="button" class="link listen" aria-pressed="false">Listen</button>' : ''}
        <button type="button" class="link close" aria-label="Close">Close</button>
      </div>
      <div class="card-body">${cardHtml(c)}</div>
      <p class="fine">${term.checked_on ? `Checked ${fmtDate(term.checked_on)}` : 'Updated automatically from senate.gov'} · <a class="report" href="${report}">Report a problem</a></p>
      <div class="nav">
        ${at > 0 ? '<button type="button" class="btn outline small back">Back</button>' : '<span></span>'}
        ${at < n - 1 ? '<button type="button" class="btn primary small next">Next</button>' : '<button type="button" class="btn primary small done">Done</button>'}
      </div></div>`;
    sheet.querySelector('.card-body').scrollTop = 0;
  }
  function open(id, opener) {
    term = byId.get(id); at = 0;
    if (!term) return;
    sheet.opener = opener;
    render();
    sheet.showModal();
    sheet.querySelector('.next, .done')?.focus();
    const sid = localStorage.getItem('sid');
    fetch('/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'explain_' + id, sid }) }).catch(() => {});
  }
  function close() { stopSpeaking(); sheet.close(); }
  sheet.addEventListener('close', () => { stopSpeaking(); sheet.opener?.focus(); });
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) return close(); // tap outside the sheet
    const b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('close') || b.classList.contains('done')) close();
    else if (b.classList.contains('next')) { at++; render(); sheet.querySelector('.next, .done')?.focus(); }
    else if (b.classList.contains('back')) { at--; render(); sheet.querySelector('.back, .next')?.focus(); }
    else if (b.classList.contains('listen')) {
      if (speechSynthesis.speaking) { stopSpeaking(); b.setAttribute('aria-pressed', 'false'); b.textContent = 'Listen'; return; }
      const u = new SpeechSynthesisUtterance(speakText(term.cards[at]));
      u.lang = 'en-US';
      u.onend = () => { b.setAttribute('aria-pressed', 'false'); b.textContent = 'Listen'; };
      b.setAttribute('aria-pressed', 'true'); b.textContent = 'Stop';
      speechSynthesis.speak(u);
    }
  });
  document.addEventListener('click', (e) => {
    const t = e.target.closest('.term');
    if (t) { e.preventDefault(); e.stopPropagation(); open(t.dataset.term, t); }
  }, true);
  document.addEventListener('keydown', (e) => {
    const t = e.target.closest?.('.term');
    if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(t.dataset.term, t); }
  });

  // ---------- Keep up with the page ----------
  const root = document.querySelector('main') || document.body;
  let queued = false;
  const run = () => { queued = false; obs.disconnect(); linkTerms(root); obs.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] }); };
  const obs = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(run); } });
  run();
}
