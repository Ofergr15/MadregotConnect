-- ════════════════════════════════════════════════════════════════════════════════════════
-- App Review account: "Apple Reviewer" (owner decision 01.12). NOT a migration.
-- ════════════════════════════════════════════════════════════════════════════════════════
--
-- WHAT IT CREATES (fixed ids, every insert is ON CONFLICT DO NOTHING, so a re-run changes nothing):
--   groups               a99e0000-0000-4000-8000-000000000002  "Review Demo" (the account's private
--                        group; only it is in it, so it never shows in a group list a real member
--                        reads: /register, the join form, the group switch, /api/groups)
--   athletes             a99e0000-0000-4000-8000-000000000001  "Apple Reviewer", role runner,
--                        approved, status active, is_test_account = true (migration 201). No phone,
--                        no avatar, no Garmin/Strava, no extra roles. Joined 2026-09-01 so the
--                        first-run setup gate doesn't stop the reviewer.
--   weekly_plans         a99e0000-…-000000000011 (this week) and …012 (next week): quality (tempo
--                        3 × 2 km), easy runs, a long run on Friday. Sunday weeks, Israel calendar.
--   athlete_activities   a99e0000-…-000000000101 … …110: 10 synthetic runs over the 14 days before
--                        the day you run this. Invented numbers; GPS is a perfect 300 m circle
--                        drawn by this script (not a recorded route); garmin_activity_id
--                        99000000001…010, above any id Garmin has issued. The feed trigger makes
--                        one feed item per run, in the demo group.
--   feature_enablements  per-athlete ON for what the review path needs (set_by 'app-review-reviewer').
--                        NOT race_live / race_live_phone: the race board on production is the real
--                        Valencia board.
--   Nothing else: no meetup, event, race entry, club update, photo, notification or chat row.
--
-- BEFORE YOU RUN IT
--   1. Migration 201 (athletes.is_test_account) is applied on production. Without it the account
--      is visible to everyone (lib/athletes/test-accounts.ts fails open). The guard below stops
--      the script if the column is missing.
--   2. Replace REVIEWER-ADDRESS@REPLACE.invalid below (ONE place, in the _reviewer row) with the
--      address you'll give Apple. It stays out of this public repo on purpose. The guard refuses
--      the placeholder, a privileged club address, and an address another athlete already has.
--
-- HOW TO RUN (owner only, after OK): Supabase dashboard → production project → SQL editor →
--   paste this whole file → Run. It is one transaction: any error rolls everything back.
--   Then:
--   a. Authentication → Users → Add user → Create new user: the same address, a password you
--      choose (≥ 24 random characters), "Auto Confirm User" on. The password lives only there
--      and in App Store Connect → App Review Information. Never in a file, the repo or Slack.
--   b. Vercel → production env: REVIEWER_LOGIN_EMAIL = the address. Optional
--      REVIEWER_LOGIN_UNTIL = an ISO instant (e.g. 2026-12-31T00:00:00Z) after which the
--      route shuts by itself (only the route: the auth user's password still works on Supabase's
--      own password grant until you delete the user — see HOW TO REMOVE).
--      Redeploy. GET https://www.madregot.app/api/auth/reviewer → 200.
--
-- HOW TO VERIFY (read-only, paste after the run):
--   SELECT id, name, email, role, status, approved, is_test_account, group_id, extra_roles
--     FROM athletes WHERE id = 'a99e0000-0000-4000-8000-000000000001';
--     → one row: runner, active, approved true, is_test_account TRUE, group …0002, extra_roles {}
--   SELECT id, name FROM groups WHERE id = 'a99e0000-0000-4000-8000-000000000002';      → 1 row
--   SELECT count(*) FROM athletes WHERE group_id = 'a99e0000-0000-4000-8000-000000000002'; → 1
--   SELECT week_start_date, status FROM weekly_plans
--     WHERE athlete_id = 'a99e0000-0000-4000-8000-000000000001' ORDER BY 1;           → 2 rows
--   SELECT count(*), min(start_time), max(start_time) FROM athlete_activities
--     WHERE athlete_id = 'a99e0000-0000-4000-8000-000000000001';                         → 10
--   SELECT count(*) FROM feed_items WHERE author_athlete_id = 'a99e0000-0000-4000-8000-000000000001'; → 10
--   SELECT feature FROM feature_enablements WHERE scope_type = 'athlete'
--     AND scope_id = 'a99e0000-0000-4000-8000-000000000001' ORDER BY 1;                  → 7 rows
--   Then sign in as a REAL runner (not staff) and check the account is absent from: the feed,
--   the weekly km board, champions, club records, the group list, search, the athletes list.
--
-- HOW TO REMOVE: delete the auth user (Authentication → Users), then
--   supabase/ops/reviewer-account-remove.sql (same ids), then unset REVIEWER_LOGIN_EMAIL. Do it as
--   soon as the review is over.
--   THE REAL OFF SWITCH IS DELETING THE SUPABASE AUTH USER. REVIEWER_LOGIN_UNTIL (and unsetting
--   REVIEWER_LOGIN_EMAIL) closes only /api/auth/reviewer: Supabase's own password grant
--   (/auth/v1/token?grant_type=password with the public anon key) keeps accepting the password,
--   and handing out a session for this row, until the auth user is deleted.
--
-- The dates follow the day you run it. To roll them forward for a later review, run the remove
-- script and then this one again.
-- ════════════════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE _reviewer (email text NOT NULL) ON COMMIT DROP;
INSERT INTO _reviewer (email) VALUES (lower(trim('REVIEWER-ADDRESS@REPLACE.invalid')));

