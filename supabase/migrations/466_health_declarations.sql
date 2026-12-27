-- 466: the club's health declaration (switch `health_declaration`, default OFF).
--
--   health_declarations  one row for each member and version they signed: who, which version, when, the name they
--                        typed and the exact text they read (with its SHA-256).
--                        outcome 'signed'      every answer was "no", or there were no questions
--                                'needs_note'  something was answered "yes". Which question is NOT kept.
--
-- Service role only (RLS on, no policies, anon and authenticated revoked). One foreign key to athletes. Rows go with
-- the athlete (CASCADE); a member who deletes their own account is anonymised, so lib/account/self-delete deletes them.
--
-- Paste in the Supabase SQL editor. Idempotent, no order with other files. Before it the routes answer 503
-- `unavailable` (with the switch off, 404 first) and a deletion skips the table.
-- Verify:
--   SELECT to_regclass('public.health_declarations');

CREATE TABLE IF NOT EXISTS health_declarations (
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  locale TEXT NOT NULL CHECK (locale IN ('he', 'en')),
  full_name TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 120),
  outcome TEXT NOT NULL CHECK (outcome IN ('signed', 'needs_note')),
  text TEXT NOT NULL,
  text_sha256 TEXT NOT NULL CHECK (char_length(text_sha256) = 64),
  signed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (athlete_id, version)
);

ALTER TABLE health_declarations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON health_declarations FROM anon, authenticated;
GRANT ALL ON health_declarations TO service_role;
