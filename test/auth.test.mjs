// Tests for LinkedIn sign-in. Run with:  node --test test/
// LinkedIn itself is replaced by a stand-in, and the database by Node's built-in SQLite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleAuth, safeReturnTo } from '../src/auth.js';

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const stmt = (sql, vals = []) => ({
    bind: (...v) => stmt(sql, v),
    run: async () => db.prepare(sql).run(...vals),
    all: async () => ({ results: db.prepare(sql).all(...vals) }),
    first: async () => db.prepare(sql).get(...vals) ?? null,
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      db.exec('BEGIN');
      try { for (const s of list) await s.run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

const ORIGIN = 'https://ourcivics.us';
const env = () => ({ DB: fakeD1(), LINKEDIN_CLIENT_ID: 'client123', LINKEDIN_CLIENT_SECRET: 'shh-secret' });
const cookiesOf = (res) => res.headers.getSetCookie();
const cookieValue = (res, name) => {
  const c = cookiesOf(res).find((x) => x.startsWith(name + '='));
  return c ? decodeURIComponent(c.split(';')[0].slice(name.length + 1)) : null;
};

function fakeLinkedIn({ tokenOk = true, sub = 'abc123' } = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/oauth/v2/accessToken')) {
      return tokenOk ? Response.json({ access_token: 'li-token', expires_in: 5184000 }) : new Response('bad', { status: 400 });
    }
    if (String(url).endsWith('/v2/userinfo')) {
      return Response.json({ sub, name: 'Ammre Barakat', given_name: 'Ammre', email: 'a@example.com', email_verified: true, picture: 'https://media.licdn.com/x.jpg' });
    }
    return new Response('not found', { status: 404 });
  };
  f.calls = calls;
  return f;
}

async function signIn(e, li = fakeLinkedIn(), returnTo = '/week.html') {
  const start = await handleAuth(new Request(`${ORIGIN}/auth/linkedin/login?returnTo=${encodeURIComponent(returnTo)}`), e, li);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const stateCookie = cookieValue(start, 'oc_li_state');
  const cb = await handleAuth(
    new Request(`${ORIGIN}/auth/linkedin/callback?code=one-time-code&state=${state}`, {
      headers: { cookie: `oc_li_state=${encodeURIComponent(stateCookie)}` },
    }),
    e,
    li,
  );
  return { start, cb };
}

test('login sends the visitor to LinkedIn with the right settings', async () => {
  const res = await handleAuth(new Request(`${ORIGIN}/auth/linkedin/login?returnTo=/week.html`), env());
  assert.equal(res.status, 302);
  const to = new URL(res.headers.get('location'));
  assert.equal(to.origin + to.pathname, 'https://www.linkedin.com/oauth/v2/authorization');
  assert.equal(to.searchParams.get('client_id'), 'client123');
  assert.equal(to.searchParams.get('redirect_uri'), 'https://ourcivics.us/auth/linkedin/callback');
  assert.equal(to.searchParams.get('scope'), 'openid profile email');
  assert.ok(to.searchParams.get('state').length >= 20);
  assert.ok(!res.headers.get('location').includes('shh-secret'), 'secret must never be in the address');
  const c = cookiesOf(res).find((x) => x.startsWith('oc_li_state='));
  assert.match(c, /HttpOnly/);
  assert.match(c, /Secure/);
  assert.match(c, /SameSite=Lax/);
});

test('full sign-in: creates the account, a session, and /api/me knows who it is', async () => {
  const e = env();
  const li = fakeLinkedIn();
  const { cb } = await signIn(e, li);
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get('location'), '/week.html');
  const token = cookieValue(cb, 'oc_session');
  assert.ok(token && token.length > 30);

  // The secret goes to LinkedIn in the request body, server to server
  const tokenCall = li.calls.find((c) => c.url.endsWith('/accessToken'));
  assert.equal(new URLSearchParams(tokenCall.init.body).get('client_secret'), 'shh-secret');

  // Only a hash of the session token is stored, and the LinkedIn access token is not stored at all
  const row = e.DB.raw.prepare('SELECT token_hash FROM sessions').get();
  assert.notEqual(row.token_hash, token);
  assert.equal(row.token_hash.length, 64);
  const dump = JSON.stringify(e.DB.raw.prepare('SELECT * FROM users').all()) + JSON.stringify(e.DB.raw.prepare('SELECT * FROM sessions').all());
  assert.ok(!dump.includes('li-token'));

  const me = await handleAuth(new Request(`${ORIGIN}/api/me`, { headers: { cookie: `oc_session=${token}` } }), e);
  assert.deepEqual(await me.json(), { signedIn: true, name: 'Ammre Barakat', firstName: 'Ammre', picture: 'https://media.licdn.com/x.jpg', tester: false, providers: { linkedin: true, google: false } });
});

