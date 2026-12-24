-- PATRICK, BEFORE PASTING: run  SELECT pg_get_functiondef('feed_item_for_activity'::regproc);  and compare it with section 2 of 193_settings_profile.sql. Compare only the body, from BEGIN to END: the header always looks different. If the body differs, stop and tell us: this file replaces that function. (After this file is pasted it differs from 193 on purpose.)
--
-- 463 — a run marked "Only You" in Strava arrives as "רק אני".
-- NOT APPLIED. Paste in the Supabase SQL editor (the owner runs it). Idempotent, one transaction.
--
-- Why a migration: the run's feed card is written by trg_feed_item_for_activity in the same
-- statement that stores the run, always as 'club'. A second write from the app would leave a
-- moment (or, if it failed, forever) in which members see the run. So the mark travels on the
-- activity row and the trigger writes the card private to begin with.
--
-- Before this is pasted: the import refuses to store a run Strava calls private (the insert names
-- the missing column and fails), and brings it in on the first sync after. Every other run
-- imports exactly as before.
--
-- 1. athlete_activities.strava_private — what Strava said last time.
--      NULL  = stored before this migration, never compared. Its card is not touched by a sync.
--      false = visible in Strava (or not a Strava run); the default for new rows.
--      true  = "Only You" in Strava.
-- 2. feed_items.visibility_source — who set `visibility`.
--      NULL     = nobody (the default), or before this migration.
--      'strava' = we made it private because Strava did. Only such a card may follow Strava back.
--      'member' = the member chose in our app. A sync never makes it more visible.
-- 3. feed_item_for_activity() — 193's body, plus the two columns above.
--
-- Order: this first, then the code.
-- Rollback: run 193's CREATE OR REPLACE FUNCTION feed_item_for_activity() again (section 2 there) and
-- leave the columns. With the code still live a private run would then get a club card, so roll the
-- code back first. After a rollback, cards already hidden stay hidden, and new "Only You" runs arrive
-- open to the club again, as before this file.
-- "lock timeout" = a busy moment: nothing was changed, paste it again.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1 — two steps on purpose: existing rows must stay NULL, only new rows get false.
ALTER TABLE athlete_activities ADD COLUMN IF NOT EXISTS strava_private boolean;
ALTER TABLE athlete_activities ALTER COLUMN strava_private SET DEFAULT false;

-- 2
ALTER TABLE feed_items ADD COLUMN IF NOT EXISTS visibility_source text;
ALTER TABLE feed_items DROP CONSTRAINT IF EXISTS feed_items_visibility_source_check;
ALTER TABLE feed_items ADD CONSTRAINT feed_items_visibility_source_check
  CHECK (visibility_source IN ('strava', 'member'));

-- 3
CREATE OR REPLACE FUNCTION feed_item_for_activity() RETURNS TRIGGER AS $$
DECLARE
  ath_group UUID;
  hidden text[];
BEGIN
  SELECT group_id, default_hidden_fields INTO ath_group, hidden FROM athletes WHERE id = NEW.athlete_id;

  INSERT INTO feed_items (type, author_athlete_id, activity_id, occurred_at, group_id, payload, visibility, visibility_source)
  VALUES (
    'activity', NEW.athlete_id, NEW.id, NEW.start_time, ath_group,
    CASE WHEN hidden IS NULL OR cardinality(hidden) = 0 THEN NULL
         ELSE jsonb_build_object('hiddenFields', to_jsonb(hidden)) END,
    CASE WHEN NEW.strava_private IS TRUE THEN 'private' ELSE 'club' END,
    CASE WHEN NEW.strava_private IS TRUE THEN 'strava' ELSE NULL END
  )
  ON CONFLICT DO NOTHING;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

COMMIT;

NOTIFY pgrst, 'reload schema';
