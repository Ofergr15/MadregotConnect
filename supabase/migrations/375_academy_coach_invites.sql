-- 375 — academy coach invites (round 8, task 227).
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.
-- An academy coach (or the manager) invites a would-be trainee by email; the mail
-- carries a one-time token, stored here ONLY as its SHA-256 (token_hash), so a DB read
-- never yields a usable link. The token-scoped join marks the row accepted by the
-- signed-in athlete whose email matches; pairing stays the manager's decision.
-- Until applied every /api/academy/coach-invites route answers 503.
-- Staff-only: RLS on, no policies (service role). `coach_id` is the one FK to athletes;
-- `accepted_athlete_id` stays a bare uuid (CLAUDE.md: a second FK makes embeds ambiguous).

CREATE TABLE IF NOT EXISTS academy_coach_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  email text NOT NULL,
  name text,
  note text,
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_athlete_id uuid,
  revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS academy_coach_invites_token_idx ON academy_coach_invites (token_hash);
CREATE INDEX IF NOT EXISTS academy_coach_invites_coach_idx ON academy_coach_invites (coach_id, created_at DESC);
CREATE INDEX IF NOT EXISTS academy_coach_invites_email_idx ON academy_coach_invites (lower(email));
ALTER TABLE academy_coach_invites ENABLE ROW LEVEL SECURITY;  -- service role only

DO $$ BEGIN
  REVOKE ALL ON TABLE academy_coach_invites FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
