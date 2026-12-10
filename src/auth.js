// Optional "Sign in with Google" and "Sign in with LinkedIn" (OpenID Connect).
//
// Privacy rules for this file:
//  - Signing in is optional. Reading, voting and ZIP lookups work without an account.
//  - We keep only what Google or LinkedIn shares for sign-in: their account id, name, email, photo link.
//  - Votes stay anonymous. Nothing here links an account to any vote.
//  - Client secrets live only in the LINKEDIN_CLIENT_SECRET and GOOGLE_CLIENT_SECRET secrets, never in code or logs.
//  - Session tokens are random; only a SHA-256 hash of each one is stored.
//
// Routes:
//   GET  /auth/{linkedin|google}/login?returnTo=/  -> sends the visitor to LinkedIn or Google
//   GET  /auth/{linkedin|google}/callback          -> they send the visitor back here
//   POST /auth/logout                             -> signs out
//   GET  /api/me                                  -> { signedIn, name, picture, tester, providers } for the page header

const PROVIDERS = {
  linkedin: {
    label: 'LinkedIn',
    authorize: 'https://www.linkedin.com/oauth/v2/authorization',
    token: 'https://www.linkedin.com/oauth/v2/accessToken',
    userinfo: 'https://api.linkedin.com/v2/userinfo',
    scope: 'openid profile email',
    stateCookie: 'oc_li_state',
    id: (env) => env.LINKEDIN_CLIENT_ID,
    secret: (env) => env.LINKEDIN_CLIENT_SECRET,
  },
  google: {
    label: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid profile email',
    stateCookie: 'oc_g_state',
    id: (env) => env.GOOGLE_CLIENT_ID,
    secret: (env) => env.GOOGLE_CLIENT_SECRET,
  },
};
const configured = (prov, env) => Boolean(prov.id(env) && prov.secret(env));

const SESSION_COOKIE = 'oc_session';
const SESSION_DAYS = 30;

const enc = new TextEncoder();

