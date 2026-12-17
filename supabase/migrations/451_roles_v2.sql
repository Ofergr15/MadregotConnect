-- 451 — Q-107a, the club's 10-role model (owner decision 16.12). Paste by hand in the SQL editor.
--
-- Two new grantable roles and one new per-group assignment. Nothing here grants a read:
-- the server gates decide what each role sees (src/lib/auth/role-scope.ts), and this
-- migration only lets the values be stored.
--
--   club_manager   מנהל מדרגות. Passes the staff gates, never sees pain reports
--                  (staffMaySeePain lists it nowhere), never in notification_routing,
--                  cannot grant admin.
--   u21_coach      מאמן U21. NOT a staff role: it carries no staff gate today. Its
--                  youth-only reach is Q-107b / the youth flags, not this migration.
--   groups.leader_athlete_id  מוביל דבוקה, one per pace group. Picked by a coach or the
--                  manager (PUT /api/groups/{id}/leader). Gives the leader nothing beyond
--                  what a member sees.
--
-- athletes.role is free text; extra_roles has a CHECK (127) that must learn the new values.
ALTER TABLE athletes DROP CONSTRAINT IF EXISTS athletes_extra_roles_valid;
ALTER TABLE athletes ADD CONSTRAINT athletes_extra_roles_valid
  CHECK (extra_roles <@ ARRAY['coach','academy_coach','academy_manager','admin','club_manager','u21_coach']::text[]) NOT VALID;
ALTER TABLE athletes VALIDATE CONSTRAINT athletes_extra_roles_valid;

-- A SECOND link between groups and athletes (athletes.group_id / pending_group_id go the
-- other way). Every groups↔athletes embed in src is hinted (`groups!group_id`,
-- `athletes!group_id`) — schemaEmbedAmbiguity.test.ts.
ALTER TABLE groups ADD COLUMN IF NOT EXISTS leader_athlete_id UUID REFERENCES athletes(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS groups_leader_athlete_id_key ON groups (leader_athlete_id) WHERE leader_athlete_id IS NOT NULL;

-- Nav only (the server gate is the boundary). Manager: like admin. U21 coach: like a runner
-- (it opens no staff gate, so it gets no staff tabs either).
INSERT INTO role_tab_permissions (role, tab, enabled)
  SELECT 'club_manager', tab, enabled FROM role_tab_permissions WHERE role = 'admin'
ON CONFLICT (role, tab) DO NOTHING;
INSERT INTO role_mobile_tab_permissions (role, tab, enabled)
  SELECT 'club_manager', tab, enabled FROM role_mobile_tab_permissions WHERE role = 'admin'
ON CONFLICT (role, tab) DO NOTHING;
INSERT INTO role_tab_permissions (role, tab, enabled)
  SELECT 'u21_coach', tab, enabled FROM role_tab_permissions WHERE role = 'runner'
ON CONFLICT (role, tab) DO NOTHING;
INSERT INTO role_mobile_tab_permissions (role, tab, enabled)
  SELECT 'u21_coach', tab, enabled FROM role_mobile_tab_permissions WHERE role = 'runner'
ON CONFLICT (role, tab) DO NOTHING;

-- Check:
--   SELECT role, count(*) FROM role_tab_permissions WHERE role IN ('club_manager','u21_coach') GROUP BY 1;
--   SELECT column_name FROM information_schema.columns WHERE table_name='groups' AND column_name='leader_athlete_id';
