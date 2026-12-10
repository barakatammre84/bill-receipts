-- Bill Receipts: data engine schema (Cloudflare D1 / SQLite)
-- Everything here comes from official public-domain U.S. government sources.

-- Members of Congress (source: unitedstates/congress-legislators, built from official records)
CREATE TABLE IF NOT EXISTS legislators (
  bioguide_id   TEXT PRIMARY KEY,          -- official Congress ID, e.g. "A000370"
  lis_id        TEXT,                      -- Senate's own ID, e.g. "S428" (senators only)
  first_name    TEXT,
  last_name     TEXT,
  full_name     TEXT,
  chamber       TEXT,                      -- "house" | "senate"
  party         TEXT,
  state         TEXT,
  district      INTEGER,                   -- House only (0 = at-large)
  website       TEXT,
  in_office     INTEGER NOT NULL DEFAULT 1,  -- 0 = served in this Congress but has since left
  term_end      TEXT,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_legislators_lis ON legislators(lis_id);
CREATE INDEX IF NOT EXISTS idx_legislators_state ON legislators(state, chamber);

-- Bills and resolutions (source: GovInfo BILLSTATUS XML, published by GPO + Library of Congress)
CREATE TABLE IF NOT EXISTS bills (
  bill_id             TEXT PRIMARY KEY,    -- e.g. "119-hr-3838"
  congress            INTEGER NOT NULL,
  bill_type           TEXT NOT NULL,       -- hr, s, hjres, sjres, hconres, sconres, hres, sres
  number              INTEGER NOT NULL,
  label               TEXT NOT NULL,       -- e.g. "H.R. 3838"
  title               TEXT,                -- current display title
  introduced_title    TEXT,                -- title when first filed
  introduced_date     TEXT,
  origin_chamber      TEXT,
  sponsor_bioguide    TEXT,
  sponsor_name        TEXT,
  cosponsor_count     INTEGER DEFAULT 0,
  policy_area         TEXT,
  latest_action_date  TEXT,
  latest_action_text  TEXT,
  status              TEXT,                -- introduced | reported | passed_house | passed_senate | passed_both | became_law | vetoed
  crs_summary         TEXT,                -- nonpartisan Congressional Research Service summary (plain text)
  crs_summary_version TEXT,
  folded_in_titles    TEXT,                -- JSON array: other acts bundled into this bill
  actions_json        TEXT,                -- JSON array of official actions (date, code, text, roll calls)
  cbo_json            TEXT,                -- JSON array of CBO cost estimates (date, title, url)
  text_versions_json  TEXT,                -- JSON array of official bill text versions (type, date, xml url)
  related_json        TEXT,                -- JSON array of related bills and how they are related
  congress_gov_url    TEXT,
  source_xml_url      TEXT NOT NULL,
  source_updated_at   TEXT,                -- updateDate inside the official file
  file_modified       TEXT,                -- when GovInfo last changed the file (skip re-downloads)
  synced_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bills_latest ON bills(latest_action_date DESC);
CREATE INDEX IF NOT EXISTS idx_bills_status ON bills(status, latest_action_date DESC);

-- "Receipts": factual, rule-based flags. Each one quotes the official record as evidence.
CREATE TABLE IF NOT EXISTS bill_flags (
  bill_id       TEXT NOT NULL,
  flag          TEXT NOT NULL,             -- machine code, e.g. "voice_vote"
  label         TEXT NOT NULL,             -- short plain-English name
  explanation   TEXT NOT NULL,             -- what it means, at an everyday reading level
  evidence      TEXT NOT NULL,             -- the exact official text that triggered it
  evidence_date TEXT,
  PRIMARY KEY (bill_id, flag)
);
CREATE INDEX IF NOT EXISTS idx_flags_flag ON bill_flags(flag);

-- Recorded (roll-call) votes (source: House Clerk XML and Senate LIS XML)
CREATE TABLE IF NOT EXISTS roll_calls (
  vote_id      TEXT PRIMARY KEY,           -- e.g. "house-2025-262", "senate-119-2-299"
  chamber      TEXT NOT NULL,
  congress     INTEGER NOT NULL,
  session      INTEGER NOT NULL,
  roll_number  INTEGER NOT NULL,
  vote_date    TEXT,                       -- ISO date-time (Eastern time as published)
  question     TEXT,
  vote_type    TEXT,
  result       TEXT,
  description  TEXT,
  bill_id      TEXT,                       -- linked bill, when the vote is on a bill
  yea          INTEGER, nay INTEGER, present INTEGER, not_voting INTEGER,
  source_url   TEXT NOT NULL,
  synced_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_roll_calls_date ON roll_calls(vote_date DESC);
CREATE INDEX IF NOT EXISTS idx_roll_calls_bill ON roll_calls(bill_id);

-- How each member voted on each roll call
CREATE TABLE IF NOT EXISTS member_votes (
  vote_id    TEXT NOT NULL,
  member_id  TEXT NOT NULL,                -- bioguide ID (or "lis:S123" if a senator could not be matched)
  position   TEXT NOT NULL,                -- Yea | Nay | Present | Not Voting (as published)
  name       TEXT,
  party      TEXT,
  state      TEXT,
  PRIMARY KEY (vote_id, member_id)
);
CREATE INDEX IF NOT EXISTS idx_member_votes_member ON member_votes(member_id);

-- Bills waiting to be (re)downloaded because GovInfo says they changed
CREATE TABLE IF NOT EXISTS bill_queue (
  source_xml_url TEXT PRIMARY KEY,
  file_modified  TEXT NOT NULL,
  queued_at      TEXT NOT NULL,
  attempts       INTEGER NOT NULL DEFAULT 0   -- gives up after 3 failed downloads (until the file changes again)
);

-- Bookmarks so each run picks up where the last one stopped
CREATE TABLE IF NOT EXISTS sync_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- A log of every automatic run, for the health check
CREATE TABLE IF NOT EXISTS sync_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  job         TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  ok          INTEGER,
  items       INTEGER,
  message     TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_log_job ON sync_log(job, id DESC);
