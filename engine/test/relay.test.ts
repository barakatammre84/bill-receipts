// Senate relay: only our own GitHub workflow on main may post, and relayed official files are saved
// exactly as if the Worker had downloaded them itself.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyMigrations, openLocalDb } from "../scripts/sqlite-db";
import { senateMenuUrl, senateVoteUrl } from "../src/sources/vote-shared";
import { checkGithubToken, handleRelayBody, RELAY_AUDIENCE, VOTES_PER_CALL } from "../src/lite/relay";

const fx = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const enc = (o: unknown) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");

async function signer(kid: string) {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey), kid };
  const sign = async (claims: Record<string, unknown>, headerKid = kid) => {
    const head = `${enc({ alg: "RS256", kid: headerKid })}.${enc(claims)}`;
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head));
    return `${head}.${Buffer.from(sig).toString("base64url")}`;
  };
  return { jwk, sign };
}

const NOW = Date.parse("2026-12-10T09:00:00Z");
const good = {
  iss: "https://token.actions.githubusercontent.com",
  aud: RELAY_AUDIENCE,
  exp: NOW / 1000 + 300,
  repository: "barakatammre84/bill-receipts",
  ref: "refs/heads/main",
  workflow_ref: "barakatammre84/bill-receipts/.github/workflows/senate-relay.yml@refs/heads/main",
  job_workflow_ref: "barakatammre84/bill-receipts/.github/workflows/senate-relay.yml@refs/heads/main",
  event_name: "schedule",
};

describe("GitHub token check", async () => {
  const { jwk, sign } = await signer("k1");
  const other = await signer("k1"); // same key name, different key: a forged token
  const keys = async () => ({ keys: [jwk] });

  it("accepts our relay workflow on main", async () => {
    expect(await checkGithubToken(await sign(good), NOW, keys)).toBeNull();
    expect(await checkGithubToken(await sign({ ...good, event_name: "workflow_dispatch" }), NOW, keys)).toBeNull();
  });

  it("refuses forks, other branches, other workflows, pull requests, old and forged tokens", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...good, repository: "someone/bill-receipts" }, "wrong repository"],
      [{ ...good, ref: "refs/heads/feature" }, "wrong branch"],
      [{ ...good, workflow_ref: "x", job_workflow_ref: "barakatammre84/bill-receipts/.github/workflows/other.yml@refs/heads/main" }, "wrong workflow"],
      [{ ...good, event_name: "pull_request" }, "wrong trigger"],
      [{ ...good, aud: "something-else" }, "wrong audience"],
      [{ ...good, exp: NOW / 1000 - 1 }, "expired"],
    ];
    for (const [claims, why] of cases) expect(await checkGithubToken(await sign(claims), NOW, keys)).toBe(why);
    expect(await checkGithubToken(await other.sign(good), NOW, keys)).toBe("bad signature");
    expect(await checkGithubToken(await sign(good, "k9"), NOW, keys)).toBe("unknown signing key");
    expect(await checkGithubToken("abc", NOW, keys)).toBe("not a token");
  });
});

describe("relayed Senate files", () => {
  const vote = fx("senate-119-1-648.xml");
  const asVote = (n: number) =>
    vote.replace(/<vote_number>648<\/vote_number>/, `<vote_number>${n}</vote_number>`).replace(/<session>1<\/session>/, "<session>2</session>");
  const now = new Date("2026-12-10T09:00:00Z");

  it("asks for the vote lists, then the newest missing votes, then saves them with their senate.gov links", async () => {
    const db = openLocalDb();
    applyMigrations(db);
    db.raw.exec(`INSERT INTO legislators (bioguide_id, lis_id, full_name, chamber, state, in_office, updated_at) VALUES ('C000127', 'S275', 'Maria Cantwell', 'senate', 'WA', 1, 'x')`);

    const step1 = await handleRelayBody(db, {}, now);
    expect(step1.menus).toEqual([senateMenuUrl(119, 2), senateMenuUrl(119, 1)]);

    const menus = { [senateMenuUrl(119, 2)]: [1, 2, 3, 4, 5, 6], [senateMenuUrl(119, 1)]: [] };
    const step2 = await handleRelayBody(db, { menus }, now);
    expect(step2.wanted).toEqual([6, 5, 4, 3].map((n) => senateVoteUrl(119, 2, n)));

    const votes = Object.fromEntries((step2.wanted as string[]).map((u) => [u, asVote(Number(u.slice(-9, -4)))]));
    const step3 = await handleRelayBody(db, { menus, votes }, now);
    expect(step3).toMatchObject({ ok: true, saved: 4 });
    const rows = db.raw.prepare("SELECT vote_id, source_url, positions_json FROM roll_calls ORDER BY roll_number DESC").all() as any[];
    expect(rows.map((r) => r.vote_id)).toEqual(["senate-119-2-6", "senate-119-2-5", "senate-119-2-4", "senate-119-2-3"]);
    expect(rows[0].source_url).toBe(senateVoteUrl(119, 2, 6));
    expect(Object.keys(JSON.parse(rows[0].positions_json))).toContain("C000127");
    const log = db.raw.prepare("SELECT job, ok FROM sync_log").all() as any[];
    expect(log).toEqual([{ job: "senate_relay", ok: 1 }]);

    expect((await handleRelayBody(db, { menus }, now)).wanted).toEqual([2, 1].map((n) => senateVoteUrl(119, 2, n)));
  });

  it("refuses anything that isn't an official senate.gov vote address, or too many at once", async () => {
    const db = openLocalDb();
    applyMigrations(db);
    const menus = { [senateMenuUrl(119, 2)]: [1] };
    await expect(handleRelayBody(db, { menus: { "https://evil.example/vote_menu_119_2.xml": [1] } }, now)).rejects.toThrow(/vote list/);
    await expect(handleRelayBody(db, { menus, votes: { "https://evil.example/x.xml": "<roll_call_vote/>" } }, now)).rejects.toThrow(/vote file/);
    const many = Object.fromEntries(Array.from({ length: VOTES_PER_CALL + 1 }, (_, i) => [senateVoteUrl(119, 2, i + 1), asVote(i + 1)]));
    await expect(handleRelayBody(db, { menus, votes: many }, now)).rejects.toThrow(/too many/);
  });
});
