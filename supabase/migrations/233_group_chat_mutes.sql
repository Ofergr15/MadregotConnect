-- 233: per-member mute of a group chat (native b27). A muted member gets no push for that group's
-- messages; the unread count still shows in the app, quietly. Service-role only (RLS on, no policies).
--
-- Deliberately NO foreign keys to athletes / groups: a table referencing both is a junction PostgREST
-- uses for many-to-many embeds, and every unhinted `athletes.select('groups(...)')` would start failing
-- with "more than one relationship was found" (how 125 took the feed down). Orphans are harmless and
-- the reader only ever asks about ids it already has.
CREATE TABLE IF NOT EXISTS group_chat_mutes (
  athlete_id UUID NOT NULL,
  group_id   UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (athlete_id, group_id)
);
CREATE INDEX IF NOT EXISTS group_chat_mutes_group_idx ON group_chat_mutes (group_id);
ALTER TABLE group_chat_mutes ENABLE ROW LEVEL SECURITY;
