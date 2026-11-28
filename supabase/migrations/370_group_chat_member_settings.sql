-- 370 — group chat: per-member mute and leave (task 220).
-- Paste by hand in the Supabase SQL editor. Idempotent. Until it is applied
-- /api/group-chat/mute and /api/group-chat/leave answer 503, and every reader fails
-- open: nobody is muted, nobody has left, the chat behaves exactly as before.
--
-- One row per (group, member) who ever touched the setting.
--   muted_until — pushes for this group's chat are off until then; NULL = not muted.
--                 "Always" is stored as 9999-12-31, so one comparison answers it.
--   left_at     — the member left this chat: out of the Stream channel, off the chat list,
--                 no pushes. NULL = in the room. Rejoining clears it.
-- Membership itself still comes from `groups` (lib/packs/thread-server.ts): this table
-- only subtracts. Service role only; one FK (to athletes), group_id is a bare uuid.

CREATE TABLE IF NOT EXISTS group_chat_member_settings (
  group_id uuid NOT NULL,  -- bare uuid: a second FK path athletes<->groups would make embeds ambiguous
  athlete_id uuid NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  muted_until timestamptz,
  left_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, athlete_id)
);
CREATE INDEX IF NOT EXISTS group_chat_member_settings_athlete_idx ON group_chat_member_settings (athlete_id);
ALTER TABLE group_chat_member_settings ENABLE ROW LEVEL SECURITY;  -- service role only

DO $$ BEGIN
  REVOKE ALL ON TABLE group_chat_member_settings FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
