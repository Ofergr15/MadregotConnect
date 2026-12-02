-- ════════════════════════════════════════════════════════════════════════════════════════
-- Remove the App Review account created by supabase/ops/reviewer-account.sql. NOT a migration.
-- ════════════════════════════════════════════════════════════════════════════════════════
--
-- WHAT IT DELETES: exactly the fixed ids reviewer-account.sql wrote, then the athlete row itself
-- and its private group:
--   feature_enablements  scope_type 'athlete', scope_id a99e0000-0000-4000-8000-000000000001
--   athlete_activities   a99e0000-0000-4000-8000-000000000101 … …110 (their feed items go with them:
--                        feed_items.activity_id is ON DELETE CASCADE)
--   weekly_plans         a99e0000-0000-4000-8000-000000000011, …012
--   login_codes          the reviewer address's rows (the sign-in lockout counters), by the
--                        address you type below — not by the athlete row, whose email is gone
--                        once the reviewer used in-app deletion (the row is anonymised)
--   athletes             a99e0000-0000-4000-8000-000000000001. Whatever the reviewer did in the
--                        app (likes, comments, RSVPs, devices…) goes by the athletes FKs. If one of
--                        them refuses (no CASCADE), the whole transaction rolls back and the error
--                        names the table: delete that row by athlete_id, then run this again.
--   groups               a99e0000-0000-4000-8000-000000000002, only if nobody else is in it.
--
-- BEFORE YOU RUN IT: replace REVIEWER-ADDRESS@REPLACE.invalid below (ONE place, in the _reviewer
--   row) with the SAME address you put in reviewer-account.sql. The guards are the create
--   script's: they refuse the placeholder, a malformed address, a privileged club address, a
--   database without migration 201, an address that belongs to an athlete row other than the
--   reviewer's (so the login_codes delete can never touch a real member's codes), an address that
--   isn't the reviewer row's own (unless that row was anonymised), and a row that isn't a test
--   account.
--
-- HOW TO RUN (owner, after OK): Supabase dashboard → production → SQL editor → paste → Run.
--   One transaction. Safe to run twice (the second run deletes nothing).
--   If the reviewer already deleted the account in the app (Settings → Account → Delete), the
--   row is anonymised and 'removed'; this still deletes it by id.
--
-- BEFORE this script, by hand:
--   Authentication → Users → delete the reviewer address. THIS is the real off switch: until the
--   auth user is deleted, its password still works against Supabase's own password grant
--   (/auth/v1/token?grant_type=password with the public anon key), whatever this script,
--   REVIEWER_LOGIN_EMAIL or REVIEWER_LOGIN_UNTIL say. Deleting it also ends every session.
-- AFTER it, by hand:
--   1. Vercel → production env: remove REVIEWER_LOGIN_EMAIL (and REVIEWER_LOGIN_UNTIL), redeploy.
--      GET https://www.madregot.app/api/auth/reviewer → 404. That closes only the route.
--   2. Remove the password from App Store Connect → App Review Information.
--
-- VERIFY (read-only):
--   SELECT count(*) FROM athletes WHERE id = 'a99e0000-0000-4000-8000-000000000001';          → 0
--   SELECT count(*) FROM groups WHERE id = 'a99e0000-0000-4000-8000-000000000002';            → 0
--   SELECT count(*) FROM athlete_activities WHERE athlete_id = 'a99e0000-0000-4000-8000-000000000001'; → 0
--   SELECT count(*) FROM feature_enablements WHERE scope_id = 'a99e0000-0000-4000-8000-000000000001'; → 0
-- ════════════════════════════════════════════════════════════════════════════════════════

BEGIN;

-- The address, typed here (it is not in this repo). Not read off the athlete row: after an in-app
-- deletion that row is anonymised, and the lockout rows would stay behind under the real address.
CREATE TEMP TABLE _reviewer (email text NOT NULL) ON COMMIT DROP;
INSERT INTO _reviewer (email) VALUES (lower(trim('REVIEWER-ADDRESS@REPLACE.invalid')));

