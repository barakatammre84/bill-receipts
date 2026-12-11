// Reasons to come back: phone/browser alerts when your lawmakers vote, and a weekly email.
//
// Alerts use the free Web Push standard that every modern browser supports (no outside company, no fees).
// The site makes its own alert key the first time it is needed and keeps it in the database, so nobody
// has to copy or paste a secret. Alerts carry no text: the phone asks /api/push/latest what to show.
//
// Email uses Cloudflare Email Service through the EMAIL binding (see wrangler.jsonc). Until that binding is
// added, sign-ups are still saved and confirmed later. The weekly email only goes out once MAILING_ADDRESS
// (the postal address the CAN-SPAM Act asks for) is set as a variable on the Worker.
//
// What we keep: the email address or the browser's alert address, plus the state and district the person
// chose, so the alert can name their own lawmakers. Never a ZIP code, name or how they voted.

const SITE = 'https://ourcivics.us';
const FROM = { email: 'hello@ourcivics.us', name: 'Our Civics' };
const MAX_SENDS_PER_RUN = 40; // the free plan allows 50 outside requests per run
const ALERT_GAP_HOURS = 20;   // at most one alert a day per person
const QUIET = (h) => h >= 2 && h < 13; // UTC: 9 pm to 8 am Eastern, no alerts

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const token = () => b64u(crypto.getRandomValues(new Uint8Array(24)));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const validDistrict = (st, d) => /^[A-Z]{2}$/.test(st || '') && Number.isInteger(d) && d >= 0 && d <= 60;
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;

export const NOTIFY_PATHS = /^\/api\/(subscribe|confirm|unsubscribe|push\/(key|subscribe|unsubscribe|latest|payday))$/;

let ready = null;
export function ensureNotifySchema(env) {
  ready ??= env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS email_subs (email TEXT PRIMARY KEY, state TEXT NOT NULL, district INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE, confirmed INTEGER NOT NULL DEFAULT 0, confirm_sent_at TEXT, last_week TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, state TEXT NOT NULL, district INTEGER NOT NULL,
      seen_until TEXT NOT NULL DEFAULT '', last_push_at TEXT, pending TEXT, payday_next TEXT, payday_every TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS app_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)`),
  ]).catch((e) => { ready = null; throw e; });
  return ready;
}

async function body(req) { try { return await req.json(); } catch { return null; } }

// ---------------- Email ----------------
export async function sendMail(env, { to, subject, html, text, unsubscribeUrl }) {
  if (!env.EMAIL) return { skipped: 'email service not connected yet' };
  const headers = unsubscribeUrl
    ? { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    : undefined;
  try {
    const r = await env.EMAIL.send({ from: FROM, to, subject, html, text, replyTo: 'corrections@ourcivics.us', headers });
    return { id: r?.messageId };
  } catch (e) {
    console.log(`email failed: ${e?.code || e?.message}`);
    return { error: e?.code || 'failed' };
  }
}

function shell(inner, unsubscribeUrl, env) {
  const address = env.MAILING_ADDRESS ? `Our Civics, ${esc(env.MAILING_ADDRESS)}` : 'Our Civics';
  return `<!doctype html><html><body style="margin:0;background:#f4f5f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#132238">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<p style="margin:0 0 16px;font-weight:800;font-size:18px;color:#3C3B6E">Our Civics</p>
<div style="background:#fff;border-radius:12px;padding:20px">${inner}</div>
<p style="font-size:12px;color:#5b6577;line-height:1.5;margin-top:16px">Independent and nonpartisan. Not affiliated with Congress or any government entity.
Lawmakers' votes come from the House Clerk and the Senate's official records.<br>
${unsubscribeUrl ? `You get this because you asked for it at ourcivics.us. <a href="${esc(unsubscribeUrl)}" style="color:#3C3B6E">Unsubscribe in one tap</a>.<br>` : ''}
${address}</p></div></body></html>`;
}
const button = (href, label) => `<a href="${esc(href)}" style="display:inline-block;background:#B22234;color:#fff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:8px">${esc(label)}</a>`;

async function sendConfirm(env, row) {
  const link = `${SITE}/api/confirm?t=${row.token}`;
  const html = shell(`<h1 style="font-size:20px;margin:0 0 8px">Confirm your weekly email</h1>
    <p>Tap below to start getting one short email a week about how your lawmakers voted. Nothing on quiet weeks.</p>
    <p>${button(link, 'Yes, send it to me')}</p>
    <p style="font-size:13px;color:#5b6577">If you didn't ask for this, ignore this email and nothing will happen.</p>`, null, env);
  const text = `Confirm your weekly Our Civics email: ${link}\n\nIf you didn't ask for this, ignore this email.`;
  const r = await sendMail(env, { to: row.email, subject: 'Confirm your weekly Our Civics email', html, text });
  if (r.id) await env.DB.prepare(`UPDATE email_subs SET confirm_sent_at = datetime('now') WHERE email = ?`).bind(row.email).run();
  return r;
}

