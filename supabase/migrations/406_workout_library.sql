-- T122: the workout library. Every workout saved into weekly_plans.parsed_workouts is kept here once per
-- pack (lib/workouts/library.ts, flag `workout_library`, default off), so the staff can find a past session
-- by type, distance and pack: GET /api/workouts/library (requireStaff).
--
-- One row per distinct workout per pack: `fingerprint` = sha256 of the pack number and the workout's content
-- (name, description, steps — not its day, week, clipboard artifacts or auto-fix notes). The same session in
-- five weeks is one row; `last_seen_at` and `source_plan_id` move to the newest week that carried it.
-- No athlete column: a trainee's personal week contributes its workouts, never who they were for.
--
-- Written and read only by the service role. RLS on, no policies: anon / authenticated can do nothing.
-- Before this is applied the save is a silent no-op and the route answers { available: false, items: [] }.
-- Idempotent: safe to run twice.

CREATE TABLE IF NOT EXISTS workout_library (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint TEXT NOT NULL CHECK (char_length(fingerprint) = 64),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  workout_type TEXT NOT NULL CHECK (workout_type IN ('long_run', 'intervals', 'tempo', 'fartlek', 'progressive', 'easy')),
  distance_km NUMERIC(6, 2) CHECK (distance_km IS NULL OR distance_km >= 0),
  duration_sec INTEGER CHECK (duration_sec IS NULL OR duration_sec >= 0),
  -- Pack 1–3 of a grouped week; NULL for a flat (single-pack) week, e.g. an academy trainee's own.
  group_number SMALLINT CHECK (group_number IS NULL OR group_number BETWEEN 1 AND 3),
  workout JSONB NOT NULL,
  source_plan_id UUID REFERENCES weekly_plans(id) ON DELETE SET NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS workout_library_fingerprint_key ON workout_library (fingerprint);
CREATE INDEX IF NOT EXISTS workout_library_type_idx ON workout_library (workout_type, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS workout_library_group_idx ON workout_library (group_number, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS workout_library_distance_idx ON workout_library (distance_km);
CREATE INDEX IF NOT EXISTS workout_library_seen_idx ON workout_library (last_seen_at DESC);

ALTER TABLE workout_library ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON workout_library FROM anon, authenticated;
