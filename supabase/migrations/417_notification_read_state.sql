-- 417: notification read state — owner 13.12 F3, "mark all as read" syncs across devices.
-- One row per (athlete, inbox): when that member last marked the inbox read. The inbox has two
-- tabs, so two kinds: 'you' (what is about the member) and 'club' (what happened in the club) —
-- the same split as isClubItem() in src/lib/notifications/history.ts.
--
-- Written by POST /api/notifications/mark-all-read, read by GET /api/notifications/read-state and,
-- with the flag on, by GET /api/notifications/inbox (an item is unread only if it was sent after its
-- inbox's last_seen_at, on top of the existing athletes.notifications_seen_at cutoff). Flag
-- `notif_read_sync`, default off; off = this table is never read or written.
-- last_seen_at only moves forward (the route enforces it). last_seen_id is the newest item the device
-- had on screen when it marked (text: inbox ids are not all uuids, a club post is `post:<id>`).
--
-- Service role only: RLS on, no policies. Paste in the Supabase SQL editor after the PR merges. Idempotent.
-- Before it is applied: GET read-state answers both inboxes as never marked, POST answers 503 `unavailable`.

CREATE TABLE IF NOT EXISTS notification_read_state (
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  inbox TEXT NOT NULL CHECK (inbox IN ('you', 'club')),
  last_seen_at TIMESTAMPTZ NOT NULL,
  last_seen_id TEXT CHECK (last_seen_id IS NULL OR char_length(last_seen_id) <= 200),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (athlete_id, inbox)
);

ALTER TABLE notification_read_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON notification_read_state FROM anon, authenticated;
GRANT ALL ON notification_read_state TO service_role;