// ---------------- Web Push (VAPID, RFC 8292) ----------------
// The Web Push standard requires ES256 (P-256) keys; push services accept nothing else. The key only
// proves alerts come from this site and protects no personal data.
async function vapidKeys(env) {
  const row = await env.DB.prepare(`SELECT v FROM app_settings WHERE k = 'vapid'`).first();
  if (row) return JSON.parse(row.v);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const keys = { pub: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
  await env.DB.prepare(`INSERT OR IGNORE INTO app_settings (k, v) VALUES ('vapid', ?)`).bind(JSON.stringify(keys)).run();
  // Another request may have won the race; use whatever is stored.
  return JSON.parse((await env.DB.prepare(`SELECT v FROM app_settings WHERE k = 'vapid'`).first()).v);
}

async function vapidHeader(keys, endpoint, cache) {
  const aud = new URL(endpoint).origin;
  if (cache.has(aud)) return cache.get(aud);
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:corrections@ourcivics.us' })}`;
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
  const h = `vapid t=${unsigned}.${b64u(sig)}, k=${keys.pub}`;
  cache.set(aud, h);
  return h;
}

// Push services we accept, so the Worker never posts to an arbitrary address.
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com|push\.api\.chromium\.org)$/;
const validEndpoint = (s) => { try { const u = new URL(s); return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname) && s.length < 1000; } catch { return false; } };

async function sendPush(env, keys, endpoint, cache) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidHeader(keys, endpoint, cache), TTL: '43200', Urgency: 'normal', 'Content-Length': '0' },
  });
  if (res.status === 404 || res.status === 410) {
    await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(endpoint).run(); // the person turned alerts off
    return false;
  }
  return res.ok;
}

// ---------------- What the alert and email say ----------------
// Votes people can weigh in on: passage-type votes, not rules that only set debate terms.
const MAIN = /pass|suspend|agreeing to the resolution|concur|conference report|override/i;
const isRule = (t) => /^providing for (the )?consideration/i.test(t || '');
const WORD = { Yea: 'Yes', Aye: 'Yes', Nay: 'No', No: 'No', 'Not Voting': 'did not vote', Present: 'Present' };
const lastName = (n) => String(n || '').replace(/,?\s+(Jr\.|Sr\.|II|III|IV|V)$/, '').split(' ').pop();
const who = (m) => `${m.chamber === 'senate' ? 'Sen.' : 'Rep.'} ${lastName(m.full_name)}`;
const short = (s, n = 70) => (s && s.length > n ? s.slice(0, s.lastIndexOf(' ', n)) + '...' : s || 'a bill');
const voteTitle = (v) => v.bill_title || v.description || v.question;

async function districtVotes(env, state, district, sinceSql, untilSql = null) {
  const { results: members } = await env.DB.prepare(
    `SELECT bioguide_id, full_name, party, chamber FROM legislators WHERE in_office = 1 AND state = ?
     AND (chamber = 'senate' OR (chamber = 'house' AND district = ?)) ORDER BY chamber, last_name`,
  ).bind(state, district).all();
  const { results: rows } = await env.DB.prepare(
    `SELECT r.vote_id, r.chamber, r.vote_date, r.question, r.result, r.description, r.positions_json, r.source_url,
            b.label AS bill_label, b.title AS bill_title
     FROM roll_calls r LEFT JOIN bills b ON b.bill_id = r.bill_id
     WHERE ${untilSql ? 'r.vote_date >= ? AND r.vote_date < ?' : 'r.vote_date > ? AND r.vote_date >= date(\'now\', \'-3 days\')'}
     ORDER BY r.vote_date DESC LIMIT 60`,
  ).bind(...(untilSql ? [sinceSql, untilSql] : [sinceSql])).all();
  const votes = [];
  for (const r of rows) {
    if (!MAIN.test(r.question || '') || isRule(voteTitle(r))) continue;
    let pos = {};
    try { pos = JSON.parse(r.positions_json || '{}'); } catch { /* ignore */ }
    const mine = members.filter((m) => pos[m.bioguide_id]).map((m) => ({ m, p: pos[m.bioguide_id] }));
    if (mine.length) votes.push({ ...r, mine });
  }
  return { members, votes };
}

