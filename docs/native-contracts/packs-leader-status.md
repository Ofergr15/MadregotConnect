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
      "waitingForCoach": { "since": "2026-12-14T08:00:00Z", "waitingHours": 30 }
    }
  ],
  "waitingDegraded": false
}
```

- `days` always has 7 entries (Sun..Sat). `members[].days` is aligned with it.
- `status`: `done` (ran ≥ the planned distance band), `partial` (ran, short of it), `missed`
  (past day, no run), `pending` (today, no run yet), `upcoming` (future day), `rest` (no workout).
- `doneCount` = done + partial; `dueCount` = days that are not rest/upcoming.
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
| 500 | `{ error, code: "internal" }` | server failure |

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
