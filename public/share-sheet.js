// Share sheet: a preview of the image, an optional "my take" (the person's own reaction, clearly theirs),
// their own words for the post caption, and the phone's share menu.
// The image is drawn on this device. Nothing is uploaded to our server.
//
// openShareSheet({
//   card: (take) => ({ kicker, headline, rows: [[label, value]], agree, source }),  // facts for the image
//   caption: 'Default post text',  url: 'https://ourcivics.us/...',
//   onSend: () => {},   // optional: "Send it to your lawmakers"
//   event: 'share',     // name passed to track()
//   track: (name) => {},
// })
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The person's own reaction. Shown on the image as "My take", never as Our Civics' view.
export const TAKES = [
  { id: '', label: 'No take' },
  { id: 'agree', label: 'I agree with it' },
  { id: 'proud', label: 'Proud' },
  { id: 'hopeful', label: 'Hopeful' },
  { id: 'undecided', label: 'Still deciding' },
  { id: 'frustrated', label: 'Frustrated' },
  { id: 'outraged', label: 'Outraged' },
];
const SUPPORT = {
  frustrated: 'Frustration is a reason to speak up. A personal message from a constituent is what lawmakers\' offices weigh most.',
  outraged: 'Strong feelings are fair. Your post shows your take; the facts on the card stay sourced, so no one can wave them away. A personal message to your lawmakers counts more than a form letter.',
  undecided: 'Still deciding is honest. The receipt has both sides\' reasons in their own words.',
};

const NAVY = '#3C3B6E', RED = '#B22234', INK = '#132238', MUTED = '#4b5563';
function wrap(ctx, text, x, y, maxW, lh, maxLines = 9) {
  const words = String(text).split(' '); let line = '', n = 0;
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && line) {
      if (++n >= maxLines) { ctx.fillText(line + '…', x, y); return y + lh; }
      ctx.fillText(line, x, y); y += lh; line = w;
    } else line = t;
  }
  ctx.fillText(line, x, y); return y + lh;
}
function fit(ctx, text, maxW) {
  let t = String(text);
  if (ctx.measureText(t).width <= maxW) return t;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}

export function drawCard(canvas, spec, takeId = '', tall = false) {
  const W = 1080, H = tall ? 1920 : 1350, P = 100;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f4f6fa'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = RED; ctx.fillRect(0, 0, W, 16);
  const top = tall ? 160 : 60;
  ctx.fillStyle = '#fff'; ctx.fillRect(60, top, W - 120, H - top - 60);
  ctx.textBaseline = 'top';
  let y = top + 40;
  ctx.font = '600 30px system-ui, sans-serif'; ctx.fillStyle = RED;
  ctx.fillText(fit(ctx, `OUR CIVICS · ${spec.kicker || 'BILL RECEIPT'}`, W - 2 * P), P, y); y += 60;
  ctx.fillStyle = INK; ctx.font = '700 60px system-ui, sans-serif';
  y = wrap(ctx, spec.headline, P, y, W - 2 * P, 70, 4);
  const take = TAKES.find((t) => t.id === takeId && t.id);
  if (take) {
    y += 10;
    ctx.font = '700 34px system-ui, sans-serif';
    const label = `MY TAKE: ${take.label.toUpperCase()}`;
    const w = ctx.measureText(label).width + 48;
    ctx.fillStyle = takeId === 'outraged' || takeId === 'frustrated' ? RED : NAVY;
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(P, y, w, 64, 32) : ctx.rect(P, y, w, 64); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(label, P + 24, y + 15);
    y += 84;
  }
  ctx.setLineDash([14, 10]); ctx.strokeStyle = '#d7dde8'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(60, y + 14); ctx.lineTo(W - 60, y + 14); ctx.stroke(); ctx.setLineDash([]);
  y += 50;
  for (const [label, value, dim] of spec.rows || []) {
    if (y > H - 420) break;
    ctx.font = '40px ui-monospace, Menlo, monospace'; ctx.fillStyle = INK;
    const v = String(value).toUpperCase();
    ctx.font = '700 40px ui-monospace, Menlo, monospace';
    const vw = Math.min(ctx.measureText(v).width, 460);
    ctx.font = '40px ui-monospace, Menlo, monospace';
    ctx.fillText(fit(ctx, String(label).toUpperCase(), W - 2 * P - vw - 30), P, y);
    ctx.font = '700 40px ui-monospace, Menlo, monospace'; ctx.fillStyle = dim ? MUTED : NAVY;
    const vv = fit(ctx, v, 460);
    ctx.fillText(vv, W - P - ctx.measureText(vv).width, y); y += 74;
  }
  if (spec.agree && y < H - 380) {
    y += 10;
    ctx.fillStyle = '#eef0f8'; ctx.fillRect(P - 20, y, W - 2 * P + 40, 150);
    ctx.font = '700 26px system-ui, sans-serif'; ctx.fillStyle = NAVY; ctx.fillText('WHERE WE AGREE', P, y + 18);
    ctx.font = '32px system-ui, sans-serif'; ctx.fillStyle = INK; wrap(ctx, spec.agree, P, y + 58, W - 2 * P, 40, 2);
    y += 170;
  }
  ctx.font = '24px system-ui, sans-serif'; ctx.fillStyle = MUTED;
  const foot = H - 260;
  if (spec.source) ctx.fillText(fit(ctx, `Source: ${spec.source}`, W - 2 * P), P, foot);
  ctx.fillText(take ? 'Facts: Our Civics, with official sources. My take: my own.' : 'Independent and nonpartisan. Not affiliated with any government entity.', P, foot + 36);
  ctx.fillStyle = NAVY; ctx.fillRect(60, H - 180, W - 120, 120);
  ctx.font = '700 42px system-ui, sans-serif'; ctx.fillStyle = '#fff';
  const cta = spec.cta || `Vote on it yourself: ${location.host}`;
  ctx.fillText(cta, (W - ctx.measureText(cta).width) / 2, H - 140);
  return canvas;
}

