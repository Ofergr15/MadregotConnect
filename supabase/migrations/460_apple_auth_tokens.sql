-- 460: revoke Sign in with Apple when an account is deleted (App Store 5.1.1(v), Apple TN3194).
-- Needs 193 and 083. Works with or without 398 and 422: what they add is ensured below. Idempotent.
-- NOT RUN by the PR. Until it is applied the server finds no table and asks Apple for nothing; deletion
-- works, and frees the Apple ID of whoever is deleted from then on. People deleted BEFORE it is applied
-- stay locked out of Sign in with Apple until step 3 below runs.
--
-- HOW TO RUN: paste the whole file, once, at a quiet hour. It is one transaction and waits at most 5 s
-- for a lock (it touches `athletes`, which every request reads). "canceling statement due to lock
-- timeout" = nothing was applied. If the editor then answers "current transaction is aborted", run ROLLBACK;
-- on its own, and paste the whole file again. "could not create unique index" = two
-- accounts hold one Apple ID (possible only if 398 was never applied); nothing was applied; tell Claude.
--
-- ROLLBACK, in this order (dropping the table first is safe too, but every deletion then logs a warning):
--   1. paste section 4 of 193_settings_profile.sql: the anonymise_athlete function as it was;
--   2. DROP TABLE apple_auth_tokens;   -- the stored tokens can then no longer be revoked by us
--   Leave the apple_sub columns and indexes: 398 and 422 own them.
--
-- 1. apple_auth_tokens: one row per Apple ID, keyed by sha256(sub). Holds Apple's refresh token,
--    encrypted by the app (lib/encryption, AES-256-GCM), and doubles as the retry queue:
--      live = an account uses it; held = exchanged for somebody with no account yet;
--      revoke = the account was deleted, Apple still has to confirm.
--    The row is deleted when Apple confirms. No FK to athletes on purpose: the row has to outlive
--    the athlete row until then (and a second FK would make embeds ambiguous, see CLAUDE.md).
-- 2. anonymise_athlete (193), same body plus one step: queue the revocation, erase apple_sub. This
--    is what an admin runs by hand for a deletion request, so it has to live in the function. The new
--    step can only warn, never fail: the member's login is already gone when the app calls this.
-- 3. One-off: rows anonymised before this still hold an apple_sub. Freed here (no token exists for
--    them, so there is nothing to revoke), only where the row is PROVEN deleted: that address, status
--    'removed', the placeholder name, no Strava or Garmin token. Somebody anonymised by hand and never
--    removed from the club is not: remove them, then run step 3 again. VERIFY below counts them.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1 ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.apple_auth_tokens (
  sub_hash text PRIMARY KEY,
  client_id text NOT NULL,
  token_enc text NOT NULL,
  state text NOT NULL CHECK (state IN ('live', 'held', 'revoke')),
  next_attempt_at timestamptz,
  revoke_requested_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS apple_auth_tokens_due_idx
  ON public.apple_auth_tokens (next_attempt_at) WHERE state <> 'live';
ALTER TABLE public.apple_auth_tokens ENABLE ROW LEVEL SECURITY;  -- no policies: service role only
GRANT ALL ON TABLE public.apple_auth_tokens TO service_role;
DO $$ BEGIN
  REVOKE ALL ON public.apple_auth_tokens FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

COMMENT ON TABLE public.apple_auth_tokens IS
  'Sign in with Apple refresh tokens (encrypted), kept only to revoke them when the account is deleted. Server only.';

ALTER TABLE public.athletes ADD COLUMN IF NOT EXISTS apple_sub text;
CREATE UNIQUE INDEX IF NOT EXISTS athletes_apple_sub_key ON public.athletes (apple_sub) WHERE apple_sub IS NOT NULL;
ALTER TABLE public.signup_requests ADD COLUMN IF NOT EXISTS apple_sub text;
CREATE INDEX IF NOT EXISTS signup_requests_apple_sub_idx ON public.signup_requests (apple_sub) WHERE apple_sub IS NOT NULL;

-- 2 ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION anonymise_athlete(target uuid, admin_id uuid DEFAULT NULL) RETURNS void AS $$
DECLARE
  col text;
  sub text;
  waiting boolean;
BEGIN
  UPDATE athletes SET name = 'חבר/ה לשעבר', avatar_url = NULL WHERE id = target;
  UPDATE athletes SET email = 'deleted+' || target::text || '@invalid' WHERE id = target;

  FOREACH col IN ARRAY ARRAY['phone','birth_date','garmin_auth','strava_auth','notification_prefs','height_cm','weight_kg'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'athletes' AND column_name = col) THEN
      EXECUTE format('UPDATE athletes SET %I = NULL WHERE id = $1', col) USING target;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'athletes' AND column_name = 'discoverable') THEN
    UPDATE athletes SET discoverable = false WHERE id = target;
  END IF;

  -- Where they ran is the most personal thing stored; the numbers stay.
  FOREACH col IN ARRAY ARRAY['gps_points','route_preview','route_preview_hd'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'athlete_activities' AND column_name = col) THEN
      EXECUTE format('UPDATE athlete_activities SET %I = NULL WHERE athlete_id = $1', col) USING target;
    END IF;
  END LOOP;

  UPDATE feed_items SET deleted_at = now() WHERE author_athlete_id = target AND deleted_at IS NULL;
  DELETE FROM push_subscriptions WHERE athlete_id = target;

  -- New in 460. The person is gone from here, so Apple has to be told and the Apple ID freed: it
  -- used to stay on this row and answer "account closed" to the same person for ever. A join request
  -- still waiting, or approved for another living account, keeps the Apple ID, and the token is held for it.
  -- ("Living" = not PROVEN deleted: a Strava sign-in adopts a deleted+ row and leaves the address.)
  -- Each part on its own, and neither can undo the anonymisation above.
  BEGIN
    SELECT a.apple_sub INTO sub FROM athletes a WHERE a.id = target;
    IF sub IS NOT NULL THEN
      waiting := EXISTS (SELECT 1 FROM signup_requests r WHERE r.apple_sub = sub AND (r.status = 'pending'
        OR (r.status = 'approved' AND EXISTS (SELECT 1 FROM athletes x WHERE x.id = r.athlete_id AND x.id <> target AND NOT COALESCE(x.email = 'deleted+' || x.id::text || '@invalid' AND x.status = 'removed' AND x.name LIKE '%לשעבר' AND x.strava_auth IS NULL AND x.garmin_auth IS NULL, false)))));
      UPDATE apple_auth_tokens
         SET state = CASE WHEN waiting THEN 'held' ELSE 'revoke' END,
             revoke_requested_at = CASE WHEN waiting THEN NULL ELSE now() END,
             next_attempt_at = CASE WHEN waiting THEN now() + interval '90 days' ELSE now() END,
             attempts = 0, last_error = NULL, updated_at = now()
       WHERE sub_hash = encode(sha256(convert_to(sub, 'UTF8')), 'hex');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'anonymise_athlete: Apple token not queued for revocation: %', SQLERRM;
  END;
  BEGIN
    UPDATE signup_requests r SET apple_sub = NULL
     WHERE r.apple_sub = (SELECT a.apple_sub FROM athletes a WHERE a.id = target) AND r.status <> 'pending'
       AND NOT (r.status = 'approved' AND EXISTS (SELECT 1 FROM athletes x WHERE x.id = r.athlete_id AND x.id <> target AND NOT COALESCE(x.email = 'deleted+' || x.id::text || '@invalid' AND x.status = 'removed' AND x.name LIKE '%לשעבר' AND x.strava_auth IS NULL AND x.garmin_auth IS NULL, false)));
    UPDATE athletes SET apple_sub = NULL WHERE id = target AND apple_sub IS NOT NULL;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'anonymise_athlete: Apple ID not erased: %', SQLERRM;
  END;

  UPDATE account_deletion_requests
     SET status = 'done', handled_at = now(), handled_by = admin_id
   WHERE athlete_id = target AND status = 'pending';
