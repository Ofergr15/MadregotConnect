-- 403: Events v2 block kind `race_day_info` (native Valencia v4 · מידע: start corrals / waves, bag drop, trip
-- contacts with FIRST NAMES only — sanitised in src/lib/events/lifecycle.ts on write and on read).
-- Idempotent: the kind CHECK from 184 is replaced by the same list + 'race_day_info'. No data change.
ALTER TABLE event_blocks DROP CONSTRAINT IF EXISTS event_blocks_kind_check;
ALTER TABLE event_blocks ADD CONSTRAINT event_blocks_kind_check CHECK (kind IN (
  'countdown_distance_goal', 'club_runners', 'route', 'schedule', 'taper_plan',
  'travel_lodging', 'free_text', 'images', 'link', 'questionnaire', 'results', 'gallery',
  'race_day_info'
));

-- Verify (expect one row whose definition lists race_day_info):
--   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
--   WHERE conrelid = 'event_blocks'::regclass AND conname = 'event_blocks_kind_check';
