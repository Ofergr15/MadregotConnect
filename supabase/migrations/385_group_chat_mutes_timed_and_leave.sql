-- 385: group chat timed mute + leave/rejoin (task 220, #307), on the EXISTING table from 370 (#305).
-- Paste by hand in the Supabase SQL editor. Idempotent. No new table: this replaces the earlier
-- draft 382 `group_chat_member_settings`, which duplicated 370.
--
-- One row per (athlete, group) that is muted and/or has left:
--   muted       true = no push for this group's chat. DEFAULT true, so every row 370 wrote (and any
--               row the on/off PUT writes before this deploys) keeps meaning "muted".
--   muted_until when a mute ends; NULL = no end ("always", and all 370 rows). Past = not muted.
--   left_at     the member left this chat: off the chat list, out of the Stream channel, no push.
--               NULL = in the room. Rejoining clears it.
-- A row that is neither muted nor left is deleted by the app. Until this is applied the on/off
-- mute keeps working on 370's columns; timed mute (POST) and leave answer 503 and every reader
-- fails open (rows read as endless mutes, nobody has left).
-- Still no foreign keys (see 370: a table naming both athletes and groups would become a junction).

ALTER TABLE group_chat_mutes ADD COLUMN IF NOT EXISTS muted boolean NOT NULL DEFAULT true;
ALTER TABLE group_chat_mutes ADD COLUMN IF NOT EXISTS muted_until timestamptz;
ALTER TABLE group_chat_mutes ADD COLUMN IF NOT EXISTS left_at timestamptz;
ALTER TABLE group_chat_mutes ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS group_chat_mutes_athlete_idx ON group_chat_mutes (athlete_id);
ALTER TABLE group_chat_mutes ENABLE ROW LEVEL SECURITY;  -- service role only (as in 370)
