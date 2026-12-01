# Club week: pace groups 1–3 only

Owner rule (Ofer, 2026-12-01): **only runners in pace group 1, 2 or 3 receive the club week.**
Tests: `src/__tests__/clubWeekPaceGroups.test.ts`.

## Who is in a pace group

`clubPaceGroupOf(groups, groupId)` in `src/lib/plans/pace-group.ts`: the club's groups sorted
fastest goal first (`sortByPaceGroup`, ties in `created_at` order), the first three are
`group1` / `group2` / `group3`. **No default** — no group, an unknown group or a fourth group is
`null`. `paceGroupKeyFor` keeps its `group2` default for the readers that only draw or grade a
lane. Every sender of the club week reads `clubPaceGroupOf`: the planner
(`plan/new` `pushToAthletes`), the Saturday screen (`lib/week-setup/watch-batches.ts`) and
`POST /api/garmin/push-workouts`.

## `POST /api/garmin/push-workouts` (staff)

For a club plan (`weekly_plans.athlete_id IS NULL`) athletes outside pace groups 1–3 are
dropped whatever the body names, and appended to `results` as

```json
{ "athleteId": "…", "athleteName": "…", "status": "skipped", "skipped": "not-in-pace-group" }
```

They are not part of the week's watch record or the plan status. A trainee's personal plan
(`athlete_id` set) is unchanged. If the groups can't be read the club send answers 500
(fails closed). After a club send, `cleanClubWeekStrays` runs for that week (`after()`, max 20
Garmin deletes).

## `POST /api/admin/club-week/cleanup` (admin)

Gate: `requireStaffCaller`, then `isSuperUser || role admin` (403 for a coach).

Request: `{ "dryRun": true | false, "week"?: "YYYY-MM-DD" }`. `dryRun` must be a boolean
(400 otherwise) so a bare POST deletes nothing. `week` omitted = this plan week and later.

Response:

```json
{
  "dryRun": true,
  "weeks": ["2026-11-29"],
  "athletes": [{ "athleteId": "…", "name": "…", "reason": "no-group" | "not-in-pace-group",
                 "workouts": [{ "deliveryId": "…", "planId": "…", "weekStart": "…", "date": "YYYY-MM-DD",
                                "workoutKey": "…", "garminWorkoutId": "…" }] }],
  "removed": 0, "failed": [{ "athleteId": "…", "deliveryId": "…", "error": "…" }], "deferred": 0
}
```

What is cleaned: `workout_deliveries` rows of a club plan, with a Garmin workout id, dated today
or later, whose athlete is not in pace group 1–3. Past rows stay (plan matching reads them).
A row is deleted only after Garmin deleted the workout or answered 404; one call at a time,
400 ms apart, 40 per run, the rest `deferred`. Dry run: no Garmin call, no row change, no audit.
Audit: `app_settings` key `club_week_cleanup_audit` (newest 100: when, who, source
admin/push/cron, counts). Every admin run is audited; push/cron runs only when they did something.
