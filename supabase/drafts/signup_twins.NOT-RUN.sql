-- DRAFT, NOT RUN. What staff decided about two sign-ups that may be of one person (switch `native_mgmt_signup_twins`, default off;
-- lib/admin/signup-twins-server.ts): "not the same person", or joined into one, with a way back for 30 days.
-- After supabase/drafts/u21_joined_and_moves.NOT-RUN.sql, which lets a request have the status 'moved'.
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice. No existing table or row changes.
--
-- Before it, with the switch on: the mark is shown, and every decision answers 503 `unavailable` with nothing changed.
--
-- No personal data: two refs (`signup:<id>` or `academy:<id>`), which fields were swapped, who decided and when. The names, addresses and
-- numbers stay on the two forms, where the retention rules already find them.
--
-- Service role only (RLS on, no policies, anon and authenticated revoked).
-- Verify:  SELECT to_regclass('public.signup_twins');
-- Way back: the switch off; the table can stay. Before removing it, undo the joins that should not stay. Then DROP TABLE public.signup_twins;
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.signup_twins (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kept_ref   text NOT NULL CHECK (kept_ref ~ '^(signup|academy):[0-9a-f-]{36}$'),
  other_ref  text NOT NULL CHECK (other_ref ~ '^(signup|academy):[0-9a-f-]{36}$'),
  verdict    text NOT NULL CHECK (verdict IN ('different', 'merged')),
  swapped    text[] NOT NULL DEFAULT '{}',
  decided_by uuid REFERENCES public.athletes(id) ON DELETE SET NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  undone_at  timestamptz,
  CHECK (kept_ref <> other_ref)
);
-- One open decision for a pair, whichever is named first; and a form is set aside once.
CREATE UNIQUE INDEX IF NOT EXISTS signup_twins_pair_uidx ON public.signup_twins (LEAST(kept_ref, other_ref), GREATEST(kept_ref, other_ref)) WHERE undone_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS signup_twins_aside_uidx ON public.signup_twins (other_ref) WHERE undone_at IS NULL AND verdict = 'merged';

ALTER TABLE public.signup_twins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.signup_twins FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
