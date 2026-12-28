# /api/academy/coach-cover: a coach is away, another coach covers

Item 83 (R122-05), slice 1. Server: `src/app/api/academy/coach-cover/route.ts`, rules `src/lib/academy/coach-cover.ts`,
who is told and what opens `src/lib/academy/coach-cover-server.ts`.

**מה המשתמש רואה:** מנהלי האקדמיה קובעים שמאמן לא נמצא מתאריך עד תאריך ומי מחליף. בימים האלה ההתראות והשאלות של המתאמנים שלו
מגיעות גם למי שמחליף, והמתאמנים מופיעים ברשימה עם סימון "בהחלפה". בסוף התאריך זה נגמר לבד.

- **Flag:** `coach_cover` (club scope, admin-only, default **off**). Off → `404 { code: "not_found" }`, and nobody hears or sees more.
- **Stored:** one row of `app_settings`, `academy_coach_cover` (ids and days). No table, no migration.
- **Days:** Israel days, both count, up to 60. One cover per coach; it is changed only by who names it (`replaces`, below).
- Nothing is sent when it is set or ended, and nothing to a trainee.
- **From the first day on, and nothing from before it** (owner, question 21). See "Only what was written in those days" below.

## GET (staff)

```json
{
  "covers": [{ "coachId": "…", "coachName": "…", "byId": "…", "byName": "…", "from": "2027-01-10", "to": "2027-01-12", "active": true }],
  "covering": [{ "coachId": "…", "coachName": "…", "from": "2027-01-10", "to": "2027-01-12", "traineeIds": ["…"] }],
  "maySet": true,
  "coaches": [{ "id": "…", "name": "…" }],
  "coachesWithoutBirthDate": [{ "id": "…", "name": "…" }]
}
```

- `covers`: today's and future ones. Whoever runs the academy gets all; a coach only those they are in, as the one away or the one covering.
- `covering`: whom the CALLER covers today. The mark on any list (alerts, feedback, pain) goes by `traineeIds`.
- `maySet`, `coaches`: only for an admin or an academy manager. `coaches` is who can be picked to cover.
- `coachesWithoutBirthDate` (same callers): could cover, but have no birth date on their row, so they can't be picked. Say only that it is missing.

- Each coach in those two lists also has `trainees: { total, teams, online }`. The tracks are what was chosen for each trainee; whoever has none is
  in `total` alone, so when `teams + online` is less than `total`, draw the total. `teams` and `online` null = tracks can't be told; `trainees: null` = not read.
- `?coachId=&byId=` (only while `maySet` is true): `staying: { coachId, count, covered, withoutBirthDate: [{ id, name }] }`, for the coach
  who is about to be away. `count` = how many of their trainees stay with them, **all** reasons together: draw the number alone.
  `withoutBirthDate` are part of that count. `covered` = how many go to `byId`, without whoever is theirs already ("לשמור: … ל־10 מתאמנים");
  without `byId`, or when it is no coach who can be picked, all who can be covered. `staying: null` = it was not read: say nothing. Whoever covers never gets it.

## POST `{ coachId, byId, from, to, replaces? }` · DELETE `?coachId=&byId=&from=&to=`

Admin or academy manager. 200 `{ saved: true, … }` / `{ ended: true, coachId }`.

`from` in the answer is the day that was saved. A day in the past becomes today: a cover that is set late opens nothing from before
it was set. Only the one that is on now, of the same two coaches, keeps its first day, and the moment it was first set, when it is made longer or shorter.

| status | code | when |
|---|---|---|
| 400 | `bad_dates` / `too_long` / `same_coach` / `bad_request` | the days, over 60 days, the same coach twice, a missing field |
| 403 | `academy_manager_required` / `view_as` | not theirs to set |
| 409 | `cover_not_a_coach` / `not_a_coach` | who covers, or who is away, is not an academy coach (21 or older by a birth date on their row, in the club) |
| 409 | `cover_is_away` / `coach_is_covering` | on some of these days: who covers is away; who is away covers for somebody else |
| 409 | `coach_has_cover` | this coach has one, on now or still to come, and `replaces` was not sent. Nothing was written |
| 409 | `cover_changed` | `replaces` is not the one that is stored: somebody changed or ended it since. Nothing was written. Read again |

