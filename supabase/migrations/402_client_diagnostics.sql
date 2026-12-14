-- r17 item 9: native crash / hang / CPU / disk-write / launch diagnostics (MetricKit MXDiagnosticPayload),
-- POSTed by the app to /api/client-diagnostics behind the `native_crash_reports` flag (default off).
--
-- One row per diagnostic. Personal data: athlete_id ONLY (stamped from the verified session, never the body).
-- Everything else is an allowlisted, validated technical field (lib/client-diagnostics/payload.ts):
-- app version + build, OS major.minor, device model id, the Israel calendar day the payload covers,
-- Mach exception / signal names, a short termination reason, our binary's UUID, and up to 30 frames as
-- [binaryName, offsetIntoOurBinary] (other binaries carry offset 0). No free text, no logs, no location.
--
-- Read only through the staff route GET /api/admin/client-diagnostics (service role). RLS on, no policies:
-- the anon / authenticated roles can neither read nor write it. Deleting the athlete row deletes theirs.
-- Idempotent: safe to run twice.

CREATE TABLE IF NOT EXISTS client_diagnostics (
  id BIGSERIAL PRIMARY KEY,
  athlete_id UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  day DATE,
  type TEXT NOT NULL CHECK (type IN ('crash', 'hang', 'cpu', 'diskWrite', 'launch')),
  app_version TEXT NOT NULL DEFAULT '' CHECK (char_length(app_version) <= 24),
  build TEXT NOT NULL DEFAULT '' CHECK (char_length(build) <= 24),
  os TEXT NOT NULL DEFAULT '' CHECK (char_length(os) <= 16),
  device TEXT NOT NULL DEFAULT '' CHECK (char_length(device) <= 32),
  exception TEXT CHECK (exception IS NULL OR char_length(exception) <= 32),
  signal TEXT CHECK (signal IS NULL OR char_length(signal) <= 16),
  termination_reason TEXT CHECK (termination_reason IS NULL OR char_length(termination_reason) <= 120),
  binary_uuid TEXT CHECK (binary_uuid IS NULL OR char_length(binary_uuid) <= 36),
  frames JSONB
);

CREATE INDEX IF NOT EXISTS client_diagnostics_received_idx ON client_diagnostics (received_at DESC);
CREATE INDEX IF NOT EXISTS client_diagnostics_version_type_idx ON client_diagnostics (app_version, type, received_at DESC);
CREATE INDEX IF NOT EXISTS client_diagnostics_athlete_idx ON client_diagnostics (athlete_id, received_at DESC);

ALTER TABLE client_diagnostics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_diagnostics FROM anon, authenticated;
