-- 466: a Strava login handed back to the app needs the code shown at the end of that login.
-- lib/auth/login-handoff-server.ts writes `grant_hash` (sha256 of the row's challenge and the code; the code itself
-- is never stored) and counts wrong codes in `grant_attempts`; a few wrong codes spend the row.
-- Rows that /api/auth/install-key parks keep `grant_hash` null and are claimed as before.
-- Until it is applied, the Strava callback cannot park a login (the insert names these columns) and signs the member
-- in where the login finished instead, as before migration 082. Install-key rows keep working either way.
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.

ALTER TABLE login_handoffs ADD COLUMN IF NOT EXISTS grant_hash text;
ALTER TABLE login_handoffs ADD COLUMN IF NOT EXISTS grant_attempts integer NOT NULL DEFAULT 0;

-- VERIFY: expect two rows.
SELECT column_name, data_type FROM information_schema.columns
 WHERE table_name = 'login_handoffs' AND column_name IN ('grant_hash', 'grant_attempts');
