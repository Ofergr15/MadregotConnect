-- 404 — race results v2 (S4): the staff's answers to the official-vs-watch cross-check, and the race's zone.
--
-- NOT APPLIED. Needs the owner's OK. Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.
-- Until it is pasted: GET …/results-v2 derives everything automatically (no decisions, `linksReady: false`),
-- PUT …/watch-link answers 503 `unavailable`, and the race zone is inferred (Valencia → Europe/Madrid, else Israel).
--
-- race_result_links: one row per runner per race, only when staff overrode the automatic match:
--   attach  — this activity is the runner's race (activity_id set);
--   no_run  — the runner has no watch run for this race (clears the "no run" / "several runs" flag);
--   hide    — a watch-only run is not shown at all.
-- Nothing about "official" / "unofficial" is stored: that is derived from race_splits every read, so an
-- official result that lands later replaces the watch-only tag by itself.
-- event_id is the one FK. athlete_id and activity_id stay bare uuids: a table referencing events AND athletes /
-- athlete_activities is a second embed path between them (CLAUDE.md, 125; race_matches already links those).
-- Service role only: RLS on, no policies.

CREATE TABLE IF NOT EXISTS race_result_links (
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  athlete_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('attach', 'no_run', 'hide')),
  activity_id uuid,
  decided_by uuid,
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, athlete_id),
  CONSTRAINT race_result_links_attach_has_run CHECK (decision <> 'attach' OR activity_id IS NOT NULL)
);
ALTER TABLE race_result_links ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  REVOKE ALL ON TABLE race_result_links FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- The race's IANA zone (e.g. 'Europe/Madrid'), for "same day / near the gun". NULL = inferred.
ALTER TABLE race_live_config ADD COLUMN IF NOT EXISTS race_time_zone text;

NOTIFY pgrst, 'reload schema';
