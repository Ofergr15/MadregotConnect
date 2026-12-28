-- NOT a migration and NOT run. It waits for the owner.
--
-- What it is for: one action keeps no row that could carry the `clientId` of lib/api/client-id.ts, and one keeps it too late.
--   POST /api/surveys/[id]/respond  a survey with several answers: each tap turns an answer on or off, and turning one off
--                                   deletes its row, so nothing is left to know the same tap by. The route is as it was.
--   POST /api/coach/message         already knows a repeat by the notification of the first one. That is written after the push,
--                                   so two at the same instant are still two. This table would close that.
-- With this table the route first inserts the id. Taken already, by the same person: the first answer again, nothing is sent.
-- Taken by somebody else: as without an id. The words are not kept here. Until a route uses it, the table does nothing.

CREATE TABLE IF NOT EXISTS public.client_sends (
  id                 uuid PRIMARY KEY,
  sender_athlete_id  uuid NOT NULL REFERENCES public.athletes(id) ON DELETE CASCADE,
  action             text NOT NULL,          -- 'coach_message' | 'survey_answer'
  target_id          uuid NOT NULL,          -- the runner written to, or the survey
  answer             jsonb,                  -- what was answered the first time, without the words
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_sends_created_idx ON public.client_sends (created_at);
CREATE INDEX IF NOT EXISTS client_sends_sender_idx ON public.client_sends (sender_athlete_id);

ALTER TABLE public.client_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.client_sends FROM anon, authenticated;
GRANT ALL ON TABLE public.client_sends TO service_role;
