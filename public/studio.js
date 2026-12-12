// Social studio: builds a ready-to-post kit (image, post text, poll, tracked link) from the published receipt.
const $ = (s) => document.querySelector(s);
const SITE = 'https://ourcivics.us';
const NAVY = '#3C3B6E', RED = '#B22234', INK = '#132238', MUTED = '#4b5563', LINE = '#d7dde8';
const R = await (await fetch('/data/receipt.json')).json();

const items = [{ id: 'bill', label: `The whole bill: ${R.title}` },
  ...R.riders.map((r) => ({ id: r.id, label: `Part inside it: ${r.short_title}`, rider: r }))];
for (const i of items) $('#pick').append(new Option(i.label, i.id));

const fmt = (n) => n.toLocaleString('en-US');
const house = `${R.house.result} ${R.house.yes}-${R.house.no}`;

function kit(item) {
  const r = item.rider;
  const link = (src) => `${SITE}/bill/stopgap-dec-2026?utm_source=${src}&utm_medium=reply&utm_campaign=${R.id}${r ? '-' + r.id : ''}`;
  if (!r) {
    return {
      checked: true,
      head: R.question,
      lines: [['HOUSE', house.toUpperCase() + ' (' + R.house.date.toUpperCase() + ')'], ['SENATE', R.senate_status.toUpperCase()]],
      body: R.summary,
      post: `${R.question}\n\nThe House voted ${fmt(R.house.yes)} to ${fmt(R.house.no)} on ${R.house.date}. ${/^not voted/i.test(R.senate_status) ? 'The Senate hasn\'t voted yet.' : `Senate: ${R.senate_status}.`}\n\nHere's the receipt, with a source for every fact:`.replace(/ \n/g, '\n'),
      poll: ['Yes, pass it', 'No, reject it', 'Split out the extras', "Show me my rep's vote"],
      reply: (src) => `X polls are anonymous and don't reach your lawmakers. See how your representative voted, and vote by district: ${link(src)}`,
    };
  }
  return {
    checked: r.checked,
    head: r.title,
    lines: [['INSIDE', R.title.toUpperCase()], ['HOUSE', house.toUpperCase() + ' (' + R.house.date.toUpperCase() + ')']],
    body: r.short_text || r.text,
    post: `Tucked inside ${R.title.replace(/^The /, 'the ')}: ${r.short_title.toLowerCase()}.\n\n${r.short_text || r.text}\n\nKeep it or cut it? Receipt with sources:`,
    poll: ['Keep it', 'Cut it', 'Not sure'],
    reply: (src) => `Vote on each part separately, and see how your representative voted on the bill: ${link(src)}`,
  };
}

function wrap(ctx, text, x, y, maxW, lh) {
  let line = '';
  for (const w of String(text).split(' ')) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && line) { ctx.fillText(line, x, y); y += lh; line = w; } else line = t;
  }
  ctx.fillText(line, x, y); return y + lh;
}

// Long summaries used to push the "What would you vote?" boxes down over the source line.
// Shrink the text until everything fits; if it still can't fit, leave the boxes out.
function draw(k) {
  for (const size of [1, 0.9, 0.8]) {
    if (drawAt(k, size, true)) return drawAt(k, size, true, true);
  }
  return drawAt(k, 0.8, false, true);
}

function drawAt(k, s, withBoxes, final = false) {
  const c = $('#c'), ctx = c.getContext('2d'), W = 1080, H = 1350, P = 100, TW = W - 2 * P;
  const px = (n) => Math.round(n * s);
  ctx.fillStyle = '#f4f6fa'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = RED; ctx.fillRect(0, 0, W, 18);
  ctx.fillStyle = '#fff'; ctx.fillRect(60, 70, W - 120, H - 140);
  ctx.textBaseline = 'top';
  ctx.font = '700 32px system-ui, sans-serif'; ctx.fillStyle = RED; ctx.fillText('OUR CIVICS · BILL RECEIPT', P, 120);
  ctx.font = `700 ${px(66)}px system-ui, sans-serif`; ctx.fillStyle = INK;
  let y = wrap(ctx, k.head, P, 180, TW, px(76));
  ctx.font = `${px(36)}px system-ui, sans-serif`; ctx.fillStyle = '#374151';
  y = wrap(ctx, k.body, P, y + 20, TW, px(48));
  ctx.setLineDash([14, 10]); ctx.strokeStyle = LINE; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(60, y + 30); ctx.lineTo(W - 60, y + 30); ctx.stroke(); ctx.setLineDash([]);
  y += 80;
  for (const [label, value] of k.lines) {
    ctx.font = '600 28px system-ui, sans-serif'; ctx.fillStyle = MUTED; ctx.fillText(label, P, y);
    ctx.font = '700 38px ui-monospace, Menlo, monospace'; ctx.fillStyle = NAVY;
    y = wrap(ctx, value, P, y + 38, TW, 48) + 22;
  }
  // The question back to the reader, filling the space above the footer (source line starts at H - 250).
  const boxTop = Math.max(y + 30, H - 560), opts = k.poll.length === 3 ? ['KEEP IT', 'CUT IT'] : ['YES', 'NO'];
  const fits = withBoxes ? boxTop + 210 <= H - 270 : y <= H - 270;
  if (!final) return fits;
  if (withBoxes) {
    ctx.font = '700 34px system-ui, sans-serif'; ctx.fillStyle = INK;
    ctx.fillText('WHAT WOULD YOU VOTE?', P, boxTop);
    const bw = (TW - 30) / 2;
    opts.forEach((o, i) => {
      const bx = P + i * (bw + 30), by = boxTop + 60;
      ctx.strokeStyle = NAVY; ctx.lineWidth = 5; ctx.strokeRect(bx, by, bw, 150);
      ctx.strokeRect(bx + 36, by + 47, 56, 56);
      ctx.font = '700 48px system-ui, sans-serif'; ctx.fillStyle = NAVY; ctx.fillText(o, bx + 120, by + 50);
    });
  }
  ctx.font = '26px system-ui, sans-serif'; ctx.fillStyle = MUTED;
  ctx.fillText(`Source: House Clerk roll call, ${R.house.date}, 2026 (clerk.house.gov)`, P, H - 250);
  ctx.fillText('Independent and nonpartisan. Not affiliated with any government entity.', P, H - 210);
  ctx.fillStyle = NAVY; ctx.fillRect(60, H - 170, W - 120, 100);
  ctx.font = '700 40px system-ui, sans-serif'; ctx.fillStyle = '#fff';
  const cta = 'Vote on it yourself: ourcivics.us';
  ctx.fillText(cta, (W - ctx.measureText(cta).width) / 2, H - 142);
  return c;
}

let current;
function render() {
  const item = items.find((i) => i.id === $('#pick').value);
  current = kit(item);
  $('#unchecked').hidden = current.checked;
  $('#preview').src = draw(current).toDataURL('image/png');
  $('#post').textContent = current.post;
  $('#postcount').textContent = `${current.post.length} of 280 characters`;
  $('#poll').textContent = current.poll.join('\n');
  $('#reply').textContent = current.reply('x');
}
$('#pick').addEventListener('change', render);
render();

const copy = async (text, btn) => {
  await navigator.clipboard.writeText(text);
  const was = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = was; }, 1200);
};
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copy($('#' + b.dataset.copy).textContent, b)));
$('#copybsky').addEventListener('click', (e) => copy(current.reply('bluesky'), e.currentTarget));
$('#download').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = $('#preview').src; a.download = `receipt-${$('#pick').value}.png`; a.click();
});
