-- 411: the online academy (set 13.12, native r-academy-online, flag `native_academy_online`, default off).
-- Members who don't run with the club: pro content, events, a Zoom per season, and personal goals their
-- coach sets and they tick. Read by GET /api/academy/online/me (the member, own rows only) and written by
-- /api/academy/online/goals (the trainee's coaches / the academy manager add + remove; the member ticks).
--
-- athletes.academy_track: 'frontal' | 'online'; NULL = frontal (every academy member today). Set by the
-- manager. The online track has the SAME coaches as the academy (academy_trainee_coaches) — no new pairing.
--
-- set_by carries no foreign key on purpose: a second key to athletes would make every unhinted embed
-- between the two tables ambiguous (schemaEmbedAmbiguity.test.ts), as in 144 academy_goals.
--
-- Service role only: RLS on, no policies. Idempotent. NOT APPLIED — paste in the Supabase SQL editor after
-- the PR merges. Before it: /me answers track 'frontal' with no goals, goal writes answer 503 unavailable.

ALTER TABLE athletes ADD COLUMN IF NOT EXISTS academy_track TEXT
  CHECK (academy_track IS NULL OR academy_track IN ('frontal', 'online'));

CREATE TABLE IF NOT EXISTS academy_online_goals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  set_by UUID,
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 120),
  done BOOLEAN NOT NULL DEFAULT false,
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS academy_online_goals_athlete_idx ON academy_online_goals (athlete_id, created_at);

ALTER TABLE academy_online_goals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE academy_online_goals FROM anon, authenticated;
GRANT ALL ON TABLE academy_online_goals TO service_role;
