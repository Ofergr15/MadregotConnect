-- LOOK ONLY. NOT a migration. Counts only: no name, no id. To be run before the deploy that counts the club's weeks from Sunday.
--   psql "$DB_URL" -X -q -f streak-badges-sunday-look.sql
-- SELECT only; the transaction is READ ONLY, so it cannot write even by mistake.
--
-- How many people would get a streak badge (4 or 12 weeks in a row) at their next check ONLY because the week begins on Sunday:
-- their streak is long enough in Sunday weeks, too short in Monday weeks, and they do not have the badge.
--   people_only_by_sunday   the number to say before the deploy. Each of them gets the badge, a card in the feed and a push
--   people_either_way       would get it in both weeks, so not because of this change
--   people_only_by_monday   the other direction: would have got it now, and in Sunday weeks wait longer. Nobody loses a badge they have
-- The last row counts each person once.
-- It is the number for today: a run that arrives after this can add to it.
-- The same rules as checkAndAwardBadges (src/lib/badges/award-engine.ts), computeWeekStreak and activityWeekStart (src/lib/utils.ts)
-- and RUN_TYPES (src/lib/activities/sport.ts): change them together.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '60s';
-- start_time is the runner's own clock, stored as if it were UTC.
SET LOCAL timezone = 'UTC';

WITH today AS (
  SELECT (now() AT TIME ZONE 'Asia/Jerusalem')::date AS d
),
run_days AS (
  SELECT DISTINCT a.athlete_id, (a.start_time AT TIME ZONE 'UTC')::date AS d
  FROM athlete_activities a
  WHERE a.distance > 0
    AND (coalesce(a.activity_type, '') = '' OR a.activity_type IN (
      'running', 'road_running', 'street_running', 'trail_running', 'track_running', 'treadmill_running', 'indoor_running',
      'virtual_run', 'virtual_running', 'ultra_run', 'obstacle_run', 'track_run', 'trail_run'))
),
-- How many weeks ago each week with a run was: 0 = this week. A Sunday week is the Monday week of the day after.
weeks AS (
  SELECT DISTINCT r.athlete_id, w.first_day,
    ((date_trunc('week', (t.d + w.shift)::timestamp)::date - date_trunc('week', (r.d + w.shift)::timestamp)::date) / 7) AS ago
  FROM run_days r CROSS JOIN today t CROSS JOIN (VALUES ('monday', 0), ('sunday', 1)) AS w(first_day, shift)
),
-- In a row back from this week, or from the last one when this week has no run yet: up to the first week without a run.
numbered AS (
  SELECT athlete_id, first_day, ago,
    row_number() OVER (PARTITION BY athlete_id, first_day ORDER BY ago) - 1 AS n,
    min(ago) OVER (PARTITION BY athlete_id, first_day) AS newest
  FROM weeks WHERE ago >= 0
),
streaks AS (
  SELECT athlete_id,
    count(*) FILTER (WHERE first_day = 'monday') AS monday,
    count(*) FILTER (WHERE first_day = 'sunday') AS sunday
  FROM numbered WHERE newest <= 1 AND ago = newest + n
  GROUP BY athlete_id
),
missing AS (
  SELECT b.code, (b.rule_params->>'weeks')::numeric AS weeks, s.athlete_id, s.monday, s.sunday
  FROM badges b CROSS JOIN streaks s
  WHERE b.active AND b.rule_type = 'streak_weeks' AND b.rule_params->>'weeks' ~ '^[0-9]+$'
    AND NOT EXISTS (SELECT 1 FROM athlete_badges h WHERE h.badge_id = b.id AND h.athlete_id = s.athlete_id)
)
SELECT
  coalesce(code, 'people in all') AS badge,
  count(DISTINCT athlete_id) FILTER (WHERE sunday >= weeks AND monday < weeks) AS people_only_by_sunday,
  count(DISTINCT athlete_id) FILTER (WHERE sunday >= weeks AND monday >= weeks) AS people_either_way,
  count(DISTINCT athlete_id) FILTER (WHERE sunday < weeks AND monday >= weeks) AS people_only_by_monday
FROM missing
GROUP BY GROUPING SETS ((code), ())
ORDER BY grouping(code), max(weeks);

ROLLBACK;
