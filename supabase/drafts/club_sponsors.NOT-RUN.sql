-- DRAFT, NOT RUN. The club's sponsors, opened, closed and edited by an admin (item 138, switches `club_sponsors` and
-- `club_sponsor_benefits`, both default off). Not a numbered migration yet, so it is not in expected-schema.json.
-- On top of 412_sponsors.sql, which has to be there first: without it this stops at the first line and changes nothing.
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice. No row is added or changed.
--
-- One table for every sponsor. The rows of 412 are CARDS (placement home / event, with dates); a row of the club's own list has
-- the new placement 'club', which the card's routes never ask for, so the apps in use answer as before.
--
-- The way back. 1) Both switches off: nobody is shown anything of this, and nothing has to be undone here.
-- 2) Before a server from before this change goes back up: its /api/sponsors/manage does not leave the 'club' rows out, so any coach
-- would see them there, and could edit or delete them. Keep `native_sponsors` off, or first export the 'club' rows and their texts and
-- then delete them (the texts go with their sponsor).
-- 3) The old placement check (home / event only) can't come back while a 'club' row exists. The new columns can stay: nothing old reads them.
BEGIN;

ALTER TABLE sponsors ADD COLUMN IF NOT EXISTS kind text;                              -- gear for free, or a benefit; null: not said
ALTER TABLE sponsors ADD COLUMN IF NOT EXISTS is_open boolean NOT NULL DEFAULT false; -- closed until an admin opens it
ALTER TABLE sponsors ADD COLUMN IF NOT EXISTS signed boolean NOT NULL DEFAULT false;  -- for admins only
ALTER TABLE sponsors ADD COLUMN IF NOT EXISTS logo_path text;                         -- in the private bucket below, never the file's name
ALTER TABLE sponsors ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES athletes(id) ON DELETE SET NULL;

ALTER TABLE sponsors DROP CONSTRAINT IF EXISTS sponsors_placement_check;
ALTER TABLE sponsors ADD CONSTRAINT sponsors_placement_check CHECK (placement IN ('home', 'event', 'club'));
ALTER TABLE sponsors DROP CONSTRAINT IF EXISTS sponsors_kind_check;
ALTER TABLE sponsors ADD CONSTRAINT sponsors_kind_check CHECK (kind IN ('gear', 'benefit'));

-- One text for each audience. A table of its own, so what a member's request reads is their audience's text and no other.
CREATE TABLE IF NOT EXISTS sponsor_benefits (
  sponsor_id uuid NOT NULL REFERENCES sponsors(id) ON DELETE CASCADE,
  audience   text NOT NULL CHECK (audience IN ('core', 'packs', 'academy', 'new')),
  body       text NOT NULL DEFAULT '' CHECK (char_length(body) <= 500),               -- empty: this audience sees nothing
  PRIMARY KEY (sponsor_id, audience)
);

ALTER TABLE sponsor_benefits ENABLE ROW LEVEL SECURITY;                               -- no policies: service role only
REVOKE ALL ON TABLE sponsor_benefits FROM anon, authenticated;
GRANT ALL ON TABLE sponsor_benefits TO service_role;

-- Private: only signed links open a logo.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('sponsor-logos', 'sponsor-logos', false, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

NOTIFY pgrst, 'reload schema';
COMMIT;
