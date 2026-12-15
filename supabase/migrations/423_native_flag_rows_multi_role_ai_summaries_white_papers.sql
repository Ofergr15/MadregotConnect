-- 423: feature_enablements rows for three native flags, ALL OFF:
--   native_multi_role     — the app's multi-role switcher (a member holding several roles)
--   native_ai_summaries   — the app's AI weekly / monthly summaries screens
--   native_white_papers   — the app's white papers in the "מקצועי" tab
--
-- The flag store is `feature_enablements` (migration 191, there is no separate feature_flags table).
-- One club-scope row per key ('club', '*'), enabled = false: the same answer as no row (every key in
-- FEATURES defaults off), written so the owner's flag screen shows each key explicitly off for the club.
-- Precedence is most-specific-wins, so this row never overrides an athlete / squad / academy / role row.
-- An audit row is written only for a row this file actually inserted.
--
-- Idempotent: ON CONFLICT (feature, scope_type, scope_id) DO NOTHING — a row someone already set
-- (on or off) is left exactly as it is, and a second paste writes nothing.
-- NOT APPLIED — paste in the Supabase SQL editor after the PR merges. Nothing reads these rows
-- differently from "no row", so the order against the code deploy does not matter.

WITH seeded AS (
  INSERT INTO feature_enablements (feature, scope_type, scope_id, enabled, set_by)
  VALUES
    ('native_multi_role',   'club', '*', false, 'migration-423'),
    ('native_ai_summaries', 'club', '*', false, 'migration-423'),
    ('native_white_papers', 'club', '*', false, 'migration-423')
  ON CONFLICT (feature, scope_type, scope_id) DO NOTHING
  RETURNING feature, scope_type, scope_id, enabled, set_by
)
INSERT INTO feature_enablement_audit (feature, scope_type, scope_id, enabled, previous, set_by, set_by_name)
SELECT feature, scope_type, scope_id, enabled, NULL, set_by, 'migration 423'
FROM seeded;
