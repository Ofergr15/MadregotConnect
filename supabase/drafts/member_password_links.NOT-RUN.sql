-- DRAFT, NOT RUN. The one-time links an admin sends for choosing a password (switch `staff_password_reset`, default off;
-- lib/auth/password-link.ts). Not a numbered migration yet, so it is not in expected-schema.json. After 467_member_passwords.sql:
-- the password chosen with a link is kept there. Paste by hand in the Supabase SQL editor. Idempotent. No existing table changes.
--
-- Before it, with the switch on: the routes answer 503 `unavailable`, and a deletion skips the table.
--
-- One row for each link: who sent it, for whom, when, until when, and when it was used. The link and the address are kept only as
-- keyed hashes. `athlete_id` has no foreign key ON PURPOSE, as in 467: a merge (097) moves what a foreign key points from, and a link
-- must never move to another account. The rows go with the athlete, by the trigger here. `sent_by` has none either: a merge of the
-- admin's own row would leave the old id, which is what is true about that day.
--
-- Service role only (RLS on, no policies, anon and authenticated revoked).
-- Verify:  SELECT to_regclass('public.member_password_links');
-- Way back: the switch off. The table can stay. To remove it: DROP TRIGGER member_password_links_go_with_athlete ON public.athletes;
--   DROP FUNCTION public.member_password_links_go_with_athlete(); DROP TABLE public.member_password_links;

BEGIN;
SET LOCAL lock_timeout = '3s';   -- the trigger takes a short lock on athletes. A timeout here = nothing was made, run it again.

CREATE TABLE IF NOT EXISTS public.member_password_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id   uuid NOT NULL,
  sent_by      uuid NOT NULL,
  link_hash    text NOT NULL UNIQUE,
  address_hash text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);
CREATE INDEX IF NOT EXISTS member_password_links_athlete_idx ON public.member_password_links (athlete_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.member_password_links_go_with_athlete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.member_password_links WHERE athlete_id = OLD.id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.member_password_links_go_with_athlete() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS member_password_links_go_with_athlete ON public.athletes;
CREATE TRIGGER member_password_links_go_with_athlete AFTER DELETE ON public.athletes
  FOR EACH ROW EXECUTE FUNCTION public.member_password_links_go_with_athlete();

ALTER TABLE public.member_password_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.member_password_links FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.member_password_links TO service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
