# Club week: pace groups 1–3 only

Owner rule (Ofer, 2026-12-01): **only runners in pace group 1, 2 or 3 receive the club week.**
Tests: `src/__tests__/clubWeekPaceGroups.test.ts`.

## Who is in a pace group

`clubPaceGroupOf(groups, groupId)` in `src/lib/plans/pace-group.ts`: the club's groups sorted
fastest goal first (`sortByPaceGroup`, ties in `created_at` order), the first three are
`group1` / `group2` / `group3`. **No default** — no group or an unknown group is `null`.

**The demo group doesn't count** (22.12) — a group only test accounts are in (App Review, `testOnlyGroupIds`)
is left out before the check below. It is a 4th row in production, and counting it switched the rule off.

**Safety refusal** — `clubPaceGroupsClear(groups)`: only when the club has 3 groups (or 4: the slowest is the one fourth pack of 2.1.2027, and runs pack 3's list) and
every goal reads as a time (all different). Otherwise (2 groups, 4 groups, a goal like "TBD") the
fastest-first order is a guess, so `clubPaceGroupOf` answers the old mapping (`paceGroupKeyFor`,
`group2` default included): the club week is sent as before, nobody dropped, and the cleanup
refuses (`status: 'not-applied'`, `reason: 'pace groups unclear'`, nothing listed or deleted). `paceGroupKeyFor` keeps its `group2` default for the readers that only draw or grade a
lane. Every sender of the club week reads `clubPaceGroupOf`: the planner
(`plan/new` `pushToAthletes`), the Saturday screen (`lib/week-setup/watch-batches.ts`) and
`POST /api/garmin/push-workouts`.

## Which workouts a pack gets

`packCopies(parsed_workouts)` in `src/lib/plans/pack-copies.ts`, for every way a club week is stored.
Tests: `src/__tests__/watchBatchesEveryShape.test.ts`.

| stored | each pack gets |
|---|---|
| `{ group1, group2, group3 }` (web planner) | its own list |
| `{ workouts }` (plan builder, PDF import) | the list split per pack by `splitIntoGroups` |
| no list for the pack (pack 1 only) | the first list stored, which is what the runner's week shows |
| an empty list for the pack | nothing: that pack's week was not written |

`GET /api/week-setup/watches` and `POST /api/garmin/push-workouts` answer
`409 { "error": "…", "code": "nothing_to_send" }` when no runner would get a workout. Nothing is sent
or recorded. A runner whose batch is empty inside a send that has others comes back
`status: "failed"`. The GET only prepares; it also leaves out academy-only trainees and people
waiting for approval.

## `POST /api/garmin/push-workouts` (staff)

For a club plan (`weekly_plans.athlete_id IS NULL`) athletes outside pace groups 1–3 are
dropped whatever the body names, and appended to `results` as

```json
{ "athleteId": "…", "athleteName": "…", "status": "skipped", "skipped": "not-in-pace-group" }
```

They are not part of the week's watch record or the plan status. A trainee's personal plan
(`athlete_id` set) is unchanged. If the groups can't be read the club send answers 500
(fails closed). **The send never deletes anything.** When it left someone out, it dry-runs the
cleanup for those athletes only and returns

```json
{ "results": [...], "cleanup": { "dryRun": true, "status": "applied" | "not-applied", "reason"?: "pace groups unclear",
                                 "wouldClean": [{ "athleteId": "…", "workouts": 1 }] } }
```

(`cleanup` absent when nobody was left out). `cleanClubWeekStrays` throws on `source: 'push'` with
`dryRun: false`. The real delete is only the admin route below.

## `POST /api/admin/club-week/cleanup` (admin)

Gate: `requireStaffCaller`, then `isSuperUser || role admin` (403 for a coach).

Request: `{ "dryRun": true | false, "week"?: "YYYY-MM-DD" }`. `dryRun` must be a boolean
(400 otherwise) so a bare POST deletes nothing. `week` omitted = this plan week and later.

Response:

```json
{
  "status": "applied" | "not-applied", "reason"?: "pace groups unclear",
  "dryRun": true,
  "weeks": ["2026-11-29"],
  "athletes": [{ "athleteId": "…", "name": "…", "reason": "no-group" | "not-in-pace-group",
                 "workouts": [{ "deliveryId": "…", "planId": "…", "weekStart": "…", "date": "YYYY-MM-DD",
                                "workoutKey": "…", "garminWorkoutId": "…" }] }],
  "removed": 0, "failed": [{ "athleteId": "…", "deliveryId": "…", "error": "…" }], "deferred": 0
}
```

What is cleaned: `workout_deliveries` rows of a club plan, with a Garmin workout id, dated
STRICTLY after today (Israel date), never matched to a run — no `device_confirmed_at`, no
`activity_plan_matches` row for (athlete, plan, workout key), no `athlete_activities` row carrying
its Garmin workout id — whose athlete is not in pace group 1–3. Today's and past rows stay.
A row is deleted only after Garmin deleted the workout or answered 404; one call at a time,
400 ms apart, 40 per run, the rest `deferred`. Dry run: no Garmin call, no row change, no audit.
Audit: `app_settings` key `club_week_cleanup_audit` (newest 100: when, who, source
admin/cron, counts). Every admin run is audited; a cron run only when it did something; a push never (dry run only).

## Publishing from the plan builder (`/api/plan-builder/*`)

The same rule, through the same `clubPaceGroupOf`: the club week's watches, push messages, `notified` /
`pushed`, and the week's `audience` counts are of runners in pace groups 1–3 only. A club runner who is
also a trainee is in their pack and gets it, without pace alarms; a day their coach made personal stays
theirs. A trainee's own week is unchanged.

A week written in the web planner opens in the builder with every pack's paces. If the packs' weeks are
not one week at three paces, saving or publishing over it is
`422 { "error": "<Hebrew>", "code": "packs_differ" }` and nothing changes. Unpublishing changes only the
week's status. Tests: `src/__tests__/planBuilderClubAudience.test.ts`.
