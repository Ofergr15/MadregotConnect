-- 465: one row per time an admin opened the app as a member ("view as", lib/auth/view-as.ts).
-- Who looked, whose account, when it started. Nothing else: no name, address, screen or IP. No screen reads it.
-- Written by lib/auth/view-as-log.ts. Until it is applied the view opens as before and nothing is recorded.
-- A record, not proof against an admin who wants to hide: the view's id comes from the browser, and one sent twice for
-- the same person is one row. An admin with no athletes row leaves a log line only.
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.
--
-- `viewed_athlete_id` is the one FK: the rows about a member go when their row is deleted. `viewer_athlete_id` stays a
-- bare uuid, as in 399 (CLAUDE.md: a second FK to athletes makes embeds ambiguous).

CREATE TABLE IF NOT EXISTS view_as_log (
  id                 text PRIMARY KEY,   -- a hash of viewer + viewed + view: the same view is never a second row
  viewer_athlete_id  uuid NOT NULL,
  viewed_athlete_id  uuid NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  started_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS view_as_log_viewed_idx ON view_as_log (viewed_athlete_id, started_at DESC);

ALTER TABLE view_as_log ENABLE ROW LEVEL SECURITY;  -- no policies: service role only
DO $$ BEGIN
  REVOKE ALL ON TABLE view_as_log FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT ALL ON TABLE view_as_log TO service_role;
