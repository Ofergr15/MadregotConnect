-- 409: week suggestions (Roi 12.12 item 12, option a; native r-ai-suggest; flag `ai_week_suggest`, default off).
-- A DRAFT of next week for one pack (group_number 1-3), built deterministically from the pack's last 4
-- weeks of weekly_plans plus how much of them the pack completed (activity_plan_matches) — no LLM.
-- The coach edits it (PUT) and approves it (POST …/approve), which copies the workouts into weekly_plans
-- through the coach-save path (lib/plans/save-week.ts) as a draft week the coach then sends as usual.
--
-- Drafts are NEVER visible to runners: only the staff routes under /api/coach/week-suggestion read this
-- table (pinned by weekSuggestionIsolation.test.ts). No foreign key to athletes on purpose (no new embed
-- path — schemaEmbedAmbiguity.test.ts); created_by / updated_by / approved_by are plain ids.
--
-- Service role only: RLS on, no policies. Idempotent. NOT APPLIED — paste in the Supabase SQL editor
-- after the PR merges. Before it: GET answers 503 { code: 'unavailable' }.

CREATE TABLE IF NOT EXISTS week_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_number SMALLINT NOT NULL CHECK (group_number BETWEEN 1 AND 3),
  week_start DATE NOT NULL,
  workouts JSONB NOT NULL DEFAULT '[]'::jsonb,
  basis JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  plan_id UUID,
  created_by UUID,
  updated_by UUID,
  approved_by UUID,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (group_number, week_start)
);

ALTER TABLE week_suggestions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE week_suggestions FROM anon, authenticated;
GRANT ALL ON TABLE week_suggestions TO service_role;
