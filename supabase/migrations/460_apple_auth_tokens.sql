-- 460: revoke Sign in with Apple when an account is deleted (App Store 5.1.1(v), Apple TN3194).
-- Needs 193. (The two apple_sub columns of 398 and 422 are ensured below, because the function reads
-- them; paste those files too for their indexes.) Idempotent: safe to paste twice. NOT RUN by the PR.
-- Until it is applied nothing changes: the server finds no table, asks Apple for nothing, and
-- deletion works as before (it already frees apple_sub on its own).
--
-- 1. apple_auth_tokens: one row per Apple ID, keyed by sha256(sub). Holds Apple's refresh token,
--    encrypted by the app (lib/encryption, AES-256-GCM), and doubles as the retry queue:
--      live = an account uses it; held = exchanged for somebody with no account yet;
--      revoke = the account was deleted, Apple still has to confirm.
--    The row is deleted when Apple confirms. No FK to athletes on purpose: the row has to outlive
--    the athlete row until then (and a second FK would make embeds ambiguous, see CLAUDE.md).
-- 2. anonymise_athlete (193), same body plus one step: queue the revocation, erase apple_sub. This
--    is what an admin runs by hand for a deletion request, so it has to live in the function.
-- 3. One-off: rows anonymised before this still hold an apple_sub. Freed here (no token exists for
--    them, so there is nothing to revoke).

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
DO $$ BEGIN
  REVOKE ALL ON public.apple_auth_tokens FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

COMMENT ON TABLE public.apple_auth_tokens IS
  'Sign in with Apple refresh tokens (encrypted), kept only to revoke them when the account is deleted. Server only.';

ALTER TABLE public.athletes ADD COLUMN IF NOT EXISTS apple_sub text;
ALTER TABLE public.signup_requests ADD COLUMN IF NOT EXISTS apple_sub text;

-- 2 ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION anonymise_athlete(target uuid, admin_id uuid DEFAULT NULL) RETURNS void AS $$
DECLARE
  col text;
  sub text;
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
  -- used to stay on this row and answer "account closed" to the same person for ever.
  SELECT a.apple_sub INTO sub FROM athletes a WHERE a.id = target;
  IF sub IS NOT NULL THEN
    UPDATE apple_auth_tokens
       SET state = 'revoke', revoke_requested_at = now(), next_attempt_at = now(), attempts = 0, last_error = NULL, updated_at = now()
     WHERE sub_hash = encode(sha256(convert_to(sub, 'UTF8')), 'hex');
    UPDATE signup_requests SET apple_sub = NULL WHERE apple_sub = sub;
    UPDATE athletes SET apple_sub = NULL WHERE id = target;
  END IF;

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
 WHERE apple_sub IS NOT NULL AND email = 'deleted+' || id::text || '@invalid';

-- VERIFY (read-only):
--   SELECT relrowsecurity FROM pg_class WHERE relname = 'apple_auth_tokens';                          → true
--   SELECT count(*) FROM athletes WHERE apple_sub IS NOT NULL AND email LIKE 'deleted+%@invalid';     → 0