DO $$
DECLARE
  addr text := (SELECT email FROM _reviewer);
BEGIN
  IF addr LIKE '%@replace.invalid' THEN
    RAISE EXCEPTION 'reviewer-account: replace REVIEWER-ADDRESS@REPLACE.invalid with the reviewer address first';
  END IF;
  IF addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'reviewer-account: "%" is not an email address', addr;
  END IF;
  -- lib/constants.ts: the super user, the approvers, the protected club address. Never the reviewer.
  IF addr IN ('grosfeldofer@gmail.com', 'yairgb@gmail.com', 'madregot.club@gmail.com') THEN
    RAISE EXCEPTION 'reviewer-account: % is a privileged club address', addr;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'athletes' AND column_name = 'is_test_account') THEN
    RAISE EXCEPTION 'reviewer-account: migration 201 (athletes.is_test_account) is not applied — the account would be visible to every member';
  END IF;
  IF EXISTS (SELECT 1 FROM athletes WHERE lower(email) = addr AND id <> 'a99e0000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'reviewer-account: % already belongs to another athlete row', addr;
  END IF;
  IF EXISTS (SELECT 1 FROM athletes WHERE id = 'a99e0000-0000-4000-8000-000000000001' AND lower(email) <> addr) THEN
    RAISE EXCEPTION 'reviewer-account: the reviewer row exists with a different address — run reviewer-account-remove.sql first';
  END IF;
END $$;

-- ── The private demo group ──
INSERT INTO groups (id, coach_id, name)
VALUES ('a99e0000-0000-4000-8000-000000000002', '30f056a7-c651-490e-8356-615ea9eff097', 'Review Demo')
ON CONFLICT DO NOTHING;

-- ── The account (field shapes from src/lib/dev-seed/review-demo.ts) ──
INSERT INTO athletes (
  id, coach_id, name, email, role, group_id, status, approved, approved_at, approved_by,
  is_test_account, created_at, birth_date, height_cm, weight_kg, shoe_size, notification_prefs
)
SELECT
  'a99e0000-0000-4000-8000-000000000001', '30f056a7-c651-490e-8356-615ea9eff097', 'Apple Reviewer', r.email,
  'runner', 'a99e0000-0000-4000-8000-000000000002', 'active', true, '2026-09-01T08:00:00Z', 'app-review-reviewer',
  true, '2026-09-01T08:00:00Z', '1990-06-15', 175, 68, '43',
  '{"setup": {"noWatch": true, "detailsConfirmedAt": "2026-09-01T08:00:00Z", "browserAt": "2026-09-01T08:00:00Z"}}'::jsonb
FROM _reviewer r
ON CONFLICT DO NOTHING;

-- ── Plan: this week and next (Sunday weeks, Israel calendar day) ──
WITH d AS (SELECT (now() AT TIME ZONE 'Asia/Jerusalem')::date AS today),
w AS (SELECT today - EXTRACT(DOW FROM today)::int AS this_week FROM d),
weeks AS (
  SELECT 'a99e0000-0000-4000-8000-000000000011'::uuid AS id, this_week AS week_start, 16 AS long_km FROM w
  UNION ALL
  SELECT 'a99e0000-0000-4000-8000-000000000012'::uuid, this_week + 7, 18 FROM w
)
INSERT INTO weekly_plans (id, coach_id, athlete_id, week_start_date, original_input, parsed_workouts, status, created_at)
SELECT
  weeks.id, '30f056a7-c651-490e-8356-615ea9eff097', 'a99e0000-0000-4000-8000-000000000001', weeks.week_start,
  'Review demo week of ' || weeks.week_start::text,
  jsonb_build_object('manual', true, 'workouts', jsonb_build_array(
    jsonb_build_object('dayOfWeek', 0, 'name', 'איכות', 'workoutName', 'Tempo 3 × 2 km', 'distanceMinKm', 11, 'distanceMaxKm', 12,
      'steps', jsonb_build_array(
        jsonb_build_object('order', 1, 'type', 'warmup', 'durationType', 'distance', 'durationValue', 2000, 'targetType', 'no_target'),
        jsonb_build_object('order', 2, 'type', 'interval', 'durationType', 'distance', 'repeatCount', 3, 'targetType', 'no_target',
          'repeatSteps', jsonb_build_array(
            jsonb_build_object('order', 1, 'type', 'interval', 'durationType', 'distance', 'durationValue', 2000, 'targetType', 'pace', 'targetZone', 'tempo'),
            jsonb_build_object('order', 2, 'type', 'recovery', 'durationType', 'time', 'durationValue', 120, 'targetType', 'no_target'))),
        jsonb_build_object('order', 3, 'type', 'cooldown', 'durationType', 'distance', 'durationValue', 1500, 'targetType', 'no_target'))),
    jsonb_build_object('dayOfWeek', 1, 'name', 'קל', 'workoutName', 'Easy 8 km', 'distanceMinKm', 8, 'distanceMaxKm', 8,
      'steps', jsonb_build_array(jsonb_build_object('order', 1, 'type', 'active', 'durationType', 'distance', 'durationValue', 8000, 'targetType', 'pace', 'targetZone', 'easy'))),
    jsonb_build_object('dayOfWeek', 3, 'name', 'קל', 'workoutName', 'Easy 6 km + strides', 'distanceMinKm', 6, 'distanceMaxKm', 7,
      'steps', jsonb_build_array(jsonb_build_object('order', 1, 'type', 'active', 'durationType', 'distance', 'durationValue', 6000, 'targetType', 'pace', 'targetZone', 'easy'))),
    jsonb_build_object('dayOfWeek', 5, 'name', 'ארוכה', 'workoutName', 'Long run ' || weeks.long_km || ' km', 'distanceMinKm', weeks.long_km, 'distanceMaxKm', weeks.long_km,
      'steps', jsonb_build_array(jsonb_build_object('order', 1, 'type', 'active', 'durationType', 'distance', 'durationValue', weeks.long_km * 1000, 'targetType', 'pace', 'targetZone', 'easy'))),
    jsonb_build_object('dayOfWeek', 6, 'name', 'קל', 'workoutName', 'Recovery 5 km', 'distanceMinKm', 5, 'distanceMaxKm', 5,
      'steps', jsonb_build_array(jsonb_build_object('order', 1, 'type', 'active', 'durationType', 'distance', 'durationValue', 5000, 'targetType', 'pace', 'targetZone', 'easy')))
  )),
  'pushed', ((weeks.week_start - 2) + time '18:00') AT TIME ZONE 'UTC'
FROM weeks
ON CONFLICT DO NOTHING;

-- ── 10 synthetic runs ──
-- start_time is UTC-SHAPED wall clock (CLAUDE.md "Activity timestamps"): 06:1n Israel time is stored as 06:1n+00.
-- GPS: a 300 m-radius circle (72 points a lap) around one fixed point in Park HaYarkon (Tel Aviv,
-- a public park), computed here. Not a recorded route; it starts and ends at no one's door.
WITH d AS (SELECT (now() AT TIME ZONE 'Asia/Jerusalem')::date AS today),
runs (n, days_back, name, km, pace, hr) AS (VALUES
  (1,  1, 'Easy run',        8.0, 330, 138),
  (2,  2, 'Tempo 3 × 2 km', 10.2, 290, 155),
  (3,  3, 'Easy run',        6.0, 335, 136),
  (4,  5, 'Long run',       16.0, 325, 142),
  (5,  6, 'Recovery run',    5.0, 345, 130),
  (6,  8, 'Easy run',        8.0, 332, 137),
  (7,  9, 'Tempo 3 × 2 km', 10.2, 292, 156),
  (8, 10, 'Easy run',        6.0, 338, 135),
  (9, 12, 'Long run',       14.0, 327, 141),
  (10, 14, 'Recovery run',   5.0, 348, 129)
),
shaped AS (
  SELECT runs.*, round(km * 1000)::int AS meters, ceil(km / 1.885)::int AS laps,
         ((d.today - days_back) + make_time(6, 10 + (n % 10), 0))::timestamp AT TIME ZONE 'UTC' AS start_at
    FROM runs, d
)
INSERT INTO athlete_activities (
  id, athlete_id, garmin_activity_id, source, activity_name, activity_type, start_time,
  distance, duration, average_pace, average_hr, max_hr, elevation_gain,
  start_lat, start_lng, end_lat, end_lng, has_polyline, gps_points, laps, lap_count
)
SELECT
  ('a99e0000-0000-4000-8000-' || lpad((100 + n)::text, 12, '0'))::uuid,
  'a99e0000-0000-4000-8000-000000000001', 99000000000 + n, 'garmin', name, 'running', start_at,
  meters, round(km * pace), pace, hr, hr + 18, 20 + n * 5,
  32.1030, 34.8085, 32.1030, 34.8085, true,
  (SELECT jsonb_agg(jsonb_build_object(
            'lat', round((32.1003 + 0.0027 * cos(2 * pi() * i / 72))::numeric, 6),
            'lng', round((34.8085 + 0.00318 * sin(2 * pi() * i / 72))::numeric, 6)) ORDER BY i)
     FROM generate_series(0, 72 * laps) AS i),
  CASE WHEN name LIKE 'Tempo%' THEN '[
    {"lapIndex":1,"wktStepIndex":0,"intensityType":"WARMUP","distance":2000,"duration":670,"averagePace":335,"averageHR":132,"maxHR":140},
    {"lapIndex":2,"wktStepIndex":2,"intensityType":"INTERVAL","distance":2000,"duration":516,"averagePace":258,"averageHR":162,"maxHR":170},
    {"lapIndex":3,"wktStepIndex":3,"intensityType":"RECOVERY","distance":300,"duration":120,"averagePace":400,"averageHR":145,"maxHR":153},
    {"lapIndex":4,"wktStepIndex":2,"intensityType":"INTERVAL","distance":2000,"duration":512,"averagePace":256,"averageHR":165,"maxHR":173},
    {"lapIndex":5,"wktStepIndex":3,"intensityType":"RECOVERY","distance":300,"duration":123,"averagePace":410,"averageHR":147,"maxHR":155},
    {"lapIndex":6,"wktStepIndex":2,"intensityType":"INTERVAL","distance":2000,"duration":508,"averagePace":254,"averageHR":168,"maxHR":176},
    {"lapIndex":7,"wktStepIndex":4,"intensityType":"COOLDOWN","distance":1600,"duration":552,"averagePace":345,"averageHR":140,"maxHR":148}
  ]'::jsonb END,
  CASE WHEN name LIKE 'Tempo%' THEN 7 END
FROM shaped
ON CONFLICT DO NOTHING;

-- ── Features the review path needs, for this account only ──
INSERT INTO feature_enablements (feature, scope_type, scope_id, enabled, set_by)
SELECT f, 'athlete', 'a99e0000-0000-4000-8000-000000000001', true, 'app-review-reviewer'
  FROM unnest(ARRAY['valencia_v3', 'events', 'run_together', 'native_club_updates', 'native_surveys', 'notif_prefs', 'native_account_delete']) AS f
ON CONFLICT DO NOTHING;

-- Last check inside the transaction: the row is a hidden test runner, or nothing is committed.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM athletes WHERE id = 'a99e0000-0000-4000-8000-000000000001'
                   AND is_test_account = true AND role = 'runner' AND approved = true AND status = 'active') THEN
    RAISE EXCEPTION 'reviewer-account: the reviewer row is not an approved, active test runner — rolled back';
  END IF;
END $$;

COMMIT;
