-- 420: the online academy track (owner item 14, flag `academy_online_track`, default off).
-- Builds on 411 (athletes.academy_track, academy_online_goals) — paste 411 first.
--
-- 1. athletes.academy_track_source: who set academy_track. 'questionnaire' = the academy sign-up form
--    (academy-register `focus` answer, or the club sign-up's canAttend=false); 'staff' = PUT
--    /api/academy/online/track. A questionnaire never overwrites a 'staff' value. A row that has a track
--    but no source (set before 420) is treated as staff.
-- 2. academy_online_cohorts: an online cohort — its own Zoom link and a biweekly meeting (first date + every
--    N days, default 14, at HH:MM Asia/Jerusalem). Written by staff (/api/academy/online/cohorts); read
--    only through GET /api/academy/online/me by a trainee ON THE ONLINE TRACK in that cohort, and by staff.
--    created_by carries no foreign key on purpose (schemaEmbedAmbiguity.test.ts, as in 411 set_by).
-- 3. athletes.academy_online_cohort_id: the trainee's cohort; NULL = the season row (app_settings
--    `academy_online_season`) is their Zoom, as before. ON DELETE SET NULL.
-- 4. academy_online_goals.updated_at / updated_by: the trainee now edits their own goals too.
--
-- Service role only: RLS on, no policies. Idempotent. NOT APPLIED — paste in the Supabase SQL editor after
-- the PR merges. Before it the routes keep working: no source = staff/derived, no cohorts (503 on the
-- cohort routes), goal edits skip updated_at.

ALTER TABLE athletes ADD COLUMN IF NOT EXISTS academy_track_source TEXT
  CHECK (academy_track_source IS NULL OR academy_track_source IN ('questionnaire', 'staff'));

CREATE TABLE IF NOT EXISTS academy_online_cohorts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  zoom_link TEXT CHECK (zoom_link IS NULL OR zoom_link ~ '^https://'),
  first_date DATE,
  meet_time TEXT CHECK (meet_time IS NULL OR meet_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  every_days INTEGER NOT NULL DEFAULT 14 CHECK (every_days BETWEEN 1 AND 90),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  CHECK (zoom_link IS NULL OR first_date IS NOT NULL)
);

ALTER TABLE athletes ADD COLUMN IF NOT EXISTS academy_online_cohort_id UUID
  REFERENCES academy_online_cohorts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS athletes_academy_online_cohort_idx ON athletes (academy_online_cohort_id)
  WHERE academy_online_cohort_id IS NOT NULL;

ALTER TABLE academy_online_goals ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE academy_online_goals ADD COLUMN IF NOT EXISTS updated_by UUID;

ALTER TABLE academy_online_cohorts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE academy_online_cohorts FROM anon, authenticated;
GRANT ALL ON TABLE academy_online_cohorts TO service_role;
