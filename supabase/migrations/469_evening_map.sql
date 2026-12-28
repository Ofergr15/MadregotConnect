-- 469: the pack's evening map (switch `native_pack_evening_map`, default OFF).
--
--   evening_map_lines    a run that is on this evening's map: only what is left of it after the areas around its runner's starts and
--                        ends were cut out, a point every 50 m with four digits. No hour, pace or distance. Until the next evening.
--                        `group_size` is how many rows entered together: fewer left = no line is shown.
--   evening_map_people   who was named on an evening's map, so that nobody enters twice. No place and no hour in it. `gone` = the name
--                        was taken off. Until the next evening; hiding or deleting a run does not remove it.
--   evening_map_squares  which squares of 200 m the areas of a runner are drawn around (a number of a row and a column; the place
--                        itself is not here, and the square is around a point moved up to 200 m from it). 90 days after the last use.
--
-- Deleted by lib/evening-map/store: every night by age, when a run is marked "only me", when its runner leaves. With the run or
-- the athlete's row by themselves (CASCADE).
-- Service role only (RLS on, no policies, anon and authenticated revoked).
--
-- Paste in the Supabase SQL editor. Idempotent, no order with other files. It changes no existing table. Before it the map answers
-- "nothing yet", and a deletion skips the tables.
-- Verify:
--   SELECT to_regclass('public.evening_map_lines'), to_regclass('public.evening_map_people'), to_regclass('public.evening_map_squares');
-- The way back (switch off first; nothing else reads them, and all they hold is worked out again):
--   DROP TABLE IF EXISTS evening_map_lines; DROP TABLE IF EXISTS evening_map_people; DROP TABLE IF EXISTS evening_map_squares;

CREATE TABLE IF NOT EXISTS evening_map_lines (
  activity_id UUID PRIMARY KEY REFERENCES athlete_activities(id) ON DELETE CASCADE,
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  pack_id UUID NOT NULL,
  evening DATE NOT NULL,
  group_size SMALLINT NOT NULL CHECK (group_size >= 4),
  lines JSONB NOT NULL CHECK (jsonb_typeof(lines) = 'array')
);
CREATE INDEX IF NOT EXISTS idx_evening_map_lines_pack ON evening_map_lines (pack_id, evening);
CREATE INDEX IF NOT EXISTS idx_evening_map_lines_athlete ON evening_map_lines (athlete_id, evening);

CREATE TABLE IF NOT EXISTS evening_map_people (
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  evening DATE NOT NULL,
  pack_id UUID NOT NULL,
  gone BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (athlete_id, evening)
);
CREATE INDEX IF NOT EXISTS idx_evening_map_people_pack ON evening_map_people (pack_id, evening);

CREATE TABLE IF NOT EXISTS evening_map_squares (
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  cell_row INTEGER NOT NULL,
  cell_col INTEGER NOT NULL,
  since TIMESTAMPTZ NOT NULL,
  used_on DATE NOT NULL,
  PRIMARY KEY (athlete_id, cell_row, cell_col)
);
CREATE INDEX IF NOT EXISTS idx_evening_map_squares_row ON evening_map_squares (cell_row);

ALTER TABLE evening_map_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE evening_map_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE evening_map_squares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON evening_map_lines FROM anon, authenticated;
REVOKE ALL ON evening_map_people FROM anon, authenticated;
REVOKE ALL ON evening_map_squares FROM anon, authenticated;
GRANT ALL ON evening_map_lines TO service_role;
GRANT ALL ON evening_map_people TO service_role;
GRANT ALL ON evening_map_squares TO service_role;
