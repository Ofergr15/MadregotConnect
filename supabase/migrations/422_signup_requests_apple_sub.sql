-- 422: carry a Sign in with Apple identity through the join queue.
--
-- A new person whose Apple sign-in answers 403 not-linked is sent to the join form; the
-- form now posts the Apple identity token, and POST /api/public/signup stores ONLY the
-- verified `sub` here. On approval (/api/admin/registrations/approve) it is copied to
-- athletes.apple_sub (unique, migration 398) unless another athlete already holds it.
-- Never returned by any route, including /api/public/signup/status.
--
-- Idempotent: safe to paste twice. Until applied, signup ignores the sub and approval skips it.

ALTER TABLE public.signup_requests ADD COLUMN IF NOT EXISTS apple_sub text;

CREATE INDEX IF NOT EXISTS signup_requests_apple_sub_idx
  ON public.signup_requests (apple_sub)
  WHERE apple_sub IS NOT NULL;

COMMENT ON COLUMN public.signup_requests.apple_sub IS
  'Verified Sign in with Apple sub from the join form. Server-only; copied to athletes.apple_sub on approval.';
