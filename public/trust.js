// Fills in the corrections log on the trust page from /data/corrections.json.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
const box = document.getElementById('corrlog');
fetch('/data/corrections.json').then((r) => r.json()).then(({ items }) => {
  box.innerHTML = items.length
    ? `<ol class="corrlog">${items.map((c) => `<li><p><b>${day(c.date)} · ${esc(c.page)} · ${esc(c.kind)}</b></p>
        <p><b>Before:</b> ${esc(c.was)}</p><p><b>Now:</b> ${esc(c.now)}</p>
        <p><a class="src" href="${esc(c.src)}" target="_blank" rel="noopener">Official source</a></p></li>`).join('')}</ol>`
    : '<p class="fine">No corrections yet.</p>';
}).catch(() => { box.innerHTML = '<p class="fine">The log couldn\'t load just now. Please refresh.</p>'; });
