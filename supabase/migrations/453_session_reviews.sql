-- 453: the session review (lib/session-review, flag session_review, default off).
--
-- Two kinds of review in one table:
-- - kind 'session': after a Tuesday / Friday quality session or long run, a runner who took part rates the
--   SESSION — not their own run, which is workout_feedback (030). review_date = the session day.
--   RPE 1-10 (the form starts from the watch's own RPE, athlete_activities.perceived_rpe) and an
--   optional note.
-- - kind 'week': on Saturday, a runner who ran that week reviews the plan week (Sun–Sat).
--   review_date = the week's Sunday. RPE 1-10 and an optional note.
-- One answer per runner per review; they can change it while it is open.
--
-- Admins can add their own questions to a review (session_review_questions): for one review
-- (review_date set) or every review of that kind while active. Answers live in
-- session_reviews.answers as { "<question id>": <option index> | "<text>" }.
--
-- `anonymous` hides the name from staff in every response (GET /api/session-review/summary);
-- athlete_id is still stored, so the runner can see and change their own answer and is asked once.
--
-- Written and read only through the service role. session_reviews has one key to athletes;
-- session_review_questions has one (created_by), and the two tables have no key to each other,
-- so no embed between any of them needs a hint.
-- Paste by hand in the Supabase SQL editor. Idempotent.

CREATE TABLE IF NOT EXISTS session_reviews (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id    UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'session' CHECK (kind IN ('session', 'week')),
  review_date   DATE NOT NULL,
  rpe           SMALLINT NOT NULL CHECK (rpe BETWEEN 1 AND 10),
  comment       TEXT CHECK (comment IS NULL OR char_length(comment) <= 500),
  answers       JSONB NOT NULL DEFAULT '{}'::jsonb,
  anonymous     BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ,
  UNIQUE (athlete_id, kind, review_date)
);
CREATE INDEX IF NOT EXISTS session_reviews_date_idx ON session_reviews (kind, review_date);

ALTER TABLE session_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE session_reviews FROM anon, authenticated;
GRANT ALL ON TABLE session_reviews TO service_role;

CREATE TABLE IF NOT EXISTS session_review_questions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          TEXT NOT NULL CHECK (kind IN ('session', 'week')),
  review_date   DATE,
  question      TEXT NOT NULL CHECK (char_length(question) BETWEEN 1 AND 200),
  options       TEXT[] CHECK (options IS NULL OR array_length(options, 1) BETWEEN 2 AND 6),
  active        BOOLEAN NOT NULL DEFAULT true,
  created_by    UUID REFERENCES athletes(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS session_review_questions_kind_idx ON session_review_questions (kind, active);

ALTER TABLE session_review_questions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE session_review_questions FROM anon, authenticated;
GRANT ALL ON TABLE session_review_questions TO service_role;
