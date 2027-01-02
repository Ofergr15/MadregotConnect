-- 474: a month a trainee gets for free (switch native_mgmt_payment_month, default off).
-- academy_payments keeps one row per trainee per month. `kind` says what the row is: 'paid' (every row until today) or 'free'.
-- A free month has no amount, so it can never be added to what was collected.
-- Until this is pasted the payments screens read and mark as before, and marking a free month answers 503.
-- One column with a default and one check, no key. Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.

ALTER TABLE academy_payments ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'paid';

ALTER TABLE academy_payments DROP CONSTRAINT IF EXISTS academy_payments_kind_known;
ALTER TABLE academy_payments ADD CONSTRAINT academy_payments_kind_known
  CHECK (kind IN ('paid', 'free') AND (kind <> 'free' OR amount_ils IS NULL));

COMMENT ON COLUMN academy_payments.kind IS
  'paid = this month was collected. free = a free month: nothing owed and nothing collected, so amount_ils is null.';

NOTIFY pgrst, 'reload schema';
