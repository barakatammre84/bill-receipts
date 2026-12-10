// Tap-to-explain words.
// Government words (stopgap, roll call, Medicare...) get a dotted underline. Tapping one opens a
// short, plain-language explanation. Works with touch, mouse and keyboard; Esc or tapping
// elsewhere closes it. Definitions live in /data/glossary.json.
//
//   import { loadGlossary, explainWords } from '/glossary.js';
//   await loadGlossary();
//   explainWords(element, seen)   // underline the first use of each word inside element
//
// `seen` is a Set shared across one screen, so each word is underlined only once per screen.

let TERMS = [];
let PATTERN = null;
const BY_TEXT = new Map();

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function loadGlossary(url = '/data/glossary.json') {
  if (PATTERN) return TERMS;
  try {
    TERMS = (await (await fetch(url)).json()).terms || [];
  } catch {
    TERMS = [];
  }
  const variants = [];
  for (const t of TERMS) for (const m of t.match) { BY_TEXT.set(m, t); variants.push(m); }
  variants.sort((a, b) => b.length - a.length); // longest first: "2% cut to Medicare payments" before "Medicare"
  PATTERN = variants.length ? new RegExp(`(?<![\\w-])(?:${variants.map(reEsc).join('|')})(?![\\w-])`, 'g') : null;
  return TERMS;
}

const SKIP = new Set(['A', 'BUTTON', 'SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'LABEL', 'SUMMARY', 'SELECT', 'OPTION']);

/** Underline the first use of each glossary word inside `root`. Safe to call again after re-rendering. */
export function explainWords(root, seen = new Set()) {
  if (!root || !PATTERN) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      for (let p = n.parentElement; p && p !== root.parentElement; p = p.parentElement) {
        if (SKIP.has(p.tagName) || p.classList.contains('term') || p.hasAttribute('data-no-explain')) return NodeFilter.FILTER_REJECT;
      }
      return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    PATTERN.lastIndex = 0;
    let m, last = 0, frag = null;
    while ((m = PATTERN.exec(text))) {
      const t = BY_TEXT.get(m[0]);
      if (!t || seen.has(t.id)) continue;
      seen.add(t.id);
      frag ??= document.createDocumentFragment();
      frag.append(text.slice(last, m.index));
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'term';
      b.dataset.term = t.id;
      b.setAttribute('aria-haspopup', 'dialog');
      b.setAttribute('aria-expanded', 'false');
      b.setAttribute('aria-label', `${m[0]}: what does this mean?`);
      b.textContent = m[0];
      frag.append(b);
      last = m.index + m[0].length;
    }
    if (frag) {
      frag.append(text.slice(last));
      node.replaceWith(frag);
    }
  }
}

// ---------- The explanation bubble (one shared on the page) ----------
let pop = null;
let openBtn = null;

function ensurePop() {
  if (pop) return pop;
  pop = document.createElement('div');
  pop.className = 'termpop';
  pop.id = 'termpop';
  pop.setAttribute('role', 'dialog');
  pop.hidden = true;
  document.body.append(pop);
  return pop;
}

function close() {
  if (!pop || pop.hidden) return;
  pop.hidden = true;
  openBtn?.setAttribute('aria-expanded', 'false');
  openBtn = null;
}

function open(btn) {
  const t = TERMS.find((x) => x.id === btn.dataset.term);
  if (!t) return;
  const p = ensurePop();
  p.setAttribute('aria-label', t.term);
  p.innerHTML =
    `<div class="termpop-head"><b>${esc(t.term)}</b><button type="button" class="termpop-x" aria-label="Close">×</button></div>` +
    `<p>${esc(t.def)}</p>` +
    (t.learn ? `<a href="${esc(t.learn)}" target="_blank" rel="noopener">Learn more (official site)</a>` : '');
  p.hidden = false;
  openBtn?.setAttribute('aria-expanded', 'false');
  openBtn = btn;
  btn.setAttribute('aria-expanded', 'true');
  btn.setAttribute('aria-controls', 'termpop');

  // Place it under the word, kept inside the screen.
  const r = btn.getBoundingClientRect();
  const w = Math.min(320, document.documentElement.clientWidth - 24);
  p.style.width = w + 'px';
  const left = Math.max(12, Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - w - 12));
  p.style.left = left + 'px';
  p.style.top = r.bottom + window.scrollY + 8 + 'px';
  // If it would run off the bottom of the screen, put it above the word instead.
  const h = p.offsetHeight;
  if (r.bottom + 8 + h > window.innerHeight && r.top - 8 - h > 0) p.style.top = r.top + window.scrollY - 8 - h + 'px';
  p.querySelector('.termpop-x').focus({ preventScroll: true });
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('.term');
  if (btn) {
    e.preventDefault();
    if (openBtn === btn) close();
    else open(btn);
    return;
  }
  if (e.target.closest?.('.termpop-x')) {
    const b = openBtn;
    close();
    b?.focus();
    return;
  }
  if (pop && !pop.hidden && !e.target.closest?.('.termpop')) close();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && pop && !pop.hidden) {
    const b = openBtn;
    close();
    b?.focus();
  }
});
window.addEventListener('resize', close);
