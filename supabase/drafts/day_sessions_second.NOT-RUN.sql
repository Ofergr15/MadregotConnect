-- DRAFT. NOT RUN ANYWHERE. It has no number and is not in supabase/migrations on purpose: the daily schema check would
-- report the table as missing in production. To run it: move it to migrations with the next free number, refresh
-- expected-schema.json (UPDATE_EXPECTED_SCHEMA=1, expectedSchema.test.ts), and paste it in the Supabase SQL editor.
--
-- R56: a second one-day session on a date, for some of the packs (switch `day_session_second`, default OFF).
--
-- A table of its own, and not a second row in day_sessions: that one is UNIQUE by date, and the sends to the watches,
-- taking a session off them, "send again", the late notice and the reminders all read "the date's row". None of them can
-- meet the second session here, so none can put it over the first or take the first off for it.
-- One second a date (UNIQUE session_date), so two in all.
--
-- pack_ids: whose session it is. Everybody else's is the date's row in day_sessions. Never empty.
-- also (item 143): true = these packs have BOTH that day, a morning and an evening one. false = this one instead of the date's.
-- No notify / notified_at / watch_deliveries: nothing about it is pushed or put on a watch in this step.
-- created_by / updated_by carry no foreign key on purpose, as in day_sessions.
--
-- Additive, safe to paste twice. Before it GET /api/day-session/second says { setup: false } and saving answers 503.
-- Undo: DROP TABLE day_sessions_second;   (day_sessions is not touched by either)

CREATE TABLE IF NOT EXISTS day_sessions_second (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_date DATE NOT NULL UNIQUE,
  pack_ids UUID[] NOT NULL CHECK (cardinality(pack_ids) > 0),
  also BOOLEAN NOT NULL DEFAULT false,
  start_time TIME,
  place TEXT,
  title TEXT NOT NULL DEFAULT '',
  quick_text TEXT NOT NULL DEFAULT '',
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  description TEXT,
  quality BOOLEAN NOT NULL DEFAULT false,
  nutrition JSONB NOT NULL DEFAULT '[]'::jsonb,
  published_at TIMESTAMPTZ,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE day_sessions_second ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE day_sessions_second FROM anon, authenticated;
GRANT ALL ON TABLE day_sessions_second TO service_role;
NOTIFY pgrst, 'reload schema';
