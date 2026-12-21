-- 456: Profile v5 + error-card screenshots, ON for everyone (owner 19.12). One club-scope feature_enablements
-- row per key ('club', '*'), enabled = true:
--   profile_v5                   — the app's profile v5 (design/screens-19-12/5-profile). Owner: approved screens
--                                  ship ON. Its server-backed blocks hide until their route answers.
--   native_error_card_screenshot — Q-222 part 3: an error card's report carries a masked screenshot of the card
--                                  (12:12 decision: ON for everyone).
--
-- Same pattern as 455: the flag store is `feature_enablements` (migration 191), UNIQUE (feature, scope_type,
-- scope_id), so the upsert is idempotent (a second paste changes nothing; the audit CTE writes a row only when the
-- stored club value was not already true). Most-specific-wins: an athlete / squad / academy / role row with
-- enabled = false still beats this club row for that scope; this file never deletes or edits one. Check with
--   SELECT feature, scope_type, scope_id, enabled FROM feature_enablements
--   WHERE feature IN ('profile_v5','native_error_card_screenshot') AND scope_type <> 'club';
--
-- Nothing is created. NOT APPLIED. Paste in the Supabase SQL editor after the PR merges (the owner runs it).

WITH keys(feature) AS (
  VALUES ('profile_v5'), ('native_error_card_screenshot')
),
previous AS (
  -- Every sub-statement sees the same snapshot, so this is the value BEFORE the upsert.
  SELECT e.feature, e.enabled
  FROM feature_enablements e
  JOIN keys k ON k.feature = e.feature
  WHERE e.scope_type = 'club' AND e.scope_id = '*'
),
upserted AS (
  INSERT INTO feature_enablements (feature, scope_type, scope_id, enabled, set_by)
  SELECT feature, 'club', '*', true, 'migration-456' FROM keys
  ON CONFLICT (feature, scope_type, scope_id) DO UPDATE
    SET enabled = true, set_by = EXCLUDED.set_by, set_at = now()
    WHERE feature_enablements.enabled IS DISTINCT FROM true
  RETURNING feature, scope_type, scope_id, enabled, set_by
)
INSERT INTO feature_enablement_audit (feature, scope_type, scope_id, enabled, previous, set_by, set_by_name)
SELECT u.feature, u.scope_type, u.scope_id, u.enabled, p.enabled, u.set_by, 'migration 456'
FROM upserted u
LEFT JOIN previous p ON p.feature = u.feature;
