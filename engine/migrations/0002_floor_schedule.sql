-- The House's weekly floor schedule (source: docs.house.gov/floor, published by the House Majority Leader)
CREATE TABLE IF NOT EXISTS floor_items (
  item_id        TEXT PRIMARY KEY,          -- the House's own ID for the line on the schedule
  week_date      TEXT NOT NULL,             -- Monday of that week, e.g. "2026-12-07"
  chamber        TEXT NOT NULL DEFAULT 'house',
  category       TEXT NOT NULL,             -- e.g. "Items that may be considered under suspension of the rules"
  category_order INTEGER,
  item_order     INTEGER,
  legis_num      TEXT NOT NULL,             -- as the House writes it, e.g. "H.R. 11270"
  bill_id        TEXT,                      -- our bill ID, e.g. "119-hr-11270"
  title          TEXT,
  doc_url        TEXT,                      -- the text the House will vote on
  added_at       TEXT,
  removed_at     TEXT,                      -- set when the item was taken off the plan
  source_url     TEXT NOT NULL,
  synced_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_floor_week ON floor_items(week_date, category_order, item_order);
CREATE INDEX IF NOT EXISTS idx_floor_bill ON floor_items(bill_id);

-- Bills on this week's schedule jump to the front of the download line.
ALTER TABLE bill_queue ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
