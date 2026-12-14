-- 352: member self check-in at a practice (task 189).
--
-- The member's own "I'm here" for TODAY (Israel date), written by POST
-- /api/attendance/checkin. Kept apart from practice_presence (197, what the coach saw):
-- a self check-in is a claim, the coach's mark is the record, and the staff view
-- (GET /api/attendance/checkins) shows both side by side so the coach confirms with one tap
-- through the existing PUT /api/attendance/presence.
--
-- One key to athletes (athlete_id); group_id carries no FK (schemaEmbedAmbiguity.test.ts).
-- Paste by hand. Idempotent.

CREATE TABLE IF NOT EXISTS practice_checkins (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id    UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  session_date  DATE NOT NULL,
  group_id      UUID,
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (athlete_id, session_date)
);
CREATE INDEX IF NOT EXISTS practice_checkins_date_idx ON practice_checkins (session_date);

ALTER TABLE practice_checkins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE practice_checkins FROM anon, authenticated;
GRANT ALL ON TABLE practice_checkins TO service_role;
