-- 365: race_positions.gap_fill_m — how many metres of a phone runner's stored distance are an
-- ESTIMATE of the distance run while their phone was off (a restart mid-race). Round 8, task 215.
-- Written only with RACE_LIVE_GAP_FILL=1 (default off); the position route works without this
-- column (it simply does not fill). Idempotent.
ALTER TABLE race_positions ADD COLUMN IF NOT EXISTS gap_fill_m INT;

COMMENT ON COLUMN race_positions.gap_fill_m IS
  'Metres of distance_m estimated for an offline gap after a phone restart (task 215). NULL = none.';
