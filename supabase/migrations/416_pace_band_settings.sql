-- 416: pace band as a setting (owner decision 13.12, flag `pace_band_setting`, default off).
--
-- The pace band is how far a run's pace may sit from the plan's target and still count as on
-- target (plan-vs-execution + adherence scoring). Today it is one club-wide number (±10 s/km,
-- lib/academy/adherence.ts DEFAULT_TOLERANCES.paceSec). With the flag on it is resolved per
-- runner, most specific first: trainee > pack > club > default 2 s/km
-- (lib/pace-band/resolve.ts resolvePaceBand).
--
--   scope      'club'    one row, scope_key = 'club'      (written by an admin)
--              'pack'    one row per groups.id            (that pack's leader, or staff)
--              'trainee' one row per athletes.id          (that trainee's coach, or staff)
--   scope_key  TEXT, not a UUID with a foreign key: one table carries three kinds of key, and a
--              key to athletes or groups here would be a second embed path for PostgREST
--              (schemaEmbedAmbiguity.test.ts, migration 215's same choice). A deleted pack or
--              athlete leaves a dead row that nothing reads.
--   sec_per_km whole seconds per km, 0..30. No row = this layer is not set (clearing a layer
--              deletes its row).
--
-- Service role only: RLS on, no policies, anon and authenticated revoked. Read and written by
-- /api/pace-band* only (lib/pace-band/server.ts).
--
-- Paste in the Supabase SQL editor AFTER the PR merges. Idempotent; a re-paste is harmless.
-- Verify: SELECT to_regclass('public.pace_band_settings');

CREATE TABLE IF NOT EXISTS pace_band_settings (
  scope       TEXT NOT NULL CHECK (scope IN ('club', 'pack', 'trainee')),
  scope_key   TEXT NOT NULL,
  sec_per_km  SMALLINT NOT NULL CHECK (sec_per_km BETWEEN 0 AND 30),
  updated_by  UUID,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, scope_key),
  CONSTRAINT pace_band_settings_club_key CHECK (scope <> 'club' OR scope_key = 'club')
);

ALTER TABLE pace_band_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE pace_band_settings FROM anon, authenticated;
GRANT ALL ON TABLE pace_band_settings TO service_role;
