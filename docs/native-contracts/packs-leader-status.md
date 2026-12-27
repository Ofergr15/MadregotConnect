# GET /api/packs/{id}/leader-status

**מה המשתמש רואה:** מוביל הדבוקה רואה את השבוע של הדבוקה יום־יום, מי מהחברים עשה כל אימון, ומי כתב למאמן ועוד מחכה לתשובה.

Pack-leader status screen (T123, Roi 12.12 item 8). This plan week of the pack's plan, day by
day, and for each member: did they do each day's workout, and did they write to the coach and
still wait for an answer.

- **Flag:** `pack_leader_status` (default off). Resolved for the caller's athlete row; a staff
  account with no athlete row uses the club scope. Off → `404 { code: "feature_off" }`.
- **Auth:** `Authorization: Bearer <supabase jwt>`. Leader of THIS pack (`pack_leaders`) or staff.
- **Week:** plan week = Sunday (`weekStart`). Day `date`s are `YYYY-MM-DD`; compare dates, never
  `dayOfWeek` against today's weekday.

## Request

`GET /api/packs/{packId}/leader-status` — no query params.

## Response 200

```json
{
  "pack": { "id": "uuid", "name": "דבוקה 2", "groupIndex": 2 },
  "weekStart": "2026-12-13",
  "today": "2026-12-15",
  "hasPlan": true,
  "days": [
    { "date": "2026-12-13", "dayOfWeek": 0, "title": "10 ק״מ קל", "hasWorkout": true },
    { "date": "2026-12-14", "dayOfWeek": 1, "title": null, "hasWorkout": false }
  ],
  "members": [
    {
      "athleteId": "uuid",
      "name": "בני",
      "avatarUrl": null,
      "days": [
        { "date": "2026-12-13", "status": "done" },
        { "date": "2026-12-14", "status": "rest" }
      ],
      "doneCount": 1,
      "dueCount": 1,
      "noMarks": null,
      "waitingForCoach": { "since": "2026-12-14T08:00:00Z", "waitingHours": 30 }
    }
  ],
  "waitingDegraded": false
}
```

- `days` always has 7 entries (Sun..Sat). `members[].days` is aligned with it, or empty for a
  member who is not marked (`noMarks`).
- `days[].hasWorkout` = the day asks for a run. An optional one, strength and a rest row do not.
- `status`: `done`, `partial` (ran, short of it), `missed` (past day, no run), `pending` (today, no
  run yet), `upcoming` (future day), `rest` (no run asked for, whatever was run).
  The rule is the app's own week (`DayWorkouts`; here `lib/plans/day-outcome.ts`): each workout the day asks
  for against its own run, `done` from 80% of its shortest distance (of a range the coach wrote: from its short
  end, less 3%). Two workouts are never added up: one of them short or not run = `partial`. A workout recorded
  in pieces counts whole. A run with a distance counts also when its time is missing.
- `noMarks`: `"academy_trainee"` = an academy trainee, so the pack's plan does not judge them: `days` is
  `[]`, both counts are 0. It does not say whether they have a week of their own. `null` = marked.
- `doneCount` = done + partial; `dueCount` = done + partial + missed: a day still `pending` is not
  due before it is over, so nobody reads as behind on today's workout in the morning.
- `waitingForCoach`: the member is an academy trainee whose last ask-coach message is
  unanswered (same rule as the "לא טופל" list, T120). `null` otherwise. Never the message text.
- `waitingDegraded: true` = the chat service could not be read; every `waitingForCoach` is null
  and the client should not claim "nobody is waiting".
- `hasPlan: false` = no published group plan this week; every day is `rest`.
- Never present: score, pace, HR, verdict, pain (stripped by `forLeader` too).

## Errors

| status | body | when |
|---|---|---|
| 401 | `{ error }` | no / bad session |
| 403 | `{ error: "forbidden", code: "forbidden" }` | not a leader of this pack, not staff |
| 404 | `{ error: "not found", code: "feature_off" }` | flag off |
| 404 | `{ error: "not found", code: "not_found" }` | unknown pack |
| 409 | `{ error, code: "pack_unclear" }` | the week is written per pack, and which one is this pack's is not known (lib/groups/pack-lane.ts) |
| 500 | `{ error, code: "internal" }` | server failure, also when the plan was not read: never an empty week |

## Native neighbour

`Features/Academy/B23/PackLeaderViews.swift` (`PackLeaderHomeView`) — a "השבוע של הדבוקה" section
or a pushed screen from it; the client sits next to `api/packs/\(pack)/home` in
`Features/Academy/B23/B23Kit.swift` (`ACX.get`, same 403 text).

## Screen states

| state | show |
|---|---|
| loading | 7-day header + member rows as skeletons |
| `hasPlan: false` | the day header greyed, "אין תוכנית לשבוע הזה עדיין"; members still listed |
| no members | "אין עדיין חברים בדבוקה" |
| `waitingDegraded: true` | hide the "מחכה לתשובה" markers and show one line "לא הצלחנו לבדוק שאלות למאמן" |
| error (500 / network) | "לא הצלחנו לטעון" + retry |
| 403 | "רק מוביל הקבוצה רואה את המסך הזה." (the home's own text) |
| 404 `feature_off` | hide the entry |
