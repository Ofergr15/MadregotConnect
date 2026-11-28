-- 397: server error groups (task 261) — Sentry-style grouping of the server's own errors.
-- One row per (fingerprint, Israel day): how many times that error shape happened that day.
-- The fingerprint is a hash of source + error name + a message TEMPLATE in which every id,
-- number, quoted string, URL and email has already been replaced by a placeholder, so a row
-- never holds a person's data — only "what broke and how often". Written by the server
-- (lib/observability/error-groups-install.ts) through record_server_errors(); read by
-- GET /api/admin/errors. Service-role only: RLS on, no policies, the function revoked from
-- anon/authenticated. Idempotent; safe to paste twice.
CREATE TABLE IF NOT EXISTS server_error_groups (
  fingerprint TEXT NOT NULL,
  day         DATE NOT NULL,
  source      TEXT NOT NULL,
  error_name  TEXT NOT NULL,
  message     TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
  sample_request_id TEXT,
  PRIMARY KEY (fingerprint, day)
);
CREATE INDEX IF NOT EXISTS server_error_groups_day_idx ON server_error_groups (day);
ALTER TABLE server_error_groups ENABLE ROW LEVEL SECURITY;

-- Batch upsert: p_rows = [{fingerprint, day, source, error_name, message, count, first_seen, last_seen, request_id}].
CREATE OR REPLACE FUNCTION record_server_errors(p_rows JSONB) RETURNS VOID
LANGUAGE sql SECURITY INVOKER SET search_path = public AS $$
  INSERT INTO server_error_groups AS g (fingerprint, day, source, error_name, message, count, first_seen, last_seen, sample_request_id)
  SELECT r->>'fingerprint', (r->>'day')::date, left(r->>'source', 120), left(r->>'error_name', 80), left(r->>'message', 300),
         GREATEST(COALESCE((r->>'count')::int, 1), 1),
         COALESCE((r->>'first_seen')::timestamptz, now()), COALESCE((r->>'last_seen')::timestamptz, now()),
         left(r->>'request_id', 64)
  FROM jsonb_array_elements(p_rows) AS r
  WHERE r->>'fingerprint' IS NOT NULL AND r->>'day' IS NOT NULL
  ON CONFLICT (fingerprint, day) DO UPDATE SET
    count = g.count + EXCLUDED.count,
    first_seen = LEAST(g.first_seen, EXCLUDED.first_seen),
    last_seen = GREATEST(g.last_seen, EXCLUDED.last_seen),
    sample_request_id = COALESCE(EXCLUDED.sample_request_id, g.sample_request_id);
$$;
REVOKE ALL ON FUNCTION record_server_errors(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_server_errors(JSONB) TO service_role;

-- Verify (returns true):
-- SELECT to_regclass('public.server_error_groups') IS NOT NULL
--    AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'record_server_errors');
