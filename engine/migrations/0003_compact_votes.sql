-- Free-plan storage for how each member voted: one row per roll call instead of one row per member.
-- Cloudflare's free database allows 100,000 row writes a day; one House vote is 435 member rows, so
-- the per-member table alone would use up the whole day's allowance in about 75 votes.
ALTER TABLE roll_calls ADD COLUMN positions_json TEXT;  -- {"A000370":"Yea", ...} keyed by bioguide ID
ALTER TABLE roll_calls ADD COLUMN members_json TEXT;    -- [["A000370","Adams","D","NC"], ...] for display
