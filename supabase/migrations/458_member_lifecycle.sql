-- 458: member lifecycle, slice 1 (LIFECYCLE-SPEC §5 "4xA", §7). MIGRATION — paste by hand, NOT run by the PR.
--
-- What it adds:
--   * athletes.left_reason          why a member left (a code, below). Cleared when they come back.
--   * athletes.availability_reason  why a member is paused / injured. Generalises academy_pause_reason
--                                   (188), which stays and is still read.
--   * member_lifecycle_events       append-only history: one row per left / paused / injured / returned /
--                                   removed / restored, with who did it and why. Nothing ever updates or
--                                   deletes a row; "returned" is a new row, so the history survives.
--
-- Staff-only data: RLS on, NO policy, revoked from anon/authenticated (the join_request_audit 350 pattern).
-- Only the service role (the API routes, behind the staff gate) reads or writes it. Members see nothing.
--
-- by_athlete_id is a bare uuid with NO FK, on purpose: a second FK from this table to athletes would make
-- every unhinted embed between them ambiguous (schemaEmbedAmbiguity.test.ts, the 125 / 208 trap), and an
-- audit row must outlive the staff member who wrote it.
--
-- Until this is pasted the routes answer 503 `migration_pending` (POST/GET /api/admin/members/[id]/lifecycle)
-- or simply leave the new fields out (onboarding-funnel, people). Idempotent; safe to paste twice.
-- Number: 457 is PR #1364; re-check the next free number at merge time.

-- One transaction that gives up after 5 seconds: an ALTER waiting for its lock on athletes makes every read behind it
-- wait too. If it fails with "canceling statement due to lock timeout", nothing was changed: paste it again.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE athletes ADD COLUMN IF NOT EXISTS left_reason TEXT;
ALTER TABLE athletes ADD COLUMN IF NOT EXISTS availability_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'athletes_left_reason_check') THEN
    ALTER TABLE athletes ADD CONSTRAINT athletes_left_reason_check CHECK (
      left_reason IS NULL OR left_reason IN ('moved', 'time', 'injury', 'cost', 'other_club', 'not_a_fit', 'unknown', 'other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'athletes_availability_reason_check') THEN
    ALTER TABLE athletes ADD CONSTRAINT athletes_availability_reason_check CHECK (
      availability_reason IS NULL OR availability_reason IN ('moved', 'time', 'injury', 'cost', 'other_club', 'not_a_fit', 'unknown', 'other'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS member_lifecycle_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id     UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('left', 'paused', 'injured', 'returned', 'removed', 'restored')),
  reason         TEXT CHECK (reason IS NULL OR reason IN ('moved', 'time', 'injury', 'cost', 'other_club', 'not_a_fit', 'unknown', 'other')),
  note           TEXT CHECK (note IS NULL OR char_length(note) <= 280),
  effective_on   DATE NOT NULL DEFAULT current_date,
  by_athlete_id  UUID,
  actor_email    TEXT,
  meta           JSONB NOT NULL DEFAULT '{}'::jsonb,
  at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS member_lifecycle_events_athlete_idx ON member_lifecycle_events (athlete_id, at DESC);

ALTER TABLE member_lifecycle_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE member_lifecycle_events FROM anon, authenticated;
GRANT ALL ON TABLE member_lifecycle_events TO service_role;

-- Backfill: one 'left' event per member already removed, dated removed_at (209), reason unknown.
-- Guarded by NOT EXISTS so a second paste adds nothing.
INSERT INTO member_lifecycle_events (athlete_id, kind, reason, effective_on, meta, at)
SELECT a.id, 'left', 'unknown',
       (COALESCE(a.removed_at, a.last_seen_at, a.created_at) AT TIME ZONE 'Asia/Jerusalem')::date,
       '{"backfilled": true}'::jsonb,
       COALESCE(a.removed_at, a.last_seen_at, a.created_at)
  FROM athletes a
 WHERE a.status::text = 'removed'
   AND NOT EXISTS (SELECT 1 FROM member_lifecycle_events e WHERE e.athlete_id = a.id);

COMMIT;

-- VERIFY:
--   SELECT column_name FROM information_schema.columns WHERE table_name = 'athletes' AND column_name IN ('left_reason', 'availability_reason');
--   SELECT kind, count(*) FROM member_lifecycle_events GROUP BY kind;
--   SELECT count(*) FROM athletes WHERE status::text = 'removed';   -- equals the 'left' count right after the paste
-- ROLLBACK (drops the history too):
--   DROP TABLE IF EXISTS member_lifecycle_events;
--   ALTER TABLE athletes DROP COLUMN IF EXISTS left_reason, DROP COLUMN IF EXISTS availability_reason;