export function alertText(votes) {
  const v = votes[0];
  const house = v.mine.find((x) => x.m.chamber === 'house') || v.mine[0];
  const more = votes.length > 1 ? ` Plus ${votes.length - 1} more vote${votes.length > 2 ? 's' : ''}.` : '';
  return {
    title: `${who(house.m)} voted ${WORD[house.p] || house.p} on ${short(v.bill_label || voteTitle(v), 40)}`,
    body: `${short(voteTitle(v), 90)}. Would you have? Tap to weigh in and see if they voted your way.${more}`,
    url: `/?utm_source=alert#week`,
  };
}

// ---------------- Scheduled work (runs from the Worker's 5-minute schedule) ----------------
export async function notifyScheduled(env, now = new Date()) {
  await ensureNotifySchema(env);
  let budget = MAX_SENDS_PER_RUN;
  budget -= await runAlerts(env, now, budget);
  if (budget > 0) await runWeeklyEmail(env, now, budget);
}

// Payday morning (from 9 am Eastern): "your payday receipt is ready". Counts as that person's one alert for the day.
const EVERY_DAYS = { weekly: 7, biweekly: 14 };
export function advancePayday(dayIso, every) {
  const d = new Date(`${dayIso}T12:00:00Z`);
  if (EVERY_DAYS[every]) d.setUTCDate(d.getUTCDate() + EVERY_DAYS[every]);
  else if (every === 'semimonthly') { if (d.getUTCDate() < 15) d.setUTCDate(15); else { d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); } }
  else { const want = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(Math.min(want, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); }
  return d.toISOString().slice(0, 10);
}
const PAYDAY_MSG = { title: 'Your payday receipt is ready', body: "See the federal taxes on this paycheck, where they go, and what Congress did since your last payday.", url: '/payday?utm_source=alert' };

async function runPayday(env, now, budget, keys, cache) {
  if (now.getUTCHours() < 14 || now.getUTCHours() >= 23) return 0;
  const todayIso = now.toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(
    `SELECT endpoint, payday_next, payday_every FROM push_subs WHERE payday_next IS NOT NULL AND payday_next <= ? LIMIT ?`,
  ).bind(todayIso, budget).all();
  let sent = 0;
  for (const s of results) {
    let next = s.payday_next;
    while (next <= todayIso) next = advancePayday(next, s.payday_every);
    await env.DB.prepare(`UPDATE push_subs SET pending = ?, payday_next = ?, last_push_at = datetime('now') WHERE endpoint = ?`)
      .bind(JSON.stringify(PAYDAY_MSG), next, s.endpoint).run();
    // A payday that was missed by more than a day is skipped quietly; only today's gets an alert.
    if (s.payday_next === todayIso) { await sendPush(env, keys, s.endpoint, cache).catch(() => false); sent++; }
  }
  if (sent) console.log(`payday alerts: sent ${sent}`);
  return sent;
}

async function runAlerts(env, now, budget) {
  if (QUIET(now.getUTCHours())) return 0;
  const paydayKeys = await vapidKeys(env), paydayCache = new Map();
  const paid = await runPayday(env, now, budget, paydayKeys, paydayCache);
  budget -= paid;
  if (budget <= 0) return paid;
  const { results: subs } = await env.DB.prepare(
    `SELECT endpoint, state, district, seen_until FROM push_subs
     WHERE last_push_at IS NULL OR last_push_at < datetime('now', ?) ORDER BY last_push_at LIMIT 200`,
  ).bind(`-${ALERT_GAP_HOURS} hours`).all();
  if (!subs.length) return paid;
  const keys = await vapidKeys(env), cache = new Map(), byDistrict = new Map();
  let sent = 0;
  for (const s of subs) {
    if (sent >= budget) break;
    const k = `${s.state}-${s.district}-${s.seen_until}`;
    if (!byDistrict.has(k)) byDistrict.set(k, await districtVotes(env, s.state, s.district, s.seen_until));
    const { votes } = byDistrict.get(k);
    if (!votes.length) continue;
    const newest = votes.reduce((a, v) => (v.vote_date > a ? v.vote_date : a), s.seen_until);
    await env.DB.prepare(`UPDATE push_subs SET pending = ?, seen_until = ?, last_push_at = datetime('now') WHERE endpoint = ?`)
      .bind(JSON.stringify(alertText(votes)), newest, s.endpoint).run();
    await sendPush(env, keys, s.endpoint, cache).catch(() => false);
    sent++;
  }
  if (sent) console.log(`alerts: sent ${sent}`);
  return sent + paid;
}

