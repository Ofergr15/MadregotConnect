-- 410: pro weeks — Roi 12.12 item 4, the native "מקצועי" tab (flag `native_pro_tab`, default off).
-- One row per plan week (Sunday): the coach's focus for the week, the strength sessions and a
-- nutrition note. Written by PUT /api/admin/pro/week (staff), read by GET /api/pro/week (members).
-- A strength session's "done" is NOT stored — the read computes it per runner from their own
-- strength activities (planned day or the day after).
--
-- focus     { why, items: [{ date, title, note }] } | null
-- strength  { target, durationMin, sessions: [{ date, title, exercises, note }] } | null
-- nutrition { title, body } | null
-- author_id carries no foreign key on purpose, like day_sessions.created_by (migration 150).
--
-- Service role only: RLS on, no policies. Paste in the Supabase SQL editor. Idempotent.
-- Before it is applied GET answers the week with no sections and PUT answers 503 { code: 'unavailable' }.

CREATE TABLE IF NOT EXISTS pro_weeks (
  week_start_date DATE PRIMARY KEY CHECK (EXTRACT(DOW FROM week_start_date) = 0),
  focus JSONB,
  strength JSONB,
  nutrition JSONB,
  author_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE pro_weeks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE pro_weeks FROM anon, authenticated;
GRANT ALL ON TABLE pro_weeks TO service_role;