let dlg = null;
function ensureDialog() {
  if (dlg) return dlg;
  dlg = document.createElement('dialog');
  dlg.className = 'explain sharesheet';
  dlg.innerHTML = `<div class="sheet-in">
    <div class="grab"></div>
    <div class="top-row"><h2 style="flex:1">Share your receipt</h2><button type="button" class="link ss-close">Close</button></div>
    <div class="card-body">
      <img class="ss-preview" alt="Preview of the image you will share">
      <div class="row ss-size"><button type="button" class="btn outline small" data-size="feed" aria-pressed="true">Post</button><button type="button" class="btn outline small" data-size="tall" aria-pressed="false">Story</button></div>
      <label for="ss-take">Add your take (optional)</label>
      <div class="ss-takes" id="ss-take"></div>
      <p class="hint ss-support" hidden></p>
      <label for="ss-words">Your words for the post</label>
      <textarea id="ss-words" class="ss-words" rows="4"></textarea>
      <p class="fine">Your words go in your post, not on the image. The image keeps to sourced facts, plus your take if you add one.</p>
      <p class="fine"><b>Heads up:</b> this shows how you voted. Anyone who sees your post will see it. We never show your ZIP code, address or name.</p>
      <button type="button" class="btn primary ss-go">Share</button>
      <button type="button" class="btn outline ss-copy">Copy my words</button>
      <button type="button" class="btn outline ss-send" hidden>Send it to your lawmakers instead</button>
      <a class="fine ss-dl" hidden download="our-civics-receipt.png">Save the image</a>
      <p class="ok ss-msg" hidden></p>
    </div></div>`;
  document.body.append(dlg);
  dlg.querySelector('.ss-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  return dlg;
}

export function openShareSheet(opts) {
  const d = ensureDialog();
  const canvas = document.createElement('canvas');
  let take = '', tall = false;
  const $ = (s) => d.querySelector(s);
  const words = $('.ss-words');
  words.value = `${opts.caption}\n${opts.url}`;
  $('.ss-takes').innerHTML = TAKES.map((t) => `<button type="button" class="chipbtn" data-take="${esc(t.id)}" aria-pressed="${t.id === '' ? 'true' : 'false'}">${esc(t.label)}</button>`).join('');
  const redraw = () => {
    drawCard(canvas, opts.card(take), take, tall);
    $('.ss-preview').src = canvas.toDataURL('image/png');
    const sup = SUPPORT[take];
    $('.ss-support').hidden = !sup; $('.ss-support').textContent = sup || '';
    $('.ss-send').hidden = !(opts.onSend && (take === 'frustrated' || take === 'outraged' || take === 'agree' || take === 'proud'));
  };
  $('.ss-takes').onclick = (e) => {
    const b = e.target.closest('[data-take]'); if (!b) return;
    take = b.dataset.take;
    d.querySelectorAll('.ss-takes [data-take]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    redraw();
  };
  $('.ss-size').onclick = (e) => {
    const b = e.target.closest('[data-size]'); if (!b) return;
    tall = b.dataset.size === 'tall';
    d.querySelectorAll('.ss-size [data-size]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    redraw();
  };
  const msg = (t) => { $('.ss-msg').hidden = false; $('.ss-msg').textContent = t; };
  $('.ss-msg').hidden = true; $('.ss-dl').hidden = true;
  $('.ss-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(words.value); msg('Copied. Paste it into your post.'); } catch { words.select(); msg('Select the text above and copy it.'); }
  };
  $('.ss-send').onclick = () => { d.close(); opts.onSend?.(); };
  $('.ss-go').onclick = async () => {
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    const file = new File([blob], 'our-civics-receipt.png', { type: 'image/png' });
    opts.track?.(`${opts.event || 'share'}${take ? '_' + take : ''}`);
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], text: words.value }); msg('Shared. Thank you for helping others take part.'); return; } catch { /* cancelled */ }
    }
    // Desktop: save the image and copy the words.
    const a = $('.ss-dl'); a.href = URL.createObjectURL(blob); a.hidden = false; a.click();
    try { await navigator.clipboard.writeText(words.value); } catch { /* ignore */ }
    msg('Image saved and your words copied. Add both to a new post.');
  };
  redraw();
  d.showModal ? d.showModal() : d.setAttribute('open', '');
}
