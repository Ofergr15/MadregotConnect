-- 400: notifications module (d0112) — the three columns the one sender needs on the notifications table.
--
-- The notifications table is `scheduled_notifications` (027): every inbox row, every scheduled/broadcast
-- notification and every per-member row written by lib/push.ts notifyAthlete / lib/notifications/staff.ts.
-- It already carries, under the names the code uses:
--   kind               kind
--   actor              actor_athlete_id (071)
--   target             audience_type + audience_id ('athlete' + the member's id for a per-member row;
--                      'all' / 'group' / 'academy' for a broadcast row)
--   created_at         created_at (027)
-- Missing, added here (all nullable, no backfill, nothing reads them until a sender passes them):
--   object_id   what the notification is about (a workout share's id, a post's id …) — free text so any
--               object's key fits.
--   dedup_key   `${kind}:${object_id}:${recipient}` — lib/notifications/send.ts sends a (kind, object,
--               recipient) once per window: it looks for a row with this key newer than the window first.
--   read_at     when that member read this one row (per-member rows only; broadcast rows keep the per-member
--               read cutoff athletes.notifications_seen_at, migration 213). Provisioned for the UI round —
--               no route writes it yet.
--
-- Idempotent: safe to paste twice. Until it is applied every sender behaves exactly as today: the insert
-- retries without the two new columns (lib/push.ts persistNotifications) and the dedup read fails open.

ALTER TABLE public.scheduled_notifications ADD COLUMN IF NOT EXISTS object_id text;
ALTER TABLE public.scheduled_notifications ADD COLUMN IF NOT EXISTS dedup_key text;
ALTER TABLE public.scheduled_notifications ADD COLUMN IF NOT EXISTS read_at timestamptz;

-- The dedup lookup: "a row with this key since T". Partial — only rows a sender keyed.
CREATE INDEX IF NOT EXISTS scheduled_notifications_dedup_key_idx
  ON public.scheduled_notifications (dedup_key, created_at DESC)
  WHERE dedup_key IS NOT NULL;

COMMENT ON COLUMN public.scheduled_notifications.object_id IS
  'd0112: the object this notification is about (e.g. a workout_shares id). Optional.';
COMMENT ON COLUMN public.scheduled_notifications.dedup_key IS
  'd0112: kind:object_id:recipient — lib/notifications/send.ts skips a send when a row with this key is newer than the window.';
COMMENT ON COLUMN public.scheduled_notifications.read_at IS
  'd0112: when the recipient read this per-member row. Broadcast rows use athletes.notifications_seen_at.';
