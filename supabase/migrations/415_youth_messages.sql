-- 415: U21 youth ↔ staff message threads (set 13.12 C10). Flag `youth_u21` stays OFF (legal opinion pending).
--
--   youth_messages   one row per message. A thread is `athlete_id` = ONE youth athlete; the only other side is the
--                    club's staff. There is no youth↔youth or youth↔adult-runner thread: the route
--                    (GET/POST /api/youth/messages) only ever writes a youth's own thread or, for staff, a youth's.
--                    Text only (1–1000 chars; no attachment or location column on purpose). Append-only from the
--                    app: no route updates or deletes a row, so a youth cannot remove what they wrote.
--                    `sender_id` carries no foreign key on purpose (schemaEmbedAmbiguity.test.ts: a second FK path
--                    to athletes makes every athletes embed ambiguous). `athlete_id` cascades only when the
--                    athlete row itself is deleted (account deletion), never from a message action.
--   role `u21`       the `messages` key in role_mobile_tab_permissions (the native הודעות tab) and
--                    role_tab_permissions (pattern of 414; the web has no `messages` nav item, so it is inert there).
--                    Seeded for `u21` ONLY: every other role has no `messages` row, and a missing row reads as
--                    "not enabled" everywhere (lib/nav-items.ts, the settings matrix lists only its own keys).
--                    ON CONFLICT DO NOTHING: a re-paste never undoes a staff toggle.
--
-- Service role only (RLS on, no policies, anon and authenticated revoked).
--
-- Paste in the Supabase SQL editor AFTER the PR merges and after 414. Idempotent; a re-paste is harmless.
-- Before it is applied the routes answer 503 `unavailable` (and with the flag off, 404 first).
-- Verify:
--   SELECT to_regclass('public.youth_messages');
--   SELECT role, tab, enabled FROM role_mobile_tab_permissions WHERE tab = 'messages';   -- one row: u21 / true
--   SELECT role, tab, enabled FROM role_tab_permissions WHERE tab = 'messages';          -- one row: u21 / true

CREATE TABLE IF NOT EXISTS youth_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Whose thread: the youth athlete. Always the youth, whoever sent the row.
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL,
  sender_seat TEXT NOT NULL CHECK (sender_seat IN ('youth', 'staff')),
  -- A youth writes only into their own thread.
  CONSTRAINT youth_messages_youth_own_thread CHECK (sender_seat <> 'youth' OR sender_id = athlete_id),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The thread read (newest first, paged) and the staff list (latest per thread).
CREATE INDEX IF NOT EXISTS youth_messages_thread_idx ON youth_messages (athlete_id, created_at DESC);
-- The youth send rate limit counts the sender's recent rows.
CREATE INDEX IF NOT EXISTS youth_messages_sender_idx ON youth_messages (sender_id, created_at DESC);

ALTER TABLE youth_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON youth_messages FROM anon, authenticated;
GRANT ALL ON youth_messages TO service_role;

INSERT INTO role_mobile_tab_permissions (role, tab, enabled) VALUES ('u21', 'messages', true)
ON CONFLICT (role, tab) DO NOTHING;

INSERT INTO role_tab_permissions (role, tab, enabled) VALUES ('u21', 'messages', true)
ON CONFLICT (role, tab) DO NOTHING;
