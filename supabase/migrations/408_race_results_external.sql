-- 408: club runners who are not in the app can hold an official result in אלופי המדרגות.
-- Owner decision (Ofer, 2026-12-12): enter official results by club (Valencia '26 club entries),
-- members or not. A row is either a member's (athlete_id) or a named runner's (runner_name).
-- Names come from public official race results; nothing else is stored about the person.
ALTER TABLE race_results ALTER COLUMN athlete_id DROP NOT NULL;
ALTER TABLE race_results ADD COLUMN IF NOT EXISTS runner_name TEXT;
ALTER TABLE race_results ADD COLUMN IF NOT EXISTS runner_gender TEXT;
DO $$ BEGIN
  ALTER TABLE race_results ADD CONSTRAINT race_results_who
    CHECK (athlete_id IS NOT NULL OR (runner_name IS NOT NULL AND length(trim(runner_name)) > 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
