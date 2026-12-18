-- 453 — platform on client_events and feedback (Q-197, T-68).
--
-- Which client a row came from: 'ios-app' (the native app's User-Agent, Madregot/<build> CFNetwork…),
-- 'pwa' (the installed home-screen app, display-mode standalone), 'web' (a browser tab) or 'unknown'
-- (no User-Agent). Stamped by the server from the request (src/lib/client-platform.ts); a label for
-- counting, never used for access. Read by GET /api/admin/platform-usage.
--
-- Additive and idempotent: nullable, no default, no backfill (older rows stay NULL = before this
-- migration). The writers retry without the column while this is unapplied, so the order of deploy and
-- migration does not matter.
--
-- Run in the Supabase SQL editor, as one block.

ALTER TABLE client_events ADD COLUMN IF NOT EXISTS platform text;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS platform text;

CREATE INDEX IF NOT EXISTS client_events_platform_created_idx ON client_events(platform, created_at DESC);

COMMENT ON COLUMN client_events.platform IS
  'ios-app, pwa, web or unknown, from the request User-Agent + x-display-mode (lib/client-platform.ts). A counting label, not trusted. NULL = before migration 453.';
COMMENT ON COLUMN feedback.platform IS
  'ios-app, pwa, web or unknown, from the filing request (lib/client-platform.ts). A counting label, not trusted. NULL = before migration 453 or a detector finding.';
