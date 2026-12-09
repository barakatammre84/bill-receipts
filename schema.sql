-- One row per anonymous visitor per item. "sid" is a random id kept in the visitor's browser; no login, no names.
CREATE TABLE IF NOT EXISTS votes (
  bill TEXT NOT NULL,
  item TEXT NOT NULL,          -- "bill" or a rider id
  sid TEXT NOT NULL,
  choice TEXT NOT NULL CHECK (choice IN ('yea','nay','unsure')),
  zip3 TEXT,                   -- only first 3 digits of ZIP, if the visitor gave one
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (bill, item, sid)
);
CREATE TABLE IF NOT EXISTS signups (
  email TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS events (
  name TEXT NOT NULL,          -- e.g. "share", "preorder_click"
  bill TEXT,
  sid TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
