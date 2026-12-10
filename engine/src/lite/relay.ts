// Senate relay. senate.gov's firewall often refuses downloads that come from Cloudflare's servers
// (about half our runs on Dec 10, 2026), while GitHub's servers get the same files without trouble.
// So a scheduled GitHub Action (.github/workflows/senate-relay.yml) downloads the official Senate files,
// identifying itself honestly, and hands them to this endpoint. Nothing is changed on the way: the Worker
// reads the official XML with the same code as its own downloads, and each vote keeps its senate.gov link.
//
// Only that workflow, running from this repository's main branch, can post here. GitHub signs a short-lived
// token for each run (OpenID Connect), and we check the signature against GitHub's published keys.
// No password or shared secret needs to be stored anywhere.
import type { DB } from "../db/store";
import type { Fetcher } from "../lib/http";
import { runLogged } from "../lib/run";
import { congressForDate } from "../lib/util";
import { senateMenuUrl } from "../sources/vote-shared";
import { syncSenateVotesLite } from "./jobs";

export const RELAY_PATH = "/api/relay/senate";
export const RELAY_AUDIENCE = "ourcivics-senate-relay";
const ISSUER = "https://token.actions.githubusercontent.com";
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const REPO = "barakatammre84/bill-receipts";
const WORKFLOW = `${REPO}/.github/workflows/senate-relay.yml@refs/heads/main`;
/** Votes read per request; keeps each request well under the free plan's 10 ms of computer time. */
export const VOTES_PER_CALL = 4;
const MAX_BODY = 1_500_000;

const VOTE_URL = /^https:\/\/www\.senate\.gov\/legislative\/LIS\/roll_call_votes\/vote\d{4}\/vote_\d{3}_\d_\d{5}\.xml$/;
const MENU_URL = /^https:\/\/www\.senate\.gov\/legislative\/LIS\/roll_call_lists\/vote_menu_\d{3}_\d\.xml$/;

type Jwk = JsonWebKey & { kid?: string };
let jwksCache: { at: number; keys: Jwk[] } | null = null;

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

async function githubKeys(fetchJson: (url: string) => Promise<{ keys: Jwk[] }>, refresh = false): Promise<Jwk[]> {
  if (!refresh && jwksCache && Date.now() - jwksCache.at < 3_600_000) return jwksCache.keys;
  const { keys } = await fetchJson(JWKS_URL);
  jwksCache = { at: Date.now(), keys };
  return keys;
}

/** Checks that the token was signed by GitHub for our relay workflow on main. Returns the reason if not. */
export async function checkGithubToken(
  token: string,
  now = Date.now(),
  fetchJson: (url: string) => Promise<{ keys: Jwk[] }> = (u) => fetch(u).then((r) => r.json() as Promise<{ keys: Jwk[] }>),
): Promise<string | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return "not a token";
  let header: { alg?: string; kid?: string }, claims: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder().decode(b64url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64url(parts[1])));
  } catch {
    return "unreadable token";
  }
  if (header.alg !== "RS256") return "wrong signature type";
  let jwk = (await githubKeys(fetchJson)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await githubKeys(fetchJson, true)).find((k) => k.kid === header.kid);
  if (!jwk) return "unknown signing key";
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), signed))) return "bad signature";
  const secs = now / 1000;
  if (claims.iss !== ISSUER) return "wrong issuer";
  if (claims.aud !== RELAY_AUDIENCE) return "wrong audience";
  if (typeof claims.exp !== "number" || claims.exp < secs) return "expired";
  if (typeof claims.nbf === "number" && claims.nbf > secs + 60) return "not yet valid";
  if (claims.repository !== REPO) return "wrong repository";
  if (claims.ref !== "refs/heads/main") return "wrong branch";
  if (claims.job_workflow_ref !== WORKFLOW && claims.workflow_ref !== WORKFLOW) return "wrong workflow";
  if (claims.event_name !== "schedule" && claims.event_name !== "workflow_dispatch") return "wrong trigger";
  return null;
}

export interface RelayBody {
  /** Vote numbers listed in each official Senate vote list, by the list's senate.gov address. */
  menus?: Record<string, number[]>;
  /** Official vote files, by their senate.gov address. */
  votes?: Record<string, string>;
}

/**
 * Without menus: answers which vote lists to download. With menus but no votes: answers which vote files
 * are still missing (newest first). With votes: saves them and logs the run as "senate_relay".
 */
export async function handleRelayBody(db: DB, body: RelayBody, now = new Date()): Promise<Record<string, unknown>> {
  const { congress, session } = congressForDate(now);
  if (!body.menus) {
    return { menus: (session === 2 ? [2, 1] : [1]).map((s) => senateMenuUrl(congress, s)) };
  }
  const menus = new Map<string, number[]>();
  for (const [url, nums] of Object.entries(body.menus)) {
    if (!MENU_URL.test(url) || !Array.isArray(nums)) throw new Error("bad vote list");
    menus.set(url, nums.filter((n) => Number.isInteger(n) && n > 0 && n < 100_000));
  }
  const votes = new Map<string, string>();
  for (const [url, xml] of Object.entries(body.votes ?? {})) {
    if (!VOTE_URL.test(url) || typeof xml !== "string") throw new Error("bad vote file");
    votes.set(url, xml);
  }
  if (votes.size > VOTES_PER_CALL) throw new Error("too many votes in one request");

  // Serve the job's downloads from what GitHub sent; anything else is noted as still wanted.
  const wanted: string[] = [];
  const get: Fetcher = async (url) => {
    const nums = menus.get(url);
    if (nums) return { status: 200, body: nums.map((n) => `<vote_number>${n}</vote_number>`).join("") };
    const xml = votes.get(url);
    if (xml !== undefined) return { status: 200, body: xml };
    if (VOTE_URL.test(url)) wanted.push(url);
    return { status: 404, body: "" };
  };
  const opts = { now, senatePerRun: VOTES_PER_CALL };
  if (votes.size === 0) {
    await syncSenateVotesLite(db, get, opts);
    return { wanted };
  }
  const r = await runLogged(db, "senate_relay", () => syncSenateVotesLite(db, get, opts));
  return { ok: r.ok, saved: r.items, message: r.message };
}

export async function handleRelay(req: Request, db: DB): Promise<Response> {
  const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const auth = req.headers.get("authorization") ?? "";
  const why = auth.startsWith("Bearer ") ? await checkGithubToken(auth.slice(7)) : "no token";
  if (why) return reply({ error: `not allowed: ${why}` }, 401);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return reply({ error: "too large" }, 413);
  let body: RelayBody;
  try {
    body = (await req.json()) as RelayBody;
  } catch {
    return reply({ error: "bad request" }, 400);
  }
  try {
    return reply(await handleRelayBody(db, body ?? {}));
  } catch (e) {
    return reply({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
}

