# Bill Receipts — data engine

Bill Receipts helps Americans see what Congress is actually doing. That includes the parts that are easy to miss: bills passed with no recorded vote, unrelated measures bundled into must-pass bills, and bills that get a new name and new contents after they are filed.

This folder (`engine/`) holds the **data engine**, the part that runs behind the scenes. It is separate from the clickable prototype page in the main folder: it deploys as its own Cloudflare Worker (`bill-receipts-engine`) with its own database (`bill-receipts-engine`), so it cannot affect the prototype. Every 5 to 15 minutes it:

1. downloads new **House and Senate votes**, including how every member voted,
2. downloads **bills that changed** and their official history,
3. checks each bill against a fixed set of rules and saves **"receipts"**: plain-English flags, each backed by the exact official text that triggered it,
4. serves it all through a simple read-only **API** that the website and phone app will use later.

> Bill Receipts is an independent, nonpartisan project. It is not affiliated with or endorsed by the U.S. Congress or any government agency.

> **Running today (free plan):** a slimmed-down version of this engine runs inside the main `bill-receipts` Worker, with no extra setup. It loads the House schedule, every House and Senate vote, members, and Congress.gov details for the bills people see. Code: `src/lite/`. Schedule: the main `wrangler.jsonc`. The full engine described below (every bill, receipts flags) needs the Workers Paid plan.

---

## Where the data comes from

Only official, public-domain government sources. No paid data vendors and no API keys are needed.

| What | Source | How often |
|---|---|---|
| Bills, their history, nonpartisan CRS summaries, CBO cost estimates, related bills | GovInfo BILLSTATUS (Government Publishing Office + Library of Congress) | checks every 3 hours, downloads changes every 5 min |
| House roll-call votes | House Clerk, `clerk.house.gov/evs/` | every 15 min |
| Senate roll-call votes | Senate, `senate.gov/legislative/LIS/` | every 15 min |
| Members of Congress (current and those who left this Congress) | `unitedstates/congress-legislators`, built from official records | daily |

## The receipts (flags)

**Ground rules, so the app stays credible:**
- **No AI and no opinions in this step.** Every flag is a plain rule, applied the same way to every bill no matter who sponsored it.
- **Every flag shows its evidence**, the exact official text and date, so anyone can check it.
- **Flags describe what happened**, never whether a bill is good or bad.
- **When in doubt, no flag.** If a flag could mislead, it is skipped.

| Flag | What it means |
|---|---|
| `folded_in` | Congress's own records list other named acts inside this bill, so they pass or fail together. A nickname and its spelled-out name count as one act. |
| `must_pass` | A funding (shutdown) bill, the yearly defense bill (NDAA), or a debt-limit bill. These are hard to vote against. |
| `no_recorded_vote` | Passed a chamber by voice vote or unanimous consent, and that chamber never held a recorded vote on it. There is no list of who voted how. |
| `suspension` | Passed under the House fast-track rule: 40 minutes of debate, no changes allowed, two-thirds needed. |
| `quick_passage` | Passed within 3 days of being filed. |
| `no_committee_report` | Passed without a committee report. |
| `no_cost_estimate` | Passed, but the Congressional Budget Office has published no cost estimate. |
| `title_changed` | The bill's name changed after it was filed. Sometimes this means very different contents were swapped in. |

**Real examples the engine found on its own:**
- **S. 1071** was filed as a bill about moving one veteran's remains from a national cemetery. It became the **National Defense Authorization Act for FY2026** (Public Law 119-60), which includes 12 other named acts. Flags: `title_changed`, `folded_in`, `must_pass`.
- **H.R. 7148, Consolidated Appropriations Act, 2026** was filed January 20 and passed the House January 22. It includes 16 other named acts. Flags: `quick_passage`, `folded_in`, `must_pass`.

---

## What it costs to run

- **Cloudflare Workers Paid plan: $5/month.** Required, because parsing big bills like the NDAA needs more computing time than the free plan allows. The database (D1) usage fits inside what the plan includes.
- No other services and no per-user fees.

## Set it up (one time, about 20 minutes)

You need a Mac with **Node.js 20 or newer** (download it from nodejs.org) and your **Cloudflare account**. Copy and paste each line into Terminal, one at a time.

```bash
# 1. Get the code
cd ~/Developer
git clone https://github.com/barakatammre84/bill-receipts.git
cd bill-receipts/engine
npm install

# 2. Log in to Cloudflare (opens your browser)
npx wrangler login

# 3. Create the database. It prints a "database_id". Copy it.
npm run db:create
```

4. Open `wrangler.jsonc` and replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with the ID you just copied. Save the file.

```bash
# 5. Create the tables
npm run db:migrate

# 6. Set a private password for running jobs by hand (type any long password when asked)
npx wrangler secret put ADMIN_TOKEN

# 7. Go live
npm run deploy
```

Step 7 prints your engine's web address, ending in `.workers.dev`. All commands here run inside the `engine` folder. They never touch the prototype's Worker or database. In Cloudflare's dashboard, make sure the account is on the **Workers Paid** plan.

### Check that it's working

Open `https://YOUR-ADDRESS.workers.dev/api/health` in your browser. Within 15 minutes you should see counts going up and `"ok": 1` for each job.

The first full load takes about a day: around 20,000 bills and every vote since January 2025. After that it only picks up what changed.

To watch it live: `npm run logs`

## The API

All read-only, JSON, open to any website.

| Address | What you get |
|---|---|
| `/api/health` | how many items are saved, and how each job's last run went |
| `/api/bills?limit=25` | latest bills. Add `&flag=no_recorded_vote` or `&status=became_law` to filter |
| `/api/bills/119-s-1071` | one bill: summary, full history, receipts with evidence, roll-call votes |
| `/api/flags` | how many bills have each flag |
| `/api/votes?chamber=senate` | latest votes |
| `/api/votes/house-2025-320` | one vote, with how every member voted |
| `/api/members/B001230/votes` | one member's voting record, by official Bioguide ID |

Statuses: `introduced`, `reported`, `passed_house`, `passed_senate`, `passed_both`, `agreed_house`, `agreed_senate`, `became_law`, `vetoed`.

## For developers

```bash
npm test            # 17 tests, using real government files saved in test/fixtures
npm run typecheck
npm run local:run   # runs the real jobs on your computer into local-data/bill-receipts.sqlite
```

Run a job by hand on the live engine:

```bash
curl -X POST "https://YOUR-ADDRESS.workers.dev/admin/run?job=house_votes" -H "Authorization: Bearer YOUR_ADMIN_TOKEN"
```

Jobs: `legislators`, `house_votes`, `senate_votes`, `discover_bills`, `process_bills`.

```
src/
  index.ts            schedule + web entry point
  jobs.ts             the five jobs (each picks up where it left off)
  api.ts              the read-only API
  analysis/flags.ts   the receipts rules
  sources/            readers for each official data format
  db/store.ts         all database reads and writes
migrations/           database tables
scripts/              run everything locally without Cloudflare
test/                 tests + real sample files
```

The database code only uses plain SQL, so it can move to PostgreSQL or another host later without a rewrite.

## What comes next

1. Plain-English summaries at a 6th–8th grade reading level, checked against the bill text.
2. Splitting big bills into their separate parts, so people can vote on each one.
3. Daily citizen voting and representative scorecards.
4. Address-to-district lookup using Census data.
