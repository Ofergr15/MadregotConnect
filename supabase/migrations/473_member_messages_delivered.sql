-- 473: when a private message reached the other person's app (switch native_member_chat).
--
--   member_messages.delivered_at   the first time the recipient's app fetched it. Never set on a `held` message.
--                                  With read_at (471) it makes the sender's ticks: sent, delivered, read.
--
-- After 471. Paste by hand in the Supabase SQL editor. Idempotent, no row changes. Before it the sender sees "sent" and then
-- "read", without "delivered" between them.
-- Verify: SELECT delivered_at FROM member_messages LIMIT 1;
-- Way back: ALTER TABLE member_messages DROP COLUMN IF EXISTS delivered_at;

ALTER TABLE member_messages ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS member_messages_undelivered_idx ON member_messages (recipient_id) WHERE delivered_at IS NULL AND NOT held;
