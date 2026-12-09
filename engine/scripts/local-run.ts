// Run the real jobs against the real government sites, saving into a local SQLite file.
// Usage:  npm run local:run                       (all jobs, small batches)
//         npm run local:run -- house_votes senate_votes
// The result is in local-data/bill-receipts.sqlite
import { mkdirSync } from "node:fs";
import { applyMigrations, openLocalDb } from "./sqlite-db";
import { makeFetcher } from "../src/lib/http";
import {
  discoverBills,
  processBillQueue,
  runLogged,
  syncHouseVotes,
  syncLegislators,
  syncSenateVotes,
  type JobOptions,
} from "../src/jobs";

const ALL = ["legislators", "house_votes", "senate_votes", "discover_bills", "process_bills"];
const jobs: string[] = process.argv.slice(2).length ? process.argv.slice(2) : ALL;

mkdirSync("local-data", { recursive: true });
const db = openLocalDb("local-data/bill-receipts.sqlite");
applyMigrations(db);
const get = makeFetcher("local test run");
const opts: JobOptions = {
  housePerRun: Number(process.env.HOUSE_PER_RUN ?? 15),
  senatePerRun: Number(process.env.SENATE_PER_RUN ?? 15),
  billsPerRun: Number(process.env.BILLS_PER_RUN ?? 40),
};

for (const name of jobs) {
  const t0 = Date.now();
  const fn = {
    legislators: () => syncLegislators(db, get),
    house_votes: () => syncHouseVotes(db, get, opts),
    senate_votes: () => syncSenateVotes(db, get, opts),
    discover_bills: () => discoverBills(db, get, opts),
    process_bills: () => processBillQueue(db, get, opts),
  }[name as "legislators"];
  if (!fn) {
    console.log(`Unknown job: ${name}. Choose from: ${ALL.join(", ")}`);
    continue;
  }
  const r = await runLogged(db, name, fn);
  console.log(`${r.ok ? "OK  " : "FAIL"} ${name.padEnd(15)} ${((Date.now() - t0) / 1000).toFixed(1)}s  ${r.message}`);
}

const counts = db.raw
  .prepare(
    `SELECT (SELECT COUNT(*) FROM legislators) legislators, (SELECT COUNT(*) FROM bills) bills,
            (SELECT COUNT(*) FROM bill_flags) flags, (SELECT COUNT(*) FROM roll_calls) roll_calls,
            (SELECT COUNT(*) FROM member_votes) member_votes, (SELECT COUNT(*) FROM bill_queue) queued`,
  )
  .get();
console.log("Database now holds:", counts);