const mondayOf = (d) => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };

// Saturday from 9 am Eastern: one email per confirmed person about the week that just ended.
async function runWeeklyEmail(env, now, budget) {
  if (!env.EMAIL || !env.MAILING_ADDRESS) return 0;
  if (now.getUTCDay() !== 6 || now.getUTCHours() < 14) return 0;
  const week = mondayOf(now);
  const until = new Date(Date.parse(week) + 7 * 864e5).toISOString().slice(0, 10);
  const { results: subs } = await env.DB.prepare(
    `SELECT email, state, district, token FROM email_subs WHERE confirmed = 1 AND (last_week IS NULL OR last_week < ?) LIMIT ?`,
  ).bind(week, budget).all();
  const cache = new Map();
  let sent = 0;
  for (const s of subs) {
    const k = `${s.state}-${s.district}`;
    if (!cache.has(k)) cache.set(k, await districtVotes(env, s.state, s.district, week, until));
    const { votes, members } = cache.get(k);
    await env.DB.prepare('UPDATE email_subs SET last_week = ? WHERE email = ?').bind(week, s.email).run();
    if (!votes.length) continue; // nothing on quiet weeks, as promised
    const r = await sendMail(env, weeklyEmail(env, s, members, votes));
    if (r.id) sent++;
  }
  if (sent) console.log(`weekly email: sent ${sent}`);
  return sent;
}