function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(s) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function readCookie(req, name) {
  const all = req.headers.get('cookie') || '';
  for (const part of all.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function cookie(name, value, { maxAge, path = '/' }) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

/** Only allow returning to a page on this same site. */
export function safeReturnTo(v) {
  return typeof v === 'string' && /^\/(?![/\\])[\w\-./?=&%#]*$/.test(v) && v.length < 300 ? v : '/';
}

function redirect(location, cookies = []) {
  const h = new Headers({ location, 'cache-control': 'no-store' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(null, { status: 302, headers: h });
}

function page(title, message, status) {
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>` +
      `<link rel="stylesheet" href="/style.css"><main><h1>${esc(title)}</h1><p>${esc(message)}</p><p><a href="/signin">Back to sign-in</a> · <a href="/">Our Civics home</a></p></main>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
}

// Tables are created on first use (once per database).
const authSchemaReady = new WeakMap();
export function ensureAuthSchema(env) {
  if (authSchemaReady.has(env.DB)) return authSchemaReady.get(env.DB);
  const ready = env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,               -- 'linkedin:' or 'google:' + that service's account id ("sub")
      name TEXT, given_name TEXT, email TEXT, email_verified INTEGER, picture TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)'),
  ]).catch((e) => { authSchemaReady.delete(env.DB); throw e; });
  authSchemaReady.set(env.DB, ready);
  return ready;
}

/** Who is signed in, or null. */
export async function currentUser(req, env) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  await ensureAuthSchema(env);
  return env.DB.prepare(
    `SELECT u.id, u.name, u.given_name, u.picture FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
  ).bind(await sha256Hex(token)).first();
}

/** Handles /auth/* and /api/me. Returns null for any other path. */
export async function handleAuth(req, env, fetcher = fetch) {
  const url = new URL(req.url);
  const p = url.pathname;

  if (p === '/api/me' && req.method === 'GET') {
    const u = await currentUser(req, env);
    return new Response(
      JSON.stringify({
        ...(u ? { signedIn: true, name: u.name, firstName: u.given_name, picture: u.picture } : { signedIn: false }),
        // True for testers already past the Cloudflare Access gate (it sets CF_Authorization), so the
        // header can show "Sign in" to them while sign-in is closed to the public. Only changes what
        // the header shows; Access itself still guards /signin and /auth/*.
        tester: readCookie(req, 'CF_Authorization') !== null,
        providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, configured(v, env)])),
      }),
      { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
    );
  }

  const m = p.match(/^\/auth\/(linkedin|google)\/(login|callback)$/);
  const prov = m && PROVIDERS[m[1]];
  const redirectUri = m ? `${url.origin}/auth/${m[1]}/callback` : '';
  const STATE_COOKIE = prov?.stateCookie;

  if (m && m[2] === 'login' && req.method === 'GET') {
    if (!configured(prov, env))
      return page('Sign-in is not set up yet', `${prov.label} sign-in needs its keys added in Cloudflare first.`, 503);
    const state = randomToken(24);
    const returnTo = safeReturnTo(url.searchParams.get('returnTo'));
    const to = new URL(prov.authorize);
    to.search = new URLSearchParams({
      response_type: 'code',
      client_id: prov.id(env),
      redirect_uri: redirectUri,
      state,
      scope: prov.scope,
    }).toString();
    return redirect(to.toString(), [cookie(STATE_COOKIE, `${state}|${returnTo}`, { maxAge: 600, path: '/auth' })]);
  }

  if (m && m[2] === 'callback' && req.method === 'GET') {
    const clearState = cookie(STATE_COOKIE, '', { maxAge: 0, path: '/auth' });
    const saved = readCookie(req, STATE_COOKIE) || '';
    const [savedState, savedReturn] = saved.split('|');
    const state = url.searchParams.get('state');
    if (url.searchParams.get('error')) {
      // e.g. the visitor pressed "Cancel"
      return redirect(safeReturnTo(savedReturn), [clearState]);
    }
    if (!savedState || !state || savedState !== state)
      return page('Sign-in expired', 'Please try signing in again.', 400);
    const code = url.searchParams.get('code');
    if (!code) return page('Sign-in failed', `${prov.label} did not send a sign-in code. Please try again.`, 400);

    // 1. Trade the one-time code for an access token (server to server)
    const tokenRes = await fetcher(prov.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: prov.id(env),
        client_secret: prov.secret(env),
      }),
    });
    if (!tokenRes.ok) {
      console.warn(`${prov.label} token exchange failed`, tokenRes.status);
      return page('Sign-in failed', `${prov.label} did not accept the sign-in. Please try again.`, 502);
    }
    const { access_token: accessToken } = await tokenRes.json();

    // 2. Ask the service who this is (name, email, photo)
    const infoRes = await fetcher(prov.userinfo, { headers: { authorization: `Bearer ${accessToken}` } });
    if (!infoRes.ok) {
      console.warn(`${prov.label} userinfo failed`, infoRes.status);
      return page('Sign-in failed', `Could not read your ${prov.label} profile. Please try again.`, 502);
    }
    const info = await infoRes.json();
    if (!info?.sub) return page('Sign-in failed', `${prov.label} did not identify the account. Please try again.`, 502);

    // 3. Save the account and start a session. The service's access token is not stored.
    await ensureAuthSchema(env);
    const userId = `${m[1]}:${info.sub}`;
    const sessionToken = randomToken(32);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, name, given_name, email, email_verified, picture) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, given_name = excluded.given_name, email = excluded.email,
           email_verified = excluded.email_verified, picture = excluded.picture, last_login_at = datetime('now')`,
      ).bind(userId, info.name ?? null, info.given_name ?? null, info.email ?? null,
        info.email_verified === undefined ? null : info.email_verified ? 1 : 0, info.picture ?? null),
      env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', ?))`)
        .bind(await sha256Hex(sessionToken), userId, `+${SESSION_DAYS} days`),
      env.DB.prepare(`DELETE FROM sessions WHERE expires_at <= datetime('now')`),
    ]);
    return redirect(safeReturnTo(savedReturn), [
      clearState,
      cookie(SESSION_COOKIE, sessionToken, { maxAge: SESSION_DAYS * 86400 }),
    ]);
  }

  if (p === '/auth/logout' && req.method === 'POST') {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) {
      await ensureAuthSchema(env);
      await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
    }
    return new Response(JSON.stringify({ ok: true }), {
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: 0 }),
      },
    });
  }

  return null;
}
