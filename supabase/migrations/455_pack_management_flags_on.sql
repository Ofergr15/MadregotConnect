-- 455: 45.4 pack management, ON for everyone (owner 19.12). One club-scope feature_enablements row
-- per key ('club', '*'), enabled = true:
--   pack_leader_status           — GET api/packs/:id/leader-status (T123) + staff assigning pack leaders
--   native_academy_move_in_band  — the app's academy add sheet: band + "already trains with us" in one step
--   coach_packs_overview         — GET/POST api/coach/packs/overview (all packs, the coach's view)
--   pace_band_setting            — api/pace-band/* (the pace band as a setting: trainee > pack > club)
--
-- The flag store is `feature_enablements` (migration 191; there is no table named feature_flags).
-- UNIQUE (feature, scope_type, scope_id), so the upsert below is idempotent: a second paste changes nothing
-- (the audit CTE only writes a row when the stored club value was not already true).
-- Precedence is most-specific-wins: an athlete / squad / academy / role row with enabled = false still beats
-- this club row for that scope. This file never deletes or edits such a row; check with
--   SELECT feature, scope_type, scope_id, enabled FROM feature_enablements
--   WHERE feature IN ('pack_leader_status','native_academy_move_in_band','coach_packs_overview','pace_band_setting')
--     AND scope_type <> 'club';
--
-- Pack chat stays OFF (Q-097): academy_pack_chat and native_pack_chat are not touched here.
-- Nothing is created: every table these flags read is on main already (191, 215, 406, 416).
--
-- NOT APPLIED. Paste in the Supabase SQL editor after the PR merges (the owner runs it).

WITH keys(feature) AS (
  VALUES ('pack_leader_status'), ('native_academy_move_in_band'), ('coach_packs_overview'), ('pace_band_setting')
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
  SELECT feature, 'club', '*', true, 'migration-455' FROM keys
  ON CONFLICT (feature, scope_type, scope_id) DO UPDATE
    SET enabled = true, set_by = EXCLUDED.set_by, set_at = now()
    WHERE feature_enablements.enabled IS DISTINCT FROM true
  RETURNING feature, scope_type, scope_id, enabled, set_by
)
INSERT INTO feature_enablement_audit (feature, scope_type, scope_id, enabled, previous, set_by, set_by_name)
SELECT u.feature, u.scope_type, u.scope_id, u.enabled, p.enabled, u.set_by, 'migration 455'
FROM upserted u
LEFT JOIN previous p ON p.feature = u.feature;