The last four carry `conflict: { coachId, byId, from, to }`, the cover that is in the way (`null` when it is ended).

To **end** one, send `byId`, `from` and `to` as they came in `covers`, in the query: when it is another one by now the answer is 409
`cover_changed` with `conflict`, and nothing is ended. When there is none left it is 200. Without the three: ends whichever there is.
Only some of the three, or one that is empty: 400 `bad_request`.

To **change** one, send `replaces: { byId, from, to }`, as it came in `covers`. The same save once more, after an answer that was
lost, is 200 and changes nothing, with or without it.

## Only what was written in those days

One rule, `openFrom` in `src/lib/academy/coach-cover.ts`: from 00:00 of the first day to 24:00 of the last, in Israel. One that is
set during its first day opens from the moment it was set (`setAt`), and one with no such moment opens nothing. What was
written before is not shown, not counted and not told of. After the last day, or once it is cancelled, or the trainee has another
coach: every read is refused, at the next request. A cover that could not be read opens nothing.

- **Chat:** whoever covers is never a member of the channel, because the chat service opens a conversation to a member whole. They
  read through `GET /api/academy/threads/messages`, which cuts by the date on each read. So a chat token they hold opens nothing.
- **`coverFrom`** (ISO time) is in the answers they get: the conversation, a row of the inbox, one answer about a run, its thread.
  The conversation and the row of the inbox also have **`coverTo`**, the last day (`YYYY-MM-DD`, itself included).
  An empty list with `coverFrom` means "nothing since then". **Do not draw it as "no messages yet".**
- **Inbox:** a conversation with nothing since is `reason: "quiet"`, never `silent`, and is in no count of who waits.
- **An answer about a run** given before: not there, also when it was changed in those days. When somebody writes in its thread in
  those days the row is there with `beforeCover: true`, with only the new messages; the answer itself is null and `painHidden`.
- **Pain report** given before: closed (403), also when it was changed or checked in on in those days. `GET /api/academy/members`
  says of each in `covered`: `openReportBefore` (`true` = one is still open, `null` = not read), and `availability` when staff
  marked an injury or there is a break. Not what, where or how strong. `limitationOnFile`: the intake questionnaire holds a
  limitation (`null` = not read), whenever it was written. Not its text. An answer that only says there is none ("אין", "no", "-") is `false`.
- **`coverTo`** is also on each covered item of `/api/workout-feedback?list=1` (`items`, `missing`) and `/api/pain-reports?staff=1`: at
  the end of that day an open screen takes it off by itself.
- **Notifications:** what came because of the cover is in their list, and in the number on the icon, only while it is on: one rule
  for both. The sender marks the row by the same read that chose who hears, so a failed read marks nobody wrongly.
  Whoever covers and also runs the academy or the club has no such mark: they read it all anyway. A reminder that names their own
  and covered trainees is two rows.

## What changes elsewhere for whoever covers

- `GET /api/academy/members`: `covered: AcademyMember[]`, key present only when there is somebody. Each has
  `covering { coachId, coachName, to }` and an empty `email`. They are not in `members` and in no total.
- `GET /api/academy/threads/inbox` and `…/unhandled`: their rows are in `rows`, with `covering: true`.
- `GET/POST /api/academy/threads/messages`: open, with `covering: true` in the GET. **Use these, not `POST /api/academy/threads`**
  (403): whoever covers never joins the chat channel, so there is nothing to take back at the end. No live updates; read again.
- Open too: `/api/coach/alerts`, `/api/workout-feedback` (list, one answer, its thread, reply, handled), `/api/staff/attention`,
  `/api/pain-reports?staff=1` and `/api/pain-reports/{id}`.
- **Closed**, as before: the trainee's page, week, month, goal, tests and their approval, body and load. A row with `covering` opens the conversation.
- Under 21, by the mark, the role or the birth date alone: never in a cover, and not when it could not be read. No birth date is not
  known, so out too: `GET /api/academy/members` then has `coveredWithoutBirthDate`, how many and never who. The coach who is away and the managers hear as before.
