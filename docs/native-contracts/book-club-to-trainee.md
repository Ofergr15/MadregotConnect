# Item 144: a club workout into one trainee's week (`book_club_to_trainee`, off, opened by an admin)

**מה המשתמש רואה:** במסך "מהספר" בשבוע של מתאמן אחד, אימון של המועדון שנכתב בקצבים של דבוקה נפתח. לפני שמוסיפים אותו רואים אותו בקצבים של המתאמן. אם אין לפי מה לחשב, הוא נשאר סגור עם סיבה.

**How the app knows:** `GET /api/academy/day-plan` (read when the book is opened) has `fitsClubToTrainee: true`. Not there = the switch is off or an older server:
the workout stays closed, as today. The switch is asked for the coach, club or person.

`POST /api/academy/day-plan/club-fit`, for whoever may plan this trainee. A trial: nothing is saved or sent, and the book's own workout does not change.

```json
{ "athleteId": "…", "date": "2026-12-29", "workout": { "name": "…", "notes": null, "steps": [], "paceLane": 1 } }
```

`workout` is what the day's send already takes for a club workout: the steps as the book has them, and the pack (1 to 3) whose paces they are in.
`date` is the day it is chosen for: a pace update of the coach counts from its own week.

| status | body | when |
|---|---|---|
| 200 | `{ fits: true, lane, thresholdSec, paceBasis, workout, preview }` | it can be added |
| 200 | `{ fits: false, reason }` | it stays closed; no pace is in the answer |
| 400 | `{ error, code }` | `bad_request`, `bad-pace-lane`, `bad-steps` |
| 401, 403 | | not signed in, or not this coach's trainee |
| 404 | `{ code: "not_found" }` | the switch is off |
| 500 | `{ code: "unread" }` | something was not read: offer another try, and add nothing |

- `workout`: `{ name, notes, steps, review }`, as an entry of the academy's book: each pace is `intensity: { fastPct, slowPct }` of the threshold. **This is what
  goes into the week's draft**, the way a workout of the academy's book does, and never the pack's steps.
  It holds percents: turn it into seconds once, before it goes into the draft. `preview` is never saved.
- `preview`: `{ dayOfWeek, name, description?, steps, paceAdjust? }`, the same in the trainee's own paces (`targetPaceMinPerKm`, `targetPaceMaxPerKm`, seconds), with
  their pace update in it. Only to be shown. The day's send of the same workout gives the same paces.
- `paceBasis`: `test` (30-minute test), `coach` (a baseline the coach set) or `band` (the level's own pace; then the first line of `workout.notes`, and of
  `preview.description`, says so, as in the day's send).
- `workout.review`: what to look at before adding. `time-in-note` = a time stayed in the name or the note; `pace-from-note` = the pace was read from a note;
  `length-from-note`, `open-length` = the same for a length.
- `name` changes when it held the pack's pace. The note loses that pace and keeps every other time.

| `reason` | words |
|---|---|
| `no-threshold` | אין טסט, אין בסיס קצב ואין קצב לרמה, ולכן אי אפשר להתאים את הקצבים. |
| `pace-groups-unclear` | לא ברור לאיזה יעד נכתבו הקצבים של הדבוקה, ולכן אי אפשר להתאים אותם. |
| `not-academy` | האימון האישי פתוח רק למי שמתאמנים עכשיו באקדמיה. |
| `pace-left` | נשאר באימון קצב של הדבוקה, ולכן אי אפשר להוסיף אותו. |

**The calculation** is the one of the day's send (`workout.paceLane`), not a new one: the pack's pace as a percent of the threshold its marathon goal stands for, worked
out from the trainee's own threshold. Code: `src/lib/academy/club-fit.ts`.