END;
$$ LANGUAGE plpgsql;

-- CREATE OR REPLACE keeps the grants from 193; repeated so this file is safe on its own.
REVOKE ALL ON FUNCTION anonymise_athlete(uuid, uuid) FROM PUBLIC;
DO $$ BEGIN
  REVOKE ALL ON FUNCTION anonymise_athlete(uuid, uuid) FROM anon, authenticated;
  GRANT EXECUTE ON FUNCTION anonymise_athlete(uuid, uuid) TO service_role;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- 3 ─────────────────────────────────────────────────────────────────────────────
UPDATE athletes SET apple_sub = NULL
 WHERE apple_sub IS NOT NULL
   AND COALESCE(email = 'deleted+' || id::text || '@invalid' AND status = 'removed' AND name LIKE '%לשעבר' AND strava_auth IS NULL AND garmin_auth IS NULL, false);

COMMIT;

-- VERIFY (read-only):
--   SELECT relrowsecurity FROM pg_class WHERE relname = 'apple_auth_tokens';                          → true
--   SELECT has_table_privilege('service_role', 'apple_auth_tokens', 'UPDATE');                          → true
--   SELECT count(*) FROM athletes WHERE apple_sub IS NOT NULL AND email LIKE 'deleted+%@invalid';     → 0, or people to look at (step 3)
