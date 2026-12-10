# Bill Receipts prototype

A no-login "bill receipt" page for the December 2026 stopgap spending bill, built as one step per phone screen: (1) a plain question with Yes / No / Not sure, (2) your vote next to the House result plus a ZIP-code box, (3) how your representative and senators voted, with a Share button, (4) the 5 parts inside the bill, one card at a time (Keep it / Cut it / Skip), (5) your finished receipt, email signup and a "Civic Pro" $4.99 interest button. The phone back button moves between steps. Colors are red, white and navy; Yes and No are never shown in party colors.

The plain-language question, summary and short part texts live in public/data/receipt.json (question, summary, yes_label, house, senate_status, riders[].short_title/short_text). The page can be added to a phone home screen (public/manifest.webmanifest, public/icons/).

Drop-off tracking: the page logs events screen_0 to screen_4 in the events table, so you can count how many visitors reach each step. Votes are still stored as yea/nay/unsure.

Runs on Cloudflare Workers (static files + a small API) with a Cloudflare D1 database. Both fit in Cloudflare's free tier at test-scale traffic.

## Automatic government data feeds (free plan)

The same Worker also keeps its own copy of the official record. One schedule runs every 5 minutes and takes turns between these jobs (see `jobForTime` in engine/src/lite/index.ts):

| Every | What | Official source |
|---|---|---|
| 10 min | New House votes, with how every member voted (newest first; older ones fill in over a few days) | House Clerk, clerk.house.gov |
| 20 min | New Senate votes, with how every senator voted | Senate, senate.gov |
| hour | The House's plan for this week and next | House floor schedule, docs.house.gov |
| 30 min | Title, status, sponsor and the nonpartisan CRS summary for bills on the schedule or voted on lately | Congress.gov API (needs the `CONGRESS_API_KEY` secret) |
| day | Members of Congress | unitedstates/congress-legislators |

Pages and data:
- `/week.html`: "What Congress is voting on this week", with your own lawmakers' votes after you enter a ZIP code.
- `/api/week`, `/api/lawmakers?state=NC&district=12`, `/api/votes`, `/api/members/{bioguide}/votes`, `/api/health` (how each feed last ran).

It is sized for Cloudflare's free plan: each run does a little work in under 10 ms, and each vote is stored as one database row so the daily write allowance is never reached. The code is in `engine/` (see `engine/src/lite/`). The fuller engine in `engine/` (every bill since 2025 plus the "receipts" flags) needs the $5/month Workers Paid plan and is not switched on.

## Run it on a computer
    npm install
    npx wrangler d1 execute bill-receipts --local --file schema.sql
    npx wrangler dev

## Where the data comes from
- House vote: House Clerk roll call 343, Dec 9, 2026 (https://clerk.house.gov/evs/2026/roll343.xml). Totals 344 Yea / 74 Nay / 14 Not Voting match the Clerk exactly.
- Members: unitedstates/congress-legislators (public domain), legislators-current.yaml.
- ZIP to district: OpenSourceActivismTech/us-zipcodes-congress zccd.csv, built from Census 2020 blocks with 119th Congress districts (the districts in force for this vote).
- Bill content: public/data/receipt.json. Each line has a source link and a `checked` flag.

## Still to hand-check before anyone outside sees it
Lines marked `"checked": false` come from the House Appropriations Committee summaries, not yet compared to the bill text:
- MilCon-VA totals ($173.2B, $123.4B VA medical care, $2.2B family housing)
- Legislative Branch total ($8.332B) and "unspent office money goes to debt reduction"
- VA gun background-check (NICS) provision
- Health extenders (Div. D Secs. 101-102, 304, 308)
- Organ transplant disability provision (Div. G)
- Senate status ("has not voted yet") must be updated as soon as the Senate acts.
- CA-34 (Jimmy Gomez) is in the member list but not on roll call 343; confirm why before showing "Not on this roll call". FL-20 and TX-23 show as vacant.

## Privacy
Votes are anonymous: a random id kept in the visitor's browser, plus only the first 3 digits of a ZIP code if given. Emails are stored only for the "next receipt" signup.

**Optional "Sign in with LinkedIn"** (`src/auth.js`). Everything works without signing in. When someone does sign in, we keep only what LinkedIn shares for sign-in: their LinkedIn member id, name, email and photo link (tables `users` and `sessions`). Signing in is **not linked to any vote**. Session cookies are random and only a hash of each is stored; LinkedIn's access token is never stored.

## LinkedIn sign-in setup
- LinkedIn developer app: **OurCivics.us** (Client ID `86b1u8oqshtax7`, in `wrangler.jsonc`), product "Sign In with LinkedIn using OpenID Connect" (scopes `openid profile email`).
- Registered return addresses: `https://ourcivics.us/auth/linkedin/callback` and `http://localhost:8787/auth/linkedin/callback`. Sign-in only works on those two addresses.
- The **client secret** must be added once in Cloudflare: Workers & Pages → bill-receipts → Settings → Variables and Secrets → Add → type **Secret**, name `LINKEDIN_CLIENT_SECRET`, value from the LinkedIn app's Auth tab. Until then the sign-in link shows "Sign-in is not set up yet".
- To test on a computer, put `LINKEDIN_CLIENT_SECRET=...` in a `.dev.vars` file (never committed) and run `npx wrangler dev`.
- Tests: `npm test` (sign-in flow with LinkedIn replaced by a stand-in).

## Hosting
- Cloudflare D1 database "bill-receipts" in Ammre's account. The Worker creates its tables on first use (same as schema.sql).
- Deploys through Cloudflare's "Connect to Git": every push to `main` runs `npx wrangler deploy`.
