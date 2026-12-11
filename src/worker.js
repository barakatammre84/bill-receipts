// The data engine (official bills, votes, the House schedule) runs inside this Worker on the free plan.
import { ENGINE_API_PATHS, RELAY_PATH, engineFetch, engineRelay, engineScheduled } from '../engine/src/lite/index.ts';
import { districtForAddress } from './district.js';
// Optional "Sign in with LinkedIn". Votes stay anonymous either way.
import { handleAuth } from './auth.js';
// Weekly email and phone alerts when your lawmakers vote.
import { NOTIFY_PATHS, notifyFetch, notifyScheduled } from './notify.js';

const ITEMS = new Set(['bill', 'milcon-va', 'leg-branch', 'va-nics', 'health', 'organ']);
const BILLS = new Set(['hr1520-cr-dec2026']);
// Any bill with an official roll call can also be voted on from the weekly list, by its roll call id
// ("house-2026-343", "senate-119-2-310"). Only the whole-bill item applies to these.
const ROLLCALL = /^(house-\d{4}-\d{1,4}|senate-\d{2,3}-\d-\d{1,4})$/;
const knownBill = (bill, item) => BILLS.has(bill) || (typeof bill === 'string' && ROLLCALL.test(bill) && item === 'bill');
const CHOICES = new Set(['yea', 'nay', 'unsure']);
// screen_0..screen_4 count how many visitors reach each step, to see where people drop off.
const EVENTS = new Set(['week_vote', 'record_view', 'share', 'preorder_click', 'zip_lookup', 'screen_0', 'screen_1', 'screen_2', 'screen_3', 'screen_4', 'screen_5', 'send_copy_open', 'send_call', 'send_x', 'screen_home', 'alerts_view', 'alerts_push_on', 'alerts_email', 'alert_open', 'email_open', 'payday_view', 'payday_sample', 'payday_alert_on', 'payday_calendar']);

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

// Limits how fast one network can vote or sign up, so a script can't stuff the counts.
// The IP address is only used for counting in memory at Cloudflare; it is never saved.
async function tooFast(env, req, kind) {
  const limiter = kind === 'signup' ? env.SIGNUP_LIMIT : env.VOTE_LIMIT;
  if (!limiter) return false;
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  const { success } = await limiter.limit({ key: `${kind}:${ip}` });
  return !success;
}
const slowDown = () => json({ error: 'too many requests, please wait a minute' }, 429);

// Bot check (Cloudflare Turnstile). Off until TURNSTILE_SECRET is set as a secret on the Worker
// and TURNSTILE_SITE_KEY as a variable. Each browser passes the check once, before its first vote.
async function humanChecked(env, req, sid, token) {
  if (!env.TURNSTILE_SECRET) return true;
  const seen = await env.DB.prepare('SELECT 1 FROM verified WHERE sid = ?').bind(sid).first();
  if (seen) return true;
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  const ip = req.headers.get('cf-connecting-ip'); if (ip) form.append('remoteip', ip);
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form })
    .then((x) => x.json()).catch(() => null);
  // If Cloudflare's checker itself can't be reached, let the vote through rather than lose it;
  // the per-network rate limit still applies.
  if (r === null) { console.log('turnstile siteverify unreachable'); return true; }
  if (!r.success) return false;
  await env.DB.prepare('INSERT OR IGNORE INTO verified (sid) VALUES (?)').bind(sid).run();
  return true;
}

async function body(req) {
  try { return await req.json(); } catch { return null; }
}
const validSid = (s) => typeof s === 'string' && /^[a-z0-9-]{16,64}$/i.test(s);

async function tally(env, bill) {
  const { results } = await env.DB.prepare(
    'SELECT item, choice, COUNT(*) AS n FROM votes WHERE bill = ? GROUP BY item, choice'
  ).bind(bill).all();
  const out = {};
  for (const r of results) (out[r.item] ??= { yea: 0, nay: 0, unsure: 0 })[r.choice] = r.n;
  return out;
}

