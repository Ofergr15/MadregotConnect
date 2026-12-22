-- 459 — client_events: tester session trace columns (MIGRATION, flag native_trace, default off).
--
-- WHY:
--
--   The owner asked that we can reconstruct what a tester did: which screens, which
--   taps, which calls failed. Nothing in our DB answers that today. The trace rides
--   the existing funnel (POST /api/client-events, lib/bugs/client-events.ts) as five
--   new kinds — screen_view, action, api_result, flag_snapshot, app_version — and
--   needs a few typed columns for them. Detector kinds (118) are untouched; the
--   nightly detectors read only their own five kinds (lib/bugs/run.ts).
--
-- WHY THESE COLUMNS AND NO OTHERS:
--
--   client_at   Device time. Batches are flushed late, so created_at is the RECEIVE
--               time; the server clamps this to [now − 48 h, now + 5 min].
--   seq         Per-launch counter, breaks ties inside one millisecond.
--   launch_id   Random UUID per cold launch. Groups one app run; not an identity.
--   method      GET/POST/PUT/PATCH/DELETE, api_result only.
--   status      HTTP status 0–599 (0 = no response), api_result only.
--   duration_ms 0–120000, api_result only.
--   request_id  The response's x-request-id, so a failed call joins to
--               server_error_groups.sample_request_id and to the Vercel log line.
--   build       The CFBundleVersion, digits only (app_version rows).
--   flags       The feature keys that were on (flag_snapshot rows); unknown keys are
--               dropped by the server before insert.
--
--   screen / action / api route go in the existing `route` column. The api route is
--   RE-TEMPLATED server-side (every non-word segment → :id); `message` is always null
--   for trace kinds. No body, no query value, no form value, no screen text.
--
-- WHO READS IT: only GET /api/admin/session-trace (owner + admin), with the service
-- role. RLS is turned ON here (118 never said) with NO policy and anon/authenticated
-- revoked, the same as client_diagnostics (402) and server_error_groups (397). Every
-- reader and writer of client_events already uses createServerClient() (service role).
--
-- RETENTION: trace kinds 14 days (rule client_events_trace in lib/retention/policy.ts,
-- effective only with RETENTION_PURGE=on), detector kinds keep their 90-day rule.
--
-- Purely additive and idempotent. Until it is applied, trace inserts fail and the
-- route answers {stored: 0, storageMissing: true}; the session-trace route answers
-- ready.trace = false. Run in the Supabase SQL editor, as one block.

ALTER TABLE client_events
  ADD COLUMN IF NOT EXISTS client_at   timestamptz,
  ADD COLUMN IF NOT EXISTS seq         integer,
  ADD COLUMN IF NOT EXISTS launch_id   uuid,
  ADD COLUMN IF NOT EXISTS method      text CHECK (method IS NULL OR method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  ADD COLUMN IF NOT EXISTS status      smallint CHECK (status IS NULL OR status BETWEEN 0 AND 599),
  ADD COLUMN IF NOT EXISTS duration_ms integer CHECK (duration_ms IS NULL OR duration_ms BETWEEN 0 AND 120000),
  ADD COLUMN IF NOT EXISTS request_id  text CHECK (request_id IS NULL OR char_length(request_id) <= 128),
  ADD COLUMN IF NOT EXISTS build       text CHECK (build IS NULL OR build ~ '^[0-9]{1,6}$'),
  ADD COLUMN IF NOT EXISTS flags       text[] CHECK (flags IS NULL OR cardinality(flags) <= 250);

-- The session-trace read: one athlete, a window of device time.
CREATE INDEX IF NOT EXISTS client_events_trace_idx
  ON client_events (athlete_id, client_at)
  WHERE kind IN ('screen_view', 'action', 'api_result', 'flag_snapshot', 'app_version');

-- The daily cap count (athlete, last 24 h of created_at) and the 14-day retention sweep.
CREATE INDEX IF NOT EXISTS client_events_trace_created_idx
  ON client_events (athlete_id, created_at)
  WHERE kind IN ('screen_view', 'action', 'api_result', 'flag_snapshot', 'app_version');

-- Service role only. No member read policy, on purpose.
ALTER TABLE client_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_events FROM anon, authenticated;

COMMENT ON COLUMN client_events.client_at IS
  'Trace kinds: device time, clamped server-side to [now - 48h, now + 5min]. Null for detector kinds.';
COMMENT ON COLUMN client_events.launch_id IS
  'Trace kinds: random UUID per app launch. Groups one run; not an identity.';
COMMENT ON COLUMN client_events.request_id IS
  'api_result: the response x-request-id; joins to server_error_groups.sample_request_id.';
COMMENT ON COLUMN client_events.flags IS
  'flag_snapshot: the feature keys on at that moment (unknown keys dropped server-side).';
