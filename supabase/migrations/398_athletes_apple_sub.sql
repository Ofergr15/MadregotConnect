-- 398: Sign in with Apple (POST /api/auth/apple, flag apple_signin, default OFF).
--
-- athletes.apple_sub holds Apple's stable user id (the identity token's `sub`) once a member
-- has signed in with Apple — set on the first sign-in matched by a verified, non-relay email,
-- or by a signed-in member linking their own Apple ID. Nullable: most members never use it.
-- Unique among set values, so one Apple ID can never open two accounts.
--
-- Idempotent: safe to paste twice. Until it is applied the route answers 503 'not-ready'
-- (the flag stays off anyway).

ALTER TABLE public.athletes ADD COLUMN IF NOT EXISTS apple_sub text;

CREATE UNIQUE INDEX IF NOT EXISTS athletes_apple_sub_key
  ON public.athletes (apple_sub)
  WHERE apple_sub IS NOT NULL;

COMMENT ON COLUMN public.athletes.apple_sub IS
  'Sign in with Apple: the identity token sub. Unique when set. Written only by /api/auth/apple.';
