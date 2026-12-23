# Feed v5, pack first: the pack summary (server contract)

`GET /api/packs/{packId}/feed-summary?week=YYYY-MM-DD` with `Authorization: Bearer`. One answer for the pack
card on "הדבוקה שלי" and for its detail sheet. No names, ids or values of any runner except the caller's own.

- Flag `feed_v5_pack`, on by default **for this route only**. The app's screens wait for the owner's yes.
- `packId` = `groups.id` (the caller's: `group.id` of `GET /api/athletes/me`).
- `week` = any day of the wanted plan week (**Sunday to Saturday, Israel**); absent = this week.
- Code: `src/lib/packs/feed-summary.ts` (rules), `feed-summary-server.ts` (reads). Tests: `packFeedSummary.test.ts`.
  Schema: `packs.feed-summary` in `ios-routes.json`. Examples below: `fixtures/feed-v5-pack.v1.examples.json`.

## Blocks

Every block is `{ "reason": null, "value": {...} }` or `{ "reason": "<why>", "value": null }`. An unknown is
never a 0.

| `reason` | meaning | show |
|---|---|---|
| `too_few` | not enough people behind the number (yet): under 4, histogram under 8 | nothing, or "עוד אין נתונים" |
| `no_plan` | no published plan that week | no accuracy; counts and km stay |
| `hidden` | only in `mine`: the caller hides pace | no ring |
| `not_read` | the server could not read it | the error state with "נסו שוב" |

| field | what |
|---|---|
| `packNumber` | 1, 2, 3 (colour and "דבוקה N"); null for another pack |
| `members` | M: active, approved, not paused |
| `planReason` | null, `no_plan` or `not_read`: why every `days[].workout` is null |
| `days` | always 7, Sunday first. `status`: `past`, `today`, `future` |
| `days[].workout` | null = no session that day. `title` as the coach wrote it, `type`: `easy`, `tempo`, `intervals`, `fartlek`, `progressive`, `long_run`, `rest` or null, `plannedKm`, `paceSec` = this pack's own pace for the main work, sec/km (the app adds the brackets), `optional` |
| `days[].ran` | block `{ count, of }`: "8 of 11 ran" = members with a run that day. null on a future day |
| `attendance` | sessions done of sessions due up to **now** (today's included, optional ones not). `change` = against the same weekday and hour last week; `points` = percentage points |
| `accuracy` | pack average, whole percent. `through` = the day it covers, `change.points` against the same day last week |
| `trend` | 6 weeks, oldest first, `weekStart` = the date under the point. A point can be null with its own `reason` |
| `volume` | pack `km` and `runs` through `through`, `change` the same way |
| `histogram` | people per accuracy band, `from` in, `to` out (100 in) |
| `mine` | the caller's own accuracy this week, today included. **null** (not a block) on a pack that is not theirs |

**Ran** is the club summary's rule (a run on the session's day). **Accuracy** is the feed ring's score of the run
that was that person's session; a person's score is the mean of their sessions, the pack's is the mean of its
people, so nobody counts twice for running more. A run is `isRunType`, twins counted once.

## Numbers move in steps: always print `through`

`accuracy`, `trend`, `volume` and `histogram` never include today, and move forward only when a day closes with
**4 or more different people** (histogram: 8) new since the last step. Otherwise the last number stands and `through` says
so. Without this, the average before and after one sync is that runner's score. Consequences to design for:

- On Sunday they are `too_few`, and the last trend point is null: draw the line to the week before.
- `volume.runs` is not `attendance.ran`: different day, and `volume` counts every run. For "17 of 22" use `attendance`.
- `change.through` can be earlier than `through`: the newest day settled in both weeks.

## Who

| caller | own pack | another pack |
|---|---|---|
| member | yes | yes while `OTHER_PACKS_VISIBLE_TO_MEMBERS` (pending the owner), else 403 `not_member` |
| staff | yes | yes, same minimums, no names |
| youth (U21) | 403 | 403 |
| App Review account | only its demo pack | 404 |
| signed out | 401 | 401 |

Never counted: removed, paused and waiting people; youth and test accounts (outside their own pack); a run marked
"רק אני". People who hide pace (always, or on that run) are out of accuracy, not out of the counts; nothing in the answer
says that somebody hides.

Errors: `{ error, code }`: 400 `bad_request` (bad or future week), 401, 403 `not_member`, 404 `feature_off` or
`not_found`, 500. Cache: `private, max-age=60`, `Vary: Authorization, x-view-as`; `no-store` when any block is
`not_read`. Clear it on sign-out like every other answer.

## Examples

### Normal: the current week, Tuesday 20:10

```json
{
  "packId": "22222222-2222-4222-8222-222222222222",
  "name": "SUB 2:35",
  "packNumber": 2,
  "week": "2026-12-20",
  "today": "2026-12-22",
  "members": 11,
  "planReason": null,
  "days": [
    {"date": "2026-12-20", "dayOfWeek": 0, "status": "past", "workout": {"title": "קלה 8 ק״מ", "type": "easy", "optional": false, "plannedKm": 8, "paceSec": 295}, "ran": {"reason": null, "value": {"count": 9, "of": 11}}},
    {"date": "2026-12-21", "dayOfWeek": 1, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 2, "of": 11}}},
    {"date": "2026-12-22", "dayOfWeek": 2, "status": "today", "workout": {"title": "טמפו 2+8+2", "type": "tempo", "optional": false, "plannedKm": 12, "paceSec": 255}, "ran": {"reason": null, "value": {"count": 8, "of": 11}}},
    {"date": "2026-12-23", "dayOfWeek": 3, "status": "future", "workout": {"title": "מהירות 6×1000", "type": "intervals", "optional": false, "plannedKm": 10, "paceSec": 235}, "ran": null},
    {"date": "2026-12-24", "dayOfWeek": 4, "status": "future", "workout": null, "ran": null},
    {"date": "2026-12-25", "dayOfWeek": 5, "status": "future", "workout": {"title": "ארוכה 22 ק״מ", "type": "long_run", "optional": false, "plannedKm": 22, "paceSec": 290}, "ran": null},
    {"date": "2026-12-26", "dayOfWeek": 6, "status": "future", "workout": null, "ran": null}
  ],
  "attendance": {"reason": null, "value": {"ran": 17, "due": 22, "pct": 77, "change": {"reason": null, "value": {"ran": 1, "points": 4}}}},
  "accuracy": {"reason": null, "value": {"pct": 86, "through": "2026-12-20", "change": {"reason": null, "value": {"points": 1, "through": "2026-12-20"}}}},
  "trend": {"reason": null, "value": {"points": [{"weekStart": "2026-11-15", "pct": 79, "reason": null}, {"weekStart": "2026-11-22", "pct": 82, "reason": null}, {"weekStart": "2026-11-29", "pct": 81, "reason": null}, {"weekStart": "2026-12-06", "pct": 84, "reason": null}, {"weekStart": "2026-12-13", "pct": 85, "reason": null}, {"weekStart": "2026-12-20", "pct": 86, "reason": null}]}},
  "volume": {"reason": null, "value": {"km": 76, "runs": 9, "through": "2026-12-20", "change": {"reason": null, "value": {"km": 5, "runs": 1, "through": "2026-12-20"}}}},
  "histogram": {"reason": null, "value": {"through": "2026-12-20", "bands": [{"from": 0, "to": 60, "count": 0}, {"from": 60, "to": 70, "count": 1}, {"from": 70, "to": 80, "count": 1}, {"from": 80, "to": 90, "count": 4}, {"from": 90, "to": 100, "count": 3}]}},
  "mine": {"reason": null, "value": {"pct": 91, "sessions": 2}}
}
```

### Week view: a finished week (`?week=2026-12-13`)

The week view of the CURRENT week needs no second request: it is `attendance` of the normal answer.

```json
{
  "packId": "22222222-2222-4222-8222-222222222222",
  "name": "SUB 2:35",
  "packNumber": 2,
  "week": "2026-12-13",
  "today": "2026-12-22",
  "members": 11,
  "planReason": null,
  "days": [
    {"date": "2026-12-13", "dayOfWeek": 0, "status": "past", "workout": {"title": "קלה 8 ק״מ", "type": "easy", "optional": false, "plannedKm": 8, "paceSec": 295}, "ran": {"reason": null, "value": {"count": 8, "of": 11}}},
    {"date": "2026-12-14", "dayOfWeek": 1, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 1, "of": 11}}},
    {"date": "2026-12-15", "dayOfWeek": 2, "status": "past", "workout": {"title": "טמפו 2+8+2", "type": "tempo", "optional": false, "plannedKm": 12, "paceSec": 255}, "ran": {"reason": null, "value": {"count": 8, "of": 11}}},
    {"date": "2026-12-16", "dayOfWeek": 3, "status": "past", "workout": {"title": "מהירות 6×1000", "type": "intervals", "optional": false, "plannedKm": 10, "paceSec": 235}, "ran": {"reason": null, "value": {"count": 9, "of": 11}}},
    {"date": "2026-12-17", "dayOfWeek": 4, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 2, "of": 11}}},
    {"date": "2026-12-18", "dayOfWeek": 5, "status": "past", "workout": {"title": "ארוכה 22 ק״מ", "type": "long_run", "optional": false, "plannedKm": 22, "paceSec": 290}, "ran": {"reason": null, "value": {"count": 10, "of": 11}}},
    {"date": "2026-12-19", "dayOfWeek": 6, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 3, "of": 11}}}
  ],
  "attendance": {"reason": null, "value": {"ran": 35, "due": 44, "pct": 80, "change": {"reason": null, "value": {"ran": 2, "points": 5}}}},
  "accuracy": {"reason": null, "value": {"pct": 85, "through": "2026-12-19", "change": {"reason": null, "value": {"points": 1, "through": "2026-12-19"}}}},
  "trend": {"reason": null, "value": {"points": [{"weekStart": "2026-11-08", "pct": null, "reason": "too_few"}, {"weekStart": "2026-11-15", "pct": 79, "reason": null}, {"weekStart": "2026-11-22", "pct": 82, "reason": null}, {"weekStart": "2026-11-29", "pct": 81, "reason": null}, {"weekStart": "2026-12-06", "pct": 84, "reason": null}, {"weekStart": "2026-12-13", "pct": 85, "reason": null}]}},
  "volume": {"reason": null, "value": {"km": 489, "runs": 38, "through": "2026-12-18", "change": {"reason": "too_few", "value": null}}},
  "histogram": {"reason": null, "value": {"through": "2026-12-19", "bands": [{"from": 0, "to": 60, "count": 0}, {"from": 60, "to": 70, "count": 1}, {"from": 70, "to": 80, "count": 2}, {"from": 80, "to": 90, "count": 5}, {"from": 90, "to": 100, "count": 3}]}},
  "mine": {"reason": null, "value": {"pct": 88, "sessions": 4}}
}
```

### Small pack: 3 members

Head counts stay; every average, trend point and km is absent. `mine` is the caller's own, so it stays.

```json
{
  "packId": "33333333-3333-4333-8333-333333333333",
  "name": "SUB 2:45",
  "packNumber": 3,
  "week": "2026-12-20",
  "today": "2026-12-22",
  "members": 3,
  "planReason": null,
  "days": [
    {"date": "2026-12-20", "dayOfWeek": 0, "status": "past", "workout": {"title": "קלה 8 ק״מ", "type": "easy", "optional": false, "plannedKm": 8, "paceSec": 295}, "ran": {"reason": null, "value": {"count": 2, "of": 3}}},
    {"date": "2026-12-21", "dayOfWeek": 1, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 0, "of": 3}}},
    {"date": "2026-12-22", "dayOfWeek": 2, "status": "today", "workout": {"title": "טמפו 2+8+2", "type": "tempo", "optional": false, "plannedKm": 12, "paceSec": 255}, "ran": {"reason": null, "value": {"count": 1, "of": 3}}},
    {"date": "2026-12-23", "dayOfWeek": 3, "status": "future", "workout": {"title": "מהירות 6×1000", "type": "intervals", "optional": false, "plannedKm": 10, "paceSec": 235}, "ran": null},
    {"date": "2026-12-24", "dayOfWeek": 4, "status": "future", "workout": null, "ran": null},
    {"date": "2026-12-25", "dayOfWeek": 5, "status": "future", "workout": {"title": "ארוכה 22 ק״מ", "type": "long_run", "optional": false, "plannedKm": 22, "paceSec": 290}, "ran": null},
    {"date": "2026-12-26", "dayOfWeek": 6, "status": "future", "workout": null, "ran": null}
  ],
  "attendance": {"reason": null, "value": {"ran": 3, "due": 6, "pct": 50, "change": {"reason": null, "value": {"ran": -1, "points": -17}}}},
  "accuracy": {"reason": "too_few", "value": null},
  "trend": {"reason": "too_few", "value": null},
  "volume": {"reason": "too_few", "value": null},
  "histogram": {"reason": "too_few", "value": null},
  "mine": {"reason": null, "value": {"pct": 91, "sessions": 2}}
}
```

### No plan published this week

Who ran is still counted (any run that day); what needs a plan says so. Earlier weeks keep their points.

```json
{
  "packId": "22222222-2222-4222-8222-222222222222",
  "name": "SUB 2:35",
  "packNumber": 2,
  "week": "2026-12-20",
  "today": "2026-12-22",
  "members": 11,
  "planReason": "no_plan",
  "days": [
    {"date": "2026-12-20", "dayOfWeek": 0, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 7, "of": 11}}},
    {"date": "2026-12-21", "dayOfWeek": 1, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 2, "of": 11}}},
    {"date": "2026-12-22", "dayOfWeek": 2, "status": "today", "workout": null, "ran": {"reason": null, "value": {"count": 6, "of": 11}}},
    {"date": "2026-12-23", "dayOfWeek": 3, "status": "future", "workout": null, "ran": null},
    {"date": "2026-12-24", "dayOfWeek": 4, "status": "future", "workout": null, "ran": null},
    {"date": "2026-12-25", "dayOfWeek": 5, "status": "future", "workout": null, "ran": null},
    {"date": "2026-12-26", "dayOfWeek": 6, "status": "future", "workout": null, "ran": null}
  ],
  "attendance": {"reason": "no_plan", "value": null},
  "accuracy": {"reason": "no_plan", "value": null},
  "trend": {"reason": null, "value": {"points": [{"weekStart": "2026-11-15", "pct": 79, "reason": null}, {"weekStart": "2026-11-22", "pct": 82, "reason": null}, {"weekStart": "2026-11-29", "pct": 81, "reason": null}, {"weekStart": "2026-12-06", "pct": 84, "reason": null}, {"weekStart": "2026-12-13", "pct": 85, "reason": null}, {"weekStart": "2026-12-20", "pct": null, "reason": "no_plan"}]}},
  "volume": {"reason": null, "value": {"km": 71, "runs": 7, "through": "2026-12-20", "change": {"reason": null, "value": {"km": 0, "runs": -1, "through": "2026-12-20"}}}},
  "histogram": {"reason": "no_plan", "value": null},
  "mine": {"reason": "no_plan", "value": null}
}
```

### Hidden: the caller hides `pace`

The caller's own accuracy is absent, as on their own ring. They, and anyone else hiding pace, are out of the pack's accuracy; here that left 7 people, so there is no histogram. The reason is `too_few`, never "someone hides".

```json
{
  "packId": "22222222-2222-4222-8222-222222222222",
  "name": "SUB 2:35",
  "packNumber": 2,
  "week": "2026-12-20",
  "today": "2026-12-22",
  "members": 11,
  "planReason": null,
  "days": [
    {"date": "2026-12-20", "dayOfWeek": 0, "status": "past", "workout": {"title": "קלה 8 ק״מ", "type": "easy", "optional": false, "plannedKm": 8, "paceSec": 295}, "ran": {"reason": null, "value": {"count": 9, "of": 11}}},
    {"date": "2026-12-21", "dayOfWeek": 1, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 2, "of": 11}}},
    {"date": "2026-12-22", "dayOfWeek": 2, "status": "today", "workout": {"title": "טמפו 2+8+2", "type": "tempo", "optional": false, "plannedKm": 12, "paceSec": 255}, "ran": {"reason": null, "value": {"count": 8, "of": 11}}},
    {"date": "2026-12-23", "dayOfWeek": 3, "status": "future", "workout": {"title": "מהירות 6×1000", "type": "intervals", "optional": false, "plannedKm": 10, "paceSec": 235}, "ran": null},
    {"date": "2026-12-24", "dayOfWeek": 4, "status": "future", "workout": null, "ran": null},
    {"date": "2026-12-25", "dayOfWeek": 5, "status": "future", "workout": {"title": "ארוכה 22 ק״מ", "type": "long_run", "optional": false, "plannedKm": 22, "paceSec": 290}, "ran": null},
    {"date": "2026-12-26", "dayOfWeek": 6, "status": "future", "workout": null, "ran": null}
  ],
  "attendance": {"reason": null, "value": {"ran": 17, "due": 22, "pct": 77, "change": {"reason": null, "value": {"ran": 1, "points": 4}}}},
  "accuracy": {"reason": null, "value": {"pct": 86, "through": "2026-12-20", "change": {"reason": null, "value": {"points": 1, "through": "2026-12-20"}}}},
  "trend": {"reason": null, "value": {"points": [{"weekStart": "2026-11-15", "pct": 79, "reason": null}, {"weekStart": "2026-11-22", "pct": 82, "reason": null}, {"weekStart": "2026-11-29", "pct": 81, "reason": null}, {"weekStart": "2026-12-06", "pct": 84, "reason": null}, {"weekStart": "2026-12-13", "pct": 85, "reason": null}, {"weekStart": "2026-12-20", "pct": 86, "reason": null}]}},
  "volume": {"reason": null, "value": {"km": 76, "runs": 9, "through": "2026-12-20", "change": {"reason": null, "value": {"km": 5, "runs": 1, "through": "2026-12-20"}}}},
  "histogram": {"reason": "too_few", "value": null},
  "mine": {"reason": "hidden", "value": null}
}
```

### Partial failure: the scores could not be read

Everything else is served. Sent with `Cache-Control: private, no-store`; ask again.

```json
{
  "packId": "22222222-2222-4222-8222-222222222222",
  "name": "SUB 2:35",
  "packNumber": 2,
  "week": "2026-12-20",
  "today": "2026-12-22",
  "members": 11,
  "planReason": null,
  "days": [
    {"date": "2026-12-20", "dayOfWeek": 0, "status": "past", "workout": {"title": "קלה 8 ק״מ", "type": "easy", "optional": false, "plannedKm": 8, "paceSec": 295}, "ran": {"reason": null, "value": {"count": 9, "of": 11}}},
    {"date": "2026-12-21", "dayOfWeek": 1, "status": "past", "workout": null, "ran": {"reason": null, "value": {"count": 2, "of": 11}}},
    {"date": "2026-12-22", "dayOfWeek": 2, "status": "today", "workout": {"title": "טמפו 2+8+2", "type": "tempo", "optional": false, "plannedKm": 12, "paceSec": 255}, "ran": {"reason": null, "value": {"count": 8, "of": 11}}},
    {"date": "2026-12-23", "dayOfWeek": 3, "status": "future", "workout": {"title": "מהירות 6×1000", "type": "intervals", "optional": false, "plannedKm": 10, "paceSec": 235}, "ran": null},
    {"date": "2026-12-24", "dayOfWeek": 4, "status": "future", "workout": null, "ran": null},
    {"date": "2026-12-25", "dayOfWeek": 5, "status": "future", "workout": {"title": "ארוכה 22 ק״מ", "type": "long_run", "optional": false, "plannedKm": 22, "paceSec": 290}, "ran": null},
    {"date": "2026-12-26", "dayOfWeek": 6, "status": "future", "workout": null, "ran": null}
  ],
  "attendance": {"reason": null, "value": {"ran": 17, "due": 22, "pct": 77, "change": {"reason": null, "value": {"ran": 1, "points": 4}}}},
  "accuracy": {"reason": "not_read", "value": null},
  "trend": {"reason": "not_read", "value": null},
  "volume": {"reason": null, "value": {"km": 76, "runs": 9, "through": "2026-12-20", "change": {"reason": null, "value": {"km": 5, "runs": 1, "through": "2026-12-20"}}}},
  "histogram": {"reason": "not_read", "value": null},
  "mine": {"reason": "not_read", "value": null}
}
```
