-- 471: private messages between two members of the club (switch native_member_chat, default off).
--
--   member_messages     one row per message. A conversation is `pair_key`: the two ids, the smaller first.
--                       `held`: the recipient had blocked the sender when it was written. The recipient never gets it,
--                       and the sender is not told. `read_at`: when the recipient opened it.
--                       Only sender_id has a foreign key (schemaEmbedAmbiguity.test.ts: a second one to athletes makes
--                       embeds ambiguous); it cascades only when the athlete's row itself is deleted.
--   member_chat_inbox   a member's conversations: the last message of each, and how many they have not read.
--   content_reports     target_type also takes 'member_message' (the CHECK is replaced, no row changes). It names 462's
--                       types too, so 471 may be pasted with or without 462, but AFTER it if both are.
--
-- Service role only (RLS on, no policies, anon and authenticated revoked).
-- Paste by hand in the Supabase SQL editor. Idempotent. Before it the routes answer 503 `unavailable`.
-- Verify: SELECT to_regclass('public.member_messages');
-- Way back: DROP FUNCTION IF EXISTS member_chat_inbox(uuid); DROP TABLE IF EXISTS member_messages;  (deletes every message)

CREATE TABLE IF NOT EXISTS member_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pair_key TEXT NOT NULL,
  sender_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  held BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT member_messages_two_people CHECK (sender_id <> recipient_id),
  CONSTRAINT member_messages_pair CHECK (pair_key = LEAST(sender_id::text, recipient_id::text) || ':' || GREATEST(sender_id::text, recipient_id::text))
);

CREATE INDEX IF NOT EXISTS member_messages_pair_idx ON member_messages (pair_key, created_at DESC);
CREATE INDEX IF NOT EXISTS member_messages_sender_idx ON member_messages (sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS member_messages_recipient_idx ON member_messages (recipient_id, created_at DESC);

ALTER TABLE member_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON member_messages FROM anon, authenticated;
GRANT ALL ON member_messages TO service_role;

CREATE OR REPLACE FUNCTION member_chat_inbox(p_me uuid)
RETURNS TABLE (other_id uuid, last_body text, last_sender uuid, last_at timestamptz, unread bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH mine AS (
    SELECT m.recipient_id AS other, m.id, m.body, m.sender_id, m.created_at, false AS new
      FROM member_messages m WHERE m.sender_id = p_me
    UNION ALL
    SELECT m.sender_id, m.id, m.body, m.sender_id, m.created_at, m.read_at IS NULL
      FROM member_messages m WHERE m.recipient_id = p_me AND NOT m.held
  ), latest AS (
    SELECT DISTINCT ON (other) other, body, sender_id, created_at FROM mine ORDER BY other, created_at DESC, id DESC
  ), counted AS (
    SELECT other, count(*) FILTER (WHERE new) AS unread FROM mine GROUP BY other
  )
  SELECT l.other, l.body, l.sender_id, l.created_at, c.unread
    FROM latest l JOIN counted c ON c.other = l.other ORDER BY l.created_at DESC;
$$;
REVOKE ALL ON FUNCTION member_chat_inbox(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION member_chat_inbox(uuid) TO service_role;

ALTER TABLE public.content_reports DROP CONSTRAINT IF EXISTS content_reports_target_type_check;
ALTER TABLE public.content_reports ADD CONSTRAINT content_reports_target_type_check
  CHECK (target_type IN ('feed_item', 'comment', 'run_chat_message', 'academy_message', 'photo',
                         'group_chat_message', 'meetup_message', 'workout_share', 'member_message'));
