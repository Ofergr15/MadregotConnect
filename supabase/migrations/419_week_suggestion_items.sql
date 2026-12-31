-- 419: AI week suggestion items (owner item 15; flag `ai_week_suggest_llm`, default off).
-- One row per workout that claude-haiku-4-5 suggested for next week for one pack (group_number 1-3), built
-- from the pack's last 4 sent club weeks + completion and the coach's workout library
-- (lib/coach/ai-week-suggestion-server.ts). Each row is a DRAFT the coach approves, edits or rejects;
-- POST /api/coach/week-suggestion/ai/approve copies only the approved rows into weekly_plans through the
-- coach save (lib/plans/save-week.ts) as a draft week the coach then sends as usual.
--
-- status: draft → approved | rejected; a new generation turns the open drafts of the same pack-week into
-- superseded. batch_id groups one generation (the route caps generations per pack-week).
--
-- Drafts are NEVER visible to runners: only the staff routes under /api/coach/week-suggestion/ai read this
-- table (pinned by aiWeekSuggestionIsolation.test.ts). No foreign keys to athletes or weekly_plans on purpose
-- (no new embed path — schemaEmbedAmbiguity.test.ts); created_by / edited_by / decided_by / plan_id are plain ids.
-- The table holds training content only — no athlete, no health data.
--
-- Service role only: RLS on, no policies. Idempotent. NOT APPLIED — paste in the Supabase SQL editor after the
-- feature PR merges. Before it: every /api/coach/week-suggestion/ai* route answers 503 { code: 'unavailable' }.

CREATE TABLE IF NOT EXISTS week_suggestion_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL,
  group_number SMALLINT NOT NULL CHECK (group_number BETWEEN 1 AND 3),
  week_start DATE NOT NULL,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  workout JSONB NOT NULL,
  workout_type TEXT CHECK (workout_type IS NULL OR workout_type IN ('long_run', 'intervals', 'tempo', 'fartlek', 'progressive', 'easy')),
  reason TEXT CHECK (reason IS NULL OR char_length(reason) <= 300),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected', 'superseded')),
  model TEXT NOT NULL,
  plan_id UUID,
  created_by UUID,
  edited_by UUID,
  edited_at TIMESTAMPTZ,
  decided_by UUID,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS week_suggestion_items_pack_week_idx ON week_suggestion_items (group_number, week_start, status);

ALTER TABLE week_suggestion_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE week_suggestion_items FROM anon, authenticated;
GRANT ALL ON TABLE week_suggestion_items TO service_role;
