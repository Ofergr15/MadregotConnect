-- 452: App Review 5.1.1(v) — a phone number must not be required to sign up.
-- u21_registrations.phone was NOT NULL (migration 199). The form and POST /api/u21/register
-- now accept a missing phone and store NULL. Safe to re-run: DROP NOT NULL on a nullable
-- column is a no-op, and the DO block skips when the table does not exist.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'u21_registrations' AND column_name = 'phone') THEN
    ALTER TABLE public.u21_registrations ALTER COLUMN phone DROP NOT NULL;
  END IF;
END $$;