DO $$
DECLARE
  addr text := (SELECT email FROM _reviewer);
BEGIN
  IF addr LIKE '%@replace.invalid' THEN
    RAISE EXCEPTION 'reviewer-account-remove: replace REVIEWER-ADDRESS@REPLACE.invalid with the reviewer address first';
  END IF;
  IF addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'reviewer-account-remove: "%" is not an email address', addr;
  END IF;
  -- lib/constants.ts: the super user, the approvers, the protected club address. Never the reviewer.
  IF addr IN ('grosfeldofer@gmail.com', 'yairgb@gmail.com', 'madregot.club@gmail.com') THEN
    RAISE EXCEPTION 'reviewer-account-remove: % is a privileged club address', addr;
  END IF;
  -- Same as reviewer-account.sql: without migration 201 there is no is_test_account to check below.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'athletes' AND column_name = 'is_test_account') THEN
    RAISE EXCEPTION 'reviewer-account-remove: migration 201 (athletes.is_test_account) is not applied — refusing';
  END IF;
  -- The login_codes delete below is by address: never one a real member signs in with.
  IF EXISTS (SELECT 1 FROM athletes WHERE lower(email) = addr AND id <> 'a99e0000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'reviewer-account-remove: % belongs to another athlete row — refusing', addr;
  END IF;
  -- A typo would leave the real address's lockout rows behind: while the row still carries an
  -- address (not anonymised by an in-app deletion, 'deleted+<id>@invalid'), it must be this one.
  IF EXISTS (SELECT 1 FROM athletes WHERE id = 'a99e0000-0000-4000-8000-000000000001'
               AND lower(email) <> addr AND lower(email) NOT LIKE 'deleted+%@invalid') THEN
    RAISE EXCEPTION 'reviewer-account-remove: the reviewer row has a different address than % — type the one it was created with', addr;
  END IF;
  -- Never delete a row that isn't the test account this script is for. An in-app deletion keeps
  -- is_test_account (anonymise_athlete, migration 193, doesn't touch it), so there is no exception.
  IF EXISTS (SELECT 1 FROM athletes WHERE id = 'a99e0000-0000-4000-8000-000000000001'
               AND is_test_account IS DISTINCT FROM true) THEN
    RAISE EXCEPTION 'reviewer-account-remove: a99e0000-…0001 is not a test account — refusing';
  END IF;
END $$;

DELETE FROM feature_enablements
 WHERE scope_type = 'athlete' AND scope_id = 'a99e0000-0000-4000-8000-000000000001';

DELETE FROM athlete_activities
 WHERE athlete_id = 'a99e0000-0000-4000-8000-000000000001'
   AND id IN (
     'a99e0000-0000-4000-8000-000000000101', 'a99e0000-0000-4000-8000-000000000102',
     'a99e0000-0000-4000-8000-000000000103', 'a99e0000-0000-4000-8000-000000000104',
     'a99e0000-0000-4000-8000-000000000105', 'a99e0000-0000-4000-8000-000000000106',
     'a99e0000-0000-4000-8000-000000000107', 'a99e0000-0000-4000-8000-000000000108',
     'a99e0000-0000-4000-8000-000000000109', 'a99e0000-0000-4000-8000-000000000110');

DELETE FROM weekly_plans
 WHERE athlete_id = 'a99e0000-0000-4000-8000-000000000001'
   AND id IN ('a99e0000-0000-4000-8000-000000000011', 'a99e0000-0000-4000-8000-000000000012');

DELETE FROM login_codes WHERE email IN (SELECT email FROM _reviewer);

DELETE FROM athletes WHERE id = 'a99e0000-0000-4000-8000-000000000001';

DELETE FROM groups
 WHERE id = 'a99e0000-0000-4000-8000-000000000002'
   AND NOT EXISTS (SELECT 1 FROM athletes WHERE group_id = 'a99e0000-0000-4000-8000-000000000002');

COMMIT;
