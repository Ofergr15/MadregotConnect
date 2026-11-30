-- 384: race_positions.gap_fill_sec — the offline seconds behind race_positions.gap_fill_m (migration
-- 365), so pace / ETA can leave the whole estimated segment out (round 9, task 259). Written only with
-- RACE_LIVE_GAP_FILL=1 (default off), together with gap_fill_m. Paste AFTER 365. Idempotent.
ALTER TABLE race_positions ADD COLUMN IF NOT EXISTS gap_fill_sec INT;

COMMENT ON COLUMN race_positions.gap_fill_sec IS
  'Seconds of elapsed_sec the phone was off for the estimated gap_fill_m (task 259). NULL = none.';

-- Verify (returns true):
-- SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'race_positions' AND column_name = 'gap_fill_sec');
