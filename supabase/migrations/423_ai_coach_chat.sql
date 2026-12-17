-- 423: personal AI coach chat (flag `ai_personal_chat`, default OFF). A member asks an AI coach about their OWN runs.
--
--   ai_coach_messages  one row per turn. `athlete_id` is the member the thread belongs to; there is no other side and
--                      no staff reader in this version (the route never reads another member's rows).
--                      role 'user' | 'assistant'. status:
--                        pending  a question the server is still answering (doubles as the per-member in-flight lock)
--                        ok       answered
--                        refused  held back by a guardrail (refusal_reason says which); never re-enters the model's
--                                 context, so a jailbreak attempt cannot carry over to the next question
--                        error    the model call failed
--                      Token counts are stored per answer (input/output, classifier + main call together) so the daily
--                      budget and the bill can be read from the table. `day` is the Israel calendar day of the row,
--                      which the daily caps count on.
--   ai_coach_consent   one row per member who accepted the one-time notice that their own runs are sent to an AI
--                      provider (App Store 5.1.2(i)). No consent row = the chat answers 409 `consent_required`.
--
-- Both tables: service role only (RLS on, no policies, anon and authenticated revoked). Each has exactly ONE foreign
-- key to athletes (schemaEmbedAmbiguity.test.ts). Rows go with the athlete on account deletion (CASCADE); the member
-- can also clear their own chat (DELETE /api/ai-coach).
--
-- Paste in the Supabase SQL editor AFTER the PR merges. Idempotent. Before it is applied the routes answer 503
-- `unavailable` (with the flag off, 404 first).
-- Verify:
--   SELECT to_regclass('public.ai_coach_messages'), to_regclass('public.ai_coach_consent');

CREATE TABLE IF NOT EXISTS ai_coach_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 4000),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('pending', 'ok', 'refused', 'error')),
  refusal_reason TEXT,
  provider TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  tool_calls TEXT[] NOT NULL DEFAULT '{}',
  day DATE NOT NULL,
  -- "Clear chat": older days are deleted; today's rows lose their text and stay as the day's usage record, so
  -- clearing the chat never resets the daily caps.
  cleared_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The thread read (newest first) and the caps (today's rows for one member).
CREATE INDEX IF NOT EXISTS ai_coach_messages_thread_idx ON ai_coach_messages (athlete_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_coach_messages_day_idx ON ai_coach_messages (athlete_id, day);

ALTER TABLE ai_coach_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_coach_messages FROM anon, authenticated;
GRANT ALL ON ai_coach_messages TO service_role;

CREATE TABLE IF NOT EXISTS ai_coach_consent (
  athlete_id UUID PRIMARY KEY REFERENCES athletes(id) ON DELETE CASCADE,
  -- Which notice text they accepted (bump in lib/ai-coach/limits.ts when the notice changes).
  notice_version INTEGER NOT NULL DEFAULT 1,
  consented_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE ai_coach_consent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_coach_consent FROM anon, authenticated;
GRANT ALL ON ai_coach_consent TO service_role;