test('signing in again updates the same account instead of making a new one', async () => {
  const e = env();
  await signIn(e);
  await signIn(e);
  assert.equal(e.DB.raw.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal(e.DB.raw.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 2);
});

test('rejects a callback whose state does not match (protects against forged sign-ins)', async () => {
  const e = env();
  const li = fakeLinkedIn();
  const res = await handleAuth(
    new Request(`${ORIGIN}/auth/linkedin/callback?code=x&state=attacker`, { headers: { cookie: 'oc_li_state=real-state%7C%2F' } }),
    e,
    li,
  );
  assert.equal(res.status, 400);
  assert.equal(li.calls.length, 0, 'must not contact LinkedIn');
});

test('pressing Cancel on LinkedIn just returns to the page', async () => {
  const res = await handleAuth(
    new Request(`${ORIGIN}/auth/linkedin/callback?error=user_cancelled_login&state=s`, { headers: { cookie: 'oc_li_state=s%7C%2Fweek.html' } }),
    env(),
  );
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/week.html');
});

test('a failed LinkedIn token exchange shows a friendly error and signs no one in', async () => {
  const e = env();
  const { cb } = await signIn(e, fakeLinkedIn({ tokenOk: false }));
  assert.equal(cb.status, 502);
  assert.equal(cookieValue(cb, 'oc_session'), null);
});

test('sign out ends the session', async () => {
  const e = env();
  const { cb } = await signIn(e);
  const token = cookieValue(cb, 'oc_session');
  const out = await handleAuth(new Request(`${ORIGIN}/auth/logout`, { method: 'POST', headers: { cookie: `oc_session=${token}` } }), e);
  assert.match(cookiesOf(out)[0], /Max-Age=0/);
  const me = await handleAuth(new Request(`${ORIGIN}/api/me`, { headers: { cookie: `oc_session=${token}` } }), e);
  assert.deepEqual(await me.json(), { signedIn: false, tester: false, providers: { linkedin: true, google: false } });
});

test('without the secret, sign-in explains it is not set up instead of breaking', async () => {
  const res = await handleAuth(new Request(`${ORIGIN}/auth/linkedin/login`), { DB: fakeD1(), LINKEDIN_CLIENT_ID: 'c' });
  assert.equal(res.status, 503);
});

test('only returns to pages on this site', () => {
  assert.equal(safeReturnTo('/week.html'), '/week.html');
  assert.equal(safeReturnTo('/?zip=94103'), '/?zip=94103');
  assert.equal(safeReturnTo('https://evil.example'), '/');
  assert.equal(safeReturnTo('//evil.example'), '/');
  assert.equal(safeReturnTo('/\\evil.example'), '/');
  assert.equal(safeReturnTo(null), '/');
});

test('other paths are left alone', async () => {
  assert.equal(await handleAuth(new Request(`${ORIGIN}/api/tally?bill=x`), env()), null);
});

// ---------- Google ----------
function fakeGoogle() {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url) === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'g-token', id_token: 'x' });
    if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo')
      return Response.json({ sub: '1098', name: 'Pat Doe', given_name: 'Pat', email: 'pat@example.com', email_verified: true, picture: 'https://lh3.googleusercontent.com/p' });
    return new Response('not found', { status: 404 });
  };
  f.calls = calls;
  return f;
}

test('Google sign-in: same flow, its own state cookie, account saved as google:<id>', async () => {
  const e = { ...env(), GOOGLE_CLIENT_ID: 'g-client', GOOGLE_CLIENT_SECRET: 'g-secret' };
  const g = fakeGoogle();
  const start = await handleAuth(new Request(`${ORIGIN}/auth/google/login?returnTo=/`), e, g);
  const to = new URL(start.headers.get('location'));
  assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(to.searchParams.get('redirect_uri'), `${ORIGIN}/auth/google/callback`);
  assert.equal(to.searchParams.get('client_id'), 'g-client');
  const stateCookie = cookieValue(start, 'oc_g_state');
  const cb = await handleAuth(
    new Request(`${ORIGIN}/auth/google/callback?code=c&state=${to.searchParams.get('state')}`, {
      headers: { cookie: `oc_g_state=${encodeURIComponent(stateCookie)}` },
    }), e, g);
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get('location'), '/');
  const tokenCall = g.calls.find((c) => c.url === 'https://oauth2.googleapis.com/token');
  assert.equal(new URLSearchParams(tokenCall.init.body).get('client_secret'), 'g-secret');
  assert.equal(e.DB.raw.prepare('SELECT id FROM users').get().id, 'google:1098');
  const me = await handleAuth(new Request(`${ORIGIN}/api/me`, { headers: { cookie: `oc_session=${cookieValue(cb, 'oc_session')}` } }), e);
  assert.deepEqual(await me.json(), { signedIn: true, name: 'Pat Doe', firstName: 'Pat', picture: 'https://lh3.googleusercontent.com/p', tester: false, providers: { linkedin: true, google: true } });
});

test('Google sign-in without its keys shows a friendly "not set up yet" page', async () => {
  const res = await handleAuth(new Request(`${ORIGIN}/auth/google/login`), env());
  assert.equal(res.status, 503);
  assert.match(await res.text(), /Google sign-in needs its keys/);
});

test('/api/me flags testers who are past the Cloudflare Access gate', async () => {
  const e = env();
  const pub = await (await handleAuth(new Request(`${ORIGIN}/api/me`), e)).json();
  assert.equal(pub.tester, false);
  const t = await (await handleAuth(new Request(`${ORIGIN}/api/me`, { headers: { cookie: 'CF_Authorization=abc.def.ghi' } }), e)).json();
  assert.equal(t.tester, true);
  assert.equal(t.signedIn, false);
});
