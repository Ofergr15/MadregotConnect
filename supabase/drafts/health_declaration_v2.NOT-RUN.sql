-- DRAFT, NOT RUN. Do not paste before the owner says so. It has no migration number on purpose.
--
-- The health declaration, second part (switch `health_declaration`, default OFF; `health_declaration_reminders`, default OFF).
--
-- ORDER
--   1. supabase/migrations/466_health_declarations.sql   (never run either; it makes the table)
--   2. this file                                          (stops by itself with an error when 466 is missing)
--   3. only then the text in src/content/health-declaration.json, and only then the switch
-- Before 1 or 2 the routes answer 503 `unavailable`, and with the switch off or no approved text 404. Safe to run twice.
--
-- WHAT IT ADDS
--   health_declarations       a row for each SIGNATURE (466 had one for each version, so nobody could renew after two years):
--                             the answers, valid until, the files of the signature and the PDF with their SHA-256, who approved
--                             the text, and who looked at it.
--                             NOT kept: the ID number of the paper form (nobody decided it is needed), a doctor's note, a guardian.
--   health_declaration_opens  who opened somebody's answers or files, and when. Never what was in them.
--   bucket health-declarations  private, PNG and PDF only. No storage policy: only the server (service role) reaches it.
--                             Path: <athlete_id>/<declaration id>/signature.png | declaration.pdf
--
-- MINORS: on hold. `signer` accepts 'self' only, so the database itself refuses a guardian's signature. When it is decided:
-- widen that CHECK and add the guardian's columns in a file of its own. Nothing here opens it.
--
-- Service role only: RLS on, no policies, anon and authenticated revoked. Rows go with the athlete (CASCADE). Files do not:
-- lib/health-declaration/files deletes them before the rows, for both ways of deleting a person.
--
-- Verify:
--   SELECT column_name FROM information_schema.columns WHERE table_name = 'health_declarations' ORDER BY 1;
--   SELECT relname, relrowsecurity FROM pg_class WHERE relname LIKE 'health_declaration%';
--   SELECT id, public FROM storage.buckets WHERE id = 'health-declarations';   -- public = false
--   SELECT policyname FROM pg_policies WHERE tablename LIKE 'health_declaration%';   -- none

BEGIN;

ALTER TABLE health_declarations
  ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid(),
  -- One tap, one signature: the client makes it, and a second send of the same tap finds the first.
  ADD COLUMN IF NOT EXISTS request_id UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS signer TEXT NOT NULL DEFAULT 'self' CHECK (signer IN ('self')),
  -- [{ id, text, yes }] with the words of each question as they were read. HEALTH DATA: who reads it is `mayReadAnswers` in lib/health-declaration/rules.
  ADD COLUMN IF NOT EXISTS answers JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(answers) = 'array'),
  ADD COLUMN IF NOT EXISTS valid_until DATE,
  ADD COLUMN IF NOT EXISTS text_approved_by TEXT,
  ADD COLUMN IF NOT EXISTS text_approved_on DATE,
  ADD COLUMN IF NOT EXISTS signature_path TEXT,
  ADD COLUMN IF NOT EXISTS signature_sha256 TEXT CHECK (char_length(signature_sha256) = 64),
  ADD COLUMN IF NOT EXISTS pdf_path TEXT,
  ADD COLUMN IF NOT EXISTS pdf_sha256 TEXT CHECK (char_length(pdf_sha256) = 64),
  -- With a "yes": 'bring' = "I will bring the doctor's note". The note itself is not kept anywhere: that waits for the lawyer.
  ADD COLUMN IF NOT EXISTS approval TEXT CHECK (approval IN ('bring')),
  -- A manager marked it as looked at. Until then every form waits, one with no "yes" too.
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES athletes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;

UPDATE health_declarations
  SET valid_until = ((signed_at AT TIME ZONE 'Asia/Jerusalem')::date + INTERVAL '2 years')::date
  WHERE valid_until IS NULL;
ALTER TABLE health_declarations ALTER COLUMN valid_until SET NOT NULL;

-- The key moves from (athlete, version) to the signature itself.
-- Only when it is not there already: the second time health_declaration_opens hangs on it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'id'
    WHERE c.conrelid = 'public.health_declarations'::regclass AND c.contype = 'p' AND c.conkey = ARRAY[a.attnum]
  ) THEN
    ALTER TABLE health_declarations DROP CONSTRAINT IF EXISTS health_declarations_pkey;
    ALTER TABLE health_declarations ADD CONSTRAINT health_declarations_pkey PRIMARY KEY (id);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_health_declarations_request ON health_declarations (athlete_id, request_id);
CREATE INDEX IF NOT EXISTS idx_health_declarations_newest ON health_declarations (athlete_id, signed_at DESC);
CREATE INDEX IF NOT EXISTS idx_health_declarations_valid_until ON health_declarations (valid_until);

CREATE TABLE IF NOT EXISTS health_declaration_opens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  declaration_id UUID NOT NULL REFERENCES health_declarations(id) ON DELETE CASCADE,
  opened_by UUID REFERENCES athletes(id) ON DELETE SET NULL,
  what TEXT NOT NULL CHECK (what IN ('answers', 'signature', 'pdf')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_health_declaration_opens_athlete ON health_declaration_opens (athlete_id, opened_at DESC);

ALTER TABLE health_declarations ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_declaration_opens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON health_declarations, health_declaration_opens FROM anon, authenticated;
GRANT ALL ON health_declarations, health_declaration_opens TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('health-declarations', 'health-declarations', false, 5242880, ARRAY['image/png', 'application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;
