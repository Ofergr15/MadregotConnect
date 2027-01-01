-- 480: Race Pace, the club's running game (flag `race_pace_game`, default off). One row per finished run: who, which
-- course, how far, how long, how many energy gels. A member's best and the club's best on a course are read from here
-- (lib/games/race-pace/server.ts). No name, place or device is stored; a game score is not a training record.
-- Until this is pasted the API answers 503 `not_set_up`: the game still plays and nothing is saved (no board).
-- Needs the owner's approval before it is pasted (CLAUDE.md, migrations).
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.
--
-- `athlete_id` is the one FK, so the rows go with the member's row.

CREATE TABLE IF NOT EXISTS race_pace_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id  uuid NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  course      text NOT NULL CHECK (course IN ('yarkon', 'valencia')),
  meters      integer NOT NULL CHECK (meters >= 0 AND meters <= 100000),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  gels_used   smallint NOT NULL DEFAULT 0 CHECK (gels_used >= 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS race_pace_runs_board_idx ON race_pace_runs (course, meters DESC);
CREATE INDEX IF NOT EXISTS race_pace_runs_athlete_idx ON race_pace_runs (athlete_id, course, meters DESC);
CREATE INDEX IF NOT EXISTS race_pace_runs_recent_idx ON race_pace_runs (athlete_id, created_at DESC);

ALTER TABLE race_pace_runs ENABLE ROW LEVEL SECURITY;  -- no policies: service role only
DO $$ BEGIN
  REVOKE ALL ON TABLE race_pace_runs FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT ALL ON TABLE race_pace_runs TO service_role;
