// Downloads official Senate vote files from senate.gov and hands them, unchanged, to the site.
// See .github/workflows/senate-relay.yml and engine/src/lite/relay.ts.
const SITE = process.env.SITE ?? "https://ourcivics.us";
const ENDPOINT = `${SITE}/api/relay/senate`;
const UA = "BillReceipts/0.1 (nonpartisan civic data engine; github.com/barakatammre84/bill-receipts)";
const PER_CALL = 4; // must match VOTES_PER_CALL in relay.ts
const MAX_ROUNDS = 8; // up to 32 votes per run, at a polite pace
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function githubToken() {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: bearer } = process.env;
  if (!url || !bearer) throw new Error("No GitHub ID token available (needs permissions: id-token: write)");
  const r = await fetch(`${url}&audience=ourcivics-senate-relay`, { headers: { authorization: `Bearer ${bearer}` } });
  if (!r.ok) throw new Error(`GitHub ID token request failed: ${r.status}`);
  return (await r.json()).value;
}

async function site(body) {
  // A fresh token each call: they last only a few minutes.
  const r = await fetch(ENDPOINT, {
    method: "POST",
    headers: { authorization: `Bearer ${await githubToken()}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Site answered ${r.status}: ${JSON.stringify(data)}`);
  return data;
}

async function senate(url) {
  const r = await fetch(url, { headers: { "user-agent": UA, accept: "application/xml, text/xml, */*" } });
  await sleep(700);
  if (r.status !== 200) {
    console.log(`  ${url}: HTTP ${r.status}`);
    return null;
  }
  return r.text();
}

const { menus: menuUrls } = await site({});
const menus = {};
for (const url of menuUrls) {
  const xml = await senate(url);
  if (xml === null) throw new Error(`senate.gov refused the vote list ${url}`);
  menus[url] = [...xml.matchAll(/<vote_number>\s*(\d+)\s*<\/vote_number>/g)].map((m) => Number(m[1]));
  console.log(`${url}: ${menus[url].length} votes listed`);
}

let total = 0;
const tried = new Set();
for (let round = 0; round < MAX_ROUNDS; round++) {
  const wanted = ((await site({ menus })).wanted ?? []).filter((u) => !tried.has(u));
  if (!wanted.length) break; // all loaded, or only votes senate.gov hasn't posted yet
  wanted.forEach((u) => tried.add(u));
  for (let i = 0; i < wanted.length; i += PER_CALL) {
    const votes = {};
    for (const url of wanted.slice(i, i + PER_CALL)) {
      const xml = await senate(url);
      if (xml !== null) votes[url] = xml;
    }
    if (!Object.keys(votes).length) continue;
    const r = await site({ menus, votes });
    console.log(`saved ${r.saved}: ${r.message}`);
    total += r.saved ?? 0;
    if (!r.saved) round = MAX_ROUNDS; // nothing new got saved: stop instead of looping
  }
}
console.log(`Done: ${total} Senate votes relayed.`);