export function weeklyEmail(env, s, members, votes) {
  const unsub = `${SITE}/api/unsubscribe?t=${s.token}`;
  const rep = members.find((m) => m.chamber === 'house') || members[0];
  const n = votes.length;
  const subject = `${rep ? who(rep) : 'Your lawmakers'} voted on ${n} bill${n === 1 ? '' : 's'} this week. Did they vote your way?`;
  const items = votes.slice(0, 8).map((v) => `<div style="border-top:1px solid #e4e7ee;padding:12px 0">
      <b>${esc(v.bill_label ? `${v.bill_label}: ` : '')}${esc(short(voteTitle(v), 120))}</b>
      <div style="font-size:13px;color:#5b6577;margin:4px 0">${v.chamber === 'senate' ? 'Senate' : 'House'}: ${esc(v.result || '')}</div>
      <div style="font-size:14px">${v.mine.map(({ m, p }) => `${esc(who(m))}: <b>${esc(WORD[p] || p)}</b>`).join(' &middot; ')}</div>
      <a href="${esc(v.source_url)}" style="font-size:12px;color:#3C3B6E">Official vote record</a></div>`).join('');
  const html = shell(`<h1 style="font-size:20px;margin:0 0 6px">Your week in Congress</h1>
    <p style="margin:0 0 8px">Here is how your lawmakers voted. Would you have voted the same way?</p>
    ${items}
    <p style="margin-top:16px">${button(`${SITE}/?utm_source=email#week`, 'Weigh in and update my report card')}</p>
    <p style="font-size:13px;color:#5b6577">Your report card, with how often each lawmaker voted your way, is saved only on your own phone or computer.</p>`, unsub, env);
  const text = `Your week in Congress\n\n${votes.slice(0, 8).map((v) => `${v.bill_label ? v.bill_label + ': ' : ''}${short(voteTitle(v), 120)}\n${v.mine.map(({ m, p }) => `${who(m)}: ${WORD[p] || p}`).join(', ')}\n`).join('\n')}
Weigh in and update your report card: ${SITE}/?utm_source=email#week\n\nUnsubscribe: ${unsub}\nOur Civics, ${env.MAILING_ADDRESS || ''}`;
  return { to: s.email, subject, html, text, unsubscribeUrl: unsub };
}

// ---------------- Web addresses ----------------
export async function notifyFetch(req, env, url, limited) {
  await ensureNotifySchema(env);
  const p = url.pathname;

  // Weekly email sign-up. Double opt-in: nothing is sent until the person taps the link in the first email.
  if (p === '/api/subscribe' && req.method === 'POST') {
    if (await limited()) return json({ error: 'too many requests, please wait a minute' }, 429);
    const b = await body(req);
    const email = typeof b?.email === 'string' ? b.email.trim().toLowerCase() : '';
    const state = String(b?.state || '').toUpperCase(), district = Number(b?.district);
    if (!validEmail(email)) return json({ error: 'bad email' }, 400);
    if (!validDistrict(state, district)) return json({ error: 'bad district' }, 400);
    await env.DB.prepare(`INSERT INTO email_subs (email, state, district, token) VALUES (?, ?, ?, ?)
      ON CONFLICT (email) DO UPDATE SET state = excluded.state, district = excluded.district`).bind(email, state, district, token()).run();
    const row = await env.DB.prepare('SELECT * FROM email_subs WHERE email = ?').bind(email).first();
    if (row.confirmed) return json({ ok: true, status: 'already' });
    // Don't resend the confirmation more than once an hour.
    if (row.confirm_sent_at && Date.now() - Date.parse(row.confirm_sent_at + 'Z') < 3600e3) return json({ ok: true, status: 'check' });
    const r = await sendConfirm(env, row);
    return json({ ok: true, status: r.id ? 'check' : 'saved' });
  }

  if (p === '/api/confirm' && req.method === 'GET') {
    const t = url.searchParams.get('t') || '';
    const r = await env.DB.prepare('UPDATE email_subs SET confirmed = 1 WHERE token = ?').bind(t).run();
    return Response.redirect(`${SITE}/alerts?email=${r.meta?.changes ? 'confirmed' : 'unknown'}`, 302);
  }

  // One-tap unsubscribe: the link in every email (GET) and the mail app's own button (POST, RFC 8058).
  if (p === '/api/unsubscribe' && (req.method === 'GET' || req.method === 'POST')) {
    const t = url.searchParams.get('t') || '';
    if (t) await env.DB.prepare('DELETE FROM email_subs WHERE token = ?').bind(t).run();
    return req.method === 'POST' ? json({ ok: true }) : Response.redirect(`${SITE}/alerts?email=unsubscribed`, 302);
  }

  if (p === '/api/push/key' && req.method === 'GET') return json({ key: (await vapidKeys(env)).pub });

  if (p === '/api/push/subscribe' && req.method === 'POST') {
    if (await limited()) return json({ error: 'too many requests, please wait a minute' }, 429);
    const b = await body(req);
    const endpoint = b?.endpoint, state = String(b?.state || '').toUpperCase(), district = Number(b?.district);
    if (!validEndpoint(endpoint) || !validDistrict(state, district)) return json({ error: 'bad request' }, 400);
    await env.DB.prepare(`INSERT INTO push_subs (endpoint, state, district) VALUES (?, ?, ?)
      ON CONFLICT (endpoint) DO UPDATE SET state = excluded.state, district = excluded.district`).bind(endpoint, state, district).run();
    return json({ ok: true });
  }

  // Payday reminder: only the next payday date and how often. Never the pay amount.
  if (p === '/api/push/payday' && req.method === 'POST') {
    const b = await body(req);
    const next = String(b?.next || ''), every = String(b?.every || '');
    if (typeof b?.endpoint !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(next) || !['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(every))
      return json({ error: 'bad request' }, 400);
    const r = await env.DB.prepare('UPDATE push_subs SET payday_next = ?, payday_every = ? WHERE endpoint = ?').bind(next, every, b.endpoint).run();
    return r.meta?.changes ? json({ ok: true }) : json({ error: 'turn on alerts first' }, 404);
  }

  if (p === '/api/push/unsubscribe' && req.method === 'POST') {
    const b = await body(req);
    if (typeof b?.endpoint === 'string') await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(b.endpoint).run();
    return json({ ok: true });
  }

  // The phone asks what to show after a (blank) alert arrives.
  if (p === '/api/push/latest' && req.method === 'POST') {
    const b = await body(req);
    const row = typeof b?.endpoint === 'string'
      ? await env.DB.prepare('SELECT pending FROM push_subs WHERE endpoint = ?').bind(b.endpoint).first() : null;
    const msg = row?.pending ? JSON.parse(row.pending) : null;
    return json(msg || { title: 'Your lawmakers voted', body: 'Tap to see how, and whether they voted your way.', url: '/#week' });
  }
  return json({ error: 'not found' }, 404);
}
