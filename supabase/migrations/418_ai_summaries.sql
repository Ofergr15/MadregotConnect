-- 418: AI summaries (item 20, Roi 14.12; flag `ai_week_summaries` + settings `ai_summaries_story` /
-- `ai_summaries_monthly`, all default off). One row per subject and period:
--   kind personal_week | personal_month  → athlete_id set, pack_id NULL
--   kind pack_week     | pack_month      → pack_id (groups.id) set, athlete_id NULL
-- subject_id = whichever of the two is set; UNIQUE (kind, subject_id, period_start) is the cost guard
-- (one generation per subject per period — a staff "force" regenerates the same row, generation_count ≤ 5).
--
-- stats          the numbers, computed by the server from athlete_activities (+ pack_week_summaries attendance)
-- ai_content     the generated text as it came (model or template), never overwritten by an edit
-- edited_content the coach's edit, with edited_by / edited_at
-- status         draft (staff only) → published (owner / pack members). Nothing publishes by itself.
--
-- No foreign keys to athletes / groups on purpose (no new embed path — schemaEmbedAmbiguity.test.ts); the *_by
-- columns are plain ids. Read and written only by src/lib/ai-summaries/server.ts.
--
-- Service role only: RLS on, no policies. Idempotent. NOT APPLIED — paste in the Supabase SQL editor after the
-- PR merges. Before it every /api/ai-summaries* route answers 503 { code: 'unavailable' }.

CREATE TABLE IF NOT EXISTS ai_summaries (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             TEXT NOT NULL CHECK (kind IN ('personal_week', 'pack_week', 'personal_month', 'pack_month')),
  athlete_id       UUID,
  pack_id          UUID,
  subject_id       UUID NOT NULL,
  period_start     DATE NOT NULL,
  period_end       DATE NOT NULL,
  stats            JSONB NOT NULL DEFAULT '{}'::jsonb,
  ai_content       JSONB NOT NULL,
  edited_content   JSONB,
  source           TEXT NOT NULL DEFAULT 'template' CHECK (source IN ('ai', 'template')),
  fallback_reason  TEXT,
  model            TEXT,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  generation_count INTEGER NOT NULL DEFAULT 1,
  generated_by     UUID,
  generated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_by        UUID,
  edited_at        TIMESTAMPTZ,
  published_by     UUID,
  published_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (kind IN ('personal_week', 'personal_month') AND athlete_id IS NOT NULL AND pack_id IS NULL AND subject_id = athlete_id)
    OR (kind IN ('pack_week', 'pack_month') AND pack_id IS NOT NULL AND athlete_id IS NULL AND subject_id = pack_id)
  ),
  CHECK (period_end >= period_start),
  UNIQUE (kind, subject_id, period_start)
);

CREATE INDEX IF NOT EXISTS idx_ai_summaries_athlete ON ai_summaries (athlete_id, kind, period_start DESC) WHERE athlete_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_summaries_pack ON ai_summaries (pack_id, kind, period_start DESC) WHERE pack_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_summaries_status ON ai_summaries (status, period_start DESC);

ALTER TABLE ai_summaries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE ai_summaries FROM anon, authenticated;
GRANT ALL ON TABLE ai_summaries TO service_role;
