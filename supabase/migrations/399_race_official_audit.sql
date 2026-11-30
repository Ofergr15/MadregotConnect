-- 399 — audit trail for the staff's race-day official results (round 17, native "תוצאות רשמיות").
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.
-- One row per change made through PUT /api/race-live/{eventId}/start (kind 'start') and per runner
-- written by POST /api/race-live/{eventId}/official-results with dryRun=false (kind 'result'):
-- who, when, from what to what. Until applied the writes still save and the audit write is skipped
-- (same best-effort pattern as 232 athlete_pr_override_events).
-- Staff-only: RLS on, no policies (service role). `event_id` is the one FK (to events);
-- `athlete_id` / `changed_by` stay bare uuids (CLAUDE.md: a second FK to athletes makes embeds ambiguous).

CREATE TABLE IF NOT EXISTS race_official_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('start', 'result')),
  athlete_id uuid,
  bib text,
  seconds integer,
  previous_seconds integer,
  previous_source text,
  start_at timestamptz,
  previous_start_at timestamptz,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS race_official_audit_event_idx ON race_official_audit (event_id, changed_at DESC);
ALTER TABLE race_official_audit ENABLE ROW LEVEL SECURITY;  -- service role only

DO $$ BEGIN
  REVOKE ALL ON TABLE race_official_audit FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
