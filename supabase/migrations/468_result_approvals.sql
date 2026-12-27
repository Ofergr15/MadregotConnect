-- 468: a result that would enter a top 10 of the club waits for an admin (switch `club_result_approval`, default off).
-- DRAFT, NOT APPLIED. Until it is applied the switch acts as off: every table shows what it shows today.
-- Read and written by lib/result-approval. Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.
--
-- No REFERENCES to athletes or athlete_activities, on purpose: a table with keys to both was a second path between them and broke
-- /api/activities for six hours (see 146). A deletion removes the rows in lib/admin/purge-athlete.ts.

CREATE TABLE IF NOT EXISTS result_approvals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version       integer NOT NULL DEFAULT 1,          -- one up on every change; a decision names the one it saw
  table_key     text NOT NULL CHECK (table_key IN ('records', 'champions', 'test2000')),
  bucket_key    text NOT NULL,
  athlete_id    uuid,
  runner_name   text,                                -- a champions runner who is not in the app
  result_key    text NOT NULL,                       -- run:<activity> | stated:<athlete>:<seconds>:<date or -> | race:<id> | test:<id>
  activity_id   uuid,
  start_at      text,                                -- as on the run: the watch's local time. With distance and duration it finds the run again after a new sync
  distance_m    numeric,
  duration_s    numeric,
  seconds       integer NOT NULL CHECK (seconds > 0),
  from_segment  boolean NOT NULL DEFAULT false,
  status        text NOT NULL CHECK (status IN ('waiting', 'approved', 'rejected', 'withdrawn')),
  origin        text NOT NULL DEFAULT 'new' CHECK (origin IN ('new', 'baseline')),
  waiting_since timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  decided_by    uuid,
  told_at       timestamptz,
  reminded_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (table_key, bucket_key, result_key),
  CHECK (athlete_id IS NOT NULL OR runner_name IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS result_approvals_waiting_idx ON result_approvals (waiting_since, id) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS result_approvals_athlete_idx ON result_approvals (athlete_id, table_key, bucket_key);

CREATE TABLE IF NOT EXISTS result_approval_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  approval_id uuid NOT NULL REFERENCES result_approvals(id) ON DELETE CASCADE,
  action      text NOT NULL CHECK (action IN ('waiting', 'approved', 'rejected', 'reopened', 'withdrawn', 'changed')),
  seconds     integer NOT NULL,
  by_athlete  uuid,                                  -- null: the server
  note        text CHECK (char_length(note) <= 300),
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS result_approval_events_idx ON result_approval_events (approval_id, at);

-- One decision about 1 to 20 results: all of them or none. p_items: [{"id": uuid, "version": int}].
-- 'ok' | 'changed' (a version differs: nothing is written) | 'not_found'. A result that already stands so is left as it is.
CREATE OR REPLACE FUNCTION decide_result_approvals(p_items jsonb, p_action text, p_by uuid, p_note text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_to    text := CASE p_action WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected' WHEN 'reopen' THEN 'waiting' END;
  v_ids   uuid[];
  v_found integer;
BEGIN
  IF v_to IS NULL THEN RAISE EXCEPTION 'unknown action'; END IF;
  SELECT array_agg(DISTINCT (i->>'id')::uuid) INTO v_ids FROM jsonb_array_elements(p_items) i;
  PERFORM 1 FROM result_approvals WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  SELECT count(*) INTO v_found FROM result_approvals WHERE id = ANY (v_ids);
  IF v_found = 0 OR v_found <> cardinality(v_ids) THEN RETURN 'not_found'; END IF;
  IF EXISTS (
    SELECT 1 FROM result_approvals r JOIN jsonb_array_elements(p_items) i ON (i->>'id')::uuid = r.id
    WHERE r.status <> v_to AND (r.version <> (i->>'version')::int OR r.status = 'withdrawn')
  ) THEN RETURN 'changed'; END IF;
  WITH done AS (
    UPDATE result_approvals SET
      status = v_to, version = version + 1, updated_at = now(),
      decided_at = CASE WHEN v_to = 'waiting' THEN NULL ELSE now() END,
      decided_by = CASE WHEN v_to = 'waiting' THEN NULL ELSE p_by END,
      waiting_since = CASE WHEN v_to = 'waiting' THEN now() ELSE waiting_since END
    WHERE id = ANY (v_ids) AND status <> v_to
    RETURNING id, seconds
  )
  INSERT INTO result_approval_events (approval_id, action, seconds, by_athlete, note)
  SELECT id, CASE WHEN v_to = 'waiting' THEN 'reopened' ELSE v_to END, seconds, p_by, nullif(btrim(p_note), '') FROM done;
  RETURN 'ok';
END $$;

ALTER TABLE result_approvals ENABLE ROW LEVEL SECURITY;        -- no policies: service role only
ALTER TABLE result_approval_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON FUNCTION decide_result_approvals(jsonb, text, uuid, text) FROM PUBLIC;
DO $$ BEGIN
  REVOKE ALL ON TABLE result_approvals, result_approval_events FROM anon, authenticated;
  REVOKE ALL ON FUNCTION decide_result_approvals(jsonb, text, uuid, text) FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT ALL ON TABLE result_approvals, result_approval_events TO service_role;
GRANT EXECUTE ON FUNCTION decide_result_approvals(jsonb, text, uuid, text) TO service_role;
