-- 467: a password a member chose (switch `signin_password`, default OFF).
--
--   member_passwords       one row for each member who chose one: the scrambled password (scrypt, with its settings), and when.
--                          Not in Supabase's own password field: that one opens a session by itself, with no mailed code.
--                          `athlete_id` has no foreign key ON PURPOSE. merge_athlete_rows (097) moves every row that a foreign
--                          key to athletes points from, and copies what collides into athlete_merge_discarded. A password must do
--                          neither: the account that stays keeps its own, the other one's goes with its row, by the trigger here.
--   member_password_tries  one row for each password typed at sign-in or saved, for the limits; a refused one leaves none. Keyed hashes only: no address, no
--                          network, no password. A row older than two days goes with the next try.
--
-- Service role only (RLS on, no policies, anon and authenticated revoked). The password goes with the athlete (the trigger); a
-- member who deletes their own account is anonymised, so lib/account/leftovers deletes it.
--
-- Paste in the Supabase SQL editor. Idempotent, no order with other files. Before it the routes answer 503 `unavailable`
-- (with the switch off, 404 first) and a deletion skips the table.
-- Verify:
--   SELECT to_regclass('public.member_passwords'), to_regclass('public.member_password_tries');
-- Way back: the switch off. The tables can stay. To remove it, in this order (without the table the trigger would stop a deletion):
--   BEGIN;
--   SET LOCAL lock_timeout = '3s';
--   DROP TRIGGER IF EXISTS member_password_goes_with_athlete ON public.athletes;
--   DROP FUNCTION IF EXISTS public.member_password_goes_with_athlete();
--   DROP TABLE IF EXISTS public.member_passwords, public.member_password_tries;
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '3s';   -- the trigger takes a short lock on athletes. A timeout here = nothing was made, run it again.

CREATE TABLE IF NOT EXISTS member_passwords (
  athlete_id UUID PRIMARY KEY,
  scrambled TEXT NOT NULL CHECK (scrambled LIKE 'scrypt$%'),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION member_password_goes_with_athlete() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM member_passwords WHERE athlete_id = OLD.id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION member_password_goes_with_athlete() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS member_password_goes_with_athlete ON athletes;
CREATE TRIGGER member_password_goes_with_athlete AFTER DELETE ON athletes
  FOR EACH ROW EXECUTE FUNCTION member_password_goes_with_athlete();

CREATE TABLE IF NOT EXISTS member_password_tries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  who TEXT NOT NULL,
  place TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS member_password_tries_who_idx ON member_password_tries (who, created_at);
CREATE INDEX IF NOT EXISTS member_password_tries_place_idx ON member_password_tries (place, created_at);
CREATE INDEX IF NOT EXISTS member_password_tries_created_idx ON member_password_tries (created_at);

ALTER TABLE member_passwords ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_password_tries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON member_passwords, member_password_tries FROM anon, authenticated;
GRANT ALL ON member_passwords, member_password_tries TO service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
