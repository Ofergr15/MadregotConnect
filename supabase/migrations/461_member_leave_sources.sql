-- DRAFT, NOT RUN, needs the owner's yes.
-- 461: why members leave and where they came from (mgmt-v5 leave-flow). Paste by hand, AFTER 458.
--
-- 458 already has the leave itself: athletes.left_reason, and member_lifecycle_events with the reason, the note,
-- the date and who recorded it. This file only adds what 458 does not have:
--   * two more reasons: goal_change (שינוי מטרה) and unhappy (חוסר שביעות רצון);
--   * two more kinds of history row: undone (a leave cancelled within 7 days) and reason_edited (a reason or note
--     completed or corrected later). The old row stays as it was;
--   * member_lifecycle_events.can_return / return_after: may they come back, and when to ask;
--   * signup_requests.acquisition_source: how a NEW request reached the club, stamped when it is submitted;
--   * member_acquisition: the source an admin recorded for a member. It wins over the stamped one.
--
-- NO backfill, on purpose: a member who joined before this has no source, and nobody guesses one. NULL / no row
-- means "not recorded".
--
-- Staff-only data, like 458: RLS on, NO policy, revoked from anon/authenticated. A table of its own and not columns
-- on athletes, so no athlete read can carry it. set_by_id and referred_by_id are bare uuids with NO FK: a second FK
-- to athletes would make every unhinted embed ambiguous (schemaEmbedAmbiguity.test.ts).
--
-- Additive (every CHECK only gets wider) and re-runnable. Until it is pasted: left / returned keep working with the
-- reasons of 458, undo and the new fields answer 503 migration_pending, the lists say what is not available, and a
-- sign-up is stored exactly as before.
-- Number: 460 was the highest on every branch on 23.12; re-check at merge time.

-- One transaction that gives up after 5 seconds: an ALTER waiting for its lock on athletes makes every read behind it
-- wait too. If it fails with "canceling statement due to lock timeout", nothing was changed: paste it again.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.member_lifecycle_events') IS NULL THEN
    RAISE EXCEPTION 'run 458_member_lifecycle.sql first';
  END IF;
END $$;

ALTER TABLE athletes DROP CONSTRAINT IF EXISTS athletes_left_reason_check;
ALTER TABLE athletes ADD CONSTRAINT athletes_left_reason_check CHECK (
  left_reason IS NULL OR left_reason IN ('injury', 'time', 'moved', 'cost', 'goal_change', 'other_club', 'unhappy', 'other', 'unknown', 'not_a_fit'));

ALTER TABLE member_lifecycle_events DROP CONSTRAINT IF EXISTS member_lifecycle_events_reason_check;
ALTER TABLE member_lifecycle_events ADD CONSTRAINT member_lifecycle_events_reason_check CHECK (
  reason IS NULL OR reason IN ('injury', 'time', 'moved', 'cost', 'goal_change', 'other_club', 'unhappy', 'other', 'unknown', 'not_a_fit'));

ALTER TABLE member_lifecycle_events DROP CONSTRAINT IF EXISTS member_lifecycle_events_kind_check;
ALTER TABLE member_lifecycle_events ADD CONSTRAINT member_lifecycle_events_kind_check CHECK (
  kind IN ('left', 'paused', 'injured', 'returned', 'removed', 'restored', 'undone', 'reason_edited'));

ALTER TABLE member_lifecycle_events ADD COLUMN IF NOT EXISTS can_return TEXT;
ALTER TABLE member_lifecycle_events ADD COLUMN IF NOT EXISTS return_after DATE;
ALTER TABLE member_lifecycle_events DROP CONSTRAINT IF EXISTS member_lifecycle_events_can_return_check;
ALTER TABLE member_lifecycle_events ADD CONSTRAINT member_lifecycle_events_can_return_check CHECK (
  can_return IS NULL OR can_return IN ('yes', 'maybe', 'no'));

ALTER TABLE signup_requests ADD COLUMN IF NOT EXISTS acquisition_source TEXT;
ALTER TABLE signup_requests DROP CONSTRAINT IF EXISTS signup_requests_acquisition_source_check;
ALTER TABLE signup_requests ADD CONSTRAINT signup_requests_acquisition_source_check CHECK (
  acquisition_source IS NULL OR acquisition_source IN ('friend', 'social', 'web', 'event', 'org', 'invite', 'strava', 'apple', 'other', 'unknown'));

CREATE TABLE IF NOT EXISTS member_acquisition (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id      UUID NOT NULL UNIQUE REFERENCES athletes(id) ON DELETE CASCADE,
  source          TEXT NOT NULL CHECK (source IN ('friend', 'social', 'web', 'event', 'org', 'invite', 'strava', 'apple', 'other', 'unknown')),
  note            TEXT CHECK (note IS NULL OR char_length(note) <= 280),
  referred_by_id  UUID,
  set_by_id       UUID,
  set_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE member_acquisition ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE member_acquisition FROM anon, authenticated;
GRANT ALL ON TABLE member_acquisition TO service_role;

COMMENT ON TABLE member_acquisition IS
  'How a member reached the club, as recorded by an admin. Staff only, never shown to members. No row = not recorded. See migration 461.';

COMMIT;

-- VERIFY:
--   SELECT to_regclass('public.member_acquisition');
--   SELECT column_name FROM information_schema.columns WHERE table_name = 'member_lifecycle_events' AND column_name IN ('can_return', 'return_after');
--   SELECT column_name FROM information_schema.columns WHERE table_name = 'signup_requests' AND column_name = 'acquisition_source';
-- ROLLBACK. LOST FOR GOOD: every recorded source and return date, and every reason and note that was completed or
-- corrected after the leave (the reason_edited rows are deleted; the note goes back to the one typed at the leave).
-- Export both tables first. The new reasons and kinds are written back to 458's:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP TABLE IF EXISTS member_acquisition;
--   ALTER TABLE signup_requests DROP COLUMN IF EXISTS acquisition_source;
--   ALTER TABLE member_lifecycle_events DROP COLUMN IF EXISTS can_return, DROP COLUMN IF EXISTS return_after;
--   UPDATE athletes SET left_reason = 'other' WHERE left_reason IN ('goal_change', 'unhappy');
--   UPDATE member_lifecycle_events SET reason = 'other' WHERE reason IN ('goal_change', 'unhappy');
--   UPDATE member_lifecycle_events SET kind = 'returned' WHERE kind = 'undone';
--   DELETE FROM member_lifecycle_events WHERE kind = 'reason_edited';
--   ALTER TABLE athletes DROP CONSTRAINT IF EXISTS athletes_left_reason_check;
--   ALTER TABLE athletes ADD CONSTRAINT athletes_left_reason_check CHECK (left_reason IS NULL OR left_reason IN ('moved', 'time', 'injury', 'cost', 'other_club', 'not_a_fit', 'unknown', 'other'));
--   ALTER TABLE member_lifecycle_events DROP CONSTRAINT IF EXISTS member_lifecycle_events_reason_check;
--   ALTER TABLE member_lifecycle_events ADD CONSTRAINT member_lifecycle_events_reason_check CHECK (reason IS NULL OR reason IN ('moved', 'time', 'injury', 'cost', 'other_club', 'not_a_fit', 'unknown', 'other'));
--   ALTER TABLE member_lifecycle_events DROP CONSTRAINT IF EXISTS member_lifecycle_events_kind_check;
--   ALTER TABLE member_lifecycle_events ADD CONSTRAINT member_lifecycle_events_kind_check CHECK (kind IN ('left', 'paused', 'injured', 'returned', 'removed', 'restored'));
--   COMMIT;