// Creates the tables on first use, so a new database needs no manual setup.
let schemaReady = null;
function ensureSchema(env) {
  schemaReady ??= env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS votes (bill TEXT NOT NULL, item TEXT NOT NULL, sid TEXT NOT NULL,
      choice TEXT NOT NULL CHECK (choice IN ('yea','nay','unsure')), zip3 TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (bill, item, sid))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS signups (email TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS events (name TEXT NOT NULL, bill TEXT, sid TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    // Browsers that passed the bot check once. Holds only the random browser code, nothing personal.
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS verified (sid TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
  ]).catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p.startsWith('/auth/') || p === '/api/me') {
      const res = await handleAuth(req, env);
      if (res) return res;
    }
    // Official Senate vote files relayed by our GitHub Action (senate.gov often refuses Cloudflare's servers).
    if (p === RELAY_PATH && req.method === 'POST') return engineRelay(req, env);
    if (p.startsWith('/api/')) await ensureSchema(env);

    if (p === '/api/tally' && req.method === 'GET') {
      const bill = url.searchParams.get('bill');
      if (!knownBill(bill, 'bill')) return json({ error: 'unknown bill' }, 400);
      return json(await tally(env, bill));
    }

    if (p === '/api/vote' && req.method === 'POST') {
      if (await tooFast(env, req, 'vote')) return slowDown();
      const b = await body(req);
      if (!b || !knownBill(b.bill, b.item) || !ITEMS.has(b.item) || !CHOICES.has(b.choice) || !validSid(b.sid))
        return json({ error: 'bad request' }, 400);
      if (!(await humanChecked(env, req, b.sid, b.ts))) return json({ error: 'bot check needed' }, 403);
      const zip3 = typeof b.zip === 'string' && /^\d{5}$/.test(b.zip) ? b.zip.slice(0, 3) : null;
      await env.DB.prepare(
        `INSERT INTO votes (bill, item, sid, choice, zip3) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (bill, item, sid) DO UPDATE SET choice = excluded.choice, zip3 = COALESCE(excluded.zip3, votes.zip3)`
      ).bind(b.bill, b.item, b.sid, b.choice, zip3).run();
      return json(await tally(env, b.bill));
    }

    // Settings the pages need. The Turnstile site key is public by design.
    if (p === '/api/config' && req.method === 'GET') {
      return json({ turnstile: env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY ? env.TURNSTILE_SITE_KEY : null });
    }

    // Street address -> congressional district, through the Census Bureau. The address arrives in the
    // request body (never the URL, so it stays out of request logs) and is not saved anywhere.
    if (p === '/api/district' && req.method === 'POST') {
      if (await tooFast(env, req, 'district')) return slowDown();
      const b = await body(req);
      const address = typeof b?.address === 'string' ? b.address.replace(/\s+/g, ' ').trim() : '';
      if (address.length < 8 || address.length > 200) return json({ error: 'bad address' }, 400);
      try {
        return json(await districtForAddress(address));
      } catch {
        return json({ error: 'lookup unavailable' }, 503);
      }
    }

    if (p === '/api/signup' && req.method === 'POST') {
      if (await tooFast(env, req, 'signup')) return slowDown();
      const b = await body(req);
      const email = typeof b?.email === 'string' ? b.email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json({ error: 'bad email' }, 400);
      await env.DB.prepare('INSERT OR IGNORE INTO signups (email) VALUES (?)').bind(email).run();
      return json({ ok: true });
    }

    if (p === '/api/event' && req.method === 'POST') {
      const b = await body(req);
      // from_x, from_bluesky, ...: a visitor arrived from one of our own posts (tracked link).
      const fromPost = typeof b?.name === 'string' && /^from_(x|bluesky|reddit|creator|email|alert|calendar|other)$/.test(b.name);
      // explain_<term>: someone opened a plain-language explainer (public/explain.js). Counts only.
      const explain = typeof b?.name === 'string' && /^explain_[a-z0-9-]{1,40}$/.test(b.name);
      // share_<take> / share_week_<take> / share_match_<take>: a share, with the reaction the person picked (if any).
      const share = typeof b?.name === 'string' && /^share(_week|_match)?(_(agree|proud|hopeful|undecided|frustrated|outraged))?$/.test(b.name);
      if (!b || !(EVENTS.has(b.name) || fromPost || explain || share)) return json({ error: 'bad request' }, 400);
      await env.DB.prepare('INSERT INTO events (name, bill, sid) VALUES (?, ?, ?)')
        .bind(b.name, knownBill(b.bill, 'bill') ? b.bill : null, validSid(b.sid) ? b.sid : null).run();
      return json({ ok: true });
    }

    if (NOTIFY_PATHS.test(p)) return notifyFetch(req, env, url, () => tooFast(env, req, 'signup'));

    if (ENGINE_API_PATHS.test(p) && (req.method === 'GET' || req.method === 'HEAD')) return engineFetch(req, env);

    if (p.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(req);
  },

  // Automatic government data feeds. The schedule is "triggers" in wrangler.jsonc.
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(engineScheduled(controller.cron, controller.scheduledTime, env));
    // Alerts and the weekly email: twice an hour, at :15 and :45, after that slot's data job.
    const m = new Date(controller.scheduledTime).getUTCMinutes();
    if (m === 15 || m === 45) ctx.waitUntil(notifyScheduled(env, new Date(controller.scheduledTime)).catch((e) => console.log(`notify: ${e?.message}`)));
  },
};
