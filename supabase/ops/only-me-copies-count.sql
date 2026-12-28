-- How many runs marked "רק אני" have a second copy (another source) that is not marked. Read-only, counts only: no name, no id.
--   psql "$DB_URL" -X -q -f only-me-copies-count.sql
-- SELECT only; the transaction is READ ONLY, so it cannot write even by mistake.
-- The same rule as areTwins (src/lib/academy/twins.ts) and sameClock (src/lib/activity-dedup.ts): change them together.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '60s';
-- A start time without a zone is read as UTC, as the code does.
SET LOCAL timezone = 'UTC';

WITH marked AS (
  SELECT DISTINCT a.id, a.athlete_id, a.start_time::timestamptz AS s, coalesce(a.distance, 0)::float8 AS m, coalesce(a.duration, 0)::float8 AS d
  FROM feed_items f JOIN athlete_activities a ON a.id = f.activity_id
  WHERE f.visibility = 'private'
), near AS (
  SELECT k.id AS marked_id, k.athlete_id, b.id AS copy_id,
         k.m AS m1, k.d AS d1, coalesce(b.distance, 0)::float8 AS m2, coalesce(b.duration, 0)::float8 AS d2,
         abs(extract(epoch FROM k.s - b.start_time::timestamptz)) AS apart,
         extract(epoch FROM least(k.s + make_interval(secs => k.d), b.start_time::timestamptz + make_interval(secs => coalesce(b.duration, 0)::float8))
                          - greatest(k.s, b.start_time::timestamptz)) AS both_running
  FROM marked k
  JOIN athlete_activities b ON b.athlete_id = k.athlete_id AND b.id <> k.id
   AND b.start_time::timestamptz BETWEEN k.s - interval '10 minutes' AND k.s + interval '10 minutes'
), pairs AS (
  SELECT n.*, EXISTS (SELECT 1 FROM feed_items c WHERE c.activity_id = n.copy_id AND c.visibility = 'private') AS copy_marked,
         EXISTS (SELECT 1 FROM feed_items c WHERE c.activity_id = n.copy_id AND c.deleted_at IS NULL AND c.visibility IS DISTINCT FROM 'private') AS copy_card_open
  FROM near n
  WHERE (d1 > 0 AND d2 > 0 AND apart <= 120 AND both_running / greatest(d1, d2) >= 0.85)
     OR (m1 > 0 AND m2 > 0 AND abs(m1 - m2) / greatest(m1, m2) <= 0.15
         AND (d1 <= 0 OR d2 <= 0 OR both_running / least(nullif(d1, 0), nullif(d2, 0)) >= 0.8))
)
SELECT (SELECT count(*) FROM marked)                                       AS marked_runs,
       count(*)                                                            AS pairs,
       count(*) FILTER (WHERE NOT copy_marked)                             AS pairs_copy_not_marked,
       count(DISTINCT marked_id) FILTER (WHERE NOT copy_marked)            AS marked_runs_with_such_a_copy,
       count(DISTINCT athlete_id) FILTER (WHERE NOT copy_marked)           AS runners,
       count(*) FILTER (WHERE NOT copy_marked AND copy_card_open)          AS copies_with_an_open_card
FROM pairs;
ROLLBACK;
