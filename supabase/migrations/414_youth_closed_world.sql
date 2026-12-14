-- 414: U21 youth closed world (set 13.12 C10). Owner decision 13.12: youth is its own world.
-- Flags `youth_u21` and `u21_entry` stay OFF (legal opinion pending). Nothing in the app sets
-- is_youth or the `u21` role yet; this only gives the closed-world filter its data.
--
--   athletes.is_youth      the one switch the visibility gate reads (lib/youth/world.ts). Adults
--                          never see a youth row; a youth caller sees only youth + staff.
--   athletes.birth_date    already exists on prod (birthdays, /api/athletes/me); re-declared so
--                          this file stands alone. ADD COLUMN IF NOT EXISTS = no-op there.
--   youth_health           staff-only health card per youth athlete.
--   youth_guardian_consent guardian consent history per youth athlete (one row per consent).
--   role `u21`             tab rows for the web + mobile matrices. A `u21` role requires
--                          is_youth (CHECK below), so the role can never put a minor into the
--                          adult world.
--
-- youth_health / youth_guardian_consent: service role only (RLS on, no policies, anon and
-- authenticated revoked). No route reads or writes them in this PR; a future route must be
-- requireStaff. recorded_by / cleared_by carry no foreign key on purpose
-- (schemaEmbedAmbiguity.test.ts: a second FK path to athletes makes embeds ambiguous).
--
-- Paste in the Supabase SQL editor AFTER the PR merges. Idempotent; a re-paste is harmless.
-- Before it is applied the gate sees no is_youth column and changes nothing.
-- Verify:
--   SELECT column_name FROM information_schema.columns
--     WHERE table_name = 'athletes' AND column_name IN ('is_youth', 'birth_date');
--   SELECT to_regclass('public.youth_health'), to_regclass('public.youth_guardian_consent');
--   SELECT count(*) FROM role_tab_permissions WHERE role = 'u21';

ALTER TABLE athletes ADD COLUMN IF NOT EXISTS is_youth BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE athletes ADD COLUMN IF NOT EXISTS birth_date DATE;

-- The gate's fast path reads `id WHERE is_youth`; with no youth that is an empty index scan.
CREATE INDEX IF NOT EXISTS idx_athletes_is_youth ON athletes (id) WHERE is_youth;

-- The `u21` role only on a youth row.
ALTER TABLE athletes DROP CONSTRAINT IF EXISTS athletes_u21_role_is_youth;
ALTER TABLE athletes ADD CONSTRAINT athletes_u21_role_is_youth
  CHECK (role IS DISTINCT FROM 'u21' OR is_youth);

CREATE TABLE IF NOT EXISTS youth_health (
  athlete_id UUID PRIMARY KEY REFERENCES athletes(id) ON DELETE CASCADE,
  -- The signed health declaration (the questionnaire's step 6) and what the staff cleared.
  declaration_signed_at TIMESTAMPTZ,
  declaration_version TEXT CHECK (declaration_version IS NULL OR char_length(declaration_version) <= 40),
  red_flags TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT CHECK (notes IS NULL OR char_length(notes) <= 4000),
  emergency_contact_name TEXT CHECK (emergency_contact_name IS NULL OR char_length(emergency_contact_name) <= 120),
  emergency_contact_phone TEXT CHECK (emergency_contact_phone IS NULL OR char_length(emergency_contact_phone) <= 40),
  cleared_at TIMESTAMPTZ,
  cleared_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS youth_guardian_consent (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  guardian_name TEXT NOT NULL CHECK (char_length(guardian_name) BETWEEN 1 AND 120),
  guardian_relation TEXT CHECK (guardian_relation IS NULL OR char_length(guardian_relation) <= 40),
  guardian_phone TEXT CHECK (guardian_phone IS NULL OR char_length(guardian_phone) <= 40),
  guardian_email TEXT CHECK (guardian_email IS NULL OR char_length(guardian_email) <= 254),
  -- Which consent text was agreed to (the legal wording is pending; no default on purpose).
  consent_version TEXT NOT NULL CHECK (char_length(consent_version) BETWEEN 1 AND 40),
  method TEXT NOT NULL CHECK (method IN ('signed_form', 'in_app', 'in_person')),
  consented_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ CHECK (revoked_at IS NULL OR revoked_at >= consented_at),
  recorded_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS youth_guardian_consent_athlete_idx
  ON youth_guardian_consent (athlete_id, consented_at DESC);

ALTER TABLE youth_health ENABLE ROW LEVEL SECURITY;
ALTER TABLE youth_guardian_consent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON youth_health FROM anon, authenticated;
REVOKE ALL ON youth_guardian_consent FROM anon, authenticated;
GRANT ALL ON youth_health TO service_role;
GRANT ALL ON youth_guardian_consent TO service_role;

-- Role `u21`: the youth app is בית / פיד נוער / הודעות / אני. In the matrices that is the home
-- (`dashboard`) and the feed; the profile slot is added by the nav for anyone with an athlete
-- row, and messages are not a matrix tab. Every other tab gets an explicit `false` so the
-- admin editor shows the role complete and nothing is granted by omission.
INSERT INTO role_tab_permissions (role, tab, enabled) VALUES
  ('u21', 'dashboard', true),
  ('u21', 'feed', true),
  ('u21', 'plan/new', false),
  ('u21', 'athletes', false),
  ('u21', 'groups', false),
  ('u21', 'program', false),
  ('u21', 'history', false),
  ('u21', 'settings', false),
  ('u21', 'activities', false),
  ('u21', 'races', false),
  ('u21', 'review', false),
  ('u21', 'academy', false),
  ('u21', 'practice', false),
  ('u21', 'practice-attendance', false),
  ('u21', 'workout-feedback', false),
  ('u21', 'team-volume', false),
  ('u21', 'photos', false),
  ('u21', 'calendar', false),
  ('u21', 'records', false),
  ('u21', 'run-together', false)
ON CONFLICT (role, tab) DO UPDATE SET enabled = EXCLUDED.enabled;

INSERT INTO role_mobile_tab_permissions (role, tab, enabled) VALUES
  ('u21', 'dashboard', true),
  ('u21', 'feed', true),
  ('u21', 'athletes', false),
  ('u21', 'activities', false),
  ('u21', 'program', false),
  ('u21', 'practice', false),
  ('u21', 'races', false),
  ('u21', 'settings', false),
  ('u21', 'academy', false),
  ('u21', 'photos', false),
  ('u21', 'calendar', false),
  ('u21', 'review', false)
ON CONFLICT (role, tab) DO UPDATE SET enabled = EXCLUDED.enabled;
