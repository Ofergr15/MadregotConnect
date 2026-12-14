-- 401: workout sharing (d0112) — a member shares a workout with a teammate or their pack.
--
-- Routes: POST/GET /api/workout-shares, POST /api/workout-shares/:id/respond — all behind the
-- `native_workout_share` flag (default OFF); notifications behind `notif_workout_share` (default OFF).
--
-- What is shared is a REFERENCE, never a track: a plan day (plan_week_start + plan_day, the club week's
-- day 0–6) or one of the sender's own activities (activity_id). No route ever returns a polyline, a
-- stream or a position for a share — the recipient opens the workout through the screens that already
-- gate it.
--
-- One FK to athletes per table (CLAUDE.md "125 took the feed down": a second FK makes every unhinted
-- embed ambiguous): `from_athlete` is the FK; `to_athlete` is a bare uuid, checked by the route. `group_id`
-- is bare too, on purpose: an FK to groups beside the one to athletes would make this table a junction
-- between athletes and groups, and PostgREST would then see two athletes→groups relationships — the same
-- ambiguity that took the feed down.
--
--   workout_shares            one row per share: to ONE member (to_athlete) or to a pack (group_id).
--                             `status` is the direct recipient's answer (sent → seen → joined / declined);
--                             a pack share keeps 'sent' and its answers live in workout_share_responses.
--   workout_share_responses   one row per (share, recipient) who answered or saw it — for direct and pack
--                             shares alike, so "who joined" is one read.
--
-- Idempotent: safe to paste twice. Until it is applied the routes answer 503 not_ready (flag off anyway).

CREATE TABLE IF NOT EXISTS public.workout_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_athlete uuid NOT NULL REFERENCES public.athletes(id) ON DELETE CASCADE,
  to_athlete uuid,
  group_id uuid,
  plan_week_start date,
  plan_day smallint,
  activity_id text,
  message text,
  status text NOT NULL DEFAULT 'sent',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workout_shares_one_target CHECK ((to_athlete IS NULL) <> (group_id IS NULL)),
  CONSTRAINT workout_shares_one_workout CHECK (
    (activity_id IS NULL) <> (plan_week_start IS NULL)
    AND ((plan_week_start IS NULL) = (plan_day IS NULL))
  ),
  CONSTRAINT workout_shares_plan_day_range CHECK (plan_day IS NULL OR plan_day BETWEEN 0 AND 6),
  CONSTRAINT workout_shares_not_self CHECK (to_athlete IS NULL OR to_athlete <> from_athlete),
  CONSTRAINT workout_shares_message_len CHECK (message IS NULL OR char_length(message) <= 280),
  CONSTRAINT workout_shares_status CHECK (status IN ('sent', 'seen', 'joined', 'declined'))
);

CREATE INDEX IF NOT EXISTS workout_shares_from_idx ON public.workout_shares (from_athlete, created_at DESC);
CREATE INDEX IF NOT EXISTS workout_shares_to_idx ON public.workout_shares (to_athlete, created_at DESC) WHERE to_athlete IS NOT NULL;
CREATE INDEX IF NOT EXISTS workout_shares_group_idx ON public.workout_shares (group_id, created_at DESC) WHERE group_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.workout_share_responses (
  share_id uuid NOT NULL REFERENCES public.workout_shares(id) ON DELETE CASCADE,
  athlete_id uuid NOT NULL,
  status text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (share_id, athlete_id),
  CONSTRAINT workout_share_responses_status CHECK (status IN ('seen', 'joined', 'declined'))
);

CREATE INDEX IF NOT EXISTS workout_share_responses_athlete_idx ON public.workout_share_responses (athlete_id, updated_at DESC);

-- Server-only: every read and write goes through the routes with the service key. RLS on with no policy
-- = the anon / authenticated keys see nothing.
ALTER TABLE public.workout_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workout_share_responses ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.workout_shares IS
  'd0112: a member shares a plan day or own activity with one member or their pack. No GPS. Routes: /api/workout-shares.';
COMMENT ON TABLE public.workout_share_responses IS
  'd0112: one row per (share, recipient) answer — seen / joined / declined.';
