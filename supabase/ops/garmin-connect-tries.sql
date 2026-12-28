-- Garmin connect tries per Israel day. READ ONLY, counts only. NOT a migration.
--   tries             every try that ended, in the app and on the website
--   connected         the ones that connected
--   garmin_limited    Garmin itself answered 429
--   refused_by_us     our own brake refused and Garmin was not asked (src/lib/garmin/auth-guard.ts). About one a minute for each
--                     member, however often they tapped (src/lib/garmin/connect-tries.ts); `tries` counts it the same way
--   account_locked    Garmin said this account is locked for now. Before this version it was counted in other_failures
--   key_file          the file with the consumer key was not read, so Garmin was not asked
--   other_failures    a wrong password or a used ticket, no answer, or not saved
-- Failures, and connects in the app, are written only since this file's version; before it a day shows the website's connects alone.
SELECT
  (created_at AT TIME ZONE 'Asia/Jerusalem')::date AS israel_day,
  count(*) AS tries,
  count(*) FILTER (WHERE step = 'garmin_connected') AS connected,
  count(*) FILTER (WHERE step = 'garmin_connect_failed' AND meta->>'code' = 'rate_limited' AND meta->>'askedGarmin' = 'true') AS garmin_limited,
  count(*) FILTER (WHERE step = 'garmin_connect_failed' AND meta->>'code' = 'rate_limited' AND meta->>'askedGarmin' = 'false') AS refused_by_us,
  count(*) FILTER (WHERE step = 'garmin_connect_failed' AND meta->>'code' = 'account_locked') AS account_locked,
  count(*) FILTER (WHERE step = 'garmin_connect_failed' AND meta->>'code' LIKE 'key_file%') AS key_file,
  count(*) FILTER (WHERE step = 'garmin_connect_failed' AND coalesce(meta->>'code', '') NOT IN ('rate_limited', 'account_locked', 'key_file', 'key_file_limited')) AS other_failures
FROM onboarding_events
WHERE step IN ('garmin_connected', 'garmin_connect_failed')
  AND created_at >= now() - interval '30 days'
GROUP BY 1
ORDER BY 1 DESC;
